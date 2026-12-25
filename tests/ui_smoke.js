/* Loads the REAL index.html in jsdom (scripts executed as in a browser) and drives the UI: upload, rank, drawer, approvals,
   erase, audit tamper, models, benchmark. Not a real browser, but it exercises every click handler and the DOM it builds. */
const { JSDOM, VirtualConsole } = require("jsdom"), fs = require("fs"), path = require("path"), ROOT = path.resolve(__dirname, "..");
const vc = new VirtualConsole(); const errors = []; vc.on("jsdomError", (e) => errors.push(e.message.slice(0, 200))); vc.on("error", (e) => errors.push(String(e).slice(0, 200)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const dom = await JSDOM.fromFile(path.join(ROOT, "index.html"), { runScripts: "dangerously", resources: "usable", pretendToBeVisual: true, virtualConsole: vc, url: "file://" + ROOT + "/index.html" });
  const w = dom.window, d = w.document; let fails = 0;
  w.confirm = () => true; w.URL.createObjectURL = () => "blob:x";
  const check = (name, cond, extra) => { console.log((cond ? "ok   " : "FAIL ") + name + (cond ? "" : "  -> " + (extra || ""))); if (!cond) fails++; };
  for (let i = 0; i < 100 && !w.ATS_APP; i++) await sleep(50);
  check("app booted with no script errors", !!w.ATS_APP && errors.length === 0, errors.join(" | "));
  const A = w.ATS, $ = (s) => d.querySelector(s), click = (el) => el.dispatchEvent(new w.MouseEvent("click", { bubbles: true })), until = async (fn, ms = 5000) => { for (let t = 0; t < ms; t += 50) { if (fn()) return true; await sleep(50); } return false; };
  check("7 tabs rendered", d.querySelectorAll("#tabs button").length === 7); check("4 users in switcher", d.querySelectorAll("#user option").length === 4);
  // load benchmark corpus + rank the default job
  click($("#btn-bench")); check("benchmark corpus loads (300 candidates)", await until(() => /Loaded 300/.test($("#upmsg").textContent), 20000) && w.ATS_APP.store.countCandidates() === 300, $("#upmsg").textContent);
  check("candidate table renders", await until(() => d.querySelectorAll("#cand-table tbody tr").length === 300));
  w.ATS_APP.showTab("rank"); const sj = $("#sample-jd"); sj.value = "0"; sj.dispatchEvent(new w.Event("change")); check("sample job fills the textarea", /Required/.test($("#jd").value));
  click($("#btn-rank")); check("ranking completes and renders rows", await until(() => d.querySelectorAll("#rank-out tbody tr").length >= 5), $("#rank-status").textContent);
  const first = d.querySelector("#rank-out tbody tr"); click(first); check("drawer opens with evidence + score breakdown", $("#drawer").classList.contains("open") && /Evidence/.test($("#drawer").textContent) && d.querySelectorAll("#drawer .kv").length === 5);
  w.document.dispatchEvent(new w.KeyboardEvent("keydown", { key: "Escape", bubbles: true })); check("Escape closes the drawer", !$("#drawer").classList.contains("open"));
  // approvals: request reject as Asha, approve as same user (403), as Bilal (200)
  click(first); const rejectBtn = [...d.querySelectorAll("#drawer button")].find((b) => /^Reject/.test(b.textContent)); click(rejectBtn); check("reject is recorded as PENDING", await until(() => /PENDING/.test($("#dmsg").textContent)), $("#dmsg") && $("#dmsg").textContent);
  w.ATS_APP.showTab("approvals"); await sleep(100); const approve = [...d.querySelectorAll("#approvals button")].find((b) => b.textContent === "Approve"); click(approve); await sleep(100);
  check("same person cannot approve (403 toast)", /403/.test($("#toast").textContent), $("#toast").textContent);
  const us = $("#user"); us.value = "recruiter-bilal-key"; us.dispatchEvent(new w.Event("change")); await sleep(150); click([...d.querySelectorAll("#approvals button")].find((b) => b.textContent === "Approve")); await sleep(150);
  check("a different recruiter can approve", /approved/i.test(d.querySelector("#approvals").textContent), d.querySelector("#approvals").textContent.slice(0, 200));
  // RBAC + audit + tamper
  w.ATS_APP.showTab("audit"); click($("#btn-audit")); await sleep(150); check("non-admin cannot read the audit log", /403/.test($("#audit-out").textContent), $("#audit-out").textContent);
  us.value = "admin-hina-key"; us.dispatchEvent(new w.Event("change")); await sleep(100); click($("#btn-audit")); await sleep(200); check("admin sees a valid hash chain", /chain OK/.test($("#audit-verify").textContent), $("#audit-verify").textContent);
  click($("#btn-tamper")); await sleep(200); check("tampering is detected", /BROKEN/.test($("#audit-verify").textContent), $("#audit-verify").textContent); click($("#btn-repair")); await sleep(200); check("repair restores the chain", /chain OK/.test($("#audit-verify").textContent));
  click($("#btn-trace")); await sleep(100); check("trace table lists agents", /critic/.test($("#trace-out").textContent) && /compliance/.test($("#trace-out").textContent));
  // erase a candidate as admin
  w.ATS_APP.showTab("candidates"); await sleep(150); const before = w.ATS_APP.store.countCandidates(); click([...d.querySelectorAll("#cand-table button")].find((b) => b.textContent === "Erase")); await sleep(200);
  check("admin can erase a candidate", w.ATS_APP.store.countCandidates() === before - 1);
  w.ATS_APP.showTab("models"); await sleep(100); check("models tab shows measured latency", /bm25-okapi/.test($("#models-out").textContent) && d.querySelectorAll("#models-out tbody tr").length >= 7);
  // XSS: a resume whose name is a script tag must render as text
  const xss = "<img src=x onerror=window.__pwned=1>"; w.ATS_APP.service.ingestText(`Evil Name\n${xss}\n\nSKILLS\nPython\n`, "evil.txt", "t"); w.ATS_APP.showTab("candidates"); await sleep(200);
  check("untrusted text cannot inject HTML", !w.__pwned && !d.querySelector("#cand-table img"));
  // benchmark in the page
  w.ATS_APP.showTab("eval"); click($("#btn-eval")); check("benchmark runs in the page and renders tables", await until(() => d.querySelectorAll("#eval-out .card").length >= 8 && !$("#btn-eval").disabled, 60000), $("#eval-status").textContent);
  check("results show gain over BM25 and the failing attack", /gain over BM25/.test($("#eval-out").textContent) && /fabricated-experience attack succeeds/.test($("#eval-out").textContent));
  check("no uncaught script errors during the whole session", errors.length === 0, errors.join(" | "));
  console.log(fails ? `\n${fails} FAILED` : "\nall UI checks passed"); process.exit(fails ? 1 : 0);
})();
