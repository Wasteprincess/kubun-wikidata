/* SPDX-License-Identifier: MPL-2.0
 * Kubun · Oberfläche, gesteuert vom Schema (schemas/*.yaml), nicht von einer festen Domäne.
 * Kern (core/kubun-core.js) und Welt (core/kubun-world.js) wie im Repo kubun-demonstrator.
 * Funktionen aus der Vorschau v3 des Demonstrators, hier verallgemeinert: Höfe um das Zentrum, Schweben, Wegweiser zu
 * Abstechern, Spur der Welten, Himmelsrichtungen, Mutant und Ghost (Konzept „Kubun Ähnlichkeitsalgorithmus“, Abschnitt 14).
 */
(() => {
'use strict';

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem('kubun.wd.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('kubun.wd.' + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  del(k) { try { localStorage.removeItem('kubun.wd.' + k); } catch (e) {} }
};
const params = new URLSearchParams(location.search);
const DEMO = params.has('demo');
const DATA_V = 1;                       // erhöhen, wenn sich das Format der geladenen Daten ändert
const TTL = 7 * 24 * 3600e3;            // Zwischenspeicher im Browser: eine Woche
const SPARE = 48;                       // Platz für eigene Einträge (Mutanten, Ghosts)
const pct = x => Math.round(x * 100) + ' %';
const mobile = () => matchMedia('(max-width:760px)').matches;
const reduceMotion = () => matchMedia('(prefers-reduced-motion:reduce)').matches;
const DIRS = { n: { x: 0, y: -1, name: 'Norden', arrow: '↑' }, e: { x: 1, y: 0, name: 'Osten', arrow: '→' }, s: { x: 0, y: 1, name: 'Süden', arrow: '↓' }, w: { x: -1, y: 0, name: 'Westen', arrow: '←' } };

let SCHEMA, ITEMS = [], N = 0, CAP = 0, byId, idx, kb, WORLD, LAY = null, ST = null, POSIDX, shown, DATA, KEY = 'spiele';
const els = [], SRC = new Map(), PIC = new Map();   // Bildquellen je Eintrag, erste Quelle, die geladen hat
const S = {
  center: null, sel: null, conds: [], near: new Set(), edit: null,
  size: store.get('size', null), rarity: store.get('rarity', false), float: store.get('float', true),
  adventure: store.get('adventure', null), trail: [], tp: -1, poles: { n: null, e: null, s: null, w: null }
};
const cam = { x: 0, y: 0, z: 0.8 };
const ZOOM = { min: 0.15, max: 2.2, lbl: 0.5 };
const stage = $('stage');
let propOf = () => null, EDIT = [];

/* ---------------- Start ---------------- */
boot();
async function boot() {
  try {
    SCHEMA = await (await fetch('schemas/spiele.json?v=6')).json();
    KEY = SCHEMA.id;
    propOf = k => SCHEMA.properties.find(p => p.key === k);
    EDIT = SCHEMA.properties.filter(p => p.wd && p.weight !== 0).map(p => p.key);   // Merkmale, die Mutant und Ghost ändern können
    S.size = S.size || SCHEMA.wikidata.default_size;
    S.poles = Object.assign(S.poles, store.get('poles.' + KEY, {}));
    DATA = await getData(false);
    msg('Die Welt entsteht …', 1);
    setTimeout(() => { try { start(DATA); } catch (e) { fail(e); } }, 30);
  } catch (e) { fail(e); }
}
function msg(t, share) { $('load-msg').textContent = t; if (share != null) $('load-bar').style.width = Math.round(share * 100) + '%'; }
function fail(e) {
  console.error(e); $('loader').classList.remove('gone');
  msg('Das hat nicht geklappt: ' + (e && e.message ? e.message : e));
  $('load-retry').hidden = false;
}
$('load-retry').onclick = () => location.reload();

async function getData(force) {
  if (DEMO) { const d = await (await fetch('tests/fixtures/demo.json')).json(); d.demo = true; return d; }
  const key = 'data.' + KEY + '.' + S.size;
  if (!force) { const c = store.get(key, null); if (c && c.v === DATA_V && Date.now() - Date.parse(c.loadedAt) < TTL) return c; }
  const res = await KubunWikidata.load(SCHEMA, { size: S.size, progress: (m, d, t) => msg((/^Wikidata/.test(m) ? '' : 'Lade ') + m + ' …', d / t) });
  res.v = DATA_V;
  if (!store.set(key, res)) { /* Speicher voll: alte Stände anderer Größen entfernen und noch einmal */
    for (const s of SCHEMA.wikidata.sizes) if (s !== S.size) store.del('data.' + KEY + '.' + s);
    store.set(key, res);
  }
  return res;
}

function start(data) {
  ITEMS = data.items.filter(it => it.title && !/^Q\d+$/.test(it.title));
  // Remakes und Neuauflagen mit gleichem Titel: Jahr anhängen (Doom 1993 und Doom 2016)
  const same = new Map(); for (const it of ITEMS) same.set(it.title, (same.get(it.title) || 0) + 1);
  for (const it of ITEMS) if (same.get(it.title) > 1 && it.year && !it.title.endsWith(')')) it.title += ' (' + it.year + ')';
  N = ITEMS.length; CAP = N + SPARE;
  for (const e of store.get('customs.' + KEY, [])) if (ITEMS.length < CAP && !e.deleted) ITEMS.push(e);   // eigene Einträge aus dem Browser
  byId = new Map(ITEMS.map(it => [it.id, it]));
  idx = new Map(ITEMS.map((it, i) => [it.id, i]));
  for (const it of ITEMS) SRC.set(it.id, it.kind ? [] : KubunWikidata.imageSources(it));
  kb = KubunCore.createKubun(ITEMS, SCHEMA, { rarity: S.rarity });
  WORLD = KubunWorld.createWorld(kb, ITEMS, { capacity: CAP });
  POSIDX = new Int32Array(CAP).fill(-1);
  shown = new Float32Array(2 * CAP);
  buildVocab(); buildNodes();
  const want = params.get('center') || store.get('center.' + KEY, null);
  S.center = byId.get(want) || ITEMS.find(it => it.title === 'Portal 2') || ITEMS[0];
  $('loader').classList.add('gone');
  reshape('start', false, true);
  renderPanel(); renderWeights(); renderPoles(); fillData(); pushTrail();
}

/* ---------------- Welt ---------------- */
const polesActive = () => ['n', 'e', 's', 'w'].some(d => S.poles[d]);
function hasPole(it, p) {
  if (!p) return 0; const k = p.indexOf('='), key = p.slice(0, k), v = p.slice(k + 1), x = it[key];
  if (x == null) return 0; return (Array.isArray(x) ? x.map(String).includes(v) : String(x) === v) ? 1 : 0;
}
const poleLabel = p => p ? p.slice(p.indexOf('=') + 1) : '';
const poleVec = i => { const p = S.poles, it = ITEMS[i];
  const x = (p.e || p.w) ? hasPole(it, p.e) - hasPole(it, p.w) : null, y = (p.n || p.s) ? hasPole(it, p.s) - hasPole(it, p.n) : null;
  return x == null && y == null ? null : [x, y]; };
const activeIds = () => { const out = []; for (let i = 0; i < ITEMS.length; i++) if (!ITEMS[i].deleted) out.push(i); return out; };
function prevMap() { const m = new Map(); if (!LAY || !ST) return m; LAY.idx.forEach((i, a) => m.set(ITEMS[i].id, [ST.pos[2 * a], ST.pos[2 * a + 1]])); return m; }
function posOf(i) { const a = POSIDX[i]; return a >= 0 && ST ? { x: ST.pos[2 * a], y: ST.pos[2 * a + 1] } : { x: shown[2 * i], y: shown[2 * i + 1] }; }

// Gleiche Gewichte, Einträge und Himmelsrichtungen ergeben dieselbe Welt (Spur zurück): Lage wiederverwenden
const WCACHE = new Map();
function worldKey(ids) {
  return JSON.stringify([ids.length, ITEMS[ids[ids.length - 1]].id, S.conds.length ? S.center.id : null, S.conds.map(c => [c.key, c.op, c.value, c.strength || 1]), S.poles,
    ITEMS.slice(N).map(it => it.deleted ? 0 : it.id + ':' + (it.rev || 0))]);
}
// Lage neu (Gewichte, Himmelsrichtungen, Einträge oder Zentrum mit Gewichten haben sich geändert); die Welt gleitet hinüber
function reshape(reason, fly, first) {
  $('busy').hidden = false;
  setTimeout(() => {
    const ci = idx.get(S.center.id), prev = prevMap(), ids = activeIds(), t0 = performance.now();
    const key = worldKey(ids), hit = WCACHE.get(key);
    LAY = KubunWorld.layout(WORLD, { idx: ids, conds: S.conds, center: ci, prev, poles: polesActive() ? poleVec : null, reuse: hit });
    if (!hit) { WCACHE.set(key, LAY.base); if (WCACHE.size > 16) WCACHE.delete(WCACHE.keys().next().value); }
    POSIDX.fill(-1); LAY.idx.forEach((i, a) => POSIDX[i] = a);
    LAY.idx.forEach((i, a) => { if (first || !prev.has(ITEMS[i].id)) { shown[2 * i] = LAY.anchor[2 * a]; shown[2 * i + 1] = LAY.anchor[2 * a + 1]; } });
    ST = KubunWorld.physics(WORLD, LAY, ci, null, true);
    ST.ms = Math.round(performance.now() - t0);
    $('busy').hidden = true;
    afterWorld();
    if (first) { const p = posOf(ci); cam.x = p.x; cam.y = p.y; cam.z = mobile() ? 0.55 : 0.75; }
    else if (fly) flyTo(ci);
    renderPanel(); run();
  }, 30);
}
// Neues Zentrum ohne Gewichte: nur die Physik, die Welt ordnet sich um das Zentrum, der Rest bleibt
function recenter() {
  if (S.conds.length || !LAY) return reshape('center', true);
  const ci = idx.get(S.center.id);
  if (POSIDX[ci] < 0) return reshape('center', true);
  ST = KubunWorld.physics(WORLD, LAY, ci, ST.pos, true);
  afterWorld(); flyTo(ci); run();
}
function afterWorld() { markNear(); computeHalos(); computeSigns(); }
function markNear() { S.near = new Set(kb.neighbours(S.center, S.conds, { k: 8 }).map(r => r.item.id)); }

/* ---------------- Höfe um das Zentrum: Gruppen nach Ähnlichkeit, nicht nach Rang ---------------- */
// sehr ähnlich: höchstens 0,06 unähnlicher als der Ähnlichste; ähnlich: höchstens 0,15 (Weltdistanz, vorläufig)
const HALO = [0.06, 0.15]; let HALOS = [[], []];
function computeHalos() {
  if (!LAY || !ST) return; const c = LAY.idx.indexOf(idx.get(S.center.id)), m = LAY.m; if (c < 0) return;
  let d0 = Infinity; for (let a = 0; a < m; a++) if (a !== c) d0 = Math.min(d0, LAY.D[c * m + a]);
  const called = ST.top || new Set();
  HALOS = HALO.map(t => { const g = []; for (let a = 0; a < m; a++) if (a !== c && called.has(a) && LAY.D[c * m + a] <= d0 + t) g.push(LAY.idx[a]); return g; });
}

/* ---------------- Abstecher als Wegweiser: Einträge bleiben an ihrem Ort ---------------- */
let SIGNS = new Map();
const MAX_SIGNS = 6;
const signCount = () => Math.round(MAX_SIGNS * kb.adventure(S.adventure).t);
function computeSigns() {
  const rows = kb.signposts(S.center, S.conds, { n: signCount(), far: Math.ceil(kb.serendipity.pool * 8), model: 'magnet' });
  SIGNS = new Map(rows.map(r => [r.item.id, r]));
}
function signLabel(d) { const b = d.bridge[0], q = propOf(b.key) || {}; return Array.isArray(S.center[b.key]) ? String(b.value) : `${q.label} ${b.value}`; }
function signKind(d) { const b = d.bridge[0], q = propOf(b.key) || {}; return Array.isArray(S.center[b.key]) ? `${q.label}, weit draußen` : 'weit draußen'; }
function bridgeText(d) { return 'Abstecher: teilt nur ' + d.bridge.slice(0, 2).map(b => { const q = propOf(b.key) || {}; return Array.isArray(S.center[b.key]) ? `${b.value} (${q.label})` : `${q.phrase || q.label} (${b.value})`; }).join(' und '); }

/* ---------------- Spur der Welten: zurück zu jeder früheren Welt ---------------- */
const condKey = c => `${c.key}|${c.op}|${c.value}`;
function condLabel(c) { const p = propOf(c.key) || {}; return `${p.label}: ${c.op === '≠' ? 'nicht ' : ''}${c.value}`; }
function trailLabel(prev) {
  if (!prev) return S.center.title;
  if (prev.center !== S.center.id) return (S.center.kind === 'mutant' ? 'Mutant: ' : S.center.kind === 'ghost' ? 'Ghost: ' : '') + S.center.title;
  if (JSON.stringify(prev.poles) !== JSON.stringify(S.poles)) return 'Himmelsrichtungen';
  const a = new Map(prev.conds.map(c => [condKey(c), c])), b = new Map(S.conds.map(c => [condKey(c), c]));
  if (!S.conds.length && prev.conds.length) return 'Ohne Gewichte';
  for (const [k, c] of b) { if (!a.has(k)) return `+ ${condLabel(c)} ${'★'.repeat(c.strength || 1)}`; if ((a.get(k).strength || 1) !== (c.strength || 1)) return `${condLabel(c)} ${'★'.repeat(c.strength || 1)}`; }
  for (const [k, c] of a) if (!b.has(k)) return `− ${condLabel(c)}`;
  return 'Welt';
}
function pushTrail() {
  const prev = S.trail[S.tp] || null;
  const e = { center: S.center.id, conds: JSON.parse(JSON.stringify(S.conds)), poles: { ...S.poles } };
  if (prev && prev.center === e.center && JSON.stringify(prev.conds) === JSON.stringify(e.conds) && JSON.stringify(prev.poles) === JSON.stringify(e.poles)) return;
  e.label = trailLabel(prev);
  S.trail = S.trail.slice(0, S.tp + 1); S.trail.push(e); if (S.trail.length > 40) S.trail.shift(); S.tp = S.trail.length - 1; renderTrail();
}
function renderTrail() {
  const t = $('trail-list');
  t.innerHTML = S.trail.map((e, k) => `<button data-w="${k}" aria-current="${k === S.tp}" title="Welt ${k + 1}: ${esc(e.label)}"><b>${k + 1}</b>${esc(e.label)}</button>`).join('');
  t.querySelectorAll('[data-w]').forEach(b => b.onclick = () => goWorld(+b.dataset.w));
  const cur = t.querySelector('[aria-current="true"]'); if (cur) cur.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  $('trail-back').disabled = S.tp <= 0;
}
function goWorld(k) {
  const e = S.trail[k]; if (!e) return; const it = byId.get(e.center); if (!it || it.deleted) return;
  const moved = it !== S.center; S.center = it; S.conds = JSON.parse(JSON.stringify(e.conds)); S.poles = { ...e.poles }; S.tp = k; S.sel = null; S.edit = null;
  store.set('poles.' + KEY, S.poles);
  renderWeights(); renderPoles(); renderPanel(); renderTrail(); reshape('trail', moved);
}
$('trail-back').onclick = () => goWorld(S.tp - 1);

/* ---------------- Knoten ---------------- */
function hue(s) { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function initials(t) { return String(t).replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?'; }
function buildNodes() { $('layer').innerHTML = ''; els.length = 0; for (let i = 0; i < ITEMS.length; i++) makeNode(i); }
function makeNode(i) {
  const el = document.createElement('button');
  el.className = 'node'; el.dataset.i = i; el.hidden = true;
  el.innerHTML = '<span class="badge"></span><span class="disc"></span><span class="lbl"></span>';
  $('layer').appendChild(el); els[i] = el; nodeLabel(i);
}
function nodeLabel(i) {
  const it = ITEMS[i], el = els[i]; if (!el) return;
  el.querySelector('.lbl').textContent = it.title;
  el.querySelector('.badge').textContent = it.kind === 'mutant' ? 'Mutant' : it.kind === 'ghost' ? 'Ghost' : '';
  el.setAttribute('aria-label', (it.kind === 'mutant' ? 'Mutant: ' : it.kind === 'ghost' ? 'Ghost: ' : '') + it.title);
  el._img = false;
}
// Bild laden, bei Fehler die nächste Quelle; ohne Bild eine Kachel. Mutanten tragen das Bild ihres Vorbilds.
function loadImg(i, k) {
  const it = ITEMS[i], el = els[i], disc = el.querySelector('.disc');
  el._img = true; k = k || 0;
  if (it.kind === 'mutant' && it.base && PIC.get(it.base)) { const s = PIC.get(it.base); disc.innerHTML = `<img class="ok" src="${esc(s.src)}" alt="" referrerpolicy="no-referrer">`; PIC.set(it.id, s); if (S.sel === it || S.center === it) renderPanel(); return; }
  const srcs = SRC.get(it.id) || [];
  if (k >= srcs.length) {
    disc.innerHTML = `<span class="tile">${esc(it.kind === 'ghost' ? 'G' : it.kind === 'mutant' ? 'M' : initials(it.title))}</span>`;
    disc.style.background = it.kind ? '' : `hsl(${hue(it.title)} 45% 32%)`; PIC.set(it.id, null);
    if (S.sel === it || S.center === it) renderPanel();
    return;
  }
  const img = new Image(); img.referrerPolicy = 'no-referrer'; img.decoding = 'async'; img.alt = '';
  img.onload = () => {
    if (img.naturalWidth < 40) return img.onerror();
    img.classList.add('ok'); PIC.set(it.id, srcs[k]);
    if (srcs[k].shape === 'wide') disc.classList.add('wide');
    if (S.sel === it || S.center === it) renderPanel();
  };
  img.onerror = () => { img.remove(); loadImg(i, k + 1); };
  img.src = srcs[k].src; disc.innerHTML = ''; disc.appendChild(img);
}

/* ---------------- Zeichnen und Bewegung ---------------- */
let loop = 0, camT = null;
function run() { if (!loop) loop = requestAnimationFrame(tick); }
function syncShown(jump) {
  if (!LAY || !ST) return false; let moving = false; const k = jump ? 1 : 0.25;
  LAY.idx.forEach((i, a) => { const tx = ST.pos[2 * a], ty = ST.pos[2 * a + 1], dx = tx - shown[2 * i], dy = ty - shown[2 * i + 1];
    if (Math.abs(dx) > 0.4 || Math.abs(dy) > 0.4) { moving = true; shown[2 * i] += dx * k; shown[2 * i + 1] += dy * k; } else { shown[2 * i] = tx; shown[2 * i + 1] = ty; } });
  return moving;
}
const floating = () => S.float && !reduceMotion() && document.visibilityState === 'visible';
function tick(now) {
  loop = 0; let busy = floating();
  if (ST && !ST.settled) { KubunWorld.step(ST, reduceMotion() ? 2000 : 3); if (!ST.settled) busy = true; }
  if (syncShown(reduceMotion())) busy = true;
  if (camT) { const t = Math.min(1, (now - camT.t0) / camT.dur), e = 1 - Math.pow(1 - t, 3), a = camT.from, b = camT.to;
    cam.x = a.x + (b.x - a.x) * e; cam.y = a.y + (b.y - a.y) * e; cam.z = a.z + (b.z - a.z) * e; if (t >= 1) camT = null; else busy = true; }
  draw(); if (busy) run();
}
const NODE = 2 * KubunWorld.DEFAULTS.radius;
function toScreen(x, y) { return { x: (x - cam.x) * cam.z + stage.clientWidth / 2, y: (y - cam.y) * cam.z + stage.clientHeight / 2 }; }
function draw() {
  if (!ITEMS.length || !S.center || !LAY) return;
  const W = stage.clientWidth, H = stage.clientHeight, z = cam.z, lbl = z >= ZOOM.lbl, m = 90 * z;
  const ci = idx.get(S.center.id), fl = floating(), tt = performance.now() / 1000;
  // Höfe: Kreis um das Zentrum, der die Gruppe umschließt
  const cS = toScreen(shown[2 * ci], shown[2 * ci + 1]);
  [$('halo0'), $('halo1')].forEach((el, k) => { const g = HALOS[k]; let r = 0;
    for (const i of g) { if (POSIDX[i] < 0) continue; r = Math.max(r, Math.hypot(shown[2 * i] - shown[2 * ci], shown[2 * i + 1] - shown[2 * ci + 1])); }
    r = Math.max(r, k === 1 ? 0 : NODE * 0.5) + NODE * (k === 1 ? 0.62 : 0.72); const R = r * z;
    el.hidden = !g.length; el.style.width = el.style.height = (2 * R).toFixed(0) + 'px'; el.style.transform = `translate(${(cS.x - R).toFixed(1)}px,${(cS.y - R).toFixed(1)}px)`; });
  for (let i = 0; i < ITEMS.length; i++) {
    const el = els[i], it = ITEMS[i];
    if (POSIDX[i] < 0 || it.deleted) { if (!el.hidden) el.hidden = true; continue; }
    let x = (shown[2 * i] - cam.x) * z + W / 2, y = (shown[2 * i + 1] - cam.y) * z + H / 2;
    if (x < -m || x > W + m || y < -m || y > H + m) { if (!el.hidden) el.hidden = true; continue; }
    // Schweben: jeder Knoten wackelt minimal um seinen Ruhepunkt (2 bis 3 px, langsam)
    if (fl && i !== ci) { const ph = i * 2.39996, w1 = 0.9 + 0.35 * Math.sin(i * 1.3), w2 = 0.75 + 0.3 * Math.cos(i * 0.7); x += 2.6 * Math.sin(tt * w1 + ph); y += 2.2 * Math.cos(tt * w2 + ph * 1.7); }
    if (el.hidden) el.hidden = false;
    if (!el._img) loadImg(i);
    el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${z.toFixed(3)})`;
    let cls = 'node';
    if (it.kind) cls += ' ' + it.kind;
    if (i === ci) cls += ' center'; else if (S.sel === it) cls += ' sel'; else if (S.near.has(it.id)) cls += ' near1';
    if (i !== ci && SIGNS.has(it.id)) cls += ' detour';
    if (!lbl && i !== ci && S.sel !== it) cls += ' nolbl';
    if (el._cls !== cls) { el.className = cls; el._cls = cls; }
  }
  drawSigns(W, H);
}
// Wegweiser am Rand: zeigen in Richtung eines Abstechers, solange er nicht im Bild ist; antippen reist hin
function drawSigns(W, H) {
  const box = $('signs'), top = mobile() ? 150 : 120, bot = mobile() ? 90 : 70, L = mobile() ? 8 : 16, R = W - (mobile() ? 8 : 70);
  const keep = new Set(), st = stage.getBoundingClientRect();
  const taken = [...document.querySelectorAll('.pole:not([hidden])')].map(p => { const q = p.getBoundingClientRect(); return { x: q.left - st.left, y: q.top - st.top, w: q.width, h: q.height }; });
  for (const [id, d] of SIGNS) {
    const i = idx.get(id); if (i == null || POSIDX[i] < 0) continue; const s = toScreen(shown[2 * i], shown[2 * i + 1]);
    let el = box.querySelector(`[data-sign="${CSS.escape(id)}"]`);
    if (s.x > L && s.x < R && s.y > top && s.y < H - bot) { if (el) el.remove(); continue; }
    keep.add(id);
    if (!el) { el = document.createElement('button'); el.className = 'sign'; el.dataset.sign = id; el.innerHTML = '<i>→</i><span></span><small></small>';
      el.onclick = e => { e.stopPropagation(); S.sel = ITEMS[i]; flyTo(i); openPanel(); renderPanel(); }; box.appendChild(el); }
    el.querySelector('span').textContent = signLabel(d); el.querySelector('small').textContent = signKind(d); el.title = bridgeText(d) + ' · antippen, um hinzureisen';
    el.setAttribute('aria-label', `Wegweiser: ${signLabel(d)}, weit draußen. Hinreisen`);
    const cx = (L + R) / 2, cy = (top + H - bot) / 2, dx = s.x - cx, dy = s.y - cy, r = el.getBoundingClientRect();
    const hx = (R - L) / 2 - r.width / 2, hy = (H - bot - top) / 2 - r.height / 2, tx = Math.abs(hx / (dx || 1e-9)), ty = Math.abs(hy / (dy || 1e-9)), t = Math.min(tx, ty);
    let x = cx + dx * t - r.width / 2, y = cy + dy * t - r.height / 2; const vert = tx < ty;
    const hit = (ax, ay) => taken.some(q => ax < q.x + q.w + 6 && ax + r.width + 6 > q.x && ay < q.y + q.h + 6 && ay + r.height + 6 > q.y);
    for (let k = 1; k < 11 && hit(x, y); k++) { const stp = (k % 2 ? 1 : -1) * Math.ceil(k / 2) * (vert ? r.height + 8 : r.width * 0.6);
      const nx = vert ? x : Math.min(R - r.width, Math.max(L, x + stp)), ny = vert ? Math.min(H - bot - r.height, Math.max(top, y + stp)) : y;
      if (!hit(nx, ny)) { x = nx; y = ny; break; } }
    taken.push({ x, y, w: r.width, h: r.height });
    el.style.transform = `translate(${x.toFixed(0)}px,${y.toFixed(0)}px)`;
    el.querySelector('i').style.transform = `rotate(${Math.atan2(s.y - (y + r.height / 2), s.x - (x + r.width / 2))}rad)`;
  }
  box.querySelectorAll('[data-sign]').forEach(el => { if (!keep.has(el.dataset.sign)) el.remove(); });
}
function flyTo(i, z) {
  const p = posOf(i), to = { x: p.x, y: p.y, z: z || Math.max(cam.z, mobile() ? 0.55 : 0.7) };
  if (mobile() && !$('panel').classList.contains('min')) to.y += stage.clientHeight * 0.2 / to.z; // Blatt unten verdeckt den unteren Teil
  camT = { from: { ...cam }, to, t0: performance.now(), dur: reduceMotion() ? 1 : 750 }; run();
}
function zoomAt(z, sx, sy) {
  const r = stage.getBoundingClientRect(); z = Math.max(ZOOM.min, Math.min(ZOOM.max, z));
  const ox = sx - r.left - r.width / 2, oy = sy - r.top - r.height / 2;
  const wx = ox / cam.z + cam.x, wy = oy / cam.z + cam.y;
  cam.z = z; cam.x = wx - ox / z; cam.y = wy - oy / z; camT = null; run();
}
function travel(dir) { const v = DIRS[dir]; camT = { from: { ...cam }, to: { x: cam.x + v.x * stage.clientWidth * 0.6 / cam.z, y: cam.y + v.y * stage.clientHeight * 0.6 / cam.z, z: cam.z }, t0: performance.now(), dur: reduceMotion() ? 1 : 650 }; run(); }
addEventListener('resize', run);

/* ---------------- Zeiger: ziehen, zoomen, antippen ---------------- */
const pts = new Map(); let downNode = null, moved = 0, pinch = null;
stage.addEventListener('pointerdown', e => {
  if (e.target.closest('#weights,.zoom,.sign,.pole,#trail')) return;
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 1) { downNode = e.target.closest('.node'); moved = 0; }
  if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: cam.z }; downNode = null; }
  camT = null;
});
addEventListener('pointermove', e => {
  const p = pts.get(e.pointerId); if (!p) return;
  const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
  if (pts.size === 2 && pinch) { const [a, b] = [...pts.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
    zoomAt(pinch.z * d / pinch.d, (a.x + b.x) / 2, (a.y + b.y) / 2); return; }
  moved += Math.abs(dx) + Math.abs(dy);
  if (moved > 6) { stage.classList.add('drag'); cam.x -= dx / cam.z; cam.y -= dy / cam.z; run(); }
});
const up = e => {
  if (!pts.has(e.pointerId)) return;
  pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
  if (!pts.size) { stage.classList.remove('drag'); if (downNode && moved <= 6) onNode(+downNode.dataset.i); downNode = null; }
};
addEventListener('pointerup', up); addEventListener('pointercancel', up);
stage.addEventListener('wheel', e => { e.preventDefault(); zoomAt(cam.z * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY); }, { passive: false });
$('z-in').onclick = () => { const r = stage.getBoundingClientRect(); zoomAt(cam.z * 1.35, r.left + r.width / 2, r.top + r.height / 2); };
$('z-out').onclick = () => { const r = stage.getBoundingClientRect(); zoomAt(cam.z / 1.35, r.left + r.width / 2, r.top + r.height / 2); };
$('z-home').onclick = () => flyTo(idx.get(S.center.id));
addEventListener('keydown', e => {
  if (e.target.closest('input,select,textarea,dialog')) return;
  if (e.key === 'Escape' && (S.sel || S.edit)) { S.sel = null; S.edit = null; renderPanel(); run(); }
  const d = { ArrowUp: 'n', ArrowRight: 'e', ArrowDown: 's', ArrowLeft: 'w' }[e.key]; if (d) { e.preventDefault(); travel(d); }
});

function onNode(i) {
  const it = ITEMS[i]; S.edit = null;
  if (it === S.center) { S.sel = null; }
  else if (S.sel === it) return setCenter(it);   // zweites Antippen: ins Zentrum
  else S.sel = it;
  openPanel(); renderPanel(); run();
}
function setCenter(it) {
  S.center = it; S.sel = null; S.edit = null; store.set('center.' + KEY, it.id);
  if (!it.kind) history.replaceState(null, '', '?' + (DEMO ? 'demo&' : '') + 'center=' + it.id);
  recenter(); renderPanel(); pushTrail();
}

/* ---------------- Gewichte ---------------- */
function condOf(key, value) { return S.conds.find(c => c.key === key && String(c.value) === String(value) && c.op !== '≠'); }
function toggleWeight(key, value) {
  const p = propOf(key), c = condOf(key, value);
  if (!c) S.conds.push({ key, value, op: p.type === 'int' ? '≈' : '=', kind: 'weight', strength: 1 });
  else if (c.strength < 3) c.strength++;
  else S.conds.splice(S.conds.indexOf(c), 1);
  condsChanged();
}
function condsChanged() { reshape('weights', false); renderPanel(); renderWeights(); pushTrail(); }
function renderWeights() {
  $('weights').innerHTML = S.conds.map((c, k) => `<span class="w${c.auto ? ' auto ' + c.auto : ''}">${c.auto ? `<em>${c.auto === 'mutant' ? 'M' : 'G'}</em>` : ''}${esc(condLabel(c))} <button class="st" data-k="${k}" aria-label="Stärke ändern">${'★'.repeat(c.strength)}</button><button class="x" data-k="${k}" aria-label="Gewicht entfernen">×</button></span>`).join('');
  document.body.classList.toggle('hasw', S.conds.length > 0);
  $('weights').querySelectorAll('.x').forEach(b => b.onclick = () => { S.conds.splice(+b.dataset.k, 1); condsChanged(); });
  $('weights').querySelectorAll('.st').forEach(b => b.onclick = () => { const c = S.conds[+b.dataset.k]; c.strength = c.strength % 3 + 1; condsChanged(); });
}

/* ---------------- Himmelsrichtungen ---------------- */
function poleOptions() {
  const out = [];
  for (const p of SCHEMA.properties) {
    if (!(p.type === 'links' || p.type === 'enum') || p.weight === 0) continue;
    const c = new Map(); for (const it of ITEMS) { if (it.kind) continue; const v = it[p.key]; if (v == null) continue; for (const x of (Array.isArray(v) ? v : [v])) c.set(x, (c.get(x) || 0) + 1); }
    const vals = [...c].filter(([, n]) => n >= 4 && n <= N * 0.6).sort((a, b) => b[1] - a[1]).slice(0, 15);
    if (vals.length) out.push({ label: p.label, opts: vals.map(([v, n]) => ({ value: p.key + '=' + v, text: `${v} (${n})` })) });
  }
  return out;
}
function renderPoles() {
  for (const d of ['n', 'e', 's', 'w']) {
    const p = S.poles[d], b = $('pole-' + d); b.hidden = !p; if (!p) continue;
    const a = DIRS[d].arrow; b.innerHTML = d === 'e' ? `<b>${esc(poleLabel(p))}</b> ${a}` : `${a} <b>${esc(poleLabel(p))}</b>`;
    b.title = `Nach ${DIRS[d].name} reisen: mehr ${poleLabel(p)}`; b.setAttribute('aria-label', b.title);
  }
}
['n', 'e', 's', 'w'].forEach(d => $('pole-' + d).onclick = () => travel(d));
$('btn-compass').onclick = () => {
  const groups = poleOptions();
  const sel = d => `<label>${DIRS[d].name}<select id="cp-${d}"><option value="">frei</option>${groups.map(g => `<optgroup label="${esc(g.label)}">${g.opts.map(o => `<option value="${esc(o.value)}"${S.poles[d] === o.value ? ' selected' : ''}>${esc(o.text)}</option>`).join('')}</optgroup>`).join('')}</select></label>`;
  $('rose').innerHTML = `<span></span>${sel('n')}<span></span>${sel('w')}<span class="mid">◎</span>${sel('e')}<span></span>${sel('s')}<span></span>`;
  $('dlg-poles').showModal();
};
$('cp-none').onclick = () => { for (const d of ['n', 'e', 's', 'w']) $('cp-' + d).value = ''; };
$('cp-go').onclick = () => {
  for (const d of ['n', 'e', 's', 'w']) S.poles[d] = $('cp-' + d).value || null;
  store.set('poles.' + KEY, S.poles); renderPoles(); reshape('poles', false); pushTrail();
};

/* ---------------- Detailfeld ---------------- */
function picHtml(it, cls) {
  const s = PIC.get(it.id) || (it.kind === 'mutant' && it.base ? PIC.get(it.base) : null);
  if (s) return `<div class="${cls}${s.shape === 'wide' ? ' wide' : ''}${it.kind ? ' ' + it.kind : ''}"><img src="${esc(s.src)}" alt="" referrerpolicy="no-referrer"></div>`;
  return `<div class="${cls}${it.kind ? ' ' + it.kind : ''}" style="${it.kind ? '' : `background:hsl(${hue(it.title)} 45% 32%)`}">${it.kind === 'ghost' ? '<span>G</span>' : ''}</div>`;
}
function creditHtml(it) {
  if (it.kind) return '';
  const s = PIC.get(it.id); if (!s) return PIC.has(it.id) ? '<p class="credit">Kein freies oder offizielles Bild gefunden.</p>' : '';
  if (s.kind === 'steam') return `<p class="credit">Bild: Steam-Shopbild der Rechteinhaber, eingebunden · <a href="${esc(s.page)}" target="_blank" rel="noopener">Steam-Seite</a></p>`;
  return `<p class="credit">Bild: ${esc(s.credit)}, Lizenz und Urheber auf der <a href="${esc(s.page)}" target="_blank" rel="noopener">Dateiseite</a></p>`;
}
function valuesOf(it, p) { const v = it[p.key]; if (v == null || v === '' || (Array.isArray(v) && !v.length)) return []; return Array.isArray(v) ? v : [v]; }
const miniHtml = id => { const s = PIC.get(id); return `<span class="mini">${s ? `<img src="${esc(s.src)}" alt="" referrerpolicy="no-referrer">` : ''}</span>`; };
function renderPanel() {
  if (!S.center || !kb) return;
  if (S.edit) return renderEditor();
  const it = S.sel || S.center, isC = it === S.center, base = it.base ? byId.get(it.base) : null;
  const dev = valuesOf(it, propOf('developers')).slice(0, 2).join(', ');
  const kindLine = it.kind === 'mutant' ? `Mutant${base ? ' von ' + esc(base.title) : ''}` : it.kind === 'ghost' ? 'Ghost: ein Spiel, das es (noch) nicht gibt' : '';
  let h = `<div class="hero">${picHtml(it, 'pic')}<div><h2>${esc(it.title)}</h2><div class="meta">${[it.year, dev].filter(Boolean).map(esc).join(' · ')}</div>${kindLine ? `<div class="meta kind ${it.kind}">${kindLine}</div>` : ''}${isC ? '<div class="meta">Zentrum der Welt</div>' : ''}</div></div>`;
  h += creditHtml(it);
  if (!isC) {
    const x = kb.explain(S.center, it), sim = 1 - kb.distanceSym(S.center, it).d, sg = SIGNS.get(it.id);
    h += `<div class="why">Ähnlichkeit zu <b>${esc(S.center.title)}</b>: ${pct(sim)}${x.top.length ? '<br>vor allem ' + x.top.map(t => `${esc(t.label)} ${pct(t.share)}`).join(' · ') : ''}${x.sparse ? '<br><i>Wenige gemeinsame Angaben, die Nähe ist unsicher.</i>' : ''}${sg ? '<br><span class="det">' + esc(bridgeText(sg)) + '</span>' : ''}</div>`;
  }
  const links = [];
  if (!isC) links.push(`<button class="primary" id="act-center">Ins Zentrum</button>`);
  if (it.kind) links.push(`<button id="act-edit">Bearbeiten</button>`);
  else {
    links.push(`<button id="act-mutant" title="Dieses Spiel, aber anders: Merkmale wegnehmen oder hinzufügen">Mutant bauen</button>`);
    links.push(`<a href="https://www.wikidata.org/wiki/${esc(it.id)}" target="_blank" rel="noopener">Wikidata</a>`);
    if (it.wp_de || it.wp_en) links.push(`<a href="${esc(it.wp_de || it.wp_en)}" target="_blank" rel="noopener">Wikipedia</a>`);
    if (it.steam && it.steam[0]) links.push(`<a href="https://store.steampowered.com/app/${esc(it.steam[0])}/" target="_blank" rel="noopener">Steam</a>`);
  }
  h += `<div class="acts">${links.join('')}</div>`;
  h += '<p class="hint">Tippe ein Merkmal an, um es zu gewichten (bis drei Sterne). Die Welt formt sich danach um.</p>';
  for (const sec of SCHEMA.sections) {
    const rows = sec.keys.map(propOf).filter(p => p && valuesOf(it, p).length);
    if (!rows.length) continue;
    h += `<div class="sec"><h3>${esc(sec.label)}</h3>`;
    for (const p of rows) {
      const cv = new Set(valuesOf(S.center, p).map(String));
      h += `<div class="facet"><span class="k">${esc(p.label)}</span><span class="chips">` + valuesOf(it, p).map(v => {
        const c = condOf(p.key, v), shared = !isC && cv.has(String(v));
        return `<button class="chip${c ? ' on' : ''}${shared ? ' shared' : ''}" data-k="${esc(p.key)}" data-v="${esc(v)}">${esc(v)}${c ? `<span class="st">${'★'.repeat(c.strength)}</span>` : ''}</button>`;
      }).join('') + '</span></div>';
    }
    h += '</div>';
  }
  if (!it.kind) {
    const g = KubunWikidata.gaps(it, SCHEMA);
    if (g.length) h += `<div class="gaps">In Wikidata fehlt noch: <b>${g.map(x => esc(x.label)).join(', ')}</b>. Wer das ergänzt, hilft Kubun, Wikipedia und allen, die Wikidata nutzen. <a href="https://www.wikidata.org/wiki/${esc(it.id)}" target="_blank" rel="noopener">Auf Wikidata ergänzen</a></div>`;
  }
  if (isC) {
    const near = kb.neighbours(S.center, S.conds, { k: 10 });
    h += `<div class="sec"><h3>Am ähnlichsten${S.conds.length ? ' (mit deinen Gewichten)' : ''}</h3><ul class="near">` + near.map(r =>
      `<li data-id="${esc(r.item.id)}">${miniHtml(r.item.id)}${esc(r.item.title)}<span class="pc">${pct(1 - r.dist.d)}</span></li>`).join('') + '</ul></div>';
    if (SIGNS.size) h += `<div class="sec"><h3>Wegweiser zu Abstechern</h3><ul class="near">` + [...SIGNS.values()].map(d =>
      `<li data-id="${esc(d.item.id)}">${miniHtml(d.item.id)}<span>${esc(d.item.title)}<br><small>${esc(bridgeText(d))}</small></span></li>`).join('') + '</ul></div>';
  }
  $('panel-body').innerHTML = h;
  if (renderPanel.last !== it.id) { $('panel').scrollTop = 0; renderPanel.last = it.id; }   // neuer Eintrag: oben anfangen
  const ac = $('act-center'); if (ac) ac.onclick = () => setCenter(it);
  const am = $('act-mutant'); if (am) am.onclick = () => startEdit('mutant', it);
  const ae = $('act-edit'); if (ae) ae.onclick = () => startEdit(it.kind, null, it);
  $('panel-body').querySelectorAll('.chip').forEach(b => b.onclick = () => toggleWeight(b.dataset.k, propOf(b.dataset.k).type === 'int' ? +b.dataset.v : b.dataset.v));
  $('panel-body').querySelectorAll('.near li').forEach(li => li.onclick = () => { const i = idx.get(li.dataset.id); S.sel = ITEMS[i]; flyTo(i); renderPanel(); run(); });
}
function openPanel() { $('panel').classList.remove('min'); document.body.classList.remove('pmin'); }
$('panel-grip').onclick = () => { const p = $('panel'); p.classList.toggle('min'); document.body.classList.toggle('pmin', p.classList.contains('min')); };

/* ---------------- Mutant und Ghost: eigene Einträge mit derselben Struktur ---------------- */
// Mutant: ein vorhandenes Spiel, aber anders. Ghost: ein Spiel, das es nicht gibt. Geänderte Ausprägungen wirken als
// sichtbares Gewicht mit einem Stern, weil die Änderung eine Aussage darüber ist, was zählt (Konzept 14.2).
const VOCAB = {};
function buildVocab() {
  let h = '';
  for (const k of EDIT) { const p = propOf(k); if (p.type === 'int') continue; const c = new Map();
    for (const it of ITEMS) { const v = it[k]; if (v == null) continue; for (const x of (Array.isArray(v) ? v : [v])) c.set(x, (c.get(x) || 0) + 1); }
    VOCAB[k] = [...c].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'de')).map(([v]) => v);
    if (p.type === 'links') h += `<datalist id="dl-${k}">${VOCAB[k].slice(0, 400).map(v => `<option value="${esc(v)}">`).join('')}</datalist>`; }
  $('vocab').innerHTML = h;
}
const filled = d => EDIT.filter(k => { const v = d[k]; return Array.isArray(v) ? v.length : (v !== null && v !== '' && v !== undefined); });
function diffOf(base, d) {
  const out = { added: [], removed: [], changed: [] };
  for (const k of EDIT) { const p = propOf(k);
    if (p.type === 'links') { const a = new Set(base[k] || []), b = new Set(d[k] || []);
      b.forEach(v => { if (!a.has(v)) out.added.push([k, v]); }); a.forEach(v => { if (!b.has(v)) out.removed.push([k, v]); }); }
    else if (String(base[k] ?? '') !== String(d[k] ?? '')) out.changed.push([k, base[k] ?? null, d[k] ?? null]); }
  return out;
}
function autoConds(d, base) {
  const out = [], add = (key, op, value) => out.push({ key, op, value, kind: 'weight', strength: 1, auto: d.kind });
  if (d.kind === 'mutant' && base) { const df = diffOf(base, d);
    df.added.forEach(([k, v]) => add(k, '≈', v)); df.removed.forEach(([k, v]) => add(k, '≠', v));
    df.changed.forEach(([k, , v]) => { if (v == null || v === '') return; add(k, propOf(k).type === 'int' ? '≈' : '=', v); }); }
  else if (d.kind === 'ghost') for (const k of filled(d)) { const v = d[k]; if (Array.isArray(v)) v.forEach(x => add(k, '≈', x)); else add(k, propOf(k).type === 'int' ? '≈' : '=', v); }
  return out;
}
function saveCustoms() { store.set('customs.' + KEY, ITEMS.slice(N).filter(it => !it.deleted)); }
function startEdit(kind, from, existing) {
  let draft;
  if (existing) draft = JSON.parse(JSON.stringify(existing));
  else if (kind === 'mutant') { const b = from.kind === 'mutant' && from.base ? byId.get(from.base) || from : from;
    draft = {}; for (const k of EDIT) draft[k] = JSON.parse(JSON.stringify(from[k] ?? (propOf(k).type === 'links' ? [] : null)));
    Object.assign(draft, { kind: 'mutant', base: b.id, title: b.title + ', aber anders' }); }
  else { draft = { kind: 'ghost', title: '' }; for (const k of EDIT) draft[k] = propOf(k).type === 'links' ? [] : null; }
  S.edit = { kind, draft, id: existing ? existing.id : null };
  openPanel(); renderPanel();
}
function renderEditor() {
  const e = S.edit, d = e.draft, base = d.base ? byId.get(d.base) : null, isM = d.kind === 'mutant';
  const df = isM && base ? diffOf(base, d) : null;
  const added = new Set(df ? df.added.map(([k, v]) => k + '::' + v) : []), changed = new Set(df ? df.changed.map(([k]) => k) : []);
  let h = `<div class="editor"><label class="ed-title"><span class="kind ${d.kind}">${isM ? 'Mutant' : 'Ghost'}</span><input id="ed-title" value="${esc(d.title || '')}" placeholder="${isM ? 'Name für deinen Mutanten' : 'Wie heißt dein Traumspiel?'}" maxlength="80"></label>`;
  h += `<p class="hint">${isM && base ? `<b>${esc(base.title)}</b>, aber anders. Nimm weg, was dich stört, und füge hinzu, was dir fehlt. Kubun holt dir dann das Ähnlichste heran.` : 'Ein Spiel, das es (noch) nicht gibt. Wähle nur aus, was dir wichtig ist; leere Felder zählen nicht.'}</p>`;
  for (const sec of SCHEMA.sections) {
    const keys = sec.keys.filter(k => EDIT.includes(k)); if (!keys.length) continue;
    h += `<div class="sec"><h3>${esc(sec.label)}</h3>`;
    for (const k of keys) { const p = propOf(k); h += `<div class="facet"><span class="k">${esc(p.label)}</span><span class="chips">`;
      if (p.type === 'int') h += `<input class="ed-in${changed.has(k) ? ' chg' : ''}" type="number" inputmode="numeric" data-num="${k}" value="${d[k] ?? ''}" placeholder="egal">`;
      else if (p.type === 'enum') h += `<select class="ed-in${changed.has(k) ? ' chg' : ''}" data-enum="${k}"><option value="">egal</option>${(VOCAB[k] || []).map(v => `<option${d[k] === v ? ' selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
      else { h += (d[k] || []).map(v => `<span class="chip on ed${added.has(k + '::' + v) ? ' added' : ''}">${esc(v)}<button data-rmv="${k}" data-v="${esc(v)}" aria-label="${esc(v)} entfernen">×</button></span>`).join('');
        if (df) h += df.removed.filter(([kk]) => kk === k).map(([, v]) => `<button class="chip removed" data-restore="${k}" data-v="${esc(v)}" title="Wieder hinzufügen">${esc(v)}</button>`).join('');
        h += `<input class="ed-add" list="dl-${k}" data-add="${k}" placeholder="+ hinzufügen" aria-label="${esc(p.label)} hinzufügen">`; }
      h += '</span></div>'; }
    h += '</div>';
  }
  const ok = filled(d).length > 0;
  if (df) h += `<p class="hint">${df.added.length} hinzugefügt · ${df.removed.length} entfernt · ${df.changed.length} geändert</p>`;
  h += `<div class="acts">${e.id ? '<button id="ed-del">Löschen</button>' : ''}<button id="ed-cancel">Abbrechen</button><button class="primary" id="ed-go" ${ok ? '' : 'disabled title="Wähle mindestens ein Merkmal"'}>Ins Zentrum setzen</button></div></div>`;
  const pb = $('panel-body'), top = $('panel').scrollTop; pb.innerHTML = h; $('panel').scrollTop = top;
  $('ed-title').oninput = ev => { d.title = ev.target.value; };
  pb.querySelectorAll('[data-num]').forEach(i => i.onchange = () => { const v = parseInt(i.value, 10); d[i.dataset.num] = isFinite(v) ? v : null; renderEditor(); });
  pb.querySelectorAll('[data-enum]').forEach(i => i.onchange = () => { d[i.dataset.enum] = i.value || null; renderEditor(); });
  pb.querySelectorAll('[data-rmv]').forEach(b => b.onclick = () => { const k = b.dataset.rmv; d[k] = d[k].filter(x => x !== b.dataset.v); renderEditor(); });
  pb.querySelectorAll('[data-restore]').forEach(b => b.onclick = () => { const k = b.dataset.restore; d[k] = [...(d[k] || []), b.dataset.v]; renderEditor(); });
  // Hinzufügen per Enter oder Auswahl aus der Liste; neu zeichnen erst nach dem Ereignis (sonst stößt es sich mit blur)
  pb.querySelectorAll('[data-add]').forEach(i => { const add = () => { const v = i.value.trim(), k = i.dataset.add; if (!v || !i.isConnected) return; i.value = '';
      if (!(d[k] || []).includes(v)) d[k] = [...(d[k] || []), v];
      setTimeout(() => { renderEditor(); const n = $('panel-body').querySelector(`[data-add="${k}"]`); if (n) n.focus(); }, 0); };
    i.onchange = add; i.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); add(); } }; });
  $('ed-cancel').onclick = () => { S.edit = null; renderPanel(); };
  if ($('ed-del')) $('ed-del').onclick = () => {
    const it = byId.get(e.id); it.deleted = true; saveCustoms(); S.edit = null; S.conds = S.conds.filter(c => !c.auto);
    if (S.center === it) S.center = (it.base && byId.get(it.base)) || ITEMS[0];
    S.sel = null; renderWeights(); setCenter(S.center); };
  $('ed-go').onclick = () => {
    if (!filled(d).length) return;
    if (!d.title) d.title = d.kind === 'ghost' ? 'Mein Ghost' : 'Mutant';
    let it;
    if (e.id) { it = byId.get(e.id); Object.assign(it, d); it.rev = (it.rev || 0) + 1; const i = idx.get(it.id); WORLD.update(i); nodeLabel(i); }
    else {
      if (ITEMS.length >= CAP) { alert('Der Platz für eigene Einträge ist voll. Lösche einen Ghost oder Mutanten.'); return; }
      it = { ...d, id: 'custom-' + Date.now().toString(36) };
      ITEMS.push(it); const i = ITEMS.length - 1; byId.set(it.id, it); idx.set(it.id, i); SRC.set(it.id, []);
      WORLD.add(it); makeNode(i);
    }
    saveCustoms(); S.edit = null;
    S.conds = [...S.conds.filter(c => !c.auto), ...autoConds(it, it.base ? byId.get(it.base) : null)];
    renderWeights(); setCenter(it);
  };
}
$('btn-ghost').onclick = () => startEdit('ghost');

/* ---------------- Suche ---------------- */
const q = $('q'), hits = $('hits'); let hitList = [], hitOn = -1;
const norm = s => String(s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
q.addEventListener('input', () => {
  const s = norm(q.value.trim()); hitOn = -1;
  if (!s) { hits.hidden = true; return; }
  hitList = ITEMS.filter(it => !it.deleted).map(it => ({ it, t: norm(it.title) })).filter(x => x.t.includes(s))
    .sort((a, b) => (a.t.startsWith(s) ? 0 : 1) - (b.t.startsWith(s) ? 0 : 1) || a.t.length - b.t.length).slice(0, 12).map(x => x.it);
  hits.innerHTML = hitList.length ? hitList.map((it, k) => `<li data-k="${k}">${esc(it.title)}<small>${it.kind ? (it.kind === 'mutant' ? 'Mutant' : 'Ghost') : it.year || ''}</small></li>`).join('') : '<li>Nicht unter den geladenen Spielen</li>';
  hits.hidden = false;
  hits.querySelectorAll('li[data-k]').forEach(li => li.onclick = () => pick(+li.dataset.k));
});
q.addEventListener('keydown', e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); hitOn = Math.max(0, Math.min(hitList.length - 1, hitOn + (e.key === 'ArrowDown' ? 1 : -1)));
    hits.querySelectorAll('li').forEach((li, k) => li.classList.toggle('on', k === hitOn)); }
  if (e.key === 'Enter' && hitList.length) pick(Math.max(0, hitOn));
  if (e.key === 'Escape') { hits.hidden = true; q.blur(); }
});
function pick(k) { const it = hitList[k]; if (!it) return; hits.hidden = true; q.value = ''; q.blur(); setCenter(it); openPanel(); }
addEventListener('click', e => { if (!e.target.closest('.search')) hits.hidden = true; });

/* ---------------- Einstellungen und Daten ---------------- */
$('btn-info').onclick = () => $('dlg-info').showModal();
$('btn-data').onclick = () => { fillData(); $('dlg-data').showModal(); };
const advText = () => { const n = signCount(); return n ? `${n} Wegweiser zu Abstechern` : 'keine Wegweiser'; };
function fillData() {
  if (!SCHEMA || !DATA || !kb) return;
  $('opt-size').innerHTML = SCHEMA.wikidata.sizes.map(s => `<option value="${s}"${s === S.size ? ' selected' : ''}>${s}</option>`).join('');
  $('opt-rarity').checked = !!S.rarity;
  $('opt-float').checked = !!S.float;
  $('opt-adv').value = Math.round(kb.adventure(S.adventure).t * 100); $('adv-out').textContent = advText();
  const when = new Date(DATA.loadedAt);
  $('data-stand').textContent = DATA.demo ? `${N} Beispielspiele (Testdaten, nicht aus Wikidata).` :
    `${N} Spiele aus Wikidata, geladen am ${when.toLocaleDateString('de-DE')} um ${when.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}. Auswahl: Videospiele mit Steam-ID, sortiert nach Zahl der Wikipedia-Sprachversionen.`;
  $('cov').innerHTML = KubunWikidata.coverage(ITEMS.slice(0, N), SCHEMA).sort((a, b) => b.share - a.share).map(c =>
    `<div class="cov"><a href="https://www.wikidata.org/wiki/Property:${c.pid}" target="_blank" rel="noopener">${esc(c.label)}</a><span class="b"><i style="width:${pct(c.share)}"></i></span><span class="p">${pct(c.share)}</span></div>`).join('');
}
$('opt-size').onchange = e => { store.set('size', +e.target.value); location.reload(); };
$('opt-rarity').onchange = e => { store.set('rarity', e.target.checked); location.reload(); };
$('opt-float').onchange = e => { S.float = e.target.checked; store.set('float', S.float); run(); };
let advT = 0;
$('opt-adv').oninput = e => { S.adventure = +e.target.value / 100; store.set('adventure', S.adventure); $('adv-out').textContent = advText();
  clearTimeout(advT); advT = setTimeout(() => { computeSigns(); renderPanel(); run(); }, 120); };
$('btn-reload').onclick = () => { store.del('data.' + KEY + '.' + S.size); location.reload(); };
$('btn-measure').onclick = () => {
  if (!LAY || !ST) return;
  const t0 = performance.now(), o = KubunWorld.orderStats(LAY.D, LAY.m, ST.pos), ov = KubunWorld.countOverlaps(ST.pos, LAY.m, WORLD.params);
  $('measure').textContent = `Einträge ${o.n}${ST.settled ? '' : ' (Welt noch in Bewegung)'}\nTrefferquote 4 nächste: ${pct(o.recall4)}\nTrefferquote 8 nächste: ${pct(o.recall8)}\nSpearman (20 ähnlichste): ${o.rho.toFixed(2)}\nÜberlappungen: ${ov}\nGewichte: ${S.conds.length ? S.conds.map(c => condLabel(c) + ' ' + '★'.repeat(c.strength)).join(', ') : 'keine'}\nHimmelsrichtungen: ${polesActive() ? ['n', 'e', 's', 'w'].filter(d => S.poles[d]).map(d => DIRS[d].name + ' ' + poleLabel(S.poles[d])).join(', ') : 'keine'}\nLage berechnet in ${ST.ms ?? '?'} ms, Messung ${Math.round(performance.now() - t0)} ms`;
};

window.KUBUN_DEBUG = () => ({ S, ITEMS, kb, WORLD, LAY, ST, cam, SIGNS, HALOS, posOf, setCenter, toggleWeight, startEdit, byTitle: t => ITEMS.find(it => it.title === t) });
})();
