/* Agent layer: seven specialised agents under an explicit state machine.
   PLAN -> EXTRACT_JOB -> RETRIEVE -> RERANK -> CRITIC --(thin shortlist)--> PLAN
                                                   +--(ok)--> COMPLIANCE -> EXPLAIN -> DONE
   Guards: max graph steps, max replans, max tool calls. Each transition is checkpointed; each tool call and decision traced.
   No LLM: agents call deterministic tools. That makes them fast, reproducible and immune to prompt injection by construction. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  const SK = ATS.skills, RR = ATS.rerank, REG = ATS.registry, cfg = () => ATS.config;
  const TRANSITIONS = { PLAN: ["EXTRACT_JOB"], EXTRACT_JOB: ["RETRIEVE", "FAILED"], RETRIEVE: ["RERANK", "FAILED"], RERANK: ["CRITIC"], CRITIC: ["PLAN", "COMPLIANCE"], COMPLIANCE: ["EXPLAIN"], EXPLAIN: ["DONE"] };
  class GuardError extends Error {}

  // ---- job description -> structured requirements
  function parseJob(raw, title) {
    if (!title) { const m = raw.match(/^\s*(?:job )?title\s*[:\-]\s*(.+)$/im); title = m ? m[1].trim() : (raw.split("\n").find((l) => l.trim()) || "Untitled role").trim(); }
    const rq = raw.match(/^\s*(required|must[- ]have|requirements?|what you(?:'|’)ll need|minimum qualifications)\b.*$/im);
    const nc = raw.match(/^\s*(preferred|nice[- ]to[- ]have|bonus|plus|good to have|desirable)\b.*$/im);
    const marks = [rq && [rq.index, rq.index + rq[0].length, "req"], nc && [nc.index, nc.index + nc[0].length, "nice"]].filter(Boolean).sort((a, b) => a[0] - b[0]);
    let reqTxt = "", niceTxt = "";
    marks.forEach(([, e, k], i) => { const end = i + 1 < marks.length ? marks[i + 1][0] : raw.length; if (k === "req") reqTxt = raw.slice(e, end); else niceTxt = raw.slice(e, end); });
    let must = [...new Set(SK.findSkills(reqTxt).map((h) => h.canonical))], nice = [...new Set(SK.findSkills(niceTxt).map((h) => h.canonical))].filter((s) => !must.includes(s));
    const warnings = [];
    if (!must.length) { const all = [...new Set(SK.findSkills(raw).map((h) => h.canonical))], half = Math.max(1, Math.floor(all.length / 2)); must = all.slice(0, half); nice = all.slice(half); warnings.push("no 'Required' section found; split skills heuristically"); }
    const y = raw.match(/(\d+)\s*\+?\s*(?:or more\s*)?years/i);
    return { title, mustHave: must, niceToHave: nice, minYears: y ? parseInt(y[1], 10) : 0, warnings };
  }

  class ToolRegistry {
    constructor() { this.tools = {}; this.calls = 0; }
    register(name, fn, doc) { this.tools[name] = { fn, doc }; }
    call(name, trace, args) {
      if (this.calls >= cfg().maxToolCalls) throw new GuardError("tool-call cap reached");
      let last;
      for (let attempt = 1; attempt <= 3; attempt++) {                  // retry transient failures
        try { this.calls++; const t = ATS.util.now(), out = this.tools[name].fn(args); trace("tool", { tool: name, attempt, ms: +(ATS.util.now() - t).toFixed(2) }); return out; }
        catch (e) { if (e instanceof GuardError) throw e; last = e; trace("tool_error", { tool: name, attempt, error: String(e.message).slice(0, 200) }); }
      }
      throw last;
    }
  }

  class Orchestrator {
    constructor(store, index) { this.store = store; this.index = index; this.cache = new Map(); }
    resume(cid) { if (!this.cache.has(cid)) this.cache.set(cid, this.store.getCandidate(cid)); return this.cache.get(cid); }
    tools() {
      const t = new ToolRegistry(), ix = () => this.index;
      t.register("parse_job", (a) => parseJob(a.raw, a.title), "rule-based JD -> structured requirements (skill-normalised)");
      t.register("bm25_search", (a) => ix().bm25(a.query, a.k, a.flt), "lexical retrieval");
      t.register("dense_search", (a) => ix().dense(a.query, a.k, a.flt), "embedding retrieval");
      t.register("fuse_rrf", (a) => ix().hybrid(a.query, a.k, a.flt), "BM25 + dense with RRF");
      t.register("rerank", (a) => RR.FeatureReranker.rerank(a.job, a.cands, ix(), a.q), "decomposed scoring");
      return t;
    }
    run(rankingId, request, resumeFrom) {
      const st = this.store; let seq = resumeFrom ? resumeFrom.seq : 0;
      const state = resumeFrom ? JSON.parse(JSON.stringify(resumeFrom.snapshot)) : { request, replans: 0, plan: null, job: null, fused: [], reranked: [], critic: null, items: [], warnings: [], timings: {} };
      let cur = resumeFrom ? state.next || "PLAN" : "PLAN", steps = 0;
      const tools = this.tools(), jobRaw = st.getJob(request.jobId);
      if (!jobRaw) throw new Error("unknown job");
      const tracer = (agent) => (event, data) => st.trace(rankingId, ++seq, agent, event, data);
      while (cur !== "DONE") {
        if (++steps > cfg().maxGraphSteps) throw new GuardError("state-machine step cap reached");
        const t0 = ATS.util.now(), nxt = this["s_" + cur.toLowerCase()](state, tools, tracer(cur.toLowerCase()), jobRaw);
        state.timings[cur] = +((state.timings[cur] || 0) + ATS.util.now() - t0).toFixed(2);
        if (!(TRANSITIONS[cur] || []).includes(nxt) && !(cur === "EXPLAIN" && nxt === "DONE")) throw new GuardError(`illegal transition ${cur}->${nxt}`);
        tracer("orchestrator")("transition", { from: cur, to: nxt });
        state.next = nxt; st.checkpoint(rankingId, seq, cur, state); cur = nxt;
        if (cur === "FAILED") throw new GuardError("agent reported failure: " + state.warnings.join("; "));
      }
      state.toolCalls = tools.calls; return state;
    }
    // ---- Planner
    s_plan(state, tools, trace) {
      const req = state.request, f = 2 ** state.replans;
      state.plan = { retrieveDepth: cfg().retrieveDepth * f, rerankDepth: cfg().rerankDepth * f, topK: req.topK || 10, hardFilters: state.replans ? {} : (req.filters || {}), replanRound: state.replans };
      trace("plan", state.plan); return "EXTRACT_JOB";
    }
    // ---- Extractor
    s_extract_job(state, tools, trace, jobRaw) {
      if (!state.job) {
        const job = tools.call("parse_job", trace, { raw: jobRaw.rawText, title: jobRaw.title }), ov = state.request.overrides || {};
        if (ov.mustHave) job.mustHave = ov.mustHave; if (ov.niceToHave) job.niceToHave = ov.niceToHave; if (ov.minYears != null) job.minYears = ov.minYears;
        state.job = job; state.warnings.push(...job.warnings);
      }
      trace("extract", { title: state.job.title, mustHave: state.job.mustHave, niceToHave: state.job.niceToHave, minYears: state.job.minYears });
      return state.job.mustHave.length ? "RETRIEVE" : "FAILED";
    }
    // ---- Retriever
    s_retrieve(state, tools, trace, jobRaw) {
      const hf = state.plan.hardFilters, flt = hf.minYears ? (m) => (m.years || 0) >= hf.minYears : null;
      state.fused = tools.call("fuse_rrf", trace, { query: jobRaw.rawText, k: state.plan.retrieveDepth, flt });
      trace("retrieve", { n: state.fused.length, indexVersion: this.index.version, filters: hf }); return "RERANK";
    }
    // ---- Ranker
    s_rerank(state, tools, trace, jobRaw) {
      const cands = [];
      for (const f of state.fused.slice(0, state.plan.rerankDepth)) { const r = this.resume(f.id); if (r) cands.push({ id: f.id, resume: r, retrieval: f }); }
      const ranked = tools.call("rerank", trace, { job: state.job, cands, q: jobRaw.rawText });
      state.reranked = ranked.map((c) => ({ id: c.id, score: c.score, retrieval: c.retrieval }));
      trace("rank", { n: ranked.length, top3: ranked.slice(0, 3).map((c) => c.id) }); return "CRITIC";
    }
    // ---- Critic
    s_critic(state, tools, trace) {
      const topK = state.plan.topK; let full = 0;
      for (const c of state.reranked.slice(0, topK)) {
        const miss = c.score.mustDetail.filter((r) => !r.found).map((r) => r.skill), weak = c.score.mustDetail.filter((r) => r.found && r.weight < 0.5).map((r) => r.skill);
        c.critic = { missingMustHaves: miss, weakEvidence: weak }; if (!miss.length) full++;
      }
      const need = Math.max(1, Math.min(3, Math.floor(topK / 3))), ok = full >= need;
      state.critic = { fullCoverageInTopK: full, needed: need, ok }; trace("critique", state.critic);
      if (!ok && state.replans < cfg().maxReplans) { state.replans++; trace("replan", { reason: "too few candidates cover all must-haves", round: state.replans }); return "PLAN"; }
      if (!ok) state.warnings.push(`only ${full} of top ${topK} candidates cover all must-haves (replans exhausted)`);
      return "COMPLIANCE";
    }
    // ---- Compliance
    s_compliance(state, tools, trace) {
      let nInj = 0;
      for (const c of state.reranked.slice(0, state.plan.topK)) {
        const r = this.resume(c.id), f = r.flags;
        c.compliance = { piiMasked: f.pii.length, sensitiveAttributesMasked: [...new Set(f.sensitive.map((x) => x.type))].sort(), injectionAttempts: f.injection.length, needsHumanReview: f.injection.length > 0 || r.needsReview, rankedOnBlindText: true };
        if (f.injection.length) nInj++;
      }
      trace("compliance", { flaggedInjection: nInj, autoActions: 0 }); return "EXPLAIN";
    }
    // ---- Explainer
    s_explain(state, tools, trace) {
      const job = state.job, items = [];
      state.reranked.slice(0, state.plan.topK).forEach((c, i) => {
        const r = this.resume(c.id), s = c.score, evidence = [], gaps = [], matched = [];
        const rows = s.mustDetail.map((x) => [x, "must_have"]).concat(s.niceDetail.map((x) => [x, "nice_to_have"]));
        for (const [row, crit] of rows) {
          if (row.found) {
            const e = row.evidence; matched.push(row.skill);
            const ws = Math.max(e.start, e.termStart - 70), we = Math.min(e.end, e.termEnd + 70);
            let page = 1; r.pages.forEach(([a, b], pi) => { if (a <= ws && ws < Math.max(b, a + 1)) page = pi + 1; });
            evidence.push({ criterion: crit, skill: row.skill, support: row.kind, section: e.section, page, start: ws, end: we, term: e.term, termStart: e.termStart, termEnd: e.termEnd, snippet: r.blindText.slice(ws, we).trim() });
          } else if (crit === "must_have") gaps.push({ criterion: crit, skill: row.skill, reason: "no mention found in resume" });
        }
        if (r.yearsExperience < s.minYears) gaps.push({ criterion: "experience", skill: null, reason: `${r.yearsExperience} years found, ${s.minYears} required` });
        const models = ["bm25-okapi", "tfidf-lsa", "rrf-fusion", "skill-normaliser-v1", "feature-reranker-v1", r.parseMethod === "docx" ? "mammoth-1.x" : r.parseMethod.startsWith("pdf") ? "pdfjs-3.11" : null].filter(Boolean);
        const miss = c.critic.missingMustHaves, weak = c.critic.weakEvidence;
        const summary = `Matches ${matched.length} of ${job.mustHave.length + job.niceToHave.length} listed skills; ${r.yearsExperience} years of experience (need ${s.minYears}). ` +
          (miss.length ? `Missing must-haves: ${miss.join(", ")}. ` : "All must-haves found. ") + (weak.length ? `Weak evidence only for: ${weak.join(", ")}. ` : "");
        const action = c.compliance.needsHumanReview ? "review" : (!miss.length && s.calibrated >= 0.5) ? "shortlist" : s.calibrated < 0.25 ? "do_not_advance" : "review";
        items.push({ rank: i + 1, candidateId: c.id, score: +s.calibrated.toFixed(4), rawScore: +s.raw.toFixed(4), subscores: Object.fromEntries(Object.entries(s.subscores).map(([k, v]) => [k, +v.toFixed(4)])), weights: s.weights,
          explanation: { summary: summary.trim(), matched, gaps, evidence }, retrieval: { bm25Rank: c.retrieval.bm25Rank, denseRank: c.retrieval.denseRank, rrf: c.retrieval.rrf },
          modelsUsed: models, flags: c.compliance, critic: c.critic, recommendedAction: action, approvalStatus: "pending_human_approval", parse: { method: r.parseMethod, confidence: r.confidence } });
      });
      state.items = items; trace("explain", { items: items.length }); return "DONE";
    }
  }
  ATS.agents = { parseJob, Orchestrator, ToolRegistry, GuardError, TRANSITIONS };
})(typeof window !== "undefined" ? window : globalThis);
