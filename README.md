# Advanced Agentic ATS (HTML, CSS, JavaScript)

An applicant tracking system that runs **entirely in the browser**. No server, no install, no network.

[https://hanzla-codes.github.io/Advanced-Agentic-ATS/](https://hanzla-codes.github.io/Advanced-Agentic-ATS/)

**Run it:** double-click `index.html` (Chrome or Firefox).

```
index.html  css/style.css  tests.html
js/         taxonomy, util, skills, compliance, registry, parsing, retrieval, rerank, agents, store, service, api, calibration, evaluation, ui, app
lib/        pdf.js, mammoth, JSZip (local copies, so it works offline; see lib/LICENSES.txt)
data/       dataset.js  (seeded synthetic benchmark: 300 resumes, 32 jobs, truth labels)
sample_resumes/   a few PDF / DOCX / TXT files to try the upload box (incl. a scanned PDF and a DOCX with hidden text)
tests/      tests.js (shared by Node and tests.html), run_node.js, ui_smoke.js (drives the real index.html in jsdom)
tools/      run_eval.js, build_report.js, build_data.py (one-off exporter from the Python reference prototype)
docs/       REPORT.md, demo_script.md, results.json
```

## What it does
BM25 + dense (TF-IDF/LSA) retrieval fused with Reciprocal Rank Fusion, a reranker with inspectable subscores, seven agents under an explicit state machine (checkpoints, caps, traces), evidence-linked explanations, a model registry with measured latency, human approval with a four-eyes rule, hash-chained audit log, erasure and retention, PII masking, prompt-injection defence, and an in-page benchmark (Evaluation tab).

The interface talks to the engine only through `ATS.api.request(method, path, {apiKey, body, headers})`, which has the contract of a REST service (auth, roles, 202 + Location, idempotency, 401/403/404/409/415/422/429).

## Test
```
npm install      # dev tools only (jsdom, pdfjs-dist, mammoth, jszip); the app itself needs nothing
npm test         # 27 tests in Node, incl. real PDF and DOCX files
npm run smoke    # 23 UI checks on the real index.html in jsdom
npm run eval     # the same benchmark as the Evaluation tab; writes docs/results.json
npm run report   # regenerates docs/REPORT.md from the results
```
Or open `tests.html` in a browser for the unit tests.

## Read this first
`docs/REPORT.md` section 10 lists the limits: synthetic benchmark with simulated annotators, no OCR, LSA instead of a neural embedder, and a fabricated-experience attack that is not caught. Tests ran in Node and jsdom, not in real browsers: do the manual checklist in the report once.
