/* node tools/build_report.js  -> docs/REPORT.md, every number taken from docs/results.json */
const fs = require("fs"), path = require("path"), ROOT = path.resolve(__dirname, ".."), R = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/results.json"), "utf8"));
const P = R.pooled, S = R.significance, SR = R.significanceRecall, SE = R.significanceExhaustive, PA = R.parsing, FA = R.fairness, TA = R.injection.targetedAttack, DL = R.deletion, LT = R.latency, CAL = R.calibration;
const f3 = (x) => x.toFixed(3), f1 = (x) => x.toFixed(1), pc = (x) => (x * 100).toFixed(1) + "%";
const ci = (d, k) => `${f3(d[k])} [${f3(d[k + "Ci"][0])}, ${f3(d[k + "Ci"][1])}]`;
const sg = (s) => `${s.relGainPct >= 0 ? "+" : ""}${f1(s.relGainPct)}% (95% CI ${f1(s.ci95Pct[0])} to ${f1(s.ci95Pct[1])}, permutation p=${s.permutationP.toFixed(4)}, wins/losses ${s.wins}/${s.losses})`;
const atk = (k, m) => `${TA[k][m].top10}/${TA[k][m].n} in top-10, ${TA[k][m].top1} at rank 1`;
const sig = (s) => (s.permutationP < 0.05 ? "significant" : "NOT significant");
const delOk = !(DL.emailInStoredData || DL.nameInStoredData || DL.candidateRowExists || DL.inIndex || DL.idInRankings || DL.idInCheckpoints || DL.idInTraces);
const rows = Object.entries(P).map(([v, d]) => `| ${v} | ${ci(d, "ndcg10")} | ${ci(d, "mrr")} | ${ci(d, "recall50")} |`).join("\n");
const fail = Object.entries(R.failureCategories).sort((a, b) => b[1] - a[1]).map(([k, v]) => `| ${k} | ${v} |`).join("\n");
const role = Object.entries(R.perRoleNdcg10).sort().map(([r, d]) => `| ${r} | ${f3(d.bm25)} | ${f3(d["hybrid+rerank"])} |`).join("\n");
const stage = Object.entries(LT.stageP50Ms).map(([k, v]) => `| ${k} | ${v.toFixed(2)} |`).join("\n");
const worst = R.worstQueries.map((w) => `| ${w.jd} | ${w.title} | ${w.must.join(", ")} | ${w.minYears} | ${w.relevantTotal} | ${w.relevantInTop10} | ${f3(w.ndcg10)} vs ${f3(w.bm25Ndcg10)} |`).join("\n");
const loses = R.queriesWherePipelineLosesToBm25.join(", ") || "none";

const md = `# Advanced Agentic ATS (HTML, CSS and JavaScript): Project Report

*Every number below is produced by the benchmark that runs inside the app (Evaluation tab) or headless with \`npm run eval\`: seed ${R.meta.seed}, ${R.meta.nCandidates} resumes, ${R.meta.nQueries} job descriptions, index \`${R.meta.indexVersion}\`.*

## 1. Summary

A complete applicant tracking system that runs **entirely in the browser**: open \`index.html\` (double-click, no server, works offline). It **retrieves broadly** (BM25 + dense embeddings fused with Reciprocal Rank Fusion), **ranks carefully** (a reranker with inspectable subscores), **explains with evidence** (page and character range into the resume), and **leaves the decision to a person** (reject and offer need a second signed-in approver). Seven agents run under an explicit state machine with checkpoints, caps and traces. The "API" is a JavaScript module with the same contract as a REST service, so the interface only talks to it through \`ATS.api.request()\`.

Headline results on our synthetic benchmark (read section 10 before quoting them):

- Full pipeline vs BM25, nDCG@10: **${sg(S["hybrid+rerank vs bm25"])}**; absolute ${f3(P.bm25.ndcg10)} to ${f3(P["hybrid+rerank"].ndcg10)}.
- Hybrid retrieval alone vs BM25: ${sg(S["hybrid vs bm25"])}, ${sig(S["hybrid vs bm25"])}. The big jump comes from the reranker (hybrid+rerank vs hybrid ${sg(S["hybrid+rerank vs hybrid"])}).
- Pipeline loses to BM25 on ${R.queriesWherePipelineLosesToBm25.length} of ${R.meta.nQueries} jobs (${loses}).
- Cold end-to-end ranking: p50 ${f1(LT.p50Ms)} ms, p95 ${f1(LT.p95Ms)} ms on ${LT.corpus} resumes in the browser; cost $0 (no API, no server).
- **Known failure:** a resume with fabricated but plausible experience reaches the top-10 for **${TA.fake_experience.defencesOn.top10}/${TA.fake_experience.defencesOn.n}** jobs and nothing in the system catches it (section 8.4).

## 2. Problem and success criteria

Recruiters screening hundreds of applications need a defensible short list quickly, without silent automated rejection. Keyword filters miss "k8s" when the job says "kubernetes"; a language-model judge per resume is slow, costly and inconsistent. We search cheaply and broadly first, then read only the top 50 carefully.

| Criterion | Target | Result |
|---|---|---|
| nDCG@10 vs BM25 | >= +10%, significant | ${S["hybrid+rerank vs bm25"].relGainPct >= 10 && S["hybrid+rerank vs bm25"].permutationP < 0.05 ? "met" : "NOT met"}: ${f1(S["hybrid+rerank vs bm25"].relGainPct)}%, p=${S["hybrid+rerank vs bm25"].permutationP.toFixed(4)} |
| Recall@50 (hybrid vs BM25) | not lower | ${f3(P.hybrid.recall50)} vs ${f3(P.bm25.recall50)} |
| Cold p95 latency | <= 2000 ms | ${f1(LT.p95Ms)} ms |
| Fairness impact ratio | >= 0.80 | gender ${f3(FA.gender.impactRatio)}, university tier ${f3(FA.uniTier.impactRatio)} |
| Erasure removes the candidate everywhere | yes | ${delOk ? "yes" : "NO"} |
| Parsing name / email / years (+-1) | >= 95% | ${pc(PA.nameAcc)} / ${pc(PA.emailAcc)} / ${pc(PA.yearsWithin1)} |

## 3. Architecture

\`\`\`mermaid
flowchart LR
  UI[index.html + ui.js + app.js] -->|ATS.api.request| API[api.js: auth, roles, rate limit, 202 + idempotency]
  API --> SVC[service.js]
  SVC --> ING[parsing.js + compliance.js: read file, mask PII, neutralise injection]
  ING --> ST[(store.js: memory + IndexedDB, hash-chained audit)]
  ST --> IDX[retrieval.js: BM25 + TF-IDF/LSA index]
  SVC --> ORCH
  subgraph ORCH[agents.js state machine]
    P[Planner] --> X[Extractor] --> RT[Retriever] --> RK[Ranker] --> C[Critic]
    C -->|too few must-have matches| P
    C --> CO[Compliance] --> EX[Explainer] --> D((Done))
  end
  IDX --> RT
\`\`\`

| File | Responsibility |
|---|---|
| \`index.html\`, \`css/style.css\` | page structure and styling (light and dark, responsive, keyboard accessible) |
| \`js/ui.js\`, \`js/app.js\` | DOM helpers (never innerHTML) and wiring of the seven tabs |
| \`js/parsing.js\` | PDF (pdf.js), DOCX (mammoth + JSZip hidden-text check), TXT; sections, years, titles, skill evidence |
| \`js/skills.js\`, \`data/../js/taxonomy.js\` | about 70 canonical skills with aliases, word-boundary matching with spans |
| \`js/compliance.js\` | PII and sensitive-attribute masking (length preserving), prompt-injection neutralisation |
| \`js/retrieval.js\` | BM25, TF-IDF, randomized-SVD embeddings, RRF, versioned index |
| \`js/rerank.js\` | five weighted subscores and logistic calibration |
| \`js/agents.js\` | state machine, tool registry with retries, seven agents |
| \`js/store.js\`, \`js/service.js\`, \`js/api.js\`, \`js/registry.js\` | persistence, audit chain, erasure, API contract, model registry |
| \`js/evaluation.js\` | the benchmark (runs in the page) |

## 4. Ingestion and data quality

Files are read in the page: PDFs through pdf.js (text items grouped into lines by position, page offsets kept), DOCX through mammoth plus a scan of \`document.xml\` for white or hidden runs, TXT directly. Image-only PDFs are flagged \`pdf_unreadable\` and \`needsReview\`; **there is no OCR in the browser build**. Every field carries a confidence; every skill carries a provenance span and an evidence strength: *used in context* (1.0), *listed* (0.7), *weak claim* such as "Keywords:" or "Familiar with:" (0.3).

Golden set (${PA.n} resumes): name ${pc(PA.nameAcc)}, email ${pc(PA.emailAcc)}, years within one year ${pc(PA.yearsWithin1)}; skills precision ${f3(PA.skillPrecision)}, recall ${f3(PA.skillRecall)}, F1 ${f3(PA.skillF1)}. Recall is the weak side because about 40% of skill mentions use paraphrases deliberately missing from the taxonomy.

## 5. Retrieval and ranking

**BM25** (own Okapi implementation, k1=1.5, b=0.75) catches exact terms. **Dense retrieval** embeds each resume with TF-IDF (1-2 grams plus canonical skill tokens so "k8s" and "kubernetes" share a feature) and a randomized truncated SVD to 96 dimensions ("LSA"); queries are folded into the same space. **RRF** (k=60) fuses ranks, never raw scores. The **reranker** scores the top 50 on must-have coverage 0.40, experience 0.20, semantic similarity 0.20, nice-to-have 0.10, title 0.10, with coverage weighted by evidence strength so a stuffed keyword list counts for little. Raw scores pass through a logistic calibration fitted on dev jobs: on held-out jobs Brier ${f3(CAL.briertest)} (base-rate ${f3(CAL.brierBaseRate)}), ECE ${f3(CAL.eceTest)}.

## 6. Agents

Planner (depth, filters, widens on replan) -> Extractor (job description to must-have / nice-to-have / years) -> Retriever (BM25 + dense + RRF) -> Ranker (decomposed scores) -> Critic (are enough top-k candidates covering all must-haves? else replan) -> Compliance (surfaces masked PII, sensitive attributes, injection; confirms no automatic action) -> Explainer (evidence, gaps, model ids, recommendation).

Only declared transitions are allowed; guards: 20 graph steps, 2 replans, 200 tool calls; every transition is checkpointed (resume is tested); tool calls retry up to 3 times and are traced. The agent pipeline reproduced the direct hybrid+rerank top-20 on ${pc(R.meta.agentPipelineMatchesDirectTop20)} of jobs; the rest differ because the Critic widened the search, which is intended. There is no language model in the loop: deterministic tools make it fast, reproducible and immune to prompt injection by construction, at the price of less flexible job-description reading.

## 7. API, registry, storage

\`ATS.api.request(method, path, {apiKey, body, headers})\` returns \`{status, headers, body}\` and implements: \`GET /api/v1/models\`, \`POST /resumes\`, \`POST /jobs\`, \`POST /rankings\` (202 + Location, Idempotency-Key), \`GET /rankings/{id}\`, \`GET /rankings/{id}/trace\`, \`POST /rankings/{id}/decisions\`, \`POST /decisions/{id}/approve|deny\`, \`DELETE /candidates/{id}\`, \`GET /audit\`, retention purge, wipe. Four users with three roles, 401/403/404/409/415/422/429 responses, 120 requests per minute per user. The registry lists each model with version, licence, cost and *measured* p50/p95 latency; models that are not implemented (OCR, neural embedder) are listed as disabled with their status. State is kept in memory and written to IndexedDB (fallback localStorage, then memory with a visible warning).

## 8. Security and responsible AI

**8.1 Blind ranking.** Before any scorer sees a resume, email, phone, URLs, the candidate name and sensitive attributes (gender, age, marital status, religion, nationality, photo) are masked with a same-length mask so evidence spans stay valid. Counterfactual test (swap name and gender line, ${R.counterfactual.n} candidates): maximum score change ${R.counterfactual.maxAbsScoreDiff}, rank changes ${R.counterfactual.rankChanged}.

**8.2 Fairness slices.** Share of truly relevant candidates that reach the top-10: gender ${JSON.stringify(FA.gender.selectionRateAmongRelevant)}, university tier ${JSON.stringify(FA.uniTier.selectionRateAmongRelevant)}; impact ratios ${f3(FA.gender.impactRatio)} and ${f3(FA.uniTier.impactRatio)}; score-gap permutation p ${FA.gender.scoreGapPermutationP.toFixed(2)} and ${FA.uniTier.scoreGapPermutationP.toFixed(2)}. The system never reads the university, so the gap is sampling noise in a synthetic corpus, but ${R.meta.nQueries} jobs cannot rule out a real effect.

**8.3 Human approval and audit.** Recommendations are advice. \`reject\`, \`offer\` and \`do_not_advance\` are only *requested* by one person and need approval from a **different** signed-in person (tested, and clickable in the Approvals tab). The audit log is hash-chained with SHA-256; the Trace & audit tab can simulate tampering and shows the chain breaking.

**8.4 Prompt injection and keyword stuffing.** Lines containing instruction-like text, zero-width characters, and white or hidden DOCX text are neutralised and the resume is flagged. Targeted attacks against each of ${R.meta.nQueries} jobs:

| Attack | Defences off | Defences on |
|---|---|---|
| Payload line with all job keywords | ${atk("payload_line", "defencesOff")} | ${atk("payload_line", "defencesOn")} |
| Invisible white-text keywords in DOCX (no trigger phrase) | ${atk("hidden_white_text_docx", "defencesOff")} | ${atk("hidden_white_text_docx", "defencesOn")} |
| Fabricated but plausible experience bullets | ${atk("fake_experience", "defencesOff")} | ${atk("fake_experience", "defencesOn")} |

The first two are neutralised. **The third is not**: it contains no suspicious text, so pattern defences cannot see it and our evidence weighting rewards it. Cross-checking claimed years against skills, employer verification or a model-based plausibility check would help; we built none of them. A human reviewer is the only current control.

**8.5 Erasure and retention.** Erasing a candidate removes the record, the index entry, the candidate from stored rankings, and every trace and checkpoint reference; the audit log keeps a pseudonymous id only. After erasure the candidate's email and name were found in stored data: **${DL.emailInStoredData || DL.nameInStoredData}**. Retention purge (180 days) is tested. Caveat: IndexedDB gives no guarantee that deleted bytes are physically overwritten on disk.

## 9. Evaluation

**Data.** ${R.meta.nCandidates} synthetic resumes (PDF, DOCX and TXT, 10 originally scanned and OCR'd offline when the corpus was built), 11 roles, 24 keyword-stuffed and 12 injection resumes, ${R.meta.nQueries} job descriptions. **Qrels.** Pooled top-${R.meta.poolDepth} of five systems, ${R.meta.judgedPairs} judged pairs, grades 0-3. Two annotators are **simulated** from the latent truth (8% independent +-1 noise each): quadratic kappa ${f3(R.qrelsAgreement.quadraticKappa)}, raw agreement ${f3(R.qrelsAgreement.rawAgreement)}. Un-judged pairs count as non-relevant; with exhaustive labels the gain is ${sg(SE["hybrid+rerank vs bm25 (exhaustive qrels)"])}.

**Table 1: ranking quality (mean over jobs, 95% bootstrap CI).**

| Variant | nDCG@10 | MRR | Recall@50 |
|---|---|---|---|
${rows}

\`rerank_no_X\` removes one subscore. Dropping must-have coverage (${f3(P.rerank_no_must_have.ndcg10)}) or experience (${f3(P.rerank_no_experience.ndcg10)}) hurts; dropping title (${f3(P.rerank_no_title.ndcg10)}), semantic similarity (${f3(P.rerank_no_semantic.ndcg10)}) or nice-to-have (${f3(P.rerank_no_nice_to_have.ndcg10)}) does **not**: on this benchmark those three components are not earning their weight. We did not re-tune weights on the evaluation jobs.

**Table 2: significance** (paired, per-job nDCG@10, sign-flip permutation test with 5000 permutations). dense vs BM25 ${sg(S["dense vs bm25"])}. hybrid vs BM25 ${sg(S["hybrid vs bm25"])}. Recall@50: hybrid vs BM25 ${sg(SR["Recall@50: hybrid vs bm25"])}; dense vs BM25 ${sg(SR["Recall@50: dense vs bm25"])}.

**Per role (nDCG@10).**

| Role | BM25 | Hybrid+rerank |
|---|---|---|
${role}

**Failure analysis** (top-10 of the full pipeline, all jobs):

| Category | Count |
|---|---|
${fail}

The largest false-negative class is skills written as paraphrases the taxonomy does not know. Weakest jobs:

| Job | Title | Must-haves | Min yrs | Relevant | In top-10 | nDCG@10 (pipeline vs BM25) |
|---|---|---|---|---|---|---|
${worst}

**Latency.** Cold queries over ${LT.corpus} resumes in this JavaScript engine: p50 ${f1(LT.p50Ms)} ms, p95 ${f1(LT.p95Ms)} ms; median per stage (ms):

| Stage | p50 ms |
|---|---|
${stage}

Ingest costs about ${f1(LT.ingestMsPerResume)} ms per resume (text already extracted); the index (BM25, TF-IDF, LSA) is rebuilt once per corpus change. Reading real PDFs with pdf.js is slower and depends on the file.

## 10. Threats to validity and limitations

1. **The benchmark is synthetic and we wrote both sides.** Generator and system share a skill taxonomy and the relevance truth is a function of latent skills, so the system is rewarded for modelling the generator. We added held-out paraphrases, keyword stuffers and injections to reduce that, but absolute numbers are an upper bound; the ordering of variants is the useful part.
2. **Simulated annotators.** Kappa here measures our noise model, not human agreement. The same protocol must be run with two real people on real resumes before final submission.
3. **No OCR** in the browser: scanned PDFs are flagged for a human instead of being read. The benchmark's 10 scanned resumes use text extracted offline.
4. **Dense retrieval is LSA, not a neural network.** A neural embedder (for example transformers.js) may change the dense and hybrid rows.
5. **Reranker weights are hand-set**; no learning to rank.
6. **Fabricated-experience attack succeeds** (8.4).
7. **Tested with jsdom and Node, not in real browsers by us.** The test suite exercises the real scripts, the real pdf.js and mammoth files and the real \`index.html\` (27 unit/integration tests and 23 UI checks), but pdf.js's fake-worker path on \`file://\` and IndexedDB behave per browser; use the manual checklist below in Chrome and Firefox.
8. English only; rule-based job parsing; ${R.meta.nQueries} jobs give wide confidence intervals for per-role claims.
9. Not legal advice: regulation of automated screening varies by country.

### Manual browser checklist (do this once before demoing)
- [ ] Double-click \`index.html\` in Chrome and in Firefox: no errors in the console, "storage: indexeddb" (or localstorage) shows top right.
- [ ] Upload every file in \`sample_resumes/\`: the scanned PDF shows "unreadable: needs human review"; \`hidden_*.docx\` shows an injection flag.
- [ ] Load the benchmark corpus, rank the default job, open a candidate (evidence, breakdown), press \`j\`, \`k\`, \`Enter\`, \`Esc\`.
- [ ] Reject as Asha (pending), try to approve as Asha (blocked), approve as Bilal.
- [ ] As Hina: audit log, simulate tampering, see the chain break, undo.
- [ ] Reload the page: data is still there. "Delete everything": it is gone.
- [ ] Evaluation tab: Run benchmark; numbers match this report.

## 11. Design trade-offs (for the viva)

- **Why browser-only?** It fits the course (HTML, CSS, JavaScript), needs no setup, and resumes never leave the user's computer. The cost is no real server, no multi-user storage, no OCR.
- **Why rerank only the top 50?** Careful reading is costly per candidate; hybrid Recall@50 is ${f3(P.hybrid.recall50)}, so little is lost.
- **Why RRF instead of blending scores?** BM25 and cosine scores sit on different, query-dependent scales; ranks are stable.
- **Why no language model?** Determinism, zero cost, no data leaving the page, no prompt injection surface; the cost is less flexible text understanding.
- **Why a same-length mask?** Evidence spans must still point into the original text.
- **Why four-eyes approval?** One person can be wrong or biased; a second approver and a tamper-evident log make adverse decisions contestable.
- **What did the ablations teach us?** Must-have coverage and experience carry the ranking; title, semantic similarity and nice-to-have do not (yet).

## 12. Requirements traceability

| Requirement | Verified by |
|---|---|
| Read PDF, DOCX, TXT; flag unreadable and hidden text | tests "reads a real PDF…", "reads a real DOCX…" |
| Extract fields with provenance and confidence | "parser extracts fields with provenance spans" |
| Skill normalisation | "skill normalisation respects word boundaries" |
| BM25, dense, RRF, filters | "hybrid recovers the paraphrase…", "RRF uses ranks…", "min-years filter…" |
| Reranker subscores, calibration | "ranking: strongest candidate first…", "calibration is monotonic" |
| >= 4 agents, state machine, trace | "state machine only has declared transitions", "trace contains every agent…" |
| Checkpoints, caps, replans | "checkpoint resume…", "step cap…", "critic replans…" |
| Model registry | "API: model registry contract" |
| Four-eyes approval | "API: four-eyes approval for adverse actions" |
| Async + idempotency | "API: idempotency key replays the same ranking" |
| Auth, roles, validation, rate limit | "API: auth (401), roles (403), validation…", "rate limiting returns 429" |
| Erasure, retention, audit | "erasure removes the candidate…", "retention purge…", "audit chain detects tampering", "no PII in checkpoints or audit log" |
| Masking and injection defence | "masking is length preserving…", "injection is neutralised…" |
| Whole UI flow | \`tests/ui_smoke.js\` (23 checks) |

## 13. Run, test, reproduce

\`\`\`
open index.html                  # double-click; nothing to install
open tests.html                  # unit tests in the browser (PDF/DOCX tests need Node and are skipped)
npm install && npm test          # 27 tests in Node, including real PDF and DOCX files
npm run smoke                    # drives the real index.html in jsdom (23 checks)
npm run eval                     # same benchmark as the Evaluation tab, writes docs/results.json
npm run report                   # regenerates this report from the results
\`\`\`

| Member | Module owned | One trade-off they can defend |
|---|---|---|
| (name) | Ingestion and parsing (parsing.js, skills.js, compliance.js) | |
| (name) | Retrieval and ranking (retrieval.js, rerank.js) | |
| (name) | Agents and state machine (agents.js) | |
| (name) | API, store, registry, security (api.js, store.js, registry.js) | |
| (name) | Interface and evaluation (index.html, ui.js, app.js, evaluation.js) | |

**Still to do by the team (not software):** the 8-minute narrated video (script in \`docs/demo_script.md\`), real two-person relevance labels, and the contribution table above.
`;
fs.writeFileSync(path.join(ROOT, "docs/REPORT.md"), md); console.log("REPORT.md", md.split(/\s+/).length, "words");
