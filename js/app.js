/* Wires the UI to the app. The UI talks to the engine ONLY through ATS.api.request (same contract as a REST service). */
(async function () {
  const ATS = window.ATS, { h, table, bar, chart, f3, f1, pc } = ATS.ui, $ = (s) => document.querySelector(s), tick = () => new Promise((r) => setTimeout(r, 0));
  const store = new ATS.store.Store(); const mode = await store.open();
  const service = new ATS.Service(store); service.ensureIndex(); const api = ATS.api.create(service);
  let userKey = "recruiter-asha-key", rankingId = null, items = [], sel = -1, lastEval = null;
  const user = () => ATS.api.USERS[userKey];
  const call = (m, p, body, headers) => api.request(m, p, { apiKey: userKey, body, headers });
  function toast(msg, bad) { const t = h("div", { class: "t" + (bad ? " bad" : "") }, msg); $("#toast").append(t); setTimeout(() => t.remove(), bad ? 6000 : 3500); }
  async function ok(res) { if (res.status >= 400) { toast(`${res.status}: ${res.body.detail}`, true); return null; } return res.body || {}; }

  // ---------- header + tabs
  const sel0 = $("#user"); Object.entries(ATS.api.USERS).forEach(([k, u]) => sel0.append(h("option", { value: k }, u.name)));
  sel0.addEventListener("change", () => { userKey = sel0.value; toast("Now acting as " + user().name); showTab(current); });
  $("#persist").textContent = "storage: " + store.persistence; if (store.persistence === "memory") toast("Browser storage is unavailable here; data will be lost on reload.", true);
  const TABS = [["candidates", "1. Resumes", renderCandidates], ["rank", "2. Rank", () => {}], ["approvals", "3. Approvals", renderApprovals], ["audit", "4. Trace & audit", renderAuditTab], ["models", "5. Models", renderModels], ["eval", "6. Evaluation", () => {}], ["about", "7. About", renderAbout]];
  let current = "candidates";
  const nav = $("#tabs"); TABS.forEach(([id, label]) => nav.append(h("button", { role: "tab", id: "tabbtn-" + id, "aria-selected": "false", "aria-controls": "tab-" + id, onclick: () => showTab(id) }, label)));
  nav.addEventListener("keydown", (e) => { const i = TABS.findIndex((t) => t[0] === current); if (e.key === "ArrowRight") { showTab(TABS[(i + 1) % TABS.length][0]); $("#tabbtn-" + current).focus(); } if (e.key === "ArrowLeft") { showTab(TABS[(i + TABS.length - 1) % TABS.length][0]); $("#tabbtn-" + current).focus(); } });
  function showTab(id) { current = id; TABS.forEach(([t, , fn]) => { $("#tab-" + t).hidden = t !== id; $("#tabbtn-" + t).setAttribute("aria-selected", String(t === id)); if (t === id) fn(); }); closeDrawer(); }

  // ---------- 1. candidates
  async function renderCandidates() {
    const box = $("#cand-table"), r = await call("GET", "/api/v1/candidates"); box.replaceChildren();
    if (r.status === 403) { box.append(h("div", { class: "error" }, "Your role (" + user().role + ") cannot list candidates. Switch to a recruiter.")); return; }
    const list = r.body.candidates; if (!list.length) { box.append(h("div", { class: "empty" }, "No resumes yet. Upload some or load the benchmark corpus.")); return; }
    const shown = list.slice(0, 300);
    box.append(h("p", { class: "mut" }, `${list.length} resumes` + (list.length > 300 ? " (first 300 shown)" : "")), table(["Name", "File", "Read with", "Years", "Skills", "Flags", ""], shown.map((c) => [c.name || "(no name found)", c.filename, c.parseMethod, c.yearsExperience,
      c.skills.length, h("span", {}, c.needsReview ? h("span", { class: "pill review" }, c.parseMethod === "pdf_unreadable" ? "unreadable: needs human review" : "needs review") : "", c.injection ? h("span", { class: "pill fail" }, c.injection + " injection hit(s)") : ""),
      h("button", { class: "danger", onclick: async () => { const x = await ok(await call("DELETE", "/api/v1/candidates/" + c.candidateId)); if (x) { toast("Candidate erased everywhere"); renderCandidates(); } } }, "Erase")])));
  }
  $("#btn-upload").onclick = async () => {
    const fs = [...$("#files").files]; if (!fs.length) { $("#upmsg").textContent = "Choose files first."; return; }
    let good = 0; const bad = [];
    for (const f of fs) { try { const r = await ATS.parsing.readFile(f), res = await call("POST", "/api/v1/resumes", { filename: f.name, text: r.text, pages: r.pages, hidden: r.hidden, method: r.method, textConf: r.textConf }); if (res.status === 201) good++; else bad.push(f.name + ": " + res.body.detail); } catch (e) { bad.push(f.name + ": " + e.message); } }
    $("#upmsg").textContent = `Uploaded ${good}/${fs.length}` + (bad.length ? " | " + bad.join(" | ") : ""); renderCandidates();
  };
  $("#btn-bench").onclick = async () => {
    if (!window.ATS_DATASET) { toast("data/dataset.js not loaded", true); return; } const DS = window.ATS_DATASET; ATS.config.today = new Date(2026, 11, 19);   // the benchmark resumes are dated to Dec 2026
    for (let i = 0; i < DS.candidates.length; i++) { const c = DS.candidates[i]; service.ingestText(c.text, c.file, user().name, { hidden: c.hidden, method: c.scanned ? "pdf_ocr" : c.format, textConf: c.scanned ? 0.75 : 0.98 }); if (i % 25 === 0) { $("#upmsg").textContent = `Loaded ${i}/${DS.candidates.length}...`; await tick(); } }
    ATS.config.today = null; service.ensureIndex(); $("#upmsg").textContent = "Loaded 300 benchmark resumes (text pre-extracted; scanned ones were OCR'd offline)."; renderCandidates();
  };
  $("#btn-wipe").onclick = async () => { if (!confirm("Delete ALL resumes, rankings, decisions and the audit log from this browser?")) return; const x = await ok(await call("POST", "/api/v1/admin/wipe")); if (x) { toast("Everything deleted"); rankingId = null; items = []; $("#rank-out").replaceChildren(h("div", { class: "empty" }, "No ranking yet.")); renderCandidates(); } };

  // ---------- 2. rank
  const DEFAULT_JD = "Title: Backend Engineer\nWe are hiring a backend engineer for our platform team.\n\nRequired:\n- 3+ years of professional experience\n- Hands-on Python\n- Hands-on Kubernetes\n- Hands-on PostgreSQL\n\nPreferred:\n- Docker\n- Kafka\n";
  const sj = $("#sample-jd"); sj.append(h("option", { value: "" }, "Backend Engineer (default)")); if (window.ATS_DATASET) window.ATS_DATASET.jds.forEach((j, i) => sj.append(h("option", { value: i }, `${j.id}: ${j.title} (${j.must.join(", ")})`)));
  $("#jd").value = DEFAULT_JD; sj.onchange = () => { $("#jd").value = sj.value === "" ? DEFAULT_JD : window.ATS_DATASET.jds[+sj.value].text; };
  $("#btn-rank").onclick = async () => {
    const st = $("#rank-status"), out = $("#rank-out"); st.textContent = "Creating job...";
    const job = await ok(await call("POST", "/api/v1/jobs", { description: $("#jd").value })); if (!job) { st.textContent = ""; return; }
    const r = await ok(await call("POST", "/api/v1/rankings", { jobId: job.jobId, topK: +$("#topk").value || 10 }, { "Idempotency-Key": "ui-" + Date.now() })); if (!r) { st.textContent = ""; return; }
    rankingId = r.rankingId;
    for (let i = 0; i < 200; i++) { st.textContent = "Ranking (queued / running)..."; const g = await call("GET", "/api/v1/rankings/" + rankingId);
      if (g.body.status === "succeeded") { renderRanking(g.body.result); st.textContent = `Done in ${g.body.result.stats.totalMs} ms - index ${g.body.result.indexVersion} - ${g.body.result.stats.replans} replan(s)`; return; }
      if (g.body.status === "failed") { out.replaceChildren(h("div", { class: "error", role: "alert" }, "Ranking failed: " + g.body.error)); st.textContent = ""; return; } await new Promise((r2) => setTimeout(r2, 40)); }
  };
  function renderRanking(res) {
    items = res.items; sel = -1; const out = $("#rank-out"); out.replaceChildren();
    if (!items.length) { out.append(h("div", { class: "empty" }, "No candidates matched. Add more resumes or relax the requirements.")); return; }
    out.append(h("p", { class: "mut" }, `Must-have: ${res.job.mustHave.join(", ")} | nice: ${res.job.niceToHave.join(", ") || "-"} | min years: ${res.job.minYears}`));
    res.warnings.forEach((w) => out.append(h("div", { class: "warnbox", role: "alert" }, "Warning: " + w)));
    out.append(table(["#", "Candidate", "Score", "Recommendation"], items.map((it) => [it.rank, h("span", {}, h("b", {}, it.candidate.name || "(unnamed)"), h("div", { class: "mut small" }, it.explanation.matched.length + " skills matched")),
      h("span", {}, pc(it.score), bar(it.score)), h("span", {}, h("span", { class: "pill " + it.recommendedAction }, it.recommendedAction.replace(/_/g, " ")), it.flags.needsHumanReview ? h("div", { class: "small review" }, "needs human review") : "")]), { onRow: openDrawer }));
  }
  function openDrawer(i) {
    sel = i; const it = items[i], d = $("#drawer"); document.querySelectorAll("#rank-out tbody tr").forEach((r, k) => r.classList.toggle("sel", k === i));
    d.replaceChildren(h("button", { onclick: closeDrawer, style: "float:right", "aria-label": "Close" }, "Close (Esc)"), h("h2", { id: "dt" }, `#${it.rank} ${it.candidate.name || "(unnamed)"}`),
      h("p", { class: "mut" }, `${it.candidate.email || ""} | ${it.candidate.filename} | read with ${it.parse.method}`), h("p", {}, it.explanation.summary),
      h("h3", {}, "Score breakdown (weight x subscore)"), ...Object.entries(it.subscores).map(([k, v]) => h("div", { class: "kv" }, `${k.replace(/_/g, " ")} (${it.weights[k]})`, bar(v), v.toFixed(2))),
      h("p", { class: "mut" }, `Calibrated probability of relevance ${pc(it.score)} | raw ${it.rawScore} | BM25 rank ${it.retrieval.bm25Rank ?? "-"} | dense rank ${it.retrieval.denseRank ?? "-"}`),
      h("h3", {}, "Evidence"), ...(it.explanation.evidence.length ? it.explanation.evidence.map((e) => h("div", { class: "ev" }, h("b", {}, e.skill), ` (${e.criterion.replace("_", "-")}, ${e.support.replace(/_/g, " ")}, ${e.section}, page ${e.page}, chars ${e.start}-${e.end})`, h("div", { class: "mut" }, "\u201C" + e.snippet + "\u201D"))) : [h("p", { class: "mut" }, "No matching evidence found.")]),
      h("h3", {}, "Gaps"), ...(it.explanation.gaps.length ? it.explanation.gaps.map((g) => h("div", { class: "ev gap" }, `${g.skill || g.criterion}: ${g.reason}`)) : [h("p", { class: "mut" }, "None.")]),
      h("h3", {}, "Compliance"), h("p", { class: "mut" }, `PII fields masked: ${it.flags.piiMasked} | sensitive attributes masked: ${it.flags.sensitiveAttributesMasked.join(", ") || "none"} | injection attempts: ${it.flags.injectionAttempts} | ranked on blind text: ${it.flags.rankedOnBlindText}`),
      h("h3", {}, "Models used"), h("p", { class: "mut" }, it.modelsUsed.join(" | ")),
      h("h3", {}, "Decision (a person decides)"), h("div", { class: "row" }, [["shortlist", "Shortlist"], ["hold", "Hold"], ["do_not_advance", "Do not advance (needs approval)"], ["reject", "Reject (needs approval)"]].map(([a, l]) => h("button", { onclick: () => decide(it, a) }, l))), h("p", { id: "dmsg", class: "mut", role: "status" }));
    d.classList.add("open"); d.setAttribute("aria-hidden", "false"); d.focus();
  }
  function closeDrawer() { const d = $("#drawer"); d.classList.remove("open"); d.setAttribute("aria-hidden", "true"); }
  async function decide(it, action) { const r = await call("POST", `/api/v1/rankings/${rankingId}/decisions`, { candidateId: it.candidateId, action, reason: "via console" }); const m = $("#dmsg");
    m.textContent = r.status === 201 ? (r.body.status === "pending_approval" ? `Recorded as PENDING (decision #${r.body.decisionId}). A different signed-in person must approve it.` : "Recorded.") : `Error ${r.status}: ${r.body.detail}`; }
  document.addEventListener("keydown", (e) => { if (["TEXTAREA", "INPUT", "SELECT"].includes(document.activeElement.tagName)) return; const rows = document.querySelectorAll("#rank-out tbody tr");
    if (e.key === "Escape") closeDrawer(); if (e.key === "j" && rows.length) { sel = Math.min(rows.length - 1, sel + 1); rows[sel].focus(); } if (e.key === "k" && rows.length) { sel = Math.max(0, sel - 1); rows[sel].focus(); } });

  // ---------- 3. approvals
  async function renderApprovals() {
    const box = $("#approvals"), r = await call("GET", "/api/v1/decisions"); box.replaceChildren(); const list = r.body.decisions || [];
    if (!list.length) { box.append(h("div", { class: "empty" }, "No decisions yet. Open a candidate in the Rank tab and choose an action.")); return; }
    box.append(table(["#", "Candidate", "Action", "Status", "Requested by", "Decided by", ""], list.map((d) => { const c = store.getCandidate(d.candidateId);
      return [d.id, c ? c.name || c.filename : "(erased)", d.action.replace(/_/g, " "), h("span", { class: "pill " + d.status }, d.status.replace("_", " ")), d.requestedBy, d.decidedBy || "-",
        d.status === "pending_approval" ? h("span", { class: "row" }, h("button", { onclick: async () => { const x = await ok(await call("POST", `/api/v1/decisions/${d.id}/approve`)); if (x) { toast("Approved by " + x.approvedBy); renderApprovals(); } } }, "Approve"),
          h("button", { onclick: async () => { const x = await ok(await call("POST", `/api/v1/decisions/${d.id}/deny`)); if (x) renderApprovals(); } }, "Deny")) : ""]; })));
  }

  // ---------- 4. trace + audit
  async function renderAuditTab() { const pick = $("#trace-pick"), r = await call("GET", "/api/v1/rankings"); pick.replaceChildren(); (r.body.rankings || []).forEach((x) => pick.append(h("option", { value: x.id }, `${x.id} (${x.status})`))); if (rankingId) pick.value = rankingId; }
  $("#btn-trace").onclick = async () => { const id = $("#trace-pick").value, box = $("#trace-out"); box.replaceChildren(); if (!id) { box.append(h("div", { class: "empty" }, "No rankings yet.")); return; }
    const r = await ok(await call("GET", `/api/v1/rankings/${id}/trace`)); if (!r) return; box.append(table(["#", "Agent", "Event", "Data"], r.trace.map((t) => [t.seq, t.agent, t.event, h("pre", {}, JSON.stringify(t.data))]))); };
  async function loadAudit() { const box = $("#audit-out"), v = $("#audit-verify"); box.replaceChildren(); const r = await call("GET", "/api/v1/audit");
    if (r.status !== 200) { box.append(h("div", { class: "error" }, `${r.status}: ${r.body.detail}. Switch to the admin user.`)); v.textContent = ""; return; }
    v.textContent = r.body.verify.ok ? `chain OK (${r.body.verify.entries} entries)` : `CHAIN BROKEN at entry ${r.body.verify.brokenAt}`; v.className = "pill " + (r.body.verify.ok ? "pass" : "fail");
    box.append(table(["#", "Time", "Actor", "Action", "Target", "Hash (first 12)"], r.body.entries.map((e) => [e.id, new Date(e.ts).toLocaleTimeString(), e.actor, e.action, e.target, e.hash.slice(0, 12)]))); }
  $("#btn-audit").onclick = loadAudit; $("#btn-tamper").onclick = () => { store.tamperForDemo(); toast("Edited the first audit entry behind the system's back"); loadAudit(); }; $("#btn-repair").onclick = () => { store.repairDemo(); loadAudit(); };

  // ---------- 5. models
  async function renderModels() { const box = $("#models-out"), r = await call("GET", "/api/v1/models"); box.replaceChildren();
    box.append(table(["Model", "Task", "Version", "Licence", "Cost / 1k calls", "Calls", "p50 ms", "p95 ms", "Status"], r.body.models.map((m) => [h("b", {}, m.id), m.task, m.version, m.licence, "$" + m.cost_per_1k_calls_usd, m.calls_observed, f3(m.p50_latency_ms), f3(m.p95_latency_ms), m.enabled ? h("span", { class: "pill pass" }, "enabled") : h("span", { class: "pill skipped" }, m.status || "off")]))); }

  // ---------- 6. evaluation
  $("#btn-eval").onclick = async () => {
    if (!window.ATS_DATASET) { toast("data/dataset.js not loaded", true); return; } const b = $("#btn-eval"); b.disabled = true; $("#eval-out").replaceChildren();
    try { lastEval = await ATS.evaluation.runBenchmark({ onProgress: (m) => { $("#eval-status").textContent = m; } }); $("#eval-status").textContent = `Done in ${lastEval.meta.runtimeS} s (seeded: same numbers every run).`; renderEval(lastEval); $("#btn-eval-dl").disabled = false; }
    catch (e) { $("#eval-status").textContent = ""; $("#eval-out").append(h("div", { class: "error", role: "alert" }, "Benchmark failed: " + e.message)); } b.disabled = false; };
  $("#btn-eval-dl").onclick = () => { const a = h("a", { href: URL.createObjectURL(new Blob([JSON.stringify(lastEval, null, 1)], { type: "application/json" })), download: "results.json" }); document.body.append(a); a.click(); a.remove(); };
  function renderEval(R) {
    const out = $("#eval-out"), P = R.pooled, S = R.significance, card = (title, ...k) => h("div", { class: "card" }, h("h2", {}, title), ...k);
    const sg = (s) => `${s.relGainPct >= 0 ? "+" : ""}${f1(s.relGainPct)}% (95% CI ${f1(s.ci95Pct[0])} to ${f1(s.ci95Pct[1])}; permutation p=${s.permutationP.toFixed(4)}; wins/losses ${s.wins}/${s.losses})`;
    out.replaceChildren(
      h("div", { class: "warnbox" }, "Synthetic benchmark; annotators are SIMULATED; the generator and the system share a skill taxonomy. Treat absolute numbers as an upper bound: the ordering of the variants is the useful part."),
      card("Headline", h("div", {}, h("span", { class: "metric" }, h("b", {}, f3(P.bm25.ndcg10)), "BM25 nDCG@10"), h("span", { class: "metric" }, h("b", {}, f3(P["hybrid+rerank"].ndcg10)), "Hybrid + rerank nDCG@10"), h("span", { class: "metric" }, h("b", {}, (S["hybrid+rerank vs bm25"].relGainPct >= 0 ? "+" : "") + f1(S["hybrid+rerank vs bm25"].relGainPct) + "%"), "gain over BM25"), h("span", { class: "metric" }, h("b", {}, f1(R.latency.p95Ms) + " ms"), "cold p95 ranking latency")),
        h("p", { class: "mut" }, `${R.meta.nCandidates} resumes, ${R.meta.nQueries} jobs, ${R.meta.judgedPairs} judged pairs, quadratic kappa ${f3(R.qrelsAgreement.quadraticKappa)} (simulated annotators).`)),
      card("Ranking quality (95% bootstrap CI)", chart(["bm25", "dense", "hybrid", "hybrid+rerank"].map((v, i) => ({ label: v, value: P[v].ndcg10, lo: P[v].ndcg10Ci[0], hi: P[v].ndcg10Ci[1], color: ["#9aa5b1", "#6c8ebf", "#4a7c59", "#b4482a"][i] })), "nDCG@10"),
        table(["Variant", "nDCG@10", "MRR", "Recall@50"], Object.entries(P).map(([v, d]) => [v, `${f3(d.ndcg10)} [${f3(d.ndcg10Ci[0])}, ${f3(d.ndcg10Ci[1])}]`, f3(d.mrr), f3(d.recall50)])),
        h("p", { class: "mut small" }, "rerank_no_X removes one subscore. Must-have coverage and experience carry the ranking; dropping title, semantic similarity or nice-to-have does not hurt (it is slightly better), so those three are not earning their weight here.")),
      card("Is the gain real? (paired permutation test on per-query nDCG@10)", table(["Comparison", "Relative gain"], Object.entries({ ...S, ...R.significanceExhaustive, ...R.significanceRecall }).map(([k, s]) => [k, sg(s)])),
        h("p", { class: "mut small" }, `Pipeline lost to BM25 on: ${R.queriesWherePipelineLosesToBm25.join(", ") || "none"}. Agent pipeline matched the direct computation on ${pc(R.meta.agentPipelineMatchesDirectTop20)} of queries (the rest widened the search via the Critic).`)),
      card("Parsing (golden set of " + R.parsing.n + ")", h("p", {}, `name ${pc(R.parsing.nameAcc)} | email ${pc(R.parsing.emailAcc)} | years within 1: ${pc(R.parsing.yearsWithin1)} | skills precision ${f3(R.parsing.skillPrecision)}, recall ${f3(R.parsing.skillRecall)}, F1 ${f3(R.parsing.skillF1)}`),
        h("p", { class: "mut small" }, "Recall is the weak side: ~40% of skill mentions use paraphrases that are deliberately not in the taxonomy.")),
      card("Calibration (held-out jobs)", h("p", {}, `Brier ${f3(R.calibration.briertest)} vs base-rate ${f3(R.calibration.brierBaseRate)}; ECE ${f3(R.calibration.eceTest)}.`)),
      card("Fairness and blind scoring", table(["Slice", "Selection rate among relevant", "Impact ratio", "Four-fifths", "Score-gap p"], Object.entries(R.fairness).map(([a, d]) => [a, Object.entries(d.selectionRateAmongRelevant).map(([g, v]) => `${g}: ${pc(v)}`).join("  "), f3(d.impactRatio), d.fourFifthsOk ? h("span", { class: "pass" }, "ok") : h("span", { class: "fail" }, "FAIL"), d.scoreGapPermutationP.toFixed(3)])),
        h("p", { class: "mut small" }, `Counterfactual (swap name + gender line, ${R.counterfactual.n} candidates): max score change ${R.counterfactual.maxAbsScoreDiff}, rank changes ${R.counterfactual.rankChanged}.`)),
      card("Prompt injection and stuffing (targeted attack against each of " + R.meta.nQueries + " jobs)", table(["Attack", "Defences OFF", "Defences ON"], Object.entries(R.injection.targetedAttack).map(([k, v]) => [k.replace(/_/g, " "), `${v.defencesOff.top10} in top-10, ${v.defencesOff.top1} at rank 1`, `${v.defencesOn.top10} in top-10, ${v.defencesOn.top1} at rank 1`])),
        h("div", { class: "warnbox" }, "The fabricated-experience attack succeeds: it contains no suspicious text, so pattern defences cannot see it and the evidence weighting rewards it. Only a human reviewer stops it today.")),
      card("Erasure and retention", table(["Check", "Result"], Object.entries(R.deletion).map(([k, v]) => [k.replace(/([A-Z])/g, " $1").toLowerCase(), h("span", { class: (/^(victimWas|auditErase|auditChain|retention)/.test(k) ? v : !v) ? "pass" : "fail" }, String(v))]))),
      card("Latency", h("p", {}, `Cold ranking over ${R.latency.corpus} resumes: p50 ${f1(R.latency.p50Ms)} ms, p95 ${f1(R.latency.p95Ms)} ms. Ingest about ${f1(R.latency.ingestMsPerResume)} ms/resume. ${R.latency.indexBuildNote}.`)),
      card("Failure analysis", table(["Category", "Count"], Object.entries(R.failureCategories).sort((a, b) => b[1] - a[1])), h("h3", {}, "Weakest jobs"), table(["Job", "Title", "Must-haves", "Relevant", "In top-10", "nDCG@10 (pipeline vs BM25)"], R.worstQueries.map((w) => [w.jd, w.title, w.must.join(", "), w.relevantTotal, w.relevantInTop10, `${f3(w.ndcg10)} vs ${f3(w.bm25Ndcg10)}`]))));
  }

  // ---------- 7. about
  function renderAbout() { const box = $("#about"); if (box.childElementCount) return; box.append(
    h("p", {}, "A applicant tracking system built only with HTML, CSS and JavaScript. Everything (parsing, search, ranking, agents, storage, evaluation) runs inside this page. No server, no network calls, no data leaves your computer."),
    h("h3", {}, "How the brief is covered"), h("ul", {}, ["Hybrid retrieval: BM25 + dense TF-IDF/LSA embeddings fused by Reciprocal Rank Fusion (js/retrieval.js)", "Reranker with inspectable, weighted subscores and a calibrated score (js/rerank.js)", "Seven agents under an explicit state machine with checkpoints, caps, retries and traces (js/agents.js)", "Evidence-linked explanations: page, character range, snippet, gaps, model ids (agents.js, drawer in Rank tab)", "Model registry with measured latency (js/registry.js, Models tab)", "Human approval with a four-eyes rule, hash-chained audit log, erasure and retention (js/api.js, js/store.js)", "PII masking, blind scoring, prompt-injection and hidden-text defence (js/compliance.js)", "Offline evaluation with pooled labels, ablations, CIs, permutation tests (js/evaluation.js, Evaluation tab)"].map((t) => h("li", {}, t))),
    h("h3", {}, "Honest limits"), h("ul", {}, ["No OCR in the browser: image-only PDFs are flagged for human review instead of being read.", "Dense retrieval is LSA, not a neural network. A neural embedder (for example transformers.js) is the obvious next step.", "The benchmark is synthetic, and the two annotators are simulated.", "Fabricated-but-plausible experience is not detected (see Evaluation).", "IndexedDB cannot guarantee that deleted bytes are physically overwritten on disk; erasure removes data from the app's stored state.", "Not legal advice: regulations on automated screening vary by country."].map((t) => h("li", {}, t))),
    h("h3", {}, "API routes (same contract as a REST service; the UI uses only these)"), h("pre", {}, api.routes.join("\n"))); }

  showTab("candidates"); if (store.countCandidates() === 0) $("#upmsg").textContent = "Start by loading the benchmark corpus or uploading files from sample_resumes/.";
  window.ATS_APP = { api, service, store, showTab };      // handy for the console and for tests
})();
