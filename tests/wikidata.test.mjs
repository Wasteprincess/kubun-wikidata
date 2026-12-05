// SPDX-License-Identifier: MPL-2.0
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const WD = require('../src/wikidata.js');
const KubunCore = require('../core/kubun-core.js');
const KubunWorld = require('../core/kubun-world.js');
const SCHEMA = JSON.parse(readFileSync(new URL('../schemas/spiele.json', import.meta.url)));
const DEMO = JSON.parse(readFileSync(new URL('./fixtures/demo.json', import.meta.url)));

const B = (vars) => ({ results: { bindings: vars.map(v => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, { value: String(x) }]))) } });
const E = q => 'http://www.wikidata.org/entity/' + q;

test('Schema-JSON ist aktuell (npm run build)', () => {
  execFileSync('node', ['tools/build.mjs', '--check'], { cwd: new URL('..', import.meta.url) });
});

test('Schema: jede vergleichbare Facette hat eine Wikidata-Quelle und eine Gruppe, Gruppen summieren sich zu 1', () => {
  const kb = KubunCore.createKubun(DEMO.items, SCHEMA);
  for (const f of kb.facets) { assert.ok(f.wd && /^P\d+$/.test(f.wd.pid), f.key + ' ohne wd.pid'); assert.ok(f.group, f.key + ' ohne Gruppe'); }
  const sum = Object.values(SCHEMA.groups).reduce((s, g) => s + g.weight, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9, 'Gruppengewichte ' + sum);
  assert.ok(Math.abs(kb.weightTotal - 1) < 1e-9, 'Facettengewichte ' + kb.weightTotal);
});

test('Liste: doppelte Zeilen (mehrere Steam-IDs) werden zu einem Eintrag, Reihenfolge nach Sitelinks bleibt', () => {
  const items = WD.parseList(B([
    { g: E('Q1'), sl: 90, req: '620' }, { g: E('Q1'), sl: 90, req: '621' }, { g: E('Q2'), sl: 80, req: '400' }, { g: E('Q3'), sl: 70, req: '220' }
  ]), 2);
  assert.deepEqual(items.map(i => i.id), ['Q1', 'Q2']);
  assert.deepEqual(items[0].steam, ['620', '621']);
});

test('Facetten: Listen sortiert und eindeutig, Jahr als Zahl, erstes Objekt als Enum, QIDs für Links und Lücken', () => {
  const items = [{ id: 'Q1' }, { id: 'Q2' }];
  WD.applyTitles(items, B([{ g: E('Q1'), gLabel: 'Portal 2', de: 'https://de.wikipedia.org/wiki/Portal_2' }, { g: E('Q2'), gLabel: 'Q2' }]));
  const genre = SCHEMA.properties.find(p => p.key === 'genres'), year = SCHEMA.properties.find(p => p.key === 'year'), pegi = SCHEMA.properties.find(p => p.key === 'pegi');
  WD.applyFacet(items, genre, B([{ g: E('Q1'), v: E('Q10'), vLabel: 'Puzzlespiel' }, { g: E('Q1'), v: E('Q11'), vLabel: 'Ego-Shooter' }, { g: E('Q1'), v: E('Q10'), vLabel: 'Puzzlespiel' }]));
  WD.applyFacet(items, year, B([{ g: E('Q1'), v: '2011' }]));
  WD.applyFacet(items, pegi, B([{ g: E('Q1'), v: E('Q20'), vLabel: 'PEGI 12' }, { g: E('Q1'), v: E('Q21'), vLabel: 'PEGI 16' }]));
  assert.equal(items[0].title, 'Portal 2');
  assert.equal(items[0].wp_de, 'https://de.wikipedia.org/wiki/Portal_2');
  assert.deepEqual(items[0].genres, ['Ego-Shooter', 'Puzzlespiel']);
  assert.equal(items[0].year, 2011);
  assert.equal(items[0].pegi, 'PEGI 12');
  assert.deepEqual(items[0]._q.genres.map(r => r.id), ['Q10', 'Q11']);
  assert.equal(items[1].genres, undefined);
});

test('Abfragen enthalten Klasse, Pflicht-Eigenschaft, VALUES und Sprache', () => {
  assert.match(WD.listQuery(SCHEMA.wikidata, 520), /wd:Q7889[\s\S]*wdt:P1733[\s\S]*LIMIT 520/);
  assert.match(WD.facetQuery(['Q1', 'Q2'], { pid: 'P136', kind: 'items' }, 'de,en'), /VALUES \?g \{ wd:Q1 wd:Q2 \}[\s\S]*wdt:P136[\s\S]*"de,en"/);
  assert.match(WD.facetQuery(['Q1'], { pid: 'P577', kind: 'year' }, 'de'), /MIN\(YEAR\(\?d\)\)/);
});

test('Bilder: erst Steam (Hochformat, dann Kopfbild), dann Commons-Bild, dann Logo; Commons als Vorschaubild über https', () => {
  const s = WD.imageSources({ steam: ['620'], img: 'http://commons.wikimedia.org/wiki/Special:FilePath/Portal%202.jpg', logo: 'http://commons.wikimedia.org/wiki/Special:FilePath/Logo.svg' });
  assert.deepEqual(s.map(x => x.kind + ':' + (x.shape || '')), ['steam:portrait', 'steam:wide', 'commons:', 'commons:logo']);
  assert.match(s[0].src, /apps\/620\/library_600x900\.jpg$/);
  assert.match(s[2].src, /^https:\/\/commons\.wikimedia\.org\/wiki\/Special:FilePath\/Portal%202\.jpg\?width=\d+$/);
  assert.equal(s[2].page, 'https://commons.wikimedia.org/wiki/File:Portal 2.jpg');
  assert.deepEqual(WD.imageSources({ steam: ['abc'] }), []);
});

test('Lücken und Abdeckung', () => {
  const it = DEMO.items.find(i => i.title === 'Team Fortress 2');
  const g = WD.gaps(it, SCHEMA).map(x => x.key);
  assert.ok(g.includes('mechanics') && g.includes('series') && !g.includes('genres'));
  const cov = WD.coverage(DEMO.items, SCHEMA);
  assert.equal(cov.find(c => c.key === 'genres').share, 1);
  assert.ok(cov.find(c => c.key === 'subjects').share < 0.3);
});

test('load(): ganzer Ablauf gegen ein nachgebautes Wikidata, ohne Netz', async () => {
  const queries = [];
  const fake = async (url, o) => {
    const q = decodeURIComponent(o.body.replace(/^format=json&query=/, '')); queries.push(q);
    let json;
    if (/ORDER BY DESC\(\?sl\)/.test(q)) json = B([{ g: E('Q1'), sl: 50, req: '620' }, { g: E('Q2'), sl: 40, req: '400' }]);
    else if (/schema:about/.test(q)) json = B([{ g: E('Q1'), gLabel: 'Portal 2' }, { g: E('Q2'), gLabel: 'Portal' }]);
    else if (/wdt:P18/.test(q)) json = B([]);
    else if (/wdt:P136/.test(q)) json = B([{ g: E('Q1'), v: E('Q10'), vLabel: 'Puzzlespiel' }, { g: E('Q2'), v: E('Q10'), vLabel: 'Puzzlespiel' }]);
    else if (/wdt:P577/.test(q)) json = B([{ g: E('Q1'), v: 2011 }, { g: E('Q2'), v: 2007 }]);
    else json = B([]);
    return { ok: true, status: 200, json: async () => json };
  };
  const steps = [];
  const res = await WD.load(SCHEMA, { size: 2, fetch: fake, progress: (m, d, t) => steps.push([m, d, t]) });
  assert.equal(res.items.length, 2);
  assert.deepEqual(res.items.map(i => [i.title, i.year, i.genres[0]]), [['Portal 2', 2011, 'Puzzlespiel'], ['Portal', 2007, 'Puzzlespiel']]);
  const props = SCHEMA.properties.filter(p => p.wd).length;
  assert.equal(queries.length, 3 + props, 'eine Abfrage je Facette plus Liste, Titel, Bilder');
  assert.equal(steps.at(-1)[1], steps.at(-1)[2], 'Fortschritt endet bei 100 %');
});

test('sparql(): 429 und Netzfehler werden mit Pausen wiederholt, danach Fehler mit Klartext', async () => {
  let n = 0; const waited = [];
  const fake = async () => { n++; if (n % 2) throw new TypeError('Failed to fetch'); return { ok: false, status: 429, headers: { get: () => null } }; };
  await assert.rejects(WD.sparql('SELECT * {}', fake, ms => waited.push(ms), [1, 2, 3]), /überlastet/);
  assert.equal(n, 4); assert.deepEqual(waited, [1, 2, 3]);
  let m = 0; const ok = async () => (++m < 3 ? Promise.reject(new TypeError('Failed to fetch')) : { ok: true, json: async () => ({ fine: 1 }) });
  assert.deepEqual(await WD.sparql('x', ok, null, [1, 1, 1]), { fine: 1 });
  await assert.rejects(WD.sparql('x', async () => ({ ok: false, status: 400 }), null, [1]), /400/);
});

test('Welt aus Beispieldaten: Gleichgewicht ohne Überlappung, Reihenfolge nach Ähnlichkeit gemessen', () => {
  const kb = KubunCore.createKubun(DEMO.items, SCHEMA);
  const world = KubunWorld.createWorld(kb, DEMO.items);
  const center = DEMO.items.findIndex(i => i.title === 'Portal 2');
  const ids = DEMO.items.map((_, i) => i);
  const st = KubunWorld.build(world, { idx: ids, conds: [], center });
  assert.ok(st.settled);
  assert.equal(KubunWorld.countOverlaps(st.pos, st.layout.m, world.params), 0);
  const o = KubunWorld.orderStats(st.layout.D, st.layout.m, st.pos);
  console.log('Beispieldaten (32 Spiele): Trefferquote 4 = %s, 8 = %s, Spearman = %s', o.recall4.toFixed(2), o.recall8.toFixed(2), o.rho.toFixed(2));
  assert.ok(o.recall8 > 0.3, 'Trefferquote 8 ' + o.recall8);
  // die ähnlichsten zu Portal 2 sind Valve-Spiele; Portal liegt in den ersten zwei
  const near = kb.neighbours(DEMO.items[center], [], { k: 3 }).map(r => r.item.title);
  assert.ok(near.slice(0, 2).includes('Portal'), near.join(', '));
  assert.ok(near.every(t => ['Portal', 'Team Fortress 2', 'Half-Life 2'].includes(t)), near.join(', '));
});

test('Gewicht formt die Welt: Roguelike ★★★ holt Roguelikes näher ans Zentrum', () => {
  const kb = KubunCore.createKubun(DEMO.items, SCHEMA);
  const world = KubunWorld.createWorld(kb, DEMO.items);
  const center = DEMO.items.findIndex(i => i.title === 'Hollow Knight');
  const ids = DEMO.items.map((_, i) => i);
  const rogue = new Set(DEMO.items.map((it, i) => (it.genres || []).includes('Roguelike') ? i : -1).filter(i => i >= 0));
  const closeCount = conds => { const { D, m } = world.distances(ids, conds, center); return ids.filter(j => j !== center).sort((a, b) => D[center * m + a] - D[center * m + b]).slice(0, 5).filter(j => rogue.has(j)).length; };
  const before = closeCount([]), after = closeCount([{ key: 'genres', op: '=', value: 'Roguelike', kind: 'weight', strength: 3 }]);
  assert.ok(after > before, `vorher ${before}, nachher ${after}`);
});

// Befund 05.12.2026: ohne Lückenregel landete Team Fortress 2 (weniger Angaben) bei Portal 2 vor Portal.
// Seit der Lückenregel (Schema "missing", κ = 0,5) liegt Portal vorn; ohne die Regel bleibt der alte Stand.
test('Lücken zählen mit dem Erwartungswert: Portal vor Team Fortress 2, ohne Regel umgekehrt', () => {
  const c = DEMO.items.find(i => i.title === 'Portal 2');
  const tf2 = DEMO.items.find(i => i.title === 'Team Fortress 2'), portal = DEMO.items.find(i => i.title === 'Portal');
  const kb = KubunCore.createKubun(DEMO.items, SCHEMA);
  assert.equal(kb.missingWeight, 0.5);
  assert.ok(kb.distance(c, portal).d < kb.distance(c, tf2).d, 'mit Lückenregel');
  assert.equal(kb.neighbours(c, [], { k: 1 })[0].item.title, 'Portal');
  const old = KubunCore.createKubun(DEMO.items, Object.assign({}, SCHEMA, { missing: null }));
  assert.equal(old.missingWeight, 0);
  assert.ok(old.distance(c, tf2).d < old.distance(c, portal).d, 'alte Regel');
  // Abdeckung meint weiter nur echte Angaben
  assert.ok(Math.abs(kb.distance(c, tf2).coverage - old.distance(c, tf2).coverage) < 1e-12);
});

test('Welt rechnet Lücken wie der Kern: Kartenabstand folgt der Kernreihenfolge', () => {
  const kb = KubunCore.createKubun(DEMO.items, SCHEMA);
  const world = KubunWorld.createWorld(kb, DEMO.items);
  const ids = DEMO.items.map((_, i) => i), m = ids.length, { D } = world.distances(ids, [], 0);
  for (let a = 0; a < m; a += 5) for (let b = a + 1; b < m; b += 3)
    assert.ok(Math.abs(D[a * m + b] - kb.distanceSym(DEMO.items[a], DEMO.items[b]).d) < 1e-5, `${a},${b}`);
});
