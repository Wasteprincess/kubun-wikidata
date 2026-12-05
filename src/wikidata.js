/* SPDX-License-Identifier: MPL-2.0
 * kubun-wikidata – lädt einen Kubun live aus Wikidata, im Browser der Person, die ihn benutzt.
 *
 * Grundsatz „nur Interface“: Dieses Repo enthält keine Daten und keine Bilder. Die Abfragen gehen direkt an den
 * Wikidata Query Service (Daten CC0), Bilder werden direkt von ihrer Quelle eingebunden. Ein Zwischenspeicher liegt
 * höchstens im Browser der Person (localStorage), nie auf einem Server von Kubun.
 *
 * Ablauf: 1. Liste der Einträge (Klasse, Pflicht-Eigenschaft, nach Sitelinks), 2. Titel und Artikel,
 * 3. je Facette eine Abfrage mit VALUES (klein, parallel), 4. Bild-Quellen. Reine Funktionen für Abfragen und
 * Auswertung (in Node testbar), dazu load() mit fetch für den Browser.
 */
(function (root) {
  'use strict';

  const ENDPOINT = 'https://query.wikidata.org/sparql';
  const QID = s => String(s).replace(/^.*\/entity\//, '');

  // ---------- Abfragen ----------
  function listQuery(cfg, limit) {
    return `SELECT ?g ?sl ?req WHERE {
  ?g wdt:P31 wd:${cfg.class} ; wdt:${cfg.require} ?req ; wikibase:sitelinks ?sl .
} ORDER BY DESC(?sl) LIMIT ${Math.round(limit)}`;
  }
  const values = qids => 'VALUES ?g { ' + qids.map(q => 'wd:' + q).join(' ') + ' }';

  function titleQuery(qids, lang) {
    return `SELECT ?g ?gLabel ?de ?en WHERE {
  ${values(qids)}
  OPTIONAL { ?de schema:about ?g ; schema:isPartOf <https://de.wikipedia.org/> . }
  OPTIONAL { ?en schema:about ?g ; schema:isPartOf <https://en.wikipedia.org/> . }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${lang}". }
}`;
  }
  function facetQuery(qids, wd, lang) {
    if (wd.kind === 'year') return `SELECT ?g (MIN(YEAR(?d)) AS ?v) WHERE { ${values(qids)} ?g wdt:${wd.pid} ?d . } GROUP BY ?g`;
    return `SELECT ?g ?v ?vLabel WHERE {
  ${values(qids)}
  ?g wdt:${wd.pid} ?v .
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${lang}". }
}`;
  }
  function imageQuery(qids) {
    return `SELECT ?g ?img ?logo WHERE {
  ${values(qids)}
  OPTIONAL { ?g wdt:P18 ?img . }
  OPTIONAL { ?g wdt:P154 ?logo . }
}`;
  }

  // ---------- Auswertung ----------
  const val = (b, k) => (b[k] ? b[k].value : null);

  // Liste: eindeutige QIDs in Reihenfolge, alle Werte der Pflicht-Eigenschaft (z. B. mehrere Steam-IDs)
  function parseList(json, limit) {
    const order = [], req = new Map(), sl = new Map();
    for (const b of json.results.bindings) {
      const q = QID(val(b, 'g'));
      if (!req.has(q)) { order.push(q); req.set(q, []); sl.set(q, +val(b, 'sl') || 0); }
      const r = val(b, 'req'); if (r && !req.get(q).includes(r)) req.get(q).push(r);
    }
    return order.slice(0, limit).map(q => ({ id: q, sitelinks: sl.get(q), steam: req.get(q) }));
  }
  function applyTitles(items, json) {
    const by = new Map(items.map(it => [it.id, it]));
    for (const b of json.results.bindings) {
      const it = by.get(QID(val(b, 'g'))); if (!it) continue;
      it.title = val(b, 'gLabel') || it.id;
      if (val(b, 'de')) it.wp_de = val(b, 'de');
      if (val(b, 'en')) it.wp_en = val(b, 'en');
    }
  }
  // Facette eintragen. Werte als Text (der Kern vergleicht Texte), dazu je Facette die QIDs für Links und Lücken.
  function applyFacet(items, prop, json) {
    const by = new Map(items.map(it => [it.id, it]));
    const wd = prop.wd;
    for (const b of json.results.bindings) {
      const it = by.get(QID(val(b, 'g'))); if (!it) continue;
      if (wd.kind === 'year') { const y = parseInt(val(b, 'v'), 10); if (isFinite(y)) it[prop.key] = y; continue; }
      const vq = QID(val(b, 'v') || ''); const label = val(b, 'vLabel') || vq;
      if (!vq) continue;
      it._q = it._q || {};
      const refs = it._q[prop.key] = it._q[prop.key] || [];
      if (refs.some(r => r.id === vq)) continue;
      refs.push({ id: vq, label });
      if (wd.kind === 'first') { if (it[prop.key] == null) it[prop.key] = label; }
      else (it[prop.key] = it[prop.key] || []).push(label);
    }
    for (const it of items) if (wd.kind === 'items' && it[prop.key]) it[prop.key] = Array.from(new Set(it[prop.key])).sort();
  }
  function applyImages(items, json) {
    const by = new Map(items.map(it => [it.id, it]));
    for (const b of json.results.bindings) {
      const it = by.get(QID(val(b, 'g'))); if (!it) continue;
      if (val(b, 'img') && !it.img) it.img = val(b, 'img');
      if (val(b, 'logo') && !it.logo) it.logo = val(b, 'logo');
    }
  }

  // ---------- Bilder: Quellen in der Reihenfolge, in der die Oberfläche sie versucht ----------
  // Steam: Shopbilder, die die Rechteinhaber selbst veröffentlichen (eingebunden, nicht kopiert).
  // Commons: freie Bilder (P18, P154), Lizenz und Urheber auf der Dateiseite.
  function commonsThumb(url, w) { // Special:FilePath liefert ein Vorschaubild in Breite w
    return url.replace(/^http:/, 'https:') + (url.includes('?') ? '&' : '?') + 'width=' + (w || 330);
  }
  function commonsPage(url) { return 'https://commons.wikimedia.org/wiki/File:' + decodeURIComponent(url.split('/').pop()); }
  function imageSources(it, o) {
    o = o || {}; const out = [];
    for (const s of it.steam || []) {
      if (!/^\d+$/.test(s)) continue;
      out.push({ src: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${s}/library_600x900.jpg`, kind: 'steam', shape: 'portrait', credit: 'Steam-Shopbild', page: `https://store.steampowered.com/app/${s}/` });
      out.push({ src: `https://cdn.akamai.steamstatic.com/steam/apps/${s}/header.jpg`, kind: 'steam', shape: 'wide', credit: 'Steam-Shopbild', page: `https://store.steampowered.com/app/${s}/` });
    }
    if (it.img) out.push({ src: commonsThumb(it.img, o.width), kind: 'commons', credit: 'Wikimedia Commons', page: commonsPage(it.img) });
    if (it.logo) out.push({ src: commonsThumb(it.logo, o.width), kind: 'commons', shape: 'logo', credit: 'Wikimedia Commons (Logo)', page: commonsPage(it.logo) });
    return out;
  }

  // Lücken: welche vergleichbaren Facetten bei diesem Eintrag in Wikidata fehlen (Grundlage für die Anreicherung)
  function gaps(it, schema) {
    return schema.properties.filter(p => p.wd && p.weight !== 0).filter(p => {
      const v = it[p.key]; return v == null || (Array.isArray(v) && !v.length);
    }).map(p => ({ key: p.key, label: p.label, pid: p.wd.pid }));
  }
  // Abdeckung je Facette über alle Einträge
  function coverage(items, schema) {
    return schema.properties.filter(p => p.wd && p.weight !== 0).map(p => {
      const n = items.filter(it => { const v = it[p.key]; return !(v == null || (Array.isArray(v) && !v.length)); }).length;
      return { key: p.key, label: p.label, pid: p.wd.pid, n, share: items.length ? n / items.length : 0 };
    });
  }

  // ---------- Laden im Browser ----------
  // Wikidata begrenzt die Rechenzeit je Nutzer und Minute. Eine abgewiesene Anfrage (429) kommt im Browser oft ohne
  // CORS-Kopf an und erscheint dann nur als Netzfehler („Failed to fetch“). Beides wird mit wachsenden Pausen wiederholt.
  const WAITS = [5000, 15000, 30000, 60000];
  async function sparql(query, fetchImpl, onWait, waits) {
    waits = waits || WAITS;
    const body = 'format=json&query=' + encodeURIComponent(query);
    for (let attempt = 0; ; attempt++) {
      let r = null, err = null;
      try { r = await fetchImpl(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Accept': 'application/sparql-results+json' }, body }); }
      catch (e) { err = e; }
      if (r && r.ok) return r.json();
      if (r && !(r.status === 429 || r.status >= 500)) throw new Error('Wikidata antwortet mit ' + r.status);
      if (attempt >= waits.length) throw new Error('Wikidata ist gerade überlastet, bitte in ein paar Minuten noch einmal versuchen' + (err ? ' (' + err.message + ')' : ''));
      let ms = waits[attempt];
      const ra = r && r.headers && r.headers.get && parseInt(r.headers.get('Retry-After'), 10); if (ra > 0) ms = Math.max(ms, ra * 1000);
      if (onWait) onWait(ms);
      await new Promise(res => setTimeout(res, ms));
    }
  }
  async function pool(tasks, n) {
    const out = new Array(tasks.length); let next = 0;
    async function worker() { while (next < tasks.length) { const i = next++; out[i] = await tasks[i](); } }
    await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, worker));
    return out;
  }

  // load(schema, {size, progress(msg, done, total), fetch}) → {items, loadedAt}
  async function load(schema, o) {
    o = o || {};
    const cfg = schema.wikidata, lang = cfg.languages || 'de,en';
    const size = o.size || cfg.default_size || 400;
    const f = o.fetch || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
    if (!f) throw new Error('kein fetch verfügbar');
    const say = o.progress || (() => {});
    const wait = ms => say('Wikidata bremst gerade, warte ' + Math.round(ms / 1000) + ' Sekunden', done, total);
    const q = query => sparql(query, f, wait, o.waits);
    const props = schema.properties.filter(p => p.wd);
    const total = 3 + props.length; let done = 0;
    say('Liste der Spiele', done, total);
    const items = parseList(await q(listQuery(cfg, size * 1.3)), size); done++;
    const qids = items.map(it => it.id);
    // VALUES-Blöcke in Stücken, damit keine Abfrage zu groß wird
    const chunks = []; for (let i = 0; i < qids.length; i += 200) chunks.push(qids.slice(i, i + 200));
    say('Titel', done, total);
    for (const c of chunks) applyTitles(items, await q(titleQuery(c, lang))); done++;
    say('Bilder', done, total);
    for (const c of chunks) applyImages(items, await q(imageQuery(c))); done++;
    await pool(props.map(p => async () => {
      for (const c of chunks) applyFacet(items, p, await q(facetQuery(c, p.wd, lang)));
      done++; say(p.label, done, total);
    }), 1);   // nacheinander: schont das Zeitbudget bei Wikidata
    return { items, loadedAt: new Date().toISOString() };
  }

  const api = { ENDPOINT, listQuery, titleQuery, facetQuery, imageQuery, parseList, applyTitles, applyFacet, applyImages, imageSources, commonsThumb, commonsPage, gaps, coverage, load, sparql };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KubunWikidata = api;
})(typeof window !== 'undefined' ? window : globalThis);
