/* node tools/run_eval.js  -> runs the same benchmark the Evaluation tab runs, writes docs/results.json and js/calibration.js */
const fs = require("fs"), path = require("path"), vm = require("vm"), { load, ROOT } = require("../tests/load.js");
vm.runInThisContext(fs.readFileSync(path.join(ROOT, "data/dataset.js"), "utf8"));
const A = load();
A.evaluation.runBenchmark({ onProgress: (m) => process.stderr.write(m + "\n") }).then((R) => {
  fs.writeFileSync(path.join(ROOT, "docs/results.json"), JSON.stringify(R, null, 1));
  fs.writeFileSync(path.join(ROOT, "js/calibration.js"), `/* fitted on dev queries (even-numbered JDs) by tools/run_eval.js */\nwindow.ATS = window.ATS || {};\nATS.calibration = { a: ${R.fittedCalibration.a.toFixed(4)}, b: ${R.fittedCalibration.b.toFixed(4)}, fitted: true };\n`);
  console.log("done", R.meta.runtimeS, "s");
}).catch((e) => { console.error(e); process.exit(1); });
