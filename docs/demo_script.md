# 8-minute demo script (narrate while you screen-record)

| Time | Show | Say |
|---|---|---|
| 0:00 | Double-click `index.html`; point at the tabs | Only HTML, CSS and JavaScript. No server; resumes never leave this computer. Keyword filters miss "k8s"; we retrieve broadly, rank carefully, explain, and a person decides. |
| 0:45 | Resumes tab: upload files from `sample_resumes/` | PDF and DOCX are read in the page. The scanned PDF is flagged for a human (no OCR here); the DOCX with white text is flagged for hidden keywords. |
| 1:30 | "Load 300-resume benchmark corpus" | Same corpus the evaluation uses. |
| 2:00 | Rank tab: pick a sample job, Rank | Seven agents under a state machine; hybrid search then reranker. Open a candidate: subscores times weights, evidence with page and character range, gaps, models used. Press j / k / Enter / Esc. |
| 3:30 | Same candidate: "Reject" | Recorded as PENDING: nothing adverse is automatic. |
| 4:00 | Approvals tab: Approve as the same user (blocked), switch to Bilal, approve | Four-eyes rule. |
| 4:45 | Trace & audit: show trace; as Hina load audit, Simulate tampering, Undo | Every agent and tool call is traced; the audit log is a hash chain, edits are detected. |
| 5:30 | Models tab | Registry with measured p95 latency, licences, cost; unimplemented models are listed as disabled, not hidden. |
| 6:00 | Evaluation tab: Run benchmark | BM25 vs dense vs hybrid vs +rerank with confidence intervals. Say which parts are NOT significant and which components did not help. |
| 7:00 | Prompt-injection table | White-text and payload attacks are neutralised; fabricated experience is NOT caught: our known limitation. |
| 7:30 | Candidates tab: Erase a candidate; Esc; run `npm test` | Erasure removes the person from index, rankings, traces and checkpoints. Close. |
