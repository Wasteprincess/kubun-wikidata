/* kubun-world – die Welt eines Kubuns: Lage, Physik, Umformen durch Gewichte
 * Konzept: "Kubun Ähnlichkeitsalgorithmus Konzept v1", Abschnitt 14 (05.12.2026), Schritte 7 bis 9.
 *
 *  - Facetten-Distanzen werden einmal je Paar vorberechnet (symmetrisch, wie die Karte sie braucht). Gewichte formen
 *    daraus live eine eigene Distanz: Gewichte ändern die Geometrie, nicht nur die Reihenfolge (14.2).
 *  - Ein Gewicht hebt seine Facette und seine Facettengruppe; zusätzlich wird es eine sichtbare Facette „Gewicht: X“
 *    (Erfüllungsgrad nach Konzept 3.6), in der das Zentrum als Wunschpunkt den Wert 1 hat.
 *  - Lage: klassische MDS, ausgerichtet auf die bisherige Welt (Drehung und Spiegelung nach Procrustes), das Zentrum
 *    bleibt an seinem Ort, bis die Person ein neues setzt.
 *  - Physik (14.1): Federn halten jeden Knoten an seinem Platz (Anker), Federn zu den nächsten Nachbarn halten die
 *    Ähnlichkeitsabstände (nahe stärker als ferne), gleich große Knoten stoßen sich als Rechtecke ab, bis Ruhe einkehrt
 *    (Raphael Martins Murmel-Experiment). Startet vom bisherigen Zustand, damit die Welt sichtbar hinübergleitet.
 *  - Messung: Überlappungen und Erhalt der Reihenfolge nach Ähnlichkeit (Trefferquote der k nächsten, Spearman).
 *
 * Reine Funktionen und Zustandsobjekte, kein DOM. Läuft im Browser (window.KubunWorld) und in Node (module.exports).
 */
(function (root) {
  'use strict';

  const DEFAULTS = {
    box: [120, 96],          // Knoten in Weltkoordinaten: Breite, Höhe (Scheibe plus zwei Zeilen Name), alle gleich
    shape: 'circle',         // Kollisionsform: 'circle' (Murmeln, organisch) oder 'box' (Rechtecke, ergibt Raster)
    radius: 64,              // Kreis um Scheibe und Namen (Name höchstens 110 breit, zwei Zeilen)
    gap: 14,                 // Mindestabstand zwischen zwei Knoten (wie viele im Bild sind, regelt die Zoomgrenze)
    spread: 1.15,            // mittlerer Abstand zum ähnlichsten Nachbarn = spread · Knotenbreite
    knn: 6,                  // Federn zu den k ähnlichsten Nachbarn
    k_anchor: 0.12,          // Feder zum eigenen Platz aus der MDS
    k_spring: 0.02,          // Feder zum Nachbarn (Rang 0); fällt mit dem Rang ab: exp(−rang / spring_falloff)
    spring_falloff: 1.5,
    damping: 0.82,
    max_iter: 900,
    rest_speed: 0.04,        // Gleichgewicht: schnellster Knoten bewegt sich weniger als das je Schritt
    facet_boost: 0.5,        // je Stern: Facette × (1 + facet_boost · Sterne)
    group_boost: 0.3,        // je Stern: ganze Facettengruppe × (1 + group_boost · Sterne)
    weight_facet: 0.3,       // je Stern: Gewicht der Facette „Gewicht: X“ (Summe der kuratierten Gewichte = 1).
                             // Gemessen 05.12.2026: Arrival + Fantasy ★/★★/★★★ holt 5/7/8 Fantasy-Filme unter die 8 nächsten
    pole_mix: 0.5,           // Himmelsrichtungen: Anteil des Pols am Anker
    k_collide: 0.25,         // weiche Abstoßung während der Simulation; am Ende löst eine harte Projektion den Rest
    embed: 'neighbours',     // Lage: 'neighbours' (Nachbarschafts-Einbettung, Start aus MDS) oder 'mds' (nur klassische MDS)
    perplexity: 10, embed_iters: 400, warm_iters: 100, warm_exaggerate: 0,   // warm_iters > 0: aus der bisherigen Welt weiterrechnen statt neu einbetten
    center_k: 12,            // Federn vom Zentrum zu seinen ähnlichsten Einträgen
    k_attract: 0.08,         // Anziehung zwischen ähnlichen Nachbarn (nur ziehend, Ruhelänge = Berührung)
    called_anchor: 0.1,      // Ankerstärke der gerufenen Einträge (Anteil von k_anchor)
    k_center: 0.5, center_ring: 1.9,  // Nachbarschaft: erster Ring bis center_ring Knotenbreiten weiter außen
    room: 2.2                // Fläche der Welt = room · Platzbedarf aller Knoten (Luft zwischen Regionen)
  };

  function createWorld(kb, items, opts) {
    const P = Object.assign({}, DEFAULTS, (kb.schema && kb.schema.world) || {}, opts || {});
    const facets = kb.facets;
    const groups = (kb.schema && kb.schema.groups) || null;
    const CAP = Math.max(items.length, (opts && opts.capacity) || items.length);
    const F = facets.length;
    const MISS = kb.missingWeight || 0;   // Lücken zählen mit dem Erwartungswert der Facette (Schema "missing", Kern)
    // Facetten-Distanzen δ_f (symmetrisch), NaN = fehlt bei einem der beiden
    const M = facets.map(() => new Float32Array(CAP * CAP).fill(NaN));
    let n = 0;
    const list = [];

    function deltaSym(f, a, b) {
      const va = a[f.key], vb = b[f.key];
      if (kb.isMissing(f.key, va) || kb.isMissing(f.key, vb)) return NaN;
      let d = kb.facetDelta(f, va, vb);
      if (f.type === 'links' || f.type === 'kubunlink') d = 0.5 * (d + kb.facetDelta(f, vb, va));
      return Math.min(1, Math.max(0, d));
    }
    function setRow(i) {
      const a = list[i];
      for (let q = 0; q < F; q++) {
        const f = facets[q], m = M[q];
        m[i * CAP + i] = kb.isMissing(f.key, a[f.key]) ? NaN : 0;
        for (let j = 0; j < n; j++) if (j !== i) { const d = deltaSym(f, a, list[j]); m[i * CAP + j] = d; m[j * CAP + i] = d; }
      }
    }
    function add(item) {
      if (n >= CAP) throw new Error('Kubun-Welt: kein Platz mehr');
      list.push(item); n++; setRow(n - 1); return n - 1;
    }
    function update(i) { setRow(i); }
    // Erstbefüllung ohne quadratische Einzelaufrufe pro add
    for (const it of items) { list.push(it); n++; }
    for (let q = 0; q < F; q++) {
      const f = facets[q], m = M[q];
      for (let i = 0; i < n; i++) {
        m[i * CAP + i] = kb.isMissing(f.key, list[i][f.key]) ? NaN : 0;
        for (let j = i + 1; j < n; j++) { const d = deltaSym(f, list[i], list[j]); m[i * CAP + j] = d; m[j * CAP + i] = d; }
      }
    }

    // ---------- Gewichte formen die Welt (14.2) ----------
    // conds: Bedingungen wie im Kern ({key, op, value, kind, strength}); nur kind !== 'filter' formt die Welt.
    function shape(conds) {
      const weights = (conds || []).filter(c => c.kind !== 'filter');
      const stars = c => Math.min(3, Math.max(1, Math.round(c.strength || 1)));
      const facetStars = {}, groupStars = {};
      for (const c of weights) {
        const f = facets.find(x => x.key === c.key); if (!f) continue;
        facetStars[f.key] = (facetStars[f.key] || 0) + stars(c);
        if (f.group) groupStars[f.group] = (groupStars[f.group] || 0) + stars(c);
      }
      const w = facets.map(f => {
        const ff = 1 + P.facet_boost * (facetStars[f.key] || 0);
        const gf = f.group ? 1 + P.group_boost * (groupStars[f.group] || 0) : 1;
        return f.w * ff * gf;
      });
      const groupFactor = {}; for (const g of Object.keys(groupStars)) groupFactor[g] = 1 + P.group_boost * groupStars[g];
      const facetFactor = {}; for (const k of Object.keys(facetStars)) facetFactor[k] = 1 + P.facet_boost * facetStars[k];
      const virt = weights.map(c => ({ cond: c, w: P.weight_facet * stars(c) }));
      // Anteile für die Anzeige: wie viel der Welt jede Gruppe und jedes Gewicht jetzt trägt
      const tot = w.reduce((s, x) => s + x, 0) + virt.reduce((s, v) => s + v.w, 0);
      const share = {};
      facets.forEach((f, q) => { const g = f.group || f.key; share[g] = (share[g] || 0) + w[q] / tot; });
      return { w, virt, groupFactor, facetFactor, share, weightShare: virt.reduce((s, v) => s + v.w, 0) / tot };
    }

    // Distanzmatrix der geformten Welt für die Einträge idx (Indizes in list); center: Index des Zentrums (Wunschpunkt)
    function distances(idx, conds, center) {
      const sh = shape(conds), m = idx.length, D = new Float32Array(m * m);
      const sat = sh.virt.map(v => idx.map(i => i === center ? 1 : kb.satisfaction(v.cond, list[i])));
      for (let a = 0; a < m; a++) {
        const i = idx[a];
        for (let b = a + 1; b < m; b++) {
          const j = idx[b]; let num = 0, den = 0;
          for (let q = 0; q < F; q++) { const d = M[q][i * CAP + j]; if (d === d) { num += sh.w[q] * d; den += sh.w[q]; } else if (MISS > 0) { num += MISS * sh.w[q] * facets[q].expected; den += MISS * sh.w[q]; } }
          for (let v = 0; v < sh.virt.length; v++) { num += sh.virt[v].w * Math.abs(sat[v][a] - sat[v][b]); den += sh.virt[v].w; }
          const d = den > 0 ? num / den : 1;
          D[a * m + b] = d; D[b * m + a] = d;
        }
      }
      return { D, m, shape: sh };
    }

    return { params: P, facets, list, get n() { return n; }, CAP, add, update, shape, distances, matrix: M };
  }

  // ---------- Lage ----------
  // Klassische MDS (zwei Hauptachsen per Potenziteration, deterministisch)
  function mds(D, m) {
    const B = new Float64Array(m * m), rm = new Float64Array(m); let gm = 0;
    for (let i = 0; i < m; i++) { for (let j = 0; j < m; j++) { const v = D[i * m + j] ** 2; B[i * m + j] = v; rm[i] += v; } gm += rm[i]; rm[i] /= m; }
    gm /= m * m;
    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) B[i * m + j] = -0.5 * (B[i * m + j] - rm[i] - rm[j] + gm);
    const vecs = [], vals = [];
    for (let k = 0; k < 2; k++) {
      let v = new Float64Array(m).map((_, i) => Math.sin(i * 1.7 + k * 3.1) + 0.3), lam = 0;
      for (let it = 0; it < 150; it++) {
        const w = new Float64Array(m);
        for (let i = 0; i < m; i++) { let s = 0; const o = i * m; for (let j = 0; j < m; j++) s += B[o + j] * v[j]; w[i] = s; }
        for (const pv of vecs) { let dot = 0; for (let i = 0; i < m; i++) dot += w[i] * pv[i]; for (let i = 0; i < m; i++) w[i] -= dot * pv[i]; }
        let nr = 0; for (let i = 0; i < m; i++) nr += w[i] * w[i]; nr = Math.sqrt(nr) || 1; lam = nr;
        for (let i = 0; i < m; i++) v[i] = w[i] / nr;
      }
      vecs.push(v); vals.push(lam);
    }
    const X = new Float64Array(2 * m);
    for (let i = 0; i < m; i++) { X[2 * i] = vecs[0][i] * Math.sqrt(vals[0]); X[2 * i + 1] = vecs[1][i] * Math.sqrt(vals[1]); }
    return X;
  }

  // Nachbarschafts-Einbettung (t-SNE nach van der Maaten und Hinton 2008, exakt, für einige hundert Einträge):
  // optimiert genau das, was die Karte zeigen soll, nämlich wer neben wem liegt. Start aus X0 (MDS oder bisherige Welt).
  // o: {perplexity, iters, exaggerate (Iterationen mit Überhöhung, 0 beim Weiterrechnen aus einer bestehenden Welt)}
  function neighbourEmbed(D, m, X0, o) {
    o = Object.assign({ perplexity: 10, iters: 400, exaggerate: 100, rate: 200 }, o || {});
    const Pm = new Float64Array(m * m), logU = Math.log(o.perplexity);
    for (let i = 0; i < m; i++) {
      let lo = 0, hi = Infinity, beta = 1;
      for (let t = 0; t < 50; t++) {
        let s = 0, sd = 0;
        for (let j = 0; j < m; j++) { if (j === i) continue; const d2 = D[i * m + j] * D[i * m + j], p = Math.exp(-d2 * beta); s += p; sd += d2 * p; }
        const H = Math.log(s || 1e-300) + beta * sd / (s || 1e-300);
        if (Math.abs(H - logU) < 1e-4) break;
        if (H > logU) { lo = beta; beta = hi === Infinity ? beta * 2 : (beta + hi) / 2; } else { hi = beta; beta = (beta + lo) / 2; }
      }
      let s = 0; for (let j = 0; j < m; j++) if (j !== i) { Pm[i * m + j] = Math.exp(-D[i * m + j] * D[i * m + j] * beta); s += Pm[i * m + j]; }
      for (let j = 0; j < m; j++) Pm[i * m + j] /= (s || 1);
    }
    const Ps = new Float64Array(m * m);
    for (let i = 0; i < m; i++) for (let j = 0; j < m; j++) Ps[i * m + j] = Math.max((Pm[i * m + j] + Pm[j * m + i]) / (2 * m), 1e-12);
    // Start: X0 auf kleine Streuung bringen (t-SNE erwartet Abstände um 1)
    const X = Float64Array.from(X0); let mx = 0, my = 0;
    for (let i = 0; i < m; i++) { mx += X[2 * i]; my += X[2 * i + 1]; } mx /= m; my /= m;
    let r = 0; for (let i = 0; i < m; i++) r += (X[2 * i] - mx) ** 2 + (X[2 * i + 1] - my) ** 2; r = Math.sqrt(r / m) || 1;
    const s0 = o.warm ? Math.sqrt(m) * 0.25 / r : 1e-4 * 100 / r;
    for (let i = 0; i < m; i++) { X[2 * i] = (X[2 * i] - mx) * s0; X[2 * i + 1] = (X[2 * i + 1] - my) * s0; }
    const V = new Float64Array(2 * m), G = new Float64Array(2 * m).fill(1), Q = new Float64Array(m * m);
    for (let it = 0; it < o.iters; it++) {
      const ex = it < o.exaggerate ? 4 : 1, mom = it < 250 && !o.warm ? 0.5 : 0.8;
      let Z = 0;
      for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) {
        const dx = X[2 * i] - X[2 * j], dy = X[2 * i + 1] - X[2 * j + 1], q = 1 / (1 + dx * dx + dy * dy);
        Q[i * m + j] = q; Q[j * m + i] = q; Z += 2 * q;
      }
      for (let i = 0; i < m; i++) {
        let gx = 0, gy = 0;
        for (let j = 0; j < m; j++) { if (i === j) continue; const q = Q[i * m + j], c = (ex * Ps[i * m + j] - q / Z) * q; gx += c * (X[2 * i] - X[2 * j]); gy += c * (X[2 * i + 1] - X[2 * j + 1]); }
        gx *= 4; gy *= 4;
        // Gains wie im Original
        for (const [k, g] of [[2 * i, gx], [2 * i + 1, gy]]) {
          G[k] = Math.sign(g) !== Math.sign(V[k]) ? G[k] + 0.2 : Math.max(0.01, G[k] * 0.8);
          V[k] = mom * V[k] - o.rate * G[k] * g;
        }
      }
      for (let k = 0; k < 2 * m; k++) X[k] += V[k];
    }
    return X;
  }

  // k ähnlichste Nachbarn je Eintrag (Indizes 0 … m−1), ohne rechnerische Zwillinge zu bevorzugen
  function neighbourLists(D, m, k) {
    const nn = [];
    for (let i = 0; i < m; i++) {
      const row = []; for (let j = 0; j < m; j++) if (j !== i) row.push(j);
      row.sort((a, b) => D[i * m + a] - D[i * m + b]); nn.push(row.slice(0, k));
    }
    return nn;
  }
  // Maßstab: mittlerer Abstand zum ähnlichsten (nicht identischen) Nachbarn wird spread · Knotenbreite
  function scaleFor(D, m, nn, P) {
    let s = 0, c = 0;
    for (let i = 0; i < m; i++) { const j = nn[i].find(q => D[i * m + q] > 1e-9); if (j != null) { s += D[i * m + j]; c++; } }
    s /= Math.max(1, c);
    return P.spread * span(P) / Math.max(0.01, s);
  }

  // Procrustes: dreht/spiegelt X (2·m) so, dass es möglichst gut auf Y liegt (gleiche Reihenfolge), ohne Maßstab.
  // Danach liegt X[pin] genau auf Y[pin] (das Zentrum bleibt stehen). Ohne Y bleibt X, nur um pin verschoben auf at.
  function align(X, Y, m, pin, at) {
    const out = new Float64Array(2 * m);
    if (Y) {
      let mx = 0, my = 0, nx = 0, ny = 0;
      for (let i = 0; i < m; i++) { mx += X[2 * i]; my += X[2 * i + 1]; nx += Y[2 * i]; ny += Y[2 * i + 1]; }
      mx /= m; my /= m; nx /= m; ny /= m;
      let a = 0, b = 0, c = 0, d = 0; // Kreuzkovarianz
      for (let i = 0; i < m; i++) { const x = X[2 * i] - mx, y = X[2 * i + 1] - my, u = Y[2 * i] - nx, v = Y[2 * i + 1] - ny; a += x * u; b += x * v; c += y * u; d += y * v; }
      // beste Drehung und beste Drehspiegelung vergleichen
      const tr = Math.atan2(b - c, a + d), sr = (a + d) * Math.cos(tr) + (b - c) * Math.sin(tr);
      const tf = Math.atan2(b + c, a - d), sf = (a - d) * Math.cos(tf) + (b + c) * Math.sin(tf);
      const flip = sf > sr, t = flip ? tf : tr, co = Math.cos(t), si = Math.sin(t);
      for (let i = 0; i < m; i++) {
        const x = X[2 * i] - mx, y = (flip ? -1 : 1) * (X[2 * i + 1] - my);
        out[2 * i] = co * x - si * y; out[2 * i + 1] = si * x + co * y;
      }
    } else out.set(X);
    if (pin != null && at) { const dx = at[0] - out[2 * pin], dy = at[1] - out[2 * pin + 1]; for (let i = 0; i < m; i++) { out[2 * i] += dx; out[2 * i + 1] += dy; } }
    return out;
  }

  // ---------- Physik ----------
  // state: {m, pos (2·m), vel, anchor (2·m), nn, D, scale, pin, P}
  function createState(D, m, anchor, pos, pin, P, scale, nn) {
    nn = nn || neighbourLists(D, m, P.knn);
    const st = { m, D, nn, anchor, pos: Float64Array.from(pos || anchor), vel: new Float64Array(2 * m), pin, P, scale, iter: 0, settled: false, speed: Infinity, cs: [] };
    // Die Welt ordnet sich um das Zentrum (14.2): Federn vom Zentrum zu seinen center_k ähnlichsten Einträgen.
    // Ruhelänge = erster Ring + Ähnlichkeitsabstand zum Allerähnlichsten · Maßstab, also in der Reihenfolge der Ähnlichkeit.
    if (pin != null && P.center_k > 0) {
      const row = []; for (let j = 0; j < m; j++) if (j !== pin) row.push(j);
      row.sort((a, b) => D[pin * m + a] - D[pin * m + b]);
      const top = row.slice(0, P.center_k), d0 = D[pin * m + top[0]] || 0, d1 = D[pin * m + top[top.length - 1]] || d0;
      // Ringe: der Allerähnlichste liegt direkt am Zentrum, der center_k-te am Rand der Nachbarschaft; dazwischen
      // verteilt nach dem Ähnlichkeitsabstand (Reihenfolge und Verhältnisse bleiben)
      const sp = span(P) + P.gap, r1 = P.shape === 'circle' ? sp : Math.hypot(P.box[0], P.box[1]) * 0.55 + P.gap, r2 = r1 + P.center_ring * sp;
      st.cs = top.map((j, r) => ({ j, t: r1 + (r2 - r1) * (d1 > d0 ? (D[pin * m + j] - d0) / (d1 - d0) : r / Math.max(1, top.length - 1)), k: P.k_center }));
      st.clear = r2 + 1.05 * sp; st.top = new Set(top);   // Fremde bleiben eine volle Knotenbreite hinter dem äußersten Ring
      // Startlage: Gerufene beginnen auf ihrem Ring in ihrer Richtung, Fremde vor dem Kreis (die Anzeige gleitet trotzdem)
      const px = st.pos[2 * pin], py = st.pos[2 * pin + 1];
      const put = (j, r) => { let dx = st.pos[2 * j] - px, dy = st.pos[2 * j + 1] - py, d = Math.hypot(dx, dy);
        if (d < 1e-6) { const t = j * 2.39996; dx = Math.cos(t); dy = Math.sin(t); d = 1; }
        st.pos[2 * j] = px + dx / d * r; st.pos[2 * j + 1] = py + dy / d * r; };
      for (const c of st.cs) put(c.j, c.t);
      for (let j = 0; j < m; j++) if (j !== pin && !st.top.has(j)) { const d = Math.hypot(st.pos[2 * j] - px, st.pos[2 * j + 1] - py); if (d < st.clear) put(j, st.clear); }
    }
    return st;
  }

  // Platzbedarf eines Knotens (Mittelpunktsabstand, ab dem sich zwei nicht berühren), ohne bzw. mit Mindestabstand
  const span = P => P.shape === 'circle' ? 2 * P.radius : P.box[0];
  // Überlappende Kreise (Durchmesser dia), über ein Gitter; Rückgabe [[i, j, überlappung, dx, dy, d], …]
  function circlePairs(pos, m, dia, active, tol) {
    tol = tol || 1e-9;
    const cell = dia, grid = new Map(), out = [];
    for (let i = 0; i < m; i++) {
      if (active && !active[i]) continue;
      const gx = Math.floor(pos[2 * i] / cell), gy = Math.floor(pos[2 * i + 1] / cell);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
        const cl = grid.get((gx + ox) + ',' + (gy + oy)); if (!cl) continue;
        for (const j of cl) {
          const dx = pos[2 * i] - pos[2 * j], dy = pos[2 * i + 1] - pos[2 * j + 1], d = Math.hypot(dx, dy);
          if (d < dia - tol) out.push([j, i, dia - d, dx, dy, d]);
        }
      }
      const key = gx + ',' + gy; if (!grid.has(key)) grid.set(key, []); grid.get(key).push(i);
    }
    return out;
  }
  // Kreise radial auseinanderschieben (entlang der Verbindungslinie); das Zentrum bewegt sich nicht
  function resolveCircles(st, dia, passes) {
    const pos = st.pos;
    for (let p = 0; p < passes; p++) {
      // Toleranz 0,5 im Mindestabstand: winzige Rundungsreste lösen sonst Kaskaden in der Legalisierung aus
      const pairs = circlePairs(pos, st.m, dia, st.active, 0.5);
      if (!pairs.length) return 0;
      for (const [i, j] of pairs) {
        let dx = pos[2 * j] - pos[2 * i], dy = pos[2 * j + 1] - pos[2 * i + 1], d = Math.hypot(dx, dy);
        if (d >= dia) continue;
        if (d < 1e-6) { const t = (i * 7 + j * 13) * 2.39996; dx = Math.cos(t); dy = Math.sin(t); d = 1; }
        const o = (dia - Math.hypot(pos[2 * j] - pos[2 * i], pos[2 * j + 1] - pos[2 * i + 1])) + 0.6;
        const wi = i === st.pin ? 0 : (j === st.pin ? 1 : 0.5), wj = j === st.pin ? 0 : (i === st.pin ? 1 : 0.5);
        pos[2 * i] -= dx / d * o * wi; pos[2 * i + 1] -= dy / d * o * wi;
        pos[2 * j] += dx / d * o * wj; pos[2 * j + 1] += dy / d * o * wj;
      }
    }
    return circlePairs(pos, st.m, dia, st.active, 0.5).length;
  }

  // Überlappende Paare (Rechtecke box + gap/2 rundum), über ein Gitter; Rückgabe [[i, j, ox, oy], …]
  function overlapPairs(pos, m, bw, bh, active) {
    const cell = Math.max(bw, bh), grid = new Map(), out = [];
    for (let i = 0; i < m; i++) {
      if (active && !active[i]) continue;
      const gx = Math.floor(pos[2 * i] / cell), gy = Math.floor(pos[2 * i + 1] / cell);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
        const cl = grid.get((gx + ox) + ',' + (gy + oy)); if (!cl) continue;
        for (const j of cl) {
          const dx = pos[2 * i] - pos[2 * j], dy = pos[2 * i + 1] - pos[2 * j + 1];
          const px = bw - Math.abs(dx), py = bh - Math.abs(dy);
          if (px > 1e-9 && py > 1e-9) out.push([j, i, px, py, dx, dy]);
        }
      }
      const key = gx + ',' + gy; if (!grid.has(key)) grid.set(key, []); grid.get(key).push(i);
    }
    return out;
  }

  // Kollision auflösen (Projektion entlang der kleineren Überlappung); das Zentrum (pin) bewegt sich nicht
  function resolve(st, bw, bh, passes) {
    const pos = st.pos;
    for (let p = 0; p < passes; p++) {
      const pairs = overlapPairs(pos, st.m, bw, bh, st.active);
      if (!pairs.length) return 0;
      for (const [i, j, px, py, dx0, dy0] of pairs) {
        // aktueller Abstand (kann sich in diesem Durchgang schon geändert haben)
        let dx = pos[2 * j] - pos[2 * i], dy = pos[2 * j + 1] - pos[2 * i + 1];
        const ox = bw - Math.abs(dx), oy = bh - Math.abs(dy); if (ox <= 0 || oy <= 0) continue;
        const wi = i === st.pin ? 0 : (j === st.pin ? 1 : 0.5), wj = j === st.pin ? 0 : (i === st.pin ? 1 : 0.5);
        if (ox / bw < oy / bh) { // horizontal trennen
          const s = (dx === 0 ? ((i < j) ? 1 : -1) : Math.sign(dx)) * (ox + 1e-6);
          pos[2 * i] -= s * wi; pos[2 * j] += s * wj;
        } else {
          const s = (dy === 0 ? ((i < j) ? 1 : -1) : Math.sign(dy)) * (oy + 1e-6);
          pos[2 * i + 1] -= s * wi; pos[2 * j + 1] += s * wj;
        }
      }
    }
    return overlapPairs(pos, st.m, bw, bh, st.active).length;
  }

  // Legalisieren: vom Zentrum nach außen setzt jeder Knoten sich an die nächste freie Stelle (Spirale um seinen Platz).
  // Garantiert null Überlappung; im Gleichgewicht verschiebt es nur die wenigen Knoten, die noch berühren.
  function legalize(st, bw, bh, dia) {
    const { m, pos } = st, act = st.active, cell = dia || Math.max(bw, bh), grid = new Map();
    const order = []; for (let i = 0; i < m; i++) if (!act || act[i]) order.push(i);
    const px = st.pin != null ? pos[2 * st.pin] : 0, py = st.pin != null ? pos[2 * st.pin + 1] : 0;
    order.sort((a, b) => (a === st.pin ? -1 : b === st.pin ? 1 : Math.hypot(pos[2 * a] - px, pos[2 * a + 1] - py) - Math.hypot(pos[2 * b] - px, pos[2 * b + 1] - py)));
    const free = (x, y) => {
      const gx = Math.floor(x / cell), gy = Math.floor(y / cell);
      for (let ox = -1; ox <= 1; ox++) for (let oy = -1; oy <= 1; oy++) {
        const cl = grid.get((gx + ox) + ',' + (gy + oy)); if (!cl) continue;
        for (const j of cl) {
          if (dia) { if (Math.hypot(x - pos[2 * j], y - pos[2 * j + 1]) < dia - 0.5) return false; }
          else if (bw - Math.abs(x - pos[2 * j]) > 1e-9 && bh - Math.abs(y - pos[2 * j + 1]) > 1e-9) return false;
        }
      }
      return true;
    };
    let moved = 0;
    for (const i of order) {
      let x = pos[2 * i], y = pos[2 * i + 1];
      if (!free(x, y)) {
        const stp = (dia || Math.min(bw, bh)) / 12; let found = false;
        for (let k = 1; k < 4000 && !found; k++) {
          const r = k * stp, na = Math.max(8, Math.ceil(2 * Math.PI * r / stp));
          for (let a = 0; a < na; a++) { const t = a / na * 2 * Math.PI, cx = x + r * Math.cos(t), cy = y + r * Math.sin(t) * (dia ? 1 : bh / bw);
            if (free(cx, cy)) { x = cx; y = cy; found = true; break; } }
        }
        moved++;
      }
      pos[2 * i] = x; pos[2 * i + 1] = y;
      const key = Math.floor(x / cell) + ',' + Math.floor(y / cell); if (!grid.has(key)) grid.set(key, []); grid.get(key).push(i);
    }
    return moved;
  }

  // Ein Schritt (oder mehrere); Rückgabe: true, wenn Gleichgewicht erreicht
  function step(st, iters) {
    const { m, pos, vel, anchor, nn, D, P, scale } = st;
    const bw = P.box[0] + P.gap, bh = P.box[1] + P.gap, circ = P.shape === 'circle', dia = 2 * P.radius + P.gap;
    const act = st.active;
    for (let it = 0; it < (iters || 1); it++) {
      const fx = new Float64Array(m), fy = new Float64Array(m);
      for (let i = 0; i < m; i++) {
        if (act && !act[i]) continue;
        // vom Zentrum gerufene Einträge hängen nur noch schwach an ihrem Platz in der Welt
        const ka = st.top && st.top.has(i) ? P.k_anchor * P.called_anchor : P.k_anchor;
        fx[i] += ka * (anchor[2 * i] - pos[2 * i]);
        fy[i] += ka * (anchor[2 * i + 1] - pos[2 * i + 1]);
        const L = nn[i];
        for (let r = 0; r < L.length; r++) {
          const j = L[r]; if (act && !act[j]) continue;
          // Beziehungen zum Zentrum regeln allein die Zentrumsfedern (sonst ziehen Nachbarn des Zentrums sich an es heran
          // und überholen Ähnlichere)
          if (st.cs.length && (i === st.pin || j === st.pin)) continue;
          const dx = pos[2 * j] - pos[2 * i], dy = pos[2 * j + 1] - pos[2 * i + 1];
          // Ruhelänge nie kürzer als ein Knoten breit ist, sonst zieht die Feder gegen die Kollision
          const d = Math.hypot(dx, dy) || 0.01, t = Math.max(D[i * m + j] * scale, span(P) + P.gap);
          const k = P.k_spring * Math.exp(-r / P.spring_falloff) * 0.5;
          const f = k * (d - t) / d;
          fx[i] += dx * f; fy[i] += dy * f; fx[j] -= dx * f; fy[j] -= dy * f;
          // Anziehung untereinander: ähnliche Nachbarn ziehen sich bis zur Berührung an, stoßen aber nicht ab
          // (Stärke nach Ähnlichkeit); so ballen sich Inseln, zwischen Regionen bleibt Leere
          if (P.k_attract > 0) { const ta = span(P) + P.gap; if (d > ta) { const fa = P.k_attract * (1 - D[i * m + j]) * Math.exp(-r / P.spring_falloff) * (d - ta) / d * 0.5;
            fx[i] += dx * fa; fy[i] += dy * fa; fx[j] -= dx * fa; fy[j] -= dy * fa; } }
        }
      }
      // Federn vom Zentrum zu seinen ähnlichsten Einträgen (nur der Eintrag bewegt sich, das Zentrum steht)
      if (st.pin != null) for (const c of st.cs) {
        const j = c.j; if (act && !act[j]) continue;
        const dx = pos[2 * j] - pos[2 * st.pin], dy = pos[2 * j + 1] - pos[2 * st.pin + 1], d = Math.hypot(dx, dy) || 0.01;
        const f = c.k * (d - c.t) / d; fx[j] -= dx * f; fy[j] -= dy * f;
      }
      // Wer nicht zu den ähnlichsten gehört, weicht aus der Nachbarschaft des Zentrums nach außen aus
      if (st.pin != null && st.clear) for (let j = 0; j < m; j++) {
        if (j === st.pin || st.top.has(j) || (act && !act[j])) continue;
        const dx = pos[2 * j] - pos[2 * st.pin], dy = pos[2 * j + 1] - pos[2 * st.pin + 1], d = Math.hypot(dx, dy) || 0.01;
        if (d < st.clear) { const f = P.k_center * (st.clear - d) / d; fx[j] += dx * f; fy[j] += dy * f; }
      }
      // weiche Kollision: überlappende Knoten stoßen sich entlang der kleineren Überlappung ab (wie Murmeln)
      if (circ) for (const [i, j, o, dx, dy, d0] of circlePairs(pos, m, dia, act)) {
        let ux = dx, uy = dy, d = d0; if (d < 1e-6) { const t = (i * 7 + j * 13) * 2.39996; ux = Math.cos(t); uy = Math.sin(t); d = 1; }
        const f = o * P.k_collide / d; fx[j] += ux * f; fy[j] += uy * f; fx[i] -= ux * f; fy[i] -= uy * f;
      }
      else for (const [i, j, px, py, dx, dy] of overlapPairs(pos, m, bw, bh, act)) {
        if (px / bw < py / bh) { const s = (dx === 0 ? (i < j ? -1 : 1) : Math.sign(dx)) * px * P.k_collide; fx[j] += s; fx[i] -= s; }
        else { const s = (dy === 0 ? (i < j ? -1 : 1) : Math.sign(dy)) * py * P.k_collide; fy[j] += s; fy[i] -= s; }
      }
      let vmax = 0;
      for (let i = 0; i < m; i++) {
        if (i === st.pin || (act && !act[i])) { vel[2 * i] = vel[2 * i + 1] = 0; continue; }
        let vx = (vel[2 * i] + fx[i]) * P.damping, vy = (vel[2 * i + 1] + fy[i]) * P.damping;
        const sp = Math.hypot(vx, vy), cap = span(P) * 0.5; if (sp > cap) { vx *= cap / sp; vy *= cap / sp; }
        vel[2 * i] = vx; vel[2 * i + 1] = vy; pos[2 * i] += vx; pos[2 * i + 1] += vy;
        vmax = Math.max(vmax, Math.hypot(vx, vy));
      }
      st.iter++; st.speed = vmax;
      if (st.iter > 40 && vmax < P.rest_speed) { st.settled = true; break; }
      if (st.iter >= P.max_iter) { st.settled = true; break; }
    }
    if (st.settled) {
      if (circ) { st.preOverlaps = resolveCircles(st, dia, 200); st.legalized = legalize(st, 0, 0, dia); }
      else { resolve(st, bw, bh, 30); st.legalized = legalize(st, bw, bh); }
      st.overlaps = countOverlaps(pos, m, P, act);
    }
    return st.settled;
  }
  function settle(st) { while (!step(st, 50)); return st; }

  // ---------- Messen ----------
  // Überlappungen der sichtbaren Knotenflächen (ohne Mindestabstand)
  // spec: Parameter der Welt ({shape, radius, box}) oder ein Rechteck [Breite, Höhe]
  function countOverlaps(pos, m, spec, active) {
    if (!Array.isArray(spec) && spec.shape === 'circle') return circlePairs(pos, m, 2 * spec.radius, active).length;
    const box = Array.isArray(spec) ? spec : spec.box; return overlapPairs(pos, m, box[0], box[1], active).length;
  }

  // Erhalt der Reihenfolge nach Ähnlichkeit: Trefferquote der k ähnlichsten unter den k nächsten auf der Karte
  // (Mittel über alle Einträge) und Spearman-Rangkorrelation über die s ähnlichsten je Eintrag.
  function orderStats(D, m, pos, o) {
    o = o || {}; const ks = o.ks || [4, 8], s = o.s || 20, act = o.active;
    const idx = []; for (let i = 0; i < m; i++) if (!act || act[i]) idx.push(i);
    const rec = Object.fromEntries(ks.map(k => [k, 0])); let rho = 0;
    const rank = arr => { const r = new Array(arr.length); arr.map((v, i) => [v, i]).sort((a, b) => a[0] - b[0]).forEach(([, i], q) => r[i] = q); return r; };
    for (const i of idx) {
      const others = idx.filter(j => j !== i);
      const bySim = others.slice().sort((a, b) => D[i * m + a] - D[i * m + b]);
      const geo = j => Math.hypot(pos[2 * j] - pos[2 * i], pos[2 * j + 1] - pos[2 * i + 1]);
      const byMap = others.slice().sort((a, b) => geo(a) - geo(b));
      for (const k of ks) { const A = new Set(bySim.slice(0, k)); let h = 0; for (const j of byMap.slice(0, k)) if (A.has(j)) h++; rec[k] += h / k; }
      const top = bySim.slice(0, s), r1 = rank(top.map(j => D[i * m + j])), r2 = rank(top.map(geo));
      let d2 = 0; for (let q = 0; q < top.length; q++) d2 += (r1[q] - r2[q]) ** 2;
      rho += 1 - 6 * d2 / (top.length * (top.length ** 2 - 1));
    }
    const out = { n: idx.length, rho: rho / idx.length };
    for (const k of ks) out['recall' + k] = rec[k] / idx.length;
    return out;
  }

  // ---------- Ganze Welt bauen ----------
  // Schritt 1, Lage (teuer, nur wenn sich Gewichte, Filter oder Einträge ändern):
  // world: createWorld; o: {idx (aktive Einträge), conds, center (Index in world.list), prev (Map id → [x, y]),
  //   poles: (i) => [ax, ay] in −1 … 1 oder null}
  // o.reuse: base einer früheren layout() mit denselben Einträgen und Gewichten (gleiche Welt, nur neu ausgerichtet)
  function layout(world, o) {
    const P = world.params, idx = o.idx, m = idx.length;
    const cpos = idx.indexOf(o.center);
    if (o.reuse && o.reuse.m === m) return alignLayout(world, o, o.reuse);
    const { D, shape } = world.distances(idx, o.conds || [], o.center);
    const nn = neighbourLists(D, m, P.knn);
    const scale = scaleFor(D, m, nn, P);
    // Anker: Lage gestreckt, so dass ihre Fläche zum Platzbedarf gleich großer Knoten passt (sonst drückt die
    // Kollision alles gegen die Anker). Die Federn zwischen Nachbarn halten die Ähnlichkeitsabstände (scale).
    let X = mds(D, m);
    if (P.embed === 'neighbours') {
      let warm = null;
      if (P.warm_iters > 0 && o.prev && o.prev.size) { warm = new Float64Array(2 * m); let have = 0;
        for (let a = 0; a < m; a++) { const p = o.prev.get(world.list[idx[a]].id); if (p) { warm[2 * a] = p[0]; warm[2 * a + 1] = p[1]; have++; } else { warm[2 * a] = NaN; } }
        if (have < m * 0.8) warm = null;
        else for (let a = 0; a < m; a++) if (warm[2 * a] !== warm[2 * a]) {
          let b = -1, bd = Infinity; for (let c = 0; c < m; c++) if (c !== a && warm[2 * c] === warm[2 * c] && D[a * m + c] < bd) { bd = D[a * m + c]; b = c; }
          warm[2 * a] = warm[2 * b] + 1; warm[2 * a + 1] = warm[2 * b + 1] + 1; }
      }
      X = warm ? neighbourEmbed(D, m, warm, { perplexity: P.perplexity, iters: P.warm_iters, exaggerate: P.warm_exaggerate, warm: true })
               : neighbourEmbed(D, m, X, { perplexity: P.perplexity, iters: P.embed_iters, exaggerate: 100 });
    }
    { let mx = 0, my = 0; for (let i = 0; i < m; i++) { mx += X[2 * i]; my += X[2 * i + 1]; } mx /= m; my /= m;
      let r2 = 0; for (let i = 0; i < m; i++) r2 += (X[2 * i] - mx) ** 2 + (X[2 * i + 1] - my) ** 2; const rms = Math.sqrt(r2 / m) || 1;
      const cellA = P.shape === 'circle' ? (2 * P.radius + P.gap) ** 2 * 0.9 : (P.box[0] + P.gap) * (P.box[1] + P.gap);
      const need = Math.sqrt(m * cellA * P.room / Math.PI) / Math.SQRT2; // RMS-Radius einer gefüllten Scheibe
      const k = need / rms; for (let i = 0; i < m; i++) { X[2 * i] = (X[2 * i] - mx) * k; X[2 * i + 1] = (X[2 * i + 1] - my) * k; } }
    // Himmelsrichtungen: Anker zum Pol hin verschieben (nicht auf eine Linie ziehen, sonst stauen sich die Knoten dort);
    // die Anordnung untereinander bleibt, die Region rückt als Ganzes Richtung Pol
    if (o.poles) {
      let r2 = 0; for (let i = 0; i < m; i++) r2 += X[2 * i] ** 2 + X[2 * i + 1] ** 2; const A = Math.sqrt(r2 / m);
      for (let a = 0; a < m; a++) { const p = o.poles(idx[a]); if (!p) continue;
        if (p[0] != null) X[2 * a] += P.pole_mix * p[0] * A;
        if (p[1] != null) X[2 * a + 1] += P.pole_mix * p[1] * A; }
    }
    return alignLayout(world, o, { m, D, nn, scale, X, shape });
  }
  // Ausrichten auf die bisherige Welt (Drehung, Spiegelung, Verschiebung): Regionen bleiben Landmarken,
  // das Zentrum bleibt an seinem Ort
  function alignLayout(world, o, base) {
    const { m, D, nn, scale, X, shape } = base, idx = o.idx, cpos = idx.indexOf(o.center);
    let Y = null;
    if (o.prev && o.prev.size) {
      Y = new Float64Array(2 * m); let have = 0; const miss = [];
      for (let a = 0; a < m; a++) { const p = o.prev.get(world.list[idx[a]].id); if (p) { Y[2 * a] = p[0]; Y[2 * a + 1] = p[1]; have++; } else miss.push(a); }
      if (have < 3) Y = null;
      else if (miss.length) { // neue Einträge zählen beim Ausrichten nicht: Platz des ähnlichsten bekannten Eintrags
        for (const a of miss) { let b = -1, bd = Infinity; for (let c = 0; c < m; c++) if (!miss.includes(c) && D[a * m + c] < bd) { bd = D[a * m + c]; b = c; }
          Y[2 * a] = Y[2 * b]; Y[2 * a + 1] = Y[2 * b + 1]; } }
    }
    // das Zentrum bleibt, wo es ist; ein neues Zentrum (Mutant, Ghost) erscheint beim ähnlichsten bekannten Eintrag
    let at = null;
    if (cpos >= 0) at = Y ? [Y[2 * cpos], Y[2 * cpos + 1]] : [0, 0];
    const anchor = align(X, Y, m, cpos >= 0 ? cpos : null, at);
    // Startlage: wo die Knoten gerade sind (gleiten), neue Einträge starten an ihrem Anker
    let start = null;
    if (o.prev && o.prev.size) { start = Float64Array.from(anchor);
      for (let a = 0; a < m; a++) { const p = o.prev.get(world.list[idx[a]].id); if (p) { start[2 * a] = p[0]; start[2 * a + 1] = p[1]; } } }
    return { idx, m, D, nn, scale, anchor, start, shape, center: o.center, base };
  }

  // Schritt 2, Physik (günstig, auch bei einem neuen Zentrum ohne Gewichte): Zentrum fest, Federn, Kollision.
  // L: layout(); center: Index in world.list; pos: Startlage (2·m) oder null; live: nur anlegen, nicht rechnen
  function physics(world, L, center, pos, live) {
    const cpos = L.idx.indexOf(center);
    const st = createState(L.D, L.m, L.anchor, pos || L.start || L.anchor, cpos >= 0 ? cpos : null, world.params, L.scale, L.nn);
    st.idx = L.idx; st.shape = L.shape; st.layout = L;
    if (!live) settle(st);
    return st;
  }

  // Beides in einem Aufruf (Tests, Erstaufbau)
  function build(world, o) { const L = layout(world, o); return physics(world, L, o.center, null, o.live); }

  const api = { DEFAULTS, createWorld, mds, neighbourEmbed, align, neighbourLists, createState, step, settle, resolve, legalize, resolveCircles, circlePairs, layout, physics, build, countOverlaps, orderStats, overlapPairs };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KubunWorld = api;
})(typeof window !== 'undefined' ? window : globalThis);
