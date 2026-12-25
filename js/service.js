/* Application service: ties store + index + orchestrator together. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  class Service {
    constructor(store) { this.store = store || new ATS.store.Store({ memoryOnly: true }); this.index = new ATS.retrieval.HybridIndex(); this.dirty = true; this.orch = new ATS.agents.Orchestrator(this.store, this.index); }
    ingestText(text, filename, actor, opts) {
      const p = ATS.registry.timed("skill-normaliser-v1", () => ATS.parsing.parseText(text, filename, opts));
      this.store.putCandidate(p);
      this.store.audit(actor, "candidate.ingest", p.candidateId, { filename, method: p.parseMethod, needsReview: p.needsReview });
      this.dirty = true; this.orch.cache.delete(p.candidateId); return p;
    }
    async ingestFile(file, actor) {
      const r = await ATS.parsing.readFile(file);
      return this.ingestText(r.text, r.filename || file.name, actor, { method: r.method, pages: r.pages, hidden: r.hidden, textConf: r.textConf });
    }
    ensureIndex() {
      if (this.dirty) {
        this.index.build(this.store.allCandidates().filter((c) => c.parseMethod !== "pdf_unreadable").map((c) => ({ id: c.candidateId, text: c.blindText, meta: { years: c.yearsExperience } })));
        this.orch.cache.clear(); this.dirty = false;
      }
      return this.index.version;
    }
    erase(cid, actor) { const ok = this.store.eraseCandidate(cid, actor); this.dirty = true; this.orch.cache.delete(cid); this.ensureIndex(); return ok; }
    createJob(rawText, title, actor) {
      const id = "job_" + ATS.util.sha256hex(rawText + Date.now() + Math.random()).slice(0, 10), parsed = ATS.agents.parseJob(rawText, title);
      this.store.putJob({ id, title: parsed.title, rawText, parsed, createdAt: Date.now() });
      this.store.audit(actor, "job.create", id, { title: parsed.title }); return { id, parsed };
    }
    runRanking(rid, request, actor) {
      try {
        this.store.setRanking(rid, { status: "running" });
        const ver = this.ensureIndex(), t0 = ATS.util.now(), state = this.orch.run(rid, request);
        for (const it of state.items) { const r = this.store.getCandidate(it.candidateId); it.candidate = { name: r.name, email: r.email, filename: r.filename }; }   // PII attached only here, never checkpointed
        const result = { rankingId: rid, job: state.job, plan: state.plan, indexVersion: ver, items: state.items, warnings: state.warnings, critic: state.critic,
          stats: { timingsMs: state.timings, totalMs: +(ATS.util.now() - t0).toFixed(2), toolCalls: state.toolCalls, replans: state.replans } };
        this.store.setRanking(rid, { status: "succeeded", result, indexVersion: ver, finishedAt: Date.now() });
        this.store.audit(actor, "ranking.complete", rid, { items: result.items.length, index: ver });
      } catch (e) {
        this.store.setRanking(rid, { status: "failed", error: `${e.constructor.name}: ${e.message}`, finishedAt: Date.now() });
        this.store.audit(actor, "ranking.failed", rid, { error: String(e.message).slice(0, 200) });
      }
    }
    rankSync(jobId, topK, actor, extra) {
      const rid = "rk_" + ATS.util.sha256hex(jobId + Date.now() + Math.random()).slice(0, 10), req = { jobId, topK: topK || 10, ...(extra || {}) };
      this.store.newRanking({ id: rid, jobId, params: req, createdBy: actor || "system" }); this.runRanking(rid, req, actor || "system"); return this.store.getRanking(rid);
    }
  }
  ATS.Service = Service;
})(typeof window !== "undefined" ? window : globalThis);
