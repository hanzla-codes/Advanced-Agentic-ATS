/* Hybrid retrieval: BM25 (lexical) + dense (TF-IDF -> randomized-SVD "LSA" embeddings) fused with
   Reciprocal Rank Fusion. Everything is plain JavaScript; no libraries. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  const { sha256hex, rng } = ATS.util, SK = ATS.skills, REG = ATS.registry;
  const STOP = new Set("a an the and or of in on for to with at by from is are was were be as it that this we you our your their have has had will can may must should not more than using use used work working experience years year".split(" "));
  const LSA_DIMS = 96;

  function tokenize(text) { return (text.toLowerCase().match(/[a-z0-9][a-z0-9+#.]*[a-z0-9+#]|[a-z0-9]/g) || []).filter((t) => !STOP.has(t)); }

  // ---------------------------------------------------------------- BM25 (Okapi, as rank_bm25)
  class BM25 {
    constructor(tokenLists, k1 = 1.5, b = 0.75, eps = 0.25) {
      this.k1 = k1; this.b = b; this.n = tokenLists.length;
      this.dl = tokenLists.map((t) => t.length); this.avgdl = this.dl.reduce((a, c) => a + c, 0) / (this.n || 1);
      this.post = new Map();
      tokenLists.forEach((toks, i) => { const tf = new Map(); toks.forEach((t) => tf.set(t, (tf.get(t) || 0) + 1)); for (const [t, f] of tf) { if (!this.post.has(t)) this.post.set(t, []); this.post.get(t).push([i, f]); } });
      this.idf = new Map(); let sum = 0; const neg = [];
      for (const [t, p] of this.post) { const v = Math.log(this.n - p.length + 0.5) - Math.log(p.length + 0.5); this.idf.set(t, v); sum += v; if (v < 0) neg.push(t); }
      const floor = eps * (sum / (this.post.size || 1)); neg.forEach((t) => this.idf.set(t, floor));
    }
    scores(queryTokens) {
      const s = new Float64Array(this.n);
      for (const q of queryTokens) {
        const p = this.post.get(q); if (!p) continue; const idf = this.idf.get(q);
        for (const [i, f] of p) s[i] += idf * (f * (this.k1 + 1)) / (f + this.k1 * (1 - this.b + this.b * this.dl[i] / this.avgdl));
      }
      return s;
    }
  }

  // ---------------------------------------------------------------- TF-IDF (sklearn-like: sublinear tf, smooth idf, l2)
  function terms(text) {
    const toks = text.toLowerCase().match(/[a-z0-9_+#.]{2,}/g) || [], out = toks.slice();
    for (let i = 0; i + 1 < toks.length; i++) out.push(toks[i] + " " + toks[i + 1]);
    return out;
  }
  class Tfidf {
    constructor(texts, maxDfFrac) {
      const n = texts.length, df = new Map(), docs = texts.map((t) => { const c = new Map(); terms(t).forEach((x) => c.set(x, (c.get(x) || 0) + 1)); return c; });
      docs.forEach((c) => { for (const k of c.keys()) df.set(k, (df.get(k) || 0) + 1); });
      this.vocab = new Map(); this.idf = [];
      const maxDf = maxDfFrac * n;
      for (const [t, d] of df) if (d <= maxDf) { this.vocab.set(t, this.vocab.size); this.idf.push(Math.log((1 + n) / (1 + d)) + 1); }
      this.rows = docs.map((c) => this._vec(c));
    }
    _vec(counts) {
      const idx = [], val = []; let norm = 0;
      for (const [t, f] of counts) { const j = this.vocab.get(t); if (j === undefined) continue; const v = (1 + Math.log(f)) * this.idf[j]; idx.push(j); val.push(v); norm += v * v; }
      norm = Math.sqrt(norm) || 1; return { idx, val: val.map((v) => v / norm) };
    }
    transform(text) { const c = new Map(); terms(text).forEach((x) => c.set(x, (c.get(x) || 0) + 1)); return this._vec(c); }
  }

  // ---------------------------------------------------------------- randomized truncated SVD (LSA)
  function jacobiEigen(Ain, n) {
    const A = Float64Array.from(Ain), V = new Float64Array(n * n); for (let i = 0; i < n; i++) V[i * n + i] = 1;
    for (let sweep = 0; sweep < 60; sweep++) {
      let off = 0; for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += A[p * n + q] ** 2;
      if (off < 1e-20) break;
      for (let p = 0; p < n - 1; p++) for (let q = p + 1; q < n; q++) {
        const apq = A[p * n + q]; if (Math.abs(apq) < 1e-15) continue;
        const theta = (A[q * n + q] - A[p * n + p]) / (2 * apq), t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1)), c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < n; k++) { const akp = A[k * n + p], akq = A[k * n + q]; A[k * n + p] = c * akp - s * akq; A[k * n + q] = s * akp + c * akq; }
        for (let k = 0; k < n; k++) { const apk = A[p * n + k], aqk = A[q * n + k]; A[p * n + k] = c * apk - s * aqk; A[q * n + k] = s * apk + c * aqk; }
        for (let k = 0; k < n; k++) { const vkp = V[k * n + p], vkq = V[k * n + q]; V[k * n + p] = c * vkp - s * vkq; V[k * n + q] = s * vkp + c * vkq; }
      }
    }
    const order = [...Array(n).keys()].sort((a, b) => A[b * n + b] - A[a * n + a]);
    return { values: order.map((i) => A[i * n + i]), vectors: order.map((i) => { const v = new Float64Array(n); for (let k = 0; k < n; k++) v[k] = V[k * n + i]; return v; }) };
  }
  function mgs(Y, n, k) {                         // orthonormalise the k columns of the n x k matrix Y (row-major) in place
    for (let c = 0; c < k; c++) {
      for (let d = 0; d < c; d++) { let dot = 0; for (let i = 0; i < n; i++) dot += Y[i * k + c] * Y[i * k + d]; for (let i = 0; i < n; i++) Y[i * k + c] -= dot * Y[i * k + d]; }
      let nr = 0; for (let i = 0; i < n; i++) nr += Y[i * k + c] ** 2; nr = Math.sqrt(nr) || 1; for (let i = 0; i < n; i++) Y[i * k + c] /= nr;
    }
  }
  class LSA {
    constructor(rows, V, dims, seed) {
      const n = rows.length, k = Math.max(2, Math.min(dims, n - 1, V - 1)); this.k = k; this.n = n;
      const r = rng(seed), Om = new Float64Array(V * k); for (let i = 0; i < Om.length; i++) Om[i] = r.normal();
      let Y = new Float64Array(n * k);
      const mulA = (M, out, cols) => { out.fill(0); rows.forEach((row, i) => { for (let z = 0; z < row.idx.length; z++) { const j = row.idx[z], v = row.val[z]; for (let c = 0; c < cols; c++) out[i * cols + c] += v * M[j * cols + c]; } }); };
      mulA(Om, Y, k);
      for (let it = 0; it < 2; it++) {
        mgs(Y, n, k);
        const Z = new Float64Array(V * k);
        rows.forEach((row, i) => { for (let z = 0; z < row.idx.length; z++) { const j = row.idx[z], v = row.val[z]; for (let c = 0; c < k; c++) Z[j * k + c] += v * Y[i * k + c]; } });
        mulA(Z, Y, k);
      }
      mgs(Y, n, k); this.Q = Y;
      // G = Q^T (A A^T) Q   (k x k)  -- A A^T is n x n
      const AAt = new Float64Array(n * n), post = new Map();
      rows.forEach((row, i) => row.idx.forEach((j, z) => { if (!post.has(j)) post.set(j, []); post.get(j).push([i, row.val[z]]); }));
      for (const p of post.values()) for (let a = 0; a < p.length; a++) for (let b = a; b < p.length; b++) { const v = p[a][1] * p[b][1]; AAt[p[a][0] * n + p[b][0]] += v; if (a !== b) AAt[p[b][0] * n + p[a][0]] += v; }
      const T = new Float64Array(n * k);                 // T = AAt Q
      for (let i = 0; i < n; i++) for (let m = 0; m < n; m++) { const a = AAt[i * n + m]; if (a) for (let c = 0; c < k; c++) T[i * k + c] += a * Y[m * k + c]; }
      const G = new Float64Array(k * k);
      for (let i = 0; i < n; i++) for (let c = 0; c < k; c++) { const q = Y[i * k + c]; if (q) for (let d = 0; d < k; d++) G[c * k + d] += q * T[i * k + d]; }
      const eig = jacobiEigen(G, k); this.sigma = eig.values.map((l) => Math.sqrt(Math.max(l, 0)));
      this.QU = new Float64Array(n * k);                 // Q U
      for (let i = 0; i < n; i++) for (let d = 0; d < k; d++) { let s = 0; for (let c = 0; c < k; c++) s += Y[i * k + c] * eig.vectors[d][c]; this.QU[i * k + d] = s; }
      this.post = post;                                  // term -> [(doc, value)] for fast folding-in
    }
    docEmbedding(i) { const e = new Float64Array(this.k); for (let d = 0; d < this.k; d++) e[d] = this.QU[i * this.k + d] * this.sigma[d]; return this._norm(e); }
    fold(vec) {                                           // embed a query / new document: (s^T Q U) / sigma, s_i = A_i . vec
      const s = new Float64Array(this.n);
      vec.idx.forEach((j, z) => { const p = this.post.get(j); if (p) for (const [i, v] of p) s[i] += v * vec.val[z]; });
      const e = new Float64Array(this.k);
      for (let i = 0; i < this.n; i++) if (s[i]) for (let d = 0; d < this.k; d++) e[d] += s[i] * this.QU[i * this.k + d];
      for (let d = 0; d < this.k; d++) e[d] = this.sigma[d] > 1e-9 ? e[d] / this.sigma[d] : 0;
      return this._norm(e);
    }
    _norm(e) { let n = 0; for (const x of e) n += x * x; n = Math.sqrt(n); if (n) for (let i = 0; i < e.length; i++) e[i] /= n; return e; }
  }

  // ---------------------------------------------------------------- RRF
  function rrf(rankings, k = 60) {
    const score = new Map(), ranks = new Map();
    rankings.forEach((lst, li) => lst.forEach((d, r) => { score.set(d, (score.get(d) || 0) + 1 / (k + r + 1)); if (!ranks.has(d)) ranks.set(d, {}); ranks.get(d)[li] = r + 1; }));
    return [...score].map(([d, s]) => [d, s, ranks.get(d)]).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  }

  // ---------------------------------------------------------------- hybrid index
  class HybridIndex {
    constructor() { this.ids = []; this.meta = {}; this.version = "empty"; this.denseModelId = "tfidf-lsa"; this._q = new Map(); }
    build(docs) {
      this.ids = docs.map((d) => d.id); this.pos = new Map(this.ids.map((d, i) => [d, i])); this.meta = Object.fromEntries(docs.map((d) => [d.id, d.meta || {}]));
      this._q = new Map();
      this.version = "idx-" + sha256hex(docs.slice().sort((a, b) => (a.id < b.id ? -1 : 1)).map((d) => d.id + ":" + d.text.length + ":" + sha256hex(d.text).slice(0, 8)).join("|")).slice(0, 10);
      if (!docs.length) { this._bm25 = this._tf = this._lsa = null; this.emb = []; this.tokens = []; return this; }
      this.tokens = docs.map((d) => tokenize(d.text)); this._bm25 = new BM25(this.tokens);
      this._tf = new Tfidf(docs.map((d) => SK.expandText(d.text)), docs.length >= 20 ? 0.9 : 1.0);
      this._lsa = new LSA(this._tf.rows, this._tf.vocab.size, LSA_DIMS, 7);
      this.emb = docs.map((_, i) => this._lsa.docEmbedding(i));
      return this;
    }
    // cheap variants used by the security / counterfactual tests: no refit, new doc is folded into the existing LSA space
    _clone() { const c = new HybridIndex(); Object.assign(c, this); c._q = new Map(); return c; }
    withExtraDoc(doc) { return this._variant(null, doc); }
    withReplacedDoc(id, doc) { return this._variant(id, doc); }
    _variant(removeId, doc) {
      const c = this._clone(); const keep = this.ids.map((_, i) => i).filter((i) => this.ids[i] !== removeId);
      c.ids = keep.map((i) => this.ids[i]).concat(doc.id); c.tokens = keep.map((i) => this.tokens[i]).concat([tokenize(doc.text)]);
      const e = this._lsa.fold(this._tf.transform(SK.expandText(doc.text)));
      c.emb = keep.map((i) => this.emb[i]).concat([e]); c.pos = new Map(c.ids.map((d, i) => [d, i]));
      c.meta = { ...this.meta, [doc.id]: doc.meta || {} }; c._bm25 = new BM25(c.tokens); return c;
    }
    _allowed(flt) { if (!flt) return null; const s = new Set(); this.ids.forEach((d) => { if (flt(this.meta[d] || {})) s.add(d); }); return s; }
    embedQuery(q) { if (this._q.has(q)) return this._q.get(q); const e = REG.timed(this.denseModelId, () => this._lsa.fold(this._tf.transform(SK.expandText(q)))); this._q.set(q, e); return e; }
    clearQueryCache() { this._q = new Map(); }
    bm25(q, k, flt) {
      if (!this._bm25) return [];
      const s = REG.timed("bm25-okapi", () => this._bm25.scores(tokenize(q))), allowed = this._allowed(flt);
      const order = [...s.keys()].sort((a, b) => s[b] - s[a] || a - b), out = [];
      for (const i of order) { const d = this.ids[i]; if (allowed && !allowed.has(d)) continue; if (s[i] <= 0) break; out.push([d, s[i]]); if (out.length >= k) break; }
      return out;
    }
    dense(q, k, flt) {
      if (!this.emb || !this.emb.length) return [];
      const qe = this.embedQuery(q), allowed = this._allowed(flt);
      const s = this.emb.map((e) => { let t = 0; for (let d = 0; d < e.length; d++) t += e[d] * qe[d]; return t; });
      const order = s.map((_, i) => i).sort((a, b) => s[b] - s[a] || a - b), out = [];
      for (const i of order) { const d = this.ids[i]; if (allowed && !allowed.has(d)) continue; out.push([d, s[i]]); if (out.length >= k) break; }
      return out;
    }
    similarity(q, id) { const i = this.pos.get(id); if (i === undefined) return 0; const qe = this.embedQuery(q), e = this.emb[i]; let t = 0; for (let d = 0; d < e.length; d++) t += e[d] * qe[d]; return t; }
    hybrid(q, k, flt, rrfK) {
      rrfK = rrfK || ATS.config.rrfK || 60;
      const b = this.bm25(q, k, flt), d = this.dense(q, k, flt);
      const fused = REG.timed("rrf-fusion", () => rrf([b.map((x) => x[0]), d.map((x) => x[0])], rrfK)), bs = new Map(b), ds = new Map(d);
      return fused.slice(0, k).map(([id, s, r]) => ({ id, rrf: s, bm25Rank: r[0] || null, denseRank: r[1] || null, bm25Score: bs.get(id) ?? null, denseScore: ds.get(id) ?? null }));
    }
  }
  ATS.retrieval = { tokenize, BM25, Tfidf, LSA, rrf, HybridIndex };
})(typeof window !== "undefined" ? window : globalThis);
