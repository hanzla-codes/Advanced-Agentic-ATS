/* Loads the browser scripts into Node in the same order as index.html. */
const fs = require("fs"), vm = require("vm"), path = require("path");
globalThis.window = globalThis;
const ROOT = path.resolve(__dirname, "..");
const ORDER = ["js/taxonomy.js", "js/util.js", "js/skills.js", "js/compliance.js", "js/registry.js", "js/parsing.js", "js/retrieval.js", "js/rerank.js",
  "js/agents.js", "js/store.js", "js/service.js", "js/api.js", "js/calibration.js", "js/evaluation.js"];
function load(extra) {
  for (const f of ORDER.concat(extra || [])) { const p = path.join(ROOT, f); if (fs.existsSync(p)) vm.runInThisContext(fs.readFileSync(p, "utf8"), { filename: f }); }
  return globalThis.ATS;
}
module.exports = { load, ROOT };
