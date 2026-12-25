/* "API" for the browser build: a small router with the same contract as a REST service
   (auth by key, roles, rate limit, 202 + Location, idempotency, four-eyes approval).
   The UI talks to the app ONLY through ATS.api.request(), so swapping in a real server later is a one-file change. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  const ROLE_RANK = { viewer: 1, recruiter: 2, admin: 3 };
  const USERS = { "recruiter-asha-key": { name: "Asha (recruiter)", role: "recruiter" }, "recruiter-bilal-key": { name: "Bilal (recruiter)", role: "recruiter" },
    "admin-hina-key": { name: "Hina (admin)", role: "admin" }, "viewer-key": { name: "Guest (viewer)", role: "viewer" } };
  const CONSEQUENTIAL = new Set(["reject", "offer", "do_not_advance"]);
  const ACTIONS = new Set(["shortlist", "reject", "offer", "do_not_advance", "hold"]);
  const buckets = new Map();
  class HttpError extends Error { constructor(status, msg, headers) { super(msg); this.status = status; this.headers = headers || {}; } }

  function create(service) {
    const pending = new Set(); let rateLimit = 120;
    const need = (u, role) => { if (ROLE_RANK[u.role] < ROLE_RANK[role]) throw new HttpError(403, "requires role " + role); };
    const ranking = (id) => { const r = service.store.getRanking(id); if (!r) throw new HttpError(404, "ranking not found"); return r; };
    const routes = [
      ["GET", /^\/api\/v1\/models$/, "viewer", () => ({ models: ATS.registry.list() })],
      ["GET", /^\/api\/v1\/candidates$/, "recruiter", () => ({ candidates: service.store.allCandidates().map((c) => ({ candidateId: c.candidateId, filename: c.filename, name: c.name, parseMethod: c.parseMethod, yearsExperience: c.yearsExperience,
        skills: c.skills.map((s) => s.canonical), needsReview: c.needsReview, injection: c.flags.injection.length })) })],
      ["POST", /^\/api\/v1\/resumes$/, "recruiter", (u, b) => {
        if (!b || typeof b.text !== "string" || !b.filename) throw new HttpError(400, "filename and text required");
        if (!/\.(pdf|docx|txt)$/i.test(b.filename)) throw new HttpError(415, "supported: .pdf .docx .txt");
        if (b.text.length > 2e6) throw new HttpError(413, "text too large");
        const p = service.ingestText(b.text, b.filename, u.name, { method: b.method, pages: b.pages, hidden: b.hidden, textConf: b.textConf });
        return [201, { candidateId: p.candidateId, parseMethod: p.parseMethod, yearsExperience: p.yearsExperience, skills: p.skills.map((s) => s.canonical), confidence: p.confidence, needsReview: p.needsReview }];
      }],
      ["POST", /^\/api\/v1\/jobs$/, "recruiter", (u, b) => {
        if (!b || !b.description || b.description.length < 20) throw new HttpError(422, "description must be at least 20 characters");
        const { id, parsed } = service.createJob(b.description, b.title, u.name); return [201, { jobId: id, parsed }];
      }],
      ["POST", /^\/api\/v1\/rankings$/, "recruiter", (u, b, h) => {
        if (!b || !service.store.getJob(b.jobId)) throw new HttpError(404, "job not found");
        const topK = b.topK == null ? 10 : b.topK; if (!Number.isInteger(topK) || topK < 1 || topK > 50) throw new HttpError(422, "topK must be 1..50");
        const idem = h["idempotency-key"];
        if (idem) { const prev = service.store.findIdem(idem, u.name); if (prev) return [202, { rankingId: prev, status: "queued", idempotentReplay: true }, { location: "/api/v1/rankings/" + prev }]; }
        const rid = "rk_" + ATS.util.sha256hex(b.jobId + Date.now() + Math.random()).slice(0, 10), req = { jobId: b.jobId, topK, filters: b.filters || null, overrides: b.overrides || null };
        service.store.newRanking({ id: rid, jobId: b.jobId, params: req, createdBy: u.name, idempotencyKey: idem || null });
        service.store.audit(u.name, "ranking.request", rid, { job: b.jobId, topK });
        const p = new Promise((res) => setTimeout(() => { service.runRanking(rid, req, u.name); res(); }, 0)); pending.add(p); p.then(() => pending.delete(p));
        return [202, { rankingId: rid, status: "queued", statusUrl: "/api/v1/rankings/" + rid }, { location: "/api/v1/rankings/" + rid }];
      }],
      ["GET", /^\/api\/v1\/rankings$/, "viewer", () => ({ rankings: [...service.store.rankings.values()].map((r) => ({ id: r.id, jobId: r.jobId, status: r.status, createdBy: r.createdBy, createdAt: r.createdAt })).reverse() })],
      ["GET", /^\/api\/v1\/rankings\/([\w]+)\/trace$/, "viewer", (u, b, h, m) => { ranking(m[1]); return { rankingId: m[1], trace: service.store.traceRows(m[1]) }; }],
      ["GET", /^\/api\/v1\/rankings\/([\w]+)$/, "viewer", (u, b, h, m) => {
        const r = ranking(m[1]), out = { rankingId: r.id, status: r.status, error: r.error };
        if (r.result) { out.result = r.result; out.decisions = service.store.decisionsFor(r.id); } return out;
      }],
      ["POST", /^\/api\/v1\/rankings\/([\w]+)\/decisions$/, "recruiter", (u, b, h, m) => {
        const r = ranking(m[1]); if (!r.result) throw new HttpError(404, "ranking not finished");
        if (!b || !ACTIONS.has(b.action)) throw new HttpError(422, "action must be one of " + [...ACTIONS].join(", "));
        if (!r.result.items.some((i) => i.candidateId === b.candidateId)) throw new HttpError(404, "candidate not in this ranking");
        const status = CONSEQUENTIAL.has(b.action) ? "pending_approval" : "recorded";
        const d = service.store.addDecision({ rankingId: r.id, candidateId: b.candidateId, action: b.action, status, requestedBy: u.name, reason: String(b.reason || "").slice(0, 500) });
        service.store.audit(u.name, "decision.request", `${r.id}/${b.candidateId}`, { action: b.action, status, id: d.id }); return [201, { decisionId: d.id, status }];
      }],
      ["GET", /^\/api\/v1\/decisions$/, "viewer", () => ({ decisions: service.store.decisions.slice().reverse() })],
      ["POST", /^\/api\/v1\/decisions\/(\d+)\/approve$/, "recruiter", (u, b, h, m) => {
        const d = service.store.getDecision(+m[1]); if (!d) throw new HttpError(404, "decision not found");
        if (d.status !== "pending_approval") throw new HttpError(409, "decision is " + d.status);
        if (d.requestedBy === u.name) throw new HttpError(403, "four-eyes rule: approver must differ from requester");
        service.store.decide(d.id, "approved", u.name); service.store.audit(u.name, "decision.approve", String(d.id), { action: d.action }); return { decisionId: d.id, status: "approved", approvedBy: u.name };
      }],
      ["POST", /^\/api\/v1\/decisions\/(\d+)\/deny$/, "recruiter", (u, b, h, m) => {
        const d = service.store.getDecision(+m[1]); if (!d) throw new HttpError(404, "decision not found");
        service.store.decide(d.id, "denied", u.name); service.store.audit(u.name, "decision.deny", String(d.id)); return { decisionId: d.id, status: "denied" };
      }],
      ["DELETE", /^\/api\/v1\/candidates\/([\w]+)$/, "admin", (u, b, h, m) => { if (!service.erase(m[1], u.name)) throw new HttpError(404, "candidate not found"); return [204, null]; }],
      ["GET", /^\/api\/v1\/audit$/, "admin", () => ({ verify: service.store.verifyAudit(), entries: service.store.auditRows(300) })],
      ["POST", /^\/api\/v1\/admin\/wipe$/, "admin", () => { service.store.wipe(); service.dirty = true; service.ensureIndex(); return { wiped: true }; }],
      ["POST", /^\/api\/v1\/admin\/wipe$/, "admin", () => { service.store.wipe(); service.dirty = true; service.ensureIndex(); return { wiped: true }; }],
      ["POST", /^\/api\/v1\/admin\/retention\/purge$/, "admin", (u) => { const ids = service.store.purgeExpired(u.name); service.dirty = true; service.ensureIndex(); return { purged: ids.length, retentionDays: ATS.config.retentionDays }; }],
    ];
    async function request(method, path, opts) {
      opts = opts || {}; const headers = Object.fromEntries(Object.entries(opts.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
      try {
        const u = USERS[opts.apiKey]; if (!opts.apiKey) throw new HttpError(401, "missing API key"); if (!u) throw new HttpError(401, "invalid API key");
        const now = Date.now(), q = (buckets.get(u.name) || []).filter((t) => t > now - 60000);
        if (q.length >= rateLimit) throw new HttpError(429, "rate limit exceeded", { "retry-after": "30" }); q.push(now); buckets.set(u.name, q);
        for (const [m, re, role, fn] of routes) {
          if (m !== method) continue; const mt = path.match(re); if (!mt) continue;
          need(u, role); let out = fn(u, opts.body, headers, mt), status = 200, hdr = {};
          if (Array.isArray(out)) { [status, out, hdr] = [out[0], out[1], out[2] || {}]; }
          return { status, headers: hdr || {}, body: out };
        }
        throw new HttpError(404, "no such route");
      } catch (e) {
        if (e instanceof HttpError) return { status: e.status, headers: e.headers, body: { detail: e.message } };
        return { status: 500, headers: {}, body: { detail: String(e.message) } };
      }
    }
    return { request, whenIdle: () => Promise.all([...pending]), setRateLimit: (n) => { rateLimit = n; buckets.clear(); }, resetRate: () => buckets.clear(), routes: routes.map((r) => `${r[0]} ${r[1].source.replace(/\\\//g, "/").replace(/[\^$]/g, "")}  [${r[2]}]`) };
  }
  ATS.api = { create, USERS, HttpError };
})(typeof window !== "undefined" ? window : globalThis);
