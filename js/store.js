/* In-memory store with write-through persistence to IndexedDB (fallback: localStorage, then memory only).
   Also holds the hash-chained audit log, decisions, checkpoints and traces. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  const { sha256hex } = ATS.util, DB = "ats-web", KV = "kv", KEY = "state";

  const stable = (o) => JSON.stringify(o, Object.keys(o || {}).sort());
  const Persist = {
    mode: "memory",
    async load() {
      try {
        if (typeof indexedDB !== "undefined") { const v = await this._idb("get"); this.mode = "indexeddb"; if (v) return JSON.parse(v); return null; }
      } catch (e) { /* fall through */ }
      try { if (typeof localStorage !== "undefined") { this.mode = "localstorage"; const v = localStorage.getItem(DB); return v ? JSON.parse(v) : null; } } catch (e) { this.mode = "memory"; }
      return null;
    },
    async save(json) {
      if (this.mode === "indexeddb") { try { await this._idb("put", json); return; } catch (e) { this.mode = "memory"; } }
      if (this.mode === "localstorage") { try { localStorage.setItem(DB, json); } catch (e) { this.mode = "memory"; } }
    },
    _idb(op, val) {
      return new Promise((res, rej) => {
        const open = indexedDB.open(DB, 1);
        open.onupgradeneeded = () => open.result.createObjectStore(KV);
        open.onerror = () => rej(open.error);
        open.onsuccess = () => {
          const tx = open.result.transaction(KV, op === "get" ? "readonly" : "readwrite"), os = tx.objectStore(KV), rq = op === "get" ? os.get(KEY) : os.put(val, KEY);
          rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error); tx.oncomplete = () => open.result.close();
        };
      });
    },
  };

  class Store {
    constructor(opts) { this.persistEnabled = !(opts && opts.memoryOnly); this.reset(); this._timer = null; }
    reset() { this.candidates = new Map(); this.jobs = new Map(); this.rankings = new Map(); this.checkpoints = []; this.traces = []; this.decisions = []; this.auditLog = []; this.nextDecision = 1; }
    async open() { if (!this.persistEnabled) return "memory"; const s = await Persist.load(); if (s) this._import(s); return Persist.mode; }
    get persistence() { return this.persistEnabled ? Persist.mode : "memory"; }
    _export() { return { candidates: [...this.candidates.values()], jobs: [...this.jobs.values()], rankings: [...this.rankings.values()], checkpoints: this.checkpoints, traces: this.traces, decisions: this.decisions, audit: this.auditLog }; }
    _import(s) {
      this.reset(); s.candidates.forEach((c) => this.candidates.set(c.candidateId, c)); s.jobs.forEach((j) => this.jobs.set(j.id, j)); s.rankings.forEach((r) => this.rankings.set(r.id, r));
      this.checkpoints = s.checkpoints; this.traces = s.traces; this.decisions = s.decisions; this.auditLog = s.audit; this.nextDecision = this.decisions.reduce((m, d) => Math.max(m, d.id), 0) + 1;
    }
    persist() { if (!this.persistEnabled || Persist.mode === "memory") return; clearTimeout(this._timer); this._timer = setTimeout(() => this.flush(), 400); }
    flush() { return this.persistEnabled ? Persist.save(JSON.stringify(this._export())) : Promise.resolve(); }
    wipe() { this.reset(); return this.persistEnabled ? Persist.save(JSON.stringify(this._export())) : Promise.resolve(); }

    // ---- audit (hash chain)
    audit(actor, action, target, details) {
      const prev = this.auditLog.length ? this.auditLog[this.auditLog.length - 1].hash : "GENESIS", ts = Date.now(), det = JSON.stringify(details || {});
      const hash = sha256hex(`${prev}|${ts}|${actor}|${action}|${target || ""}|${det}`);
      this.auditLog.push({ id: this.auditLog.length + 1, ts, actor, action, target: target || "", details: det, prevHash: prev, hash }); this.persist();
    }
    verifyAudit() {
      let prev = "GENESIS";
      for (const r of this.auditLog) {
        const h = sha256hex(`${prev}|${r.ts}|${r.actor}|${r.action}|${r.target}|${r.details}`);
        if (r.prevHash !== prev || r.hash !== h) return { ok: false, brokenAt: r.id };
        prev = r.hash;
      }
      return { ok: true, entries: this.auditLog.length };
    }
    auditRows(limit) { return this.auditLog.slice(-(limit || 200)).reverse(); }

    // ---- candidates
    putCandidate(p) { this.candidates.set(p.candidateId, p); this.persist(); }
    getCandidate(id) { return this.candidates.get(id) || null; }
    allCandidates() { return [...this.candidates.values()].sort((a, b) => (a.candidateId < b.candidateId ? -1 : 1)); }
    countCandidates() { return this.candidates.size; }
    eraseCandidate(cid, actor) {
      const existed = this.candidates.delete(cid);
      for (const r of this.rankings.values()) if (r.result) {
        const n = r.result.items.length; r.result.items = r.result.items.filter((i) => i.candidateId !== cid);
        if (r.result.items.length !== n) r.result.erasedCandidates = (r.result.erasedCandidates || 0) + 1;
      }
      const scrub = (s) => s.split(cid).join("ERASED");
      this.checkpoints = this.checkpoints.map((c) => ({ ...c, snapshot: scrub(c.snapshot) }));
      this.traces = this.traces.map((t) => ({ ...t, data: scrub(t.data) }));
      this.decisions.forEach((d) => { if (d.candidateId === cid) { d.candidateId = "ERASED"; d.reason = ""; } });
      this.audit(actor, "candidate.erase", cid, { existed }); this.persist(); return existed;
    }
    purgeExpired(actor, now) {
      const cutoff = (now || Date.now()) - ATS.config.retentionDays * 86400000, ids = this.allCandidates().filter((c) => c.createdAt < cutoff).map((c) => c.candidateId);
      ids.forEach((i) => this.eraseCandidate(i, actor)); this.audit(actor, "retention.purge", "", { purged: ids.length, retentionDays: ATS.config.retentionDays }); return ids;
    }
    // ---- jobs & rankings
    putJob(j) { this.jobs.set(j.id, j); this.persist(); }
    getJob(id) { return this.jobs.get(id) || null; }
    newRanking(r) { this.rankings.set(r.id, { status: "queued", result: null, error: null, createdAt: Date.now(), ...r }); this.persist(); }
    setRanking(id, patch) { Object.assign(this.rankings.get(id), patch); this.persist(); }
    getRanking(id) { return this.rankings.get(id) || null; }
    findIdem(key, actor) { for (const r of this.rankings.values()) if (r.idempotencyKey === key && r.createdBy === actor) return r.id; return null; }
    checkpoint(rid, seq, state, snap) { this.checkpoints.push({ rankingId: rid, seq, state, snapshot: JSON.stringify(snap) }); }
    traceRows(rid) { return this.traces.filter((t) => t.rankingId === rid).map((t) => ({ ...t, data: JSON.parse(t.data) })); }
    trace(rid, seq, agent, event, data) { this.traces.push({ rankingId: rid, seq, agent, event, data: JSON.stringify(data), ts: Date.now() }); }
    // ---- decisions
    addDecision(d) { const row = { id: this.nextDecision++, decidedBy: null, ts: Date.now(), ...d }; this.decisions.push(row); this.persist(); return row; }
    getDecision(id) { return this.decisions.find((d) => d.id === id) || null; }
    decide(id, status, approver) { const d = this.getDecision(id); d.status = status; d.decidedBy = approver; d.ts = Date.now(); this.persist(); }
    decisionsFor(rid) { return this.decisions.filter((d) => d.rankingId === rid); }
    // ---- demo helper (UI "tamper test"): shows that the chain detects edits
    tamperForDemo() { if (this.auditLog.length) { this._backup = this.auditLog[0].actor; this.auditLog[0].actor = "attacker"; } }
    repairDemo() { if (this._backup) { this.auditLog[0].actor = this._backup; this._backup = null; } }
  }
  ATS.store = { Store, Persist };
})(typeof window !== "undefined" ? window : globalThis);
