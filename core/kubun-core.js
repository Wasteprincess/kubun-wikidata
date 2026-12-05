/* kubun-core v2 – Ähnlichkeit und Magnete für Kubun
 * Konzept: "Kubun Ähnlichkeitsalgorithmus Konzept v1" (Greta Hoffmann, 05.12.2026), Abschnitte 3.1 bis 3.6.
 * Vorgänger: Re-Implementierung nach R. Martin, Masterarbeit KIT 2019, Kap. 3.3.
 *
 *  - Gower-Mittel über die Facetten, die bei beiden Einträgen belegt sind (Gower 1971)
 *  - fehlende Werte fallen aus Zähler und Nenner; Abdeckung c(a, b) zeigt, wie viel Gewicht verglichen wurde.
 *    Schema "missing: {mode: expected, weight: κ}" (05.12.2026, Greta): eine Lücke zählt stattdessen mit dem
 *    mittleren Abstand der Facette im Datensatz, gewichtet mit κ (0 = alte Regel, 1 = voll). Sonst wirken
 *    lückenhafte Einträge ähnlicher, als sie sind (Befund kubun-wikidata, Portal 2 / Team Fortress 2).
 *  - Zahlen und Daten: 1 − e^(−|a − b| / τ) statt Min-Max
 *  - Listen: gerichteter Tversky-Index (Tversky 1977), Zentrum als Bezugspunkt, Seltenheitsgewicht ln(N / n_x)
 *  - Karte: symmetrische Fassung ½ · (d(a → b) + d(b → a))
 *  - Magnete abgestuft: score = d(z → b) + λ · Σ stärke_c · (1 − sat_c(b)) / |C|
 *  - weiche Treffer über ein Meta-Kubun (opts.sim, Abschnitt 4), nur wenn eine Ähnlichkeitstabelle übergeben wird;
 *    softPairs legt offen, welche verwandten Werte gezählt haben (Schritt 6, erstes Meta-Kubun Genre)
 *  - Begründung je Eintrag (drei größte Anteile) und Skelett-Ansicht (Abschnitt 6)
 *  - Auswahl ums Zentrum nach Maximal Marginal Relevance (Carbonell und Goldstein 1998) und
 *    Abstecher am Kartenrand, beides über den Regler „Abenteuerlust“ (Abschnitt 5)
 *
 * Reine Funktionen, kein DOM. Läuft im Browser (window.KubunCore) und in Node (module.exports).
 */
(function (root) {
  'use strict';

  const VERSION = 2;

  // ---------- Ratcliff/Obershelp (nur noch für die Suche, nicht für die Ähnlichkeit) ----------
  function lcs(a, b) {
    let best = 0, ai = 0, bi = 0;
    const prev = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      let diag = 0;
      for (let j = 1; j <= b.length; j++) {
        const tmp = prev[j];
        if (a[i - 1] === b[j - 1]) {
          prev[j] = diag + 1;
          if (prev[j] > best) { best = prev[j]; ai = i - best; bi = j - best; }
        } else prev[j] = 0;
        diag = tmp;
      }
    }
    return { len: best, ai, bi };
  }
  function matches(a, b) {
    if (!a.length || !b.length) return 0;
    const m = lcs(a, b);
    if (m.len === 0) return 0;
    return m.len + matches(a.slice(0, m.ai), b.slice(0, m.bi)) +
      matches(a.slice(m.ai + m.len), b.slice(m.bi + m.len));
  }
  function ratcliff(a, b) {
    a = String(a).toLowerCase(); b = String(b).toLowerCase();
    if (!a.length && !b.length) return 1;
    return (2 * matches(a, b)) / (a.length + b.length);
  }

  // ---------- Bausteine ----------
  const NUMERIC = { int: true, float: true };
  const COMPARABLE = { int: true, float: true, range: true, enum: true, bool: true, links: true, kubunlink: true };

  // τ-Kern: 0 bei gleichen Werten, 1 − 1/e bei einem Abstand von τ
  function kernel(diff, tau) { return 1 - Math.exp(-Math.abs(diff) / tau); }

  // Gerichteter Tversky-Index S(A → B), f summiert Gewichte der Werte.
  // sim (optional): Ähnlichkeit zweier Werte aus dem Meta-Kubun. Ein Wert x zählt dann mit max s als gemeinsam,
  // der Rest als fehlend bzw. zusätzlich (Konzept 4). Ohne sim nur exakte Treffer.
  // Seltenheit beim weichen Treffer: der gemeinsame Anteil wiegt min(f(x), f(y)), nicht f(x). Sonst wäre
  // „Western ≈ Abenteuer“ mehr wert als ein exakter Treffer bei Abenteuer, weil Western seltener ist
  // (am Filmdatensatz 05.12.2026 geprüft: zog Jurassic Park zu Erbarmungslos). Der fehlende Rest wiegt weiter f(x).
  function tversky(A, B, alpha, beta, f, sim) {
    const setB = new Set(B), setA = new Set(A);
    // → [s, Gewicht des gemeinsamen Anteils]
    const best = (x, other, otherSet) => {
      if (otherSet.has(x)) return [1, f(x)];
      if (!sim) return [0, f(x)];
      let m = 0, yy = null; for (const y of other) { const v = sim(x, y) || 0; if (v > m) { m = v; yy = y; } }
      return [Math.min(1, Math.max(0, m)), yy == null ? f(x) : Math.min(f(x), f(yy))];
    };
    let inter = 0, onlyA = 0, onlyB = 0, nInter = 0;
    for (const x of setA) { const [m, wm] = best(x, setB, setB), w = f(x); inter += wm * m; onlyA += w * (1 - m); if (m > 0) nInter++; }
    for (const y of setB) { const [m] = best(y, setA, setA); onlyB += f(y) * (1 - m); }
    const den = inter + alpha * onlyA + beta * onlyB;
    if (den <= 0) return nInter > 0 ? 1 : 0; // nur Werte ohne Informationsgehalt
    return inter / den;
  }

  // Startwert für τ, wenn das Schema keinen nennt: Median der Abstände zum nächsten Nachbarn (Konzept 3.2)
  function suggestTau(values) {
    const u = [...new Set(values.filter(v => typeof v === 'number' && isFinite(v)))].sort((a, b) => a - b);
    if (u.length < 2) return 1;
    const nn = u.map((v, i) => Math.min(i > 0 ? v - u[i - 1] : Infinity, i < u.length - 1 ? u[i + 1] - v : Infinity));
    nn.sort((a, b) => a - b);
    return nn[Math.floor(nn.length / 2)] || 1;
  }

  // Schema normalisieren: Objekt im kubun-kosmos-Format (properties, groups) oder alte Liste [{key, type, compare}]
  function normaliseSchema(schema) {
    if (Array.isArray(schema)) {
      return { core: 1, serendipity: {}, properties: schema.map(p => p.compare === undefined ? p : Object.assign({}, p, { weight: p.compare ? (p.weight != null ? p.weight : 1) : 0 })), groups: null, defaults: {}, magnet: {} };
    }
    return Object.assign({ groups: null, defaults: {}, magnet: {}, serendipity: {} }, schema);
  }

  // ---------- Kubun ----------
  // opts (für kubun-kosmos): {sim: key => ((a, b) => 0..1) | null, soft: true|false, idf: true|false, rarity: true|false}
  //   sim/soft: weiche Treffer über Meta-Kubuns; idf: false schaltet das Seltenheitsgewicht für alle Listen ab
  //   rarity: Seltenheit häufiger Einzelwerte (Konzept 14.5, „Offen“): bei Facetten mit "rarity: true" im Schema zählt
  //   eine Übereinstimmung nur mit 1 − p², p = Anteil der Einträge mit diesem Wert. Standard aus (Schalter zum Vergleichen).
  function createKubun(items, schemaIn, opts) {
    opts = Object.assign({ sim: null, soft: true, idf: true, rarity: false }, opts || {});
    const schema = normaliseSchema(schemaIn);
    const props = schema.properties;
    const groups = schema.groups;
    const linkDefaults = Object.assign({ alpha: 0.8, beta: 0.2, idf: true }, (schema.defaults || {}).links);
    const LAMBDA = (schema.magnet && schema.magnet.lambda != null) ? schema.magnet.lambda : 0.5;
    const N = Math.max(1, items.length);

    function isMissing(p, v) {
      if (v === null || v === undefined || v === '') return true;
      if (p.empty_values && p.empty_values.some(e => e === v)) return true;
      if (p.type === 'links' || p.type === 'kubunlink') return !Array.isArray(v) || v.length === 0;
      if (NUMERIC[p.type]) return typeof v !== 'number' || !isFinite(v); // 0 ist ein gültiger Wert
      if (p.type === 'range') return !Array.isArray(v) || v.length !== 2 || v.some(x => typeof x !== 'number' || !isFinite(x));
      return false;
    }

    // Gewichte: Gruppe × Anteil. Fehlt "share", teilen sich die übrigen Facetten den Rest der Gruppe gleichmäßig.
    const facets = [];
    for (const p of props) {
      if (!COMPARABLE[p.type] || p.weight === 0 || p.compare === false) continue;
      facets.push(Object.assign({}, p));
    }
    if (groups) {
      for (const g of Object.keys(groups)) {
        const mem = facets.filter(f => f.group === g);
        const fixed = mem.filter(f => f.share != null).reduce((s, f) => s + f.share, 0);
        const free = mem.filter(f => f.share == null);
        for (const f of mem) f.w = groups[g].weight * (f.share != null ? f.share : Math.max(0, 1 - fixed) / free.length);
      }
      for (const f of facets) if (f.w == null) throw new Error('Kubun-Schema: Facette "' + f.key + '" hat keine gültige Gruppe');
    } else for (const f of facets) f.w = f.weight != null ? f.weight : 1;
    const W_ALL = facets.reduce((s, f) => s + f.w, 0) || 1;

    // Parameter je Facette: τ, Tversky, Seltenheit
    for (const f of facets) {
      if (NUMERIC[f.type] || f.type === 'range') {
        if (!(f.tau > 0)) {
          const vals = [];
          for (const it of items) { const v = it[f.key]; if (!isMissing(f, v)) { if (f.type === 'range') vals.push(v[0], v[1]); else vals.push(v); } }
          f.tau = suggestTau(vals); f.tauSuggested = true;
        }
      }
      if (f.type === 'links' || f.type === 'kubunlink') {
        f.alpha = f.alpha != null ? f.alpha : linkDefaults.alpha;
        f.beta = f.beta != null ? f.beta : linkDefaults.beta;
        f.idf = opts.idf === false ? false : (f.idf != null ? f.idf : linkDefaults.idf);
        f.sim = opts.soft !== false && typeof opts.sim === 'function' ? (opts.sim(f.key) || null) : null;
        const cnt = new Map();
        for (const it of items) { const v = it[f.key]; if (!isMissing(f, v)) for (const x of new Set(v)) cnt.set(x, (cnt.get(x) || 0) + 1); }
        f.count = cnt;
        f.weightOf = f.idf ? (x => Math.log(N / Math.max(1, cnt.get(x) || 0))) : (() => 1);
      }
      if (f.type === 'enum' && Array.isArray(f.order)) f.rank = new Map(f.order.map((v, i) => [v, i]));
      // Seltenheit häufiger Werte: Anteil p je Wert, eine Übereinstimmung zählt mit 1 − p²
      f.rare = null;
      if (opts.rarity && f.rarity && (f.type === 'enum' || f.type === 'bool' || f.type === 'links' || f.type === 'kubunlink')) {
        const cnt = new Map(); let n = 0;
        for (const it of items) { const v = it[f.key]; if (isMissing(f, v)) continue; n++;
          for (const x of (Array.isArray(v) ? new Set(v) : [v])) cnt.set(x, (cnt.get(x) || 0) + 1); }
        f.rare = x => { const p = n > 0 ? (cnt.get(x) || 0) / n : 0; return 1 - p * p; };
      }
    }

    // Distanz einer Facette, gerichtet a → b, 0 bis 1
    function facetDelta(f, va, vb) {
      switch (f.type) {
        case 'int': case 'float': return kernel(va - vb, f.tau);
        case 'range': {
          const lo = Math.max(va[0], vb[0]), hi = Math.min(va[1], vb[1]);
          const uni = Math.max(va[1], vb[1]) - Math.min(va[0], vb[0]);
          // überlappend: halbe Jaccard-Distanz der Intervalle; getrennt: ab 0,5 mit dem Randabstand über τ
          if (hi >= lo) return uni > 0 ? 0.5 * (1 - (hi - lo) / uni) : 0;
          return 0.5 + 0.5 * kernel(lo - hi, f.tau);
        }
        case 'enum':
          if (f.rank && f.rank.has(va) && f.rank.has(vb)) return Math.abs(f.rank.get(va) - f.rank.get(vb)) / Math.max(1, f.order.length - 1);
          return va === vb ? (f.rare ? 1 - f.rare(va) : 0) : 1;
        case 'bool': return va === vb ? (f.rare ? 1 - f.rare(va) : 0) : 1;
        case 'links': case 'kubunlink': {
          const S = tversky(va, vb, f.alpha, f.beta, f.weightOf, f.sim);
          if (!f.rare || S <= 0) return 1 - S;
          // Seltenheit: Mittel von 1 − p² über die exakt gemeinsamen Werte (US und US zählt 0,51, nicht 1)
          const setB = new Set(vb); let r = 0, n = 0;
          for (const x of new Set(va)) if (setB.has(x)) { r += f.rare(x); n++; }
          return 1 - S * (n ? r / n : 1);
        }
      }
      return 1;
    }

    // Lücken (Schema "missing"): mittlerer symmetrischer Abstand je Facette über Paare mit beiden Werten.
    // Bei vielen Einträgen eine feste Stichprobe (deterministisch), damit der Aufbau schnell bleibt.
    const MISS = schema.missing && schema.missing.mode === 'expected' ? Math.min(1, Math.max(0, schema.missing.weight != null ? +schema.missing.weight : 0.5)) : 0;
    if (MISS > 0) {
      let seed = 12345; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      for (const f of facets) {
        const have = items.filter(it => !isMissing(f, it[f.key])); let s = 0, n = 0;
        const pairs = have.length * (have.length - 1) / 2, cap = 20000;
        const take = (a, b) => { let d = facetDelta(f, a[f.key], b[f.key]); if (f.type === 'links' || f.type === 'kubunlink') d = 0.5 * (d + facetDelta(f, b[f.key], a[f.key])); s += Math.min(1, Math.max(0, d)); n++; };
        if (pairs <= cap) { for (let i = 0; i < have.length; i++) for (let j = i + 1; j < have.length; j++) take(have[i], have[j]); }
        else for (let k = 0; k < cap; k++) { const i = Math.floor(rnd() * have.length); let j = Math.floor(rnd() * (have.length - 1)); if (j >= i) j++; take(have[i], have[j]); }
        f.expected = n ? s / n : 0.5;
      }
    }

    // Gower-Mittel. dir: 'ab' (gerichtet, Zentrum a), 'sym' (Mittel beider Richtungen, für die Karte)
    function gower(a, b, dir) {
      let num = 0, den = 0, lnum = 0, lden = 0; const parts = {};
      for (const f of facets) {
        const va = a[f.key], vb = b[f.key];
        if (isMissing(f, va) || isMissing(f, vb)) { parts[f.key] = null; if (MISS > 0) { lnum += MISS * f.w * f.expected; lden += MISS * f.w; } continue; }
        let d = facetDelta(f, va, vb);
        if (dir === 'sym' && (f.type === 'links' || f.type === 'kubunlink')) d = 0.5 * (d + facetDelta(f, vb, va));
        d = Math.min(1, Math.max(0, d));
        parts[f.key] = d; num += f.w * d; den += f.w;
      }
      const dist = den + lden > 0 ? (num + lnum) / (den + lden) : 1;
      // Anteil jeder Facette an der Nähe: w_f · (1 − δ_f) / Σ w · (1 − δ)
      let close = 0; const contrib = {};
      for (const f of facets) if (parts[f.key] != null) close += f.w * (1 - parts[f.key]);
      for (const f of facets) contrib[f.key] = parts[f.key] == null || close <= 0 ? 0 : f.w * (1 - parts[f.key]) / close;
      return { d: dist, norm: dist, total: dist, parts, contrib, coverage: den / W_ALL, sparse: den / W_ALL < 0.5 };
    }
    const distance = (a, b) => gower(a, b, 'ab');
    const distanceSym = (a, b) => gower(a, b, 'sym');

    // ---------- Bedingungen ----------
    // cond: {key, op, value, kind: 'weight' | 'filter', strength: 1..3}
    const propOf = k => props.find(p => p.key === k);
    const facetOf = k => facets.find(f => f.key === k);
    function tauOf(key) {
      const f = facetOf(key); if (f && f.tau) return f.tau;
      const p = propOf(key); if (p && p.tau) return p.tau;
      return suggestTau(items.map(it => it[key]));
    }

    // Erfüllungsgrad 0 bis 1 (Konzept 3.6)
    function satisfaction(cond, item) {
      const p = propOf(cond.key); if (!p) return 0;
      const v = item[cond.key];
      if (isMissing(p, v)) return cond.op === '≠' ? 1 : 0;
      if (NUMERIC[p.type]) {
        const x = Number(cond.value);
        switch (cond.op) {
          case '≈': return Math.exp(-Math.abs(v - x) / tauOf(cond.key));
          case '=': return v === x ? 1 : 0;
          case '≠': return v !== x ? 1 : 0;
          case '<': return v < x ? 1 : 0;
          case '>': return v > x ? 1 : 0;
          case '≤': return v <= x ? 1 : 0;
          case '≥': return v >= x ? 1 : 0;
        }
        return 0;
      }
      if (p.type === 'links' || p.type === 'kubunlink') { // ohne Meta-Kubun nur exakte Treffer
        const has = v.includes(cond.value);
        if (cond.op === '≠') return has ? 0 : 1;
        if (has) return 1;
        const f = facetOf(cond.key);
        if (f && f.sim) { let m = 0; for (const x of v) m = Math.max(m, f.sim(x, cond.value) || 0); return Math.min(1, m); }
        return 0;
      }
      if (p.type === 'range') { // Wert liegt im Bereich; „≈“ läuft außerhalb über τ weich aus
        const x = Number(cond.value), inside = x >= v[0] && x <= v[1];
        if (cond.op === '≠') return inside ? 0 : 1;
        if (inside) return 1;
        return cond.op === '≈' ? Math.exp(-Math.min(Math.abs(x - v[0]), Math.abs(x - v[1])) / tauOf(cond.key)) : 0;
      }
      if (p.type === 'enum' && cond.op !== '≠') {
        const f = facetOf(cond.key);
        if (f && f.rank && f.rank.has(v) && f.rank.has(cond.value)) return 1 - facetDelta(f, v, cond.value); // geordnete Enums laufen weich aus
      }
      const eq = String(v) === String(cond.value); // Enum, Ja/Nein und Text wie in kubun-kosmos über die Textform
      return cond.op === '≠' ? (eq ? 0 : 1) : (eq ? 1 : 0);
    }
    // Harte Fassung für Filter und das Token-Modell
    function condMet(cond, item) {
      const p = propOf(cond.key);
      if (p && NUMERIC[p.type] && cond.op === '≈') return satisfaction(cond, item) >= Math.exp(-1) - 1e-12; // innerhalb von τ
      return satisfaction(cond, item) >= 1 - 1e-12;
    }
    const strengthOf = c => Math.min(3, Math.max(1, Math.round(c.strength || 1)));
    // Magnet-Zuschlag λ · Σ stärke · (1 − sat) / |C|
    function magnetTerm(item, magnets) {
      if (!magnets.length) return 0;
      let s = 0; for (const c of magnets) s += strengthOf(c) * (1 - satisfaction(c, item));
      return LAMBDA * s / magnets.length;
    }
    // Zug Richtung Zentrum für die Karte: gewichteter Erfüllungsgrad 0 bis 1
    function magnetPull(item, magnets) {
      if (!magnets.length) return 0;
      let s = 0, n = 0; for (const c of magnets) { const k = strengthOf(c); s += k * satisfaction(c, item); n += k; }
      return s / n;
    }

    // model: 'magnet' (abgestuft, v2) | 'token' (Stufen, MA 2019)
    function neighbours(center, conds, opts) {
      opts = opts || {};
      const k = opts.k || 20, model = opts.model || 'magnet';
      const magnets = conds.filter(c => c.kind !== 'filter');
      const filters = conds.filter(c => c.kind === 'filter');
      const out = []; let excluded = 0;
      for (const it of items) {
        if (it === center) continue;
        if (filters.length && !filters.every(f => condMet(f, it))) { excluded++; continue; }
        const d = distance(center, it);
        const sat = magnets.map(c => satisfaction(c, it));
        const met = magnets.map(c => condMet(c, it));
        const tokens = met.filter(Boolean).length;
        const bonus = model === 'magnet' ? magnetTerm(it, magnets) : 0;
        out.push({ item: it, dist: d, sat, met, tokens, bonus, score: d.d + bonus });
      }
      if (model === 'token') out.sort((a, b) => (b.tokens - a.tokens) || (a.score - b.score));
      else out.sort((a, b) => a.score - b.score);
      const res = out.slice(0, k); res.excluded = excluded; res.weights = magnets.length;
      return res;
    }

    // ---------- Transparenz (Konzept 6) ----------
    // Begründung: die größten Anteile an der Nähe, w_f · (1 − δ_f) / Σ w · (1 − δ), gerichtet vom Zentrum aus
    function explain(center, item, o) {
      o = o || {};
      const n = o.top || 3, x = distance(center, item);
      const top = facets.filter(f => x.parts[f.key] != null && x.contrib[f.key] > 0)
        .map(f => ({ key: f.key, label: f.label || f.key, share: x.contrib[f.key], delta: x.parts[f.key] }))
        .sort((a, b) => b.share - a.share).slice(0, n);
      return { top, d: x.d, coverage: x.coverage, sparse: x.sparse, soft: softPairs(center, item) };
    }
    // Weiche Treffer offenlegen (Konzept 4 und 6): Werte des Zentrums, die der Eintrag nicht exakt hat, aber über
    // ein verwandtes Meta-Objekt teilweise trifft, etwa „Krimi ≈ Thriller 60 %“. Absteigend nach s.
    function softPairs(center, item) {
      const out = [];
      for (const f of facets) {
        if (!f.sim) continue;
        const va = center[f.key], vb = item[f.key];
        if (isMissing(f, va) || isMissing(f, vb)) continue;
        const setB = new Set(vb);
        for (const x of new Set(va)) {
          if (setB.has(x)) continue;
          let m = 0, y = null;
          for (const v of setB) { const s = Math.min(1, Math.max(0, f.sim(x, v) || 0)); if (s > m) { m = s; y = v; } }
          if (m > 0) out.push({ key: f.key, label: f.label || f.key, value: x, match: y, s: m });
        }
      }
      return out.sort((a, b) => b.s - a.s);
    }
    // Skelett-Ansicht: alle Facetten mit Gruppe, Gewicht, Parametern, Distanz und Anteil
    function skeleton(center, item) {
      const x = distance(center, item);
      const rows = facets.map(f => ({
        key: f.key, label: f.label || f.key, group: f.group || null,
        groupLabel: f.group && groups && groups[f.group] ? (groups[f.group].label || f.group) : null,
        type: f.type, w: f.w, tau: f.tau != null ? f.tau : null, tauSuggested: !!f.tauSuggested,
        alpha: f.alpha != null ? f.alpha : null, beta: f.beta != null ? f.beta : null, idf: f.idf != null ? !!f.idf : null,
        soft: !!f.sim, delta: x.parts[f.key], sim: x.parts[f.key] == null ? null : 1 - x.parts[f.key],
        contrib: x.contrib[f.key]
      }));
      return { rows, d: x.d, coverage: x.coverage, sparse: x.sparse, curation: schema.curation || null, soft: softPairs(center, item) };
    }

    // ---------- Serendipität ohne Lernen (Konzept 5) ----------
    const SER = Object.assign({ detour_share: 0.10, max_share: 0.30, lambda_r: 0.8, lambda_r_min: 0.4,
      near_delta: 0.1, rare_share: 0.05, strong_weight: null, pool: 4 }, schema.serendipity || {});
    // Regler „Abenteuerlust“ t ∈ [0, 1]: Anteil der Abstecher 0 … max_share, λr von 1 … lambda_r_min.
    // Der Startwert ergibt sich aus detour_share; mit den Startwerten liegt er bei ⅓ und trifft dann λr = 0,8.
    const ADV0 = SER.max_share > 0 ? Math.min(1, SER.detour_share / SER.max_share) : 0;
    function adventure(t) {
      t = t == null ? ADV0 : Math.min(1, Math.max(0, +t));
      return { t, detourShare: SER.max_share * t, lambdaR: 1 - (1 - SER.lambda_r_min) * t };
    }
    const STRONG = SER.strong_weight != null ? SER.strong_weight : W_ALL / Math.max(1, facets.length); // ab Mittelwert
    const strongFacets = facets.filter(f => f.w >= STRONG - 1e-12 && f.type !== 'links' && f.type !== 'kubunlink');

    // Auswahl um das Zentrum: MMR gegen Klone plus Abstecher.
    // opts: k (Plätze), adventure (0 … 1) oder detourShare/lambdaR direkt, model, distSym(a, b) für eine vorberechnete Matrix
    function curate(center, conds, o) {
      o = o || {};
      const k = Math.max(1, o.k || 20);
      const adv = adventure(o.adventure);
      const lambdaR = o.lambdaR != null ? o.lambdaR : adv.lambdaR;
      const share = o.detourShare != null ? o.detourShare : adv.detourShare;
      const dsym = o.distSym || ((a, b) => distanceSym(a, b).d);
      const all = neighbours(center, conds || [], { k: Infinity, model: o.model });
      const nDet = Math.min(Math.round(share * k), Math.max(0, all.length - 1));
      const nMain = Math.min(k - nDet, all.length);

      // MMR: argmax λr · (1 − score) − (1 − λr) · max_j (1 − d_sym(i, j)), Kandidaten aus den besten pool · k
      const pool = all.slice(0, Math.max(nMain, Math.ceil(SER.pool * k)));
      const picks = [], maxSim = new Float64Array(pool.length), used = new Uint8Array(pool.length);
      for (let r = 0; r < nMain; r++) {
        let bi = -1, bv = -Infinity;
        for (let i = 0; i < pool.length; i++) {
          if (used[i]) continue;
          const rel = 1 - pool[i].score;
          const v = lambdaR * rel - (1 - lambdaR) * (picks.length ? maxSim[i] : 0);
          if (v > bv + 1e-12) { bv = v; bi = i; }
        }
        if (bi < 0) break;
        used[bi] = 1; const it = pool[bi]; it.mmr = bv; it.rank = r; picks.push(it);
        for (let i = 0; i < pool.length; i++) if (!used[i]) maxSim[i] = Math.max(maxSim[i], 1 - dsym(pool[i].item, it.item));
      }

      // Abstecher (Konzept 5, gemessen am Filmdatensatz geschärft, siehe Schema „serendipity“):
      //  weit weg   = liegt außerhalb der Kandidatenmenge, aus der die Auswahl schöpft (nicht unter den pool · k nächsten)
      //  Brücke     = teilt einen seltenen Listenwert (in höchstens rare_share der Einträge) oder ist in einer stark
      //               gewichteten Einzelwert-Facette sehr nah (δ_f ≤ near_delta, etwa gleiches Jahr)
      const detours = nDet > 0 ? findDetours(center, all, { n: nDet, farFrom: Math.ceil(SER.pool * k), taken: new Set(picks.map(p => p.item)), dsym }) : [];
      const res = { picks, detours, k, lambdaR, detourShare: share, adventure: adv.t, excluded: all.excluded };
      return res;
    }


    // Abstecher finden (aus curate herausgelöst, Konzept 14.3: ohne MMR nutzbar, für Wegweiser am Rand).
    // all: Ergebnis von neighbours(…, {k: Infinity}); o: {n, farFrom, taken, dsym}
    function findDetours(center, all, o) {
      const nDet = o.n, dsym = o.dsym || ((a, b) => distanceSym(a, b).d);
      const detours = [];
      if (nDet <= 0) return detours;
      const taken = o.taken || new Set();
      const farFrom = Math.min(all.length, o.farFrom);
      const rareMax = Math.max(2, SER.rare_share * items.length);
      const cands = [];
      for (let r = farFrom; r < all.length; r++) {
        const row = all[r]; if (taken.has(row.item)) continue;
        const bridge = [];
        for (const f of facets) {
          const va = center[f.key], vb = row.item[f.key];
          if (isMissing(f, va) || isMissing(f, vb)) continue;
          if (f.type === 'links' || f.type === 'kubunlink') {
            const setB = new Set(vb);
            for (const x of new Set(va)) if (setB.has(x) && (f.count.get(x) || 0) <= rareMax)
              bridge.push({ key: f.key, value: x, strength: f.w * Math.log(items.length / Math.max(1, f.count.get(x) || 1)) });
          } else if (f.w >= STRONG - 1e-12 && row.dist.parts[f.key] != null && row.dist.parts[f.key] <= SER.near_delta) {
            bridge.push({ key: f.key, value: vb, strength: f.w * (1 - row.dist.parts[f.key]) });
          }
        }
        if (!bridge.length) continue;
        bridge.sort((x, y) => y.strength - x.strength);
        cands.push(Object.assign(row, { detour: true, bridge, bridgeStrength: bridge[0].strength }));
      }
      cands.sort((x, y) => (y.bridgeStrength - x.bridgeStrength) || (y.dist.d - x.dist.d));
      // Vielfalt: erst je Brücke (Facette und Wert) der stärkste Kandidat, dann die übrigen; keine Klone untereinander
      const seen = new Set();
      for (const pass of [0, 1]) {
        for (const c of cands) {
          if (detours.length >= nDet) break;
          if (detours.includes(c)) continue;
          const key = c.bridge[0].key + '=' + c.bridge[0].value;
          if (pass === 0 && seen.has(key)) continue;
          if (detours.some(d => dsym(d.item, c.item) < 0.15)) continue;
          detours.push(c); seen.add(key);
        }
      }
      return detours;
    }
    // Wegweiser (Konzept 14.3): Abstecher ohne Auswahl ums Zentrum. Weit weg heißt außerhalb der far nächsten Einträge.
    function signposts(center, conds, o) {
      o = o || {};
      const all = neighbours(center, conds || [], { k: Infinity, model: o.model });
      const far = o.far != null ? o.far : Math.ceil(SER.pool * 8);
      return findDetours(center, all, { n: Math.max(0, o.n | 0), farFrom: far, dsym: o.distSym });
    }

    return {
      version: VERSION, items, schema, facets, comparable: facets, weightTotal: W_ALL, lambda: LAMBDA, missingWeight: MISS,
      isMissing: (key, v) => { const p = propOf(key); return p ? isMissing(p, v) : true; },
      facetDelta, distance, distanceSym, satisfaction, condMet, magnetTerm, magnetPull, neighbours, tauOf,
      explain, skeleton, softPairs, curate, adventure, serendipity: SER, strongFacets, findDetours, signposts
    };
  }

  // Ähnlichkeitstabelle aus Meta-Kubun-Dateien → (a, b) => s, symmetrisch; liefert opts.sim für weiche Treffer.
  // Zwei Formen: kubun-kosmos ({objects: [{id, sim: {id: s}}]}) und von Hand kuratiert ({pairs: [[a, b, s]]},
  // Demonstrator schemas/meta/*.yaml). Bei doppelten Angaben gilt der größere Wert.
  function metaSim(metaDocs) {
    const m = new Map();
    const put = (a, b, s) => {
      s = Math.min(1, Math.max(0, +s || 0)); if (a === b || !(s > 0)) return;
      if (!m.has(a)) m.set(a, new Map());
      if (!m.has(b)) m.set(b, new Map());
      const x = Math.max(s, m.get(a).get(b) || 0, m.get(b).get(a) || 0);
      m.get(a).set(b, x); m.get(b).set(a, x);
    };
    for (const doc of metaDocs) {
      for (const o of doc.objects || []) if (o && typeof o === 'object') for (const [b, s] of Object.entries(o.sim || {})) put(o.id, b, s);
      for (const p of doc.pairs || []) put(p[0], p[1], p[2]);
    }
    return (a, b) => { const r = m.get(a); return r ? (r.get(b) || 0) : 0; };
  }

  const api = { VERSION, createKubun, ratcliff, tversky, kernel, suggestTau, metaSim };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KubunCore = api;
})(typeof window !== 'undefined' ? window : globalThis);
