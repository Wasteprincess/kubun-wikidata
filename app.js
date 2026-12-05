/* SPDX-License-Identifier: MPL-2.0
 * Kubun · Spiele aus Wikidata: Oberfläche.
 * Kern (core/kubun-core.js) und Welt (core/kubun-world.js) stammen unverändert aus dem Repo kubun-demonstrator.
 * Die Oberfläche richtet sich nach dem Schema (schemas/spiele.yaml), nicht nach einer festen Domäne.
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
const pct = x => Math.round(x * 100) + ' %';
const mobile = () => matchMedia('(max-width:760px)').matches;
const reduceMotion = () => matchMedia('(prefers-reduced-motion:reduce)').matches;

let SCHEMA, ITEMS = [], N = 0, byId, idx, kb, WORLD, LAY = null, ST = null, POSIDX, shown, DATA;
const els = [], SRC = new Map(), PIC = new Map();   // Bildquellen je Eintrag, erste Quelle, die geladen hat
const S = { center: null, sel: null, conds: [], size: store.get('size', null), rarity: store.get('rarity', false), near: new Set() };
const cam = { x: 0, y: 0, z: 0.8 };
const ZOOM = { min: 0.15, max: 2.2, lbl: 0.5 };
const stage = $('stage');
const propOf = k => SCHEMA.properties.find(p => p.key === k);

/* ---------------- Start ---------------- */
boot();
async function boot() {
  try {
    SCHEMA = await (await fetch('schemas/spiele.json?v=3')).json();
    S.size = S.size || SCHEMA.wikidata.default_size;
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
  const key = 'data.' + SCHEMA.id + '.' + S.size;
  if (!force) { const c = store.get(key, null); if (c && c.v === DATA_V && Date.now() - Date.parse(c.loadedAt) < TTL) return c; }
  const res = await KubunWikidata.load(SCHEMA, { size: S.size, progress: (m, d, t) => msg('Lade ' + m + ' …', d / t) });
  res.v = DATA_V;
  if (!store.set(key, res)) { /* Speicher voll: alte Stände anderer Größen entfernen und noch einmal */
    for (const s of SCHEMA.wikidata.sizes) if (s !== S.size) store.del('data.' + SCHEMA.id + '.' + s);
    store.set(key, res);
  }
  return res;
}

function start(data) {
  ITEMS = data.items.filter(it => it.title && !/^Q\d+$/.test(it.title));
  N = ITEMS.length;
  // Remakes und Neuauflagen mit gleichem Titel: Jahr anhängen (Doom 1993 und Doom 2016)
  const same = new Map(); for (const it of ITEMS) same.set(it.title, (same.get(it.title) || 0) + 1);
  for (const it of ITEMS) if (same.get(it.title) > 1 && it.year && !it.title.endsWith(')')) it.title += ' (' + it.year + ')';
  byId = new Map(ITEMS.map(it => [it.id, it]));
  idx = new Map(ITEMS.map((it, i) => [it.id, i]));
  for (const it of ITEMS) SRC.set(it.id, KubunWikidata.imageSources(it));
  kb = KubunCore.createKubun(ITEMS, SCHEMA, { rarity: S.rarity });
  WORLD = KubunWorld.createWorld(kb, ITEMS);
  POSIDX = new Int32Array(N).fill(-1);
  shown = new Float32Array(2 * N);
  buildNodes();
  const want = params.get('center') || store.get('center', null);
  S.center = byId.get(want) || ITEMS.find(it => it.title === 'Portal 2') || ITEMS[0];
  $('loader').classList.add('gone');
  reshape(true);
  renderPanel(); renderWeights(); fillData();
}

/* ---------------- Welt ---------------- */
function prevMap() { const m = new Map(); if (!LAY || !ST) return m; LAY.idx.forEach((i, a) => m.set(ITEMS[i].id, [ST.pos[2 * a], ST.pos[2 * a + 1]])); return m; }
function posOf(i) { const a = POSIDX[i]; return a >= 0 && ST ? { x: ST.pos[2 * a], y: ST.pos[2 * a + 1] } : { x: shown[2 * i], y: shown[2 * i + 1] }; }

// Lage neu (Gewichte oder Zentrum mit Gewichten haben sich geändert); die Welt gleitet hinüber
function reshape(first) {
  $('busy').hidden = false;
  setTimeout(() => {
    const ci = idx.get(S.center.id), prev = prevMap(), ids = Array.from({ length: N }, (_, i) => i);
    const t0 = performance.now();
    LAY = KubunWorld.layout(WORLD, { idx: ids, conds: S.conds, center: ci, prev });
    POSIDX.fill(-1); LAY.idx.forEach((i, a) => POSIDX[i] = a);
    if (first || !prev.size) LAY.idx.forEach((i, a) => { shown[2 * i] = LAY.anchor[2 * a]; shown[2 * i + 1] = LAY.anchor[2 * a + 1]; });
    ST = KubunWorld.physics(WORLD, LAY, ci, null, true);
    ST.ms = Math.round(performance.now() - t0);
    $('busy').hidden = true;
    markNear();
    if (first) { const p = posOf(ci); cam.x = p.x; cam.y = p.y; cam.z = mobile() ? 0.55 : 0.75; }
    else flyTo(ci);
    run();
  }, 30);
}
// Neues Zentrum ohne Gewichte: nur die Physik, die Welt ordnet sich um das Zentrum, der Rest bleibt
function recenter() {
  if (S.conds.length) return reshape(false);
  const ci = idx.get(S.center.id);
  ST = KubunWorld.physics(WORLD, LAY, ci, ST.pos, true);
  markNear(); flyTo(ci); run();
}
function markNear() {
  S.near = new Set(kb.neighbours(S.center, S.conds, { k: 8 }).map(r => r.item.id));
}

/* ---------------- Knoten ---------------- */
function hue(s) { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
function initials(t) { return t.replace(/[^\p{L}\p{N} ]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?'; }
function buildNodes() {
  const layer = $('layer'); layer.innerHTML = '';
  for (let i = 0; i < N; i++) {
    const it = ITEMS[i], el = document.createElement('button');
    el.className = 'node'; el.dataset.i = i; el.hidden = true;
    el.setAttribute('aria-label', it.title);
    el.innerHTML = '<span class="disc"></span><span class="lbl"></span>';
    el.querySelector('.lbl').textContent = it.title;
    layer.appendChild(el); els[i] = el;
  }
}
// Bild laden, bei Fehler die nächste Quelle; ohne Bild eine Kachel mit Anfangsbuchstaben
function loadImg(i, k) {
  const it = ITEMS[i], el = els[i], disc = el.querySelector('.disc'), srcs = SRC.get(it.id) || [];
  el._img = true; k = k || 0;
  if (k >= srcs.length) {
    disc.innerHTML = `<span class="tile">${esc(initials(it.title))}</span>`;
    disc.style.background = `hsl(${hue(it.title)} 45% 32%)`; PIC.set(it.id, null);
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
function tick(now) {
  loop = 0; let busy = false;
  if (ST && !ST.settled) { KubunWorld.step(ST, reduceMotion() ? 2000 : 3); busy = !ST.settled; }
  if (syncShown(reduceMotion())) busy = true;
  if (camT) { const t = Math.min(1, (now - camT.t0) / camT.dur), e = 1 - Math.pow(1 - t, 3), a = camT.from, b = camT.to;
    cam.x = a.x + (b.x - a.x) * e; cam.y = a.y + (b.y - a.y) * e; cam.z = a.z + (b.z - a.z) * e; if (t >= 1) camT = null; else busy = true; }
  draw(); if (busy) run();
}
function draw() {
  if (!N) return;
  const W = stage.clientWidth, H = stage.clientHeight, z = cam.z, lbl = z >= ZOOM.lbl, m = 90 * z;
  const ci = S.center ? idx.get(S.center.id) : -1;
  for (let i = 0; i < N; i++) {
    const el = els[i], x = (shown[2 * i] - cam.x) * z + W / 2, y = (shown[2 * i + 1] - cam.y) * z + H / 2;
    if (x < -m || x > W + m || y < -m || y > H + m) { if (!el.hidden) el.hidden = true; continue; }
    if (el.hidden) el.hidden = false;
    if (!el._img) loadImg(i);
    el.style.transform = `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) scale(${z.toFixed(3)})`;
    const it = ITEMS[i];
    let cls = 'node';
    if (i === ci) cls += ' center'; else if (S.sel === it) cls += ' sel'; else if (S.near.has(it.id)) cls += ' near1';
    if (!lbl && i !== ci && S.sel !== it) cls += ' nolbl';
    if (el._cls !== cls) { el.className = cls; el._cls = cls; }
  }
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
addEventListener('resize', run);

/* ---------------- Zeiger: ziehen, zoomen, antippen ---------------- */
const pts = new Map(); let downNode = null, moved = 0, pinch = null;
stage.addEventListener('pointerdown', e => {
  if (e.target.closest('#weights,.zoom')) return;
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
addEventListener('keydown', e => { if (e.key === 'Escape' && S.sel) { S.sel = null; renderPanel(); run(); } });

function onNode(i) {
  const it = ITEMS[i];
  if (it === S.center) { S.sel = null; }
  else if (S.sel === it) return setCenter(it);   // zweites Antippen: ins Zentrum
  else S.sel = it;
  openPanel(); renderPanel(); run();
}
function setCenter(it) {
  S.center = it; S.sel = null; store.set('center', it.id);
  history.replaceState(null, '', '?' + (DEMO ? 'demo&' : '') + 'center=' + it.id);
  recenter(); renderPanel();
}

/* ---------------- Gewichte ---------------- */
function condOf(key, value) { return S.conds.find(c => c.key === key && String(c.value) === String(value)); }
function toggleWeight(key, value) {
  const p = propOf(key), c = condOf(key, value);
  if (!c) S.conds.push({ key, value, op: p.type === 'int' ? '≈' : '=', kind: 'weight', strength: 1 });
  else if (c.strength < 3) c.strength++;
  else S.conds.splice(S.conds.indexOf(c), 1);
  reshape(false); renderPanel(); renderWeights();
}
function renderWeights() {
  $('weights').innerHTML = S.conds.map((c, k) => `<span class="w">${esc(propOf(c.key).label)}: <b>${esc(c.value)}</b> ${'★'.repeat(c.strength)}<button data-k="${k}" aria-label="Gewicht entfernen">×</button></span>`).join('');
  $('weights').querySelectorAll('button').forEach(b => b.onclick = () => { S.conds.splice(+b.dataset.k, 1); reshape(false); renderPanel(); renderWeights(); });
}

/* ---------------- Detailfeld ---------------- */
function picHtml(it, cls) {
  const s = PIC.get(it.id);
  if (s) return `<div class="${cls}${s.shape === 'wide' ? ' wide' : ''}"><img src="${esc(s.src)}" alt="" referrerpolicy="no-referrer"></div>`;
  return `<div class="${cls}" style="background:hsl(${hue(it.title)} 45% 32%)"></div>`;
}
function creditHtml(it) {
  const s = PIC.get(it.id); if (!s) return PIC.has(it.id) ? '<p class="credit">Kein freies oder offizielles Bild gefunden.</p>' : '';
  if (s.kind === 'steam') return `<p class="credit">Bild: Steam-Shopbild der Rechteinhaber, eingebunden · <a href="${esc(s.page)}" target="_blank" rel="noopener">Steam-Seite</a></p>`;
  return `<p class="credit">Bild: ${esc(s.credit)}, Lizenz und Urheber auf der <a href="${esc(s.page)}" target="_blank" rel="noopener">Dateiseite</a></p>`;
}
function valuesOf(it, p) { const v = it[p.key]; if (v == null || (Array.isArray(v) && !v.length)) return []; return Array.isArray(v) ? v : [v]; }
function renderPanel() {
  if (!S.center) return;
  const it = S.sel || S.center, isC = it === S.center;
  const dev = valuesOf(it, propOf('developers')).slice(0, 2).join(', ');
  let h = `<div class="hero">${picHtml(it, 'pic')}<div><h2>${esc(it.title)}</h2><div class="meta">${[it.year, dev].filter(Boolean).map(esc).join(' · ')}</div>${isC ? '<div class="meta">Zentrum der Welt</div>' : ''}</div></div>`;
  h += creditHtml(it);
  if (!isC) {
    const x = kb.explain(S.center, it), sim = 1 - kb.distanceSym(S.center, it).d;
    h += `<div class="why">Ähnlichkeit zu <b>${esc(S.center.title)}</b>: ${pct(sim)}${x.top.length ? '<br>vor allem ' + x.top.map(t => `${esc(t.label)} ${pct(t.share)}`).join(' · ') : ''}${x.sparse ? '<br><i>Wenige gemeinsame Angaben, die Nähe ist unsicher.</i>' : ''}</div>`;
  }
  const links = [];
  if (!isC) links.push(`<button class="primary" id="act-center">Ins Zentrum</button>`);
  links.push(`<a href="https://www.wikidata.org/wiki/${esc(it.id)}" target="_blank" rel="noopener">Wikidata</a>`);
  if (it.wp_de || it.wp_en) links.push(`<a href="${esc(it.wp_de || it.wp_en)}" target="_blank" rel="noopener">Wikipedia</a>`);
  if (it.steam && it.steam[0]) links.push(`<a href="https://store.steampowered.com/app/${esc(it.steam[0])}/" target="_blank" rel="noopener">Steam</a>`);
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
  const g = KubunWikidata.gaps(it, SCHEMA);
  if (g.length) h += `<div class="gaps">In Wikidata fehlt noch: <b>${g.map(x => esc(x.label)).join(', ')}</b>. Wer das ergänzt, hilft Kubun, Wikipedia und allen, die Wikidata nutzen. <a href="https://www.wikidata.org/wiki/${esc(it.id)}" target="_blank" rel="noopener">Auf Wikidata ergänzen</a></div>`;
  if (isC) {
    const near = kb.neighbours(S.center, S.conds, { k: 10 });
    h += `<div class="sec"><h3>Am ähnlichsten${S.conds.length ? ' (mit deinen Gewichten)' : ''}</h3><ul class="near">` + near.map(r => {
      const s = PIC.get(r.item.id);
      return `<li data-id="${esc(r.item.id)}"><span class="mini">${s ? `<img src="${esc(s.src)}" alt="" referrerpolicy="no-referrer">` : ''}</span>${esc(r.item.title)}<span class="pc">${pct(1 - r.dist.d)}</span></li>`;
    }).join('') + '</ul></div>';
  }
  $('panel-body').innerHTML = h;
  const ac = $('act-center'); if (ac) ac.onclick = () => setCenter(it);
  $('panel-body').querySelectorAll('.chip').forEach(b => b.onclick = () => toggleWeight(b.dataset.k, propOf(b.dataset.k).type === 'int' ? +b.dataset.v : b.dataset.v));
  $('panel-body').querySelectorAll('.near li').forEach(li => li.onclick = () => { const i = idx.get(li.dataset.id); S.sel = ITEMS[i]; flyTo(i); renderPanel(); });
}
function openPanel() { $('panel').classList.remove('min'); document.body.classList.remove('pmin'); }
$('panel-grip').onclick = () => { const p = $('panel'); p.classList.toggle('min'); document.body.classList.toggle('pmin', p.classList.contains('min')); };

/* ---------------- Suche ---------------- */
const q = $('q'), hits = $('hits'); let hitList = [], hitOn = -1;
q.addEventListener('input', () => {
  const s = q.value.trim().toLowerCase(); hitOn = -1;
  if (!s) { hits.hidden = true; return; }
  hitList = ITEMS.map(it => ({ it, t: it.title.toLowerCase() })).filter(x => x.t.includes(s))
    .sort((a, b) => (a.t.startsWith(s) ? 0 : 1) - (b.t.startsWith(s) ? 0 : 1) || a.t.length - b.t.length).slice(0, 12).map(x => x.it);
  hits.innerHTML = hitList.length ? hitList.map((it, k) => `<li data-k="${k}">${esc(it.title)}<small>${it.year || ''}</small></li>`).join('') : '<li>Nicht unter den geladenen Spielen</li>';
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

/* ---------------- Daten-Dialog ---------------- */
$('btn-info').onclick = () => $('dlg-info').showModal();
$('btn-data').onclick = () => { fillData(); $('dlg-data').showModal(); };
function fillData() {
  if (!SCHEMA || !DATA) return;
  $('opt-size').innerHTML = SCHEMA.wikidata.sizes.map(s => `<option value="${s}"${s === S.size ? ' selected' : ''}>${s}</option>`).join('');
  $('opt-rarity').checked = !!S.rarity;
  const when = new Date(DATA.loadedAt);
  $('data-stand').textContent = DATA.demo ? `${N} Beispielspiele (Testdaten, nicht aus Wikidata).` :
    `${N} Spiele aus Wikidata, geladen am ${when.toLocaleDateString('de-DE')} um ${when.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })}. Auswahl: Videospiele mit Steam-ID, sortiert nach Zahl der Wikipedia-Sprachversionen.`;
  $('cov').innerHTML = KubunWikidata.coverage(ITEMS, SCHEMA).sort((a, b) => b.share - a.share).map(c =>
    `<div class="cov"><a href="https://www.wikidata.org/wiki/Property:${c.pid}" target="_blank" rel="noopener">${esc(c.label)}</a><span class="b"><i style="width:${pct(c.share)}"></i></span><span class="p">${pct(c.share)}</span></div>`).join('');
}
$('opt-size').onchange = e => { store.set('size', +e.target.value); location.reload(); };
$('opt-rarity').onchange = e => { store.set('rarity', e.target.checked); location.reload(); };
$('btn-reload').onclick = () => { store.del('data.' + SCHEMA.id + '.' + S.size); location.reload(); };
$('btn-measure').onclick = () => {
  if (!LAY || !ST) return;
  const t0 = performance.now(), o = KubunWorld.orderStats(LAY.D, LAY.m, ST.pos), ov = KubunWorld.countOverlaps(ST.pos, LAY.m, WORLD.params);
  $('measure').textContent = `Einträge ${o.n}${ST.settled ? '' : ' (Welt noch in Bewegung)'}\nTrefferquote 4 nächste: ${pct(o.recall4)}\nTrefferquote 8 nächste: ${pct(o.recall8)}\nSpearman (20 ähnlichste): ${o.rho.toFixed(2)}\nÜberlappungen: ${ov}\nGewichte: ${S.conds.length ? S.conds.map(c => propOf(c.key).label + ' ' + c.value + ' ' + '★'.repeat(c.strength)).join(', ') : 'keine'}\nLage berechnet in ${ST.ms || '?'} ms, Messung ${Math.round(performance.now() - t0)} ms`;
};

window.KUBUN_DEBUG = () => ({ S, ITEMS, kb, WORLD, LAY, ST, cam, posOf, setCenter, toggleWeight, byTitle: t => ITEMS.find(it => it.title === t) });
})();
