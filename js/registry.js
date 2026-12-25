/* Model registry: every model that can touch a ranking, with version, task, licence, cost and MEASURED latency. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  const REGISTRY = [
    { id: "bm25-okapi", task: "lexical_retrieval", version: "own JS port of Okapi BM25 (k1=1.5, b=0.75)", licence: "project (MIT-style)", runtime: "browser CPU", cost_per_1k_calls_usd: 0, enabled: true, owner: "retrieval", fallback: null },
    { id: "tfidf-lsa", task: "embedding", version: "TF-IDF (1-2 grams) + randomized truncated SVD, 96 dims", licence: "project", runtime: "browser CPU", dimensions: 96, cost_per_1k_calls_usd: 0, enabled: true, owner: "retrieval", fallback: null },
    { id: "rrf-fusion", task: "rank_fusion", version: "Cormack et al. 2009, k=60", licence: "n/a (algorithm)", runtime: "browser CPU", cost_per_1k_calls_usd: 0, enabled: true, owner: "retrieval", fallback: null },
    { id: "skill-normaliser-v1", task: "skill_normalisation", version: "rule-based taxonomy, ~70 skills", licence: "project", runtime: "browser CPU", cost_per_1k_calls_usd: 0, enabled: true, owner: "ingestion", fallback: null },
    { id: "feature-reranker-v1", task: "reranker", version: "5 weighted subscores + logistic calibration", licence: "project", runtime: "browser CPU", cost_per_1k_calls_usd: 0, enabled: true, owner: "ranking", fallback: null },
    { id: "pdfjs-3.11", task: "pdf_text_extraction", version: "pdf.js 3.11.174", licence: "Apache-2.0", runtime: "browser CPU", cost_per_1k_calls_usd: 0, enabled: true, owner: "ingestion", fallback: "pdf_unreadable flag" },
    { id: "mammoth-1.x", task: "docx_text_extraction", version: "mammoth (browser build)", licence: "BSD-2-Clause", runtime: "browser CPU", cost_per_1k_calls_usd: 0, enabled: true, owner: "ingestion", fallback: null },
    { id: "ocr", task: "ocr", version: "NOT included in the browser build", licence: "-", runtime: "-", cost_per_1k_calls_usd: 0, enabled: false, owner: "ingestion", fallback: "scanned PDFs are flagged for human review", status: "not implemented" },
    { id: "neural-embedder", task: "embedding", version: "e.g. transformers.js MiniLM", licence: "-", runtime: "-", cost_per_1k_calls_usd: 0, enabled: false, owner: "retrieval", fallback: "tfidf-lsa", status: "planned, not implemented" },
  ];
  const lat = {};
  const byId = Object.fromEntries(REGISTRY.map((m) => [m.id, m]));
  function record(id, ms) { (lat[id] = lat[id] || []).push(ms); if (lat[id].length > 5000) lat[id].splice(0, 1000); }
  function timed(id, fn) { const t = ATS.util.now(); try { return fn(); } finally { record(id, ATS.util.now() - t); } }
  function list() {
    return REGISTRY.map((m) => {
      const l = lat[m.id] || [];
      return { ...m, calls_observed: l.length, p50_latency_ms: l.length ? +ATS.util.pct(l, 0.5).toFixed(3) : null, p95_latency_ms: l.length ? +ATS.util.pct(l, 0.95).toFixed(3) : null };
    });
  }
  ATS.registry = { REGISTRY, record, timed, list, get: (id) => byId[id], reset: () => { for (const k in lat) delete lat[k]; } };
})(typeof window !== "undefined" ? window : globalThis);
