/* Second-stage ranker: reads the JOB and each shortlisted RESUME together and returns a decomposed, calibrated score. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  ATS.config = ATS.config || {};
  ATS.config.weights = ATS.config.weights || { must_have: 0.40, nice_to_have: 0.10, experience: 0.20, title: 0.10, semantic: 0.20 };
  ATS.config.rrfK = 60; ATS.config.retrieveDepth = 100; ATS.config.rerankDepth = 50;
  ATS.config.maxGraphSteps = 20; ATS.config.maxReplans = 2; ATS.config.maxToolCalls = 200; ATS.config.retentionDays = 180;
  ATS.calibration = ATS.calibration || { a: 6.0, b: -3.0, fitted: false };

  const calibrate = (raw) => 1 / (1 + Math.exp(-(ATS.calibration.a * raw + ATS.calibration.b)));
  const SENIORITY = new Set(["senior", "junior", "lead", "sr", "jr", "i", "ii"]);
  const words = (s) => new Set((s.toLowerCase().match(/[a-z]+/g) || []).filter((w) => !SENIORITY.has(w)));
  function titleOverlap(jobTitle, titles) {
    const jt = words(jobTitle); if (!jt.size || !titles.length) return [0, null];
    let best = 0, which = null;
    for (const t of titles) { const tt = words(t); let inter = 0; jt.forEach((w) => { if (tt.has(w)) inter++; }); const o = inter / jt.size; if (o > best) { best = o; which = t; } }
    return [best, which];
  }
  function scoreCandidate(job, resume, semantic, weights) {
    const w = weights || ATS.config.weights, have = Object.fromEntries(resume.skills.map((s) => [s.canonical, s]));
    const coverage = (req) => {
      const rows = req.map((s) => { const h = have[s]; return { skill: s, found: !!h, weight: h ? h.weight : 0, kind: h ? h.kind : null,
        evidence: h ? { start: h.lineStart, end: h.lineEnd, termStart: h.start, termEnd: h.end, term: h.surface, section: h.section } : null }; });
      return [rows.length ? rows.reduce((a, r) => a + r.weight, 0) / rows.length : 1, rows];
    };
    const [must, mustRows] = coverage(job.mustHave), [nice, niceRows] = coverage(job.niceToHave);
    const yrs = resume.yearsExperience, need = job.minYears || 0, exp = need === 0 ? 1 : Math.min(1, yrs / need);
    const [title, which] = titleOverlap(job.title || "", resume.titles || []);
    const sub = { must_have: must, nice_to_have: nice, experience: exp, title, semantic: Math.max(0, Math.min(1, semantic)) };
    const raw = Object.keys(sub).reduce((a, k) => a + w[k] * sub[k], 0);
    return { raw, calibrated: calibrate(raw), subscores: sub, weights: { ...w }, mustDetail: mustRows, niceDetail: niceRows, years: yrs, minYears: need, matchedTitle: which };
  }
  const FeatureReranker = {
    modelId: "feature-reranker-v1",
    rerank(job, cands, index, queryText, weights) {
      const out = ATS.registry.timed(this.modelId, () => cands.map((c) => ({ ...c, score: scoreCandidate(job, c.resume, index.similarity(queryText, c.id), weights) })));
      return out.sort((a, b) => b.score.raw - a.score.raw || (a.id < b.id ? -1 : 1));
    },
  };
  ATS.rerank = { scoreCandidate, calibrate, FeatureReranker };
})(typeof window !== "undefined" ? window : globalThis);
