const path = require("path"), vm = require("vm"), fs = require("fs");
const { load, ROOT } = require("./load.js"), A = load();
globalThis.JSZip = require("jszip"); globalThis.mammoth = require("./../lib/mammoth.browser.min.js");   // the exact browser build
const pdfjs = require("pdfjs-dist/legacy/build/pdf.js"); pdfjs.GlobalWorkerOptions.workerSrc = require.resolve("pdfjs-dist/legacy/build/pdf.worker.js"); globalThis.pdfjsLib = pdfjs;
globalThis.require = require; globalThis.__dirname = __dirname;
vm.runInThisContext(fs.readFileSync(path.join(__dirname, "tests.js"), "utf8"));
A.runTests(true).then((r) => { r.forEach((t) => console.log((t.status === "pass" ? "ok   " : "FAIL ") + t.name + (t.error ? "  -> " + t.error : ""))); const bad = r.filter((t) => t.status === "FAIL").length; console.log(`\n${r.length - bad}/${r.length} passed`); process.exit(bad ? 1 : 0); });
