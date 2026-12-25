/* Skill taxonomy + normalisation. "k8s" -> "kubernetes"; every hit keeps its character span. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  const TAX = root.ATS_TAXONOMY;
  const aliasToCanon = new Map();
  for (const [canon, [, aliases]] of Object.entries(TAX)) for (const a of aliases) aliasToCanon.set(a.toLowerCase(), canon);
  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
  const sorted = [...aliasToCanon.keys()].sort((a, b) => b.length - a.length);
  // word-boundary aware (so "java" does not match inside "javascript", "c" is not an alias at all)
  const PATTERN = "(?<![\\w+#.])(" + sorted.map(esc).join("|") + ")(?![\\w+#]|\\.\\w)";
  const WEAK_CONTEXT = /(familiar with|exposure to|keywords?|buzzwords?|interested in|basic knowledge|awareness of|currently learning|hobby)/i;

  function findSkills(text) {
    const re = new RegExp(PATTERN, "gi"), out = [];
    let m;
    while ((m = re.exec(text))) out.push({ canonical: aliasToCanon.get(m[1].toLowerCase()), surface: m[1], start: m.index, end: m.index + m[1].length });
    return out;
  }
  const canonical = (t) => aliasToCanon.get(String(t).trim().toLowerCase()) || null;
  // append canonical skill tokens so aliases share a feature
  function expandText(text) {
    const c = [...new Set(findSkills(text).map((h) => h.canonical))].sort();
    return text + " " + c.map((x) => "skill_" + x.replace(/\W+/g, "_")).join(" ");
  }
  ATS.skills = { TAXONOMY: TAX, findSkills, canonical, expandText, WEAK_CONTEXT, aliasesOf: (c) => TAX[c][1] };
})(typeof window !== "undefined" ? window : globalThis);
