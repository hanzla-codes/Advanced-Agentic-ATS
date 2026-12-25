/* Resume parsing with provenance and confidence.
   parseText()  : pure function, works in the browser and in Node tests.
   readFile()   : PDF (pdf.js), DOCX (mammoth + JSZip hidden-text check), TXT.
   No OCR in the browser build: image-only PDFs are flagged for human review. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  const { sha256hex } = ATS.util, SK = ATS.skills, C = ATS.compliance;
  ATS.config = ATS.config || { today: null };           // tests / benchmark pin the date; the app uses the real one
  const today = () => ATS.config.today || new Date();

  const SECTION_NAMES = {
    summary: ["summary", "profile", "objective", "about me"],
    experience: ["experience", "work experience", "employment", "professional experience", "work history"],
    skills: ["skills", "technical skills", "core skills", "key skills", "technologies"],
    education: ["education", "academic background", "qualifications"],
    projects: ["projects", "personal projects"],
    certifications: ["certifications", "certificates", "courses"],
  };
  const HEAD2SEC = {}; for (const [s, hs] of Object.entries(SECTION_NAMES)) hs.forEach((h) => (HEAD2SEC[h] = s));
  const MONTHS = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"];
  const MON = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)";
  const DATE_RANGE_SRC = `((?:${MON}[a-z]*\\.?\\s+)?(?:19|20)\\d{2})\\s*(?:-|–|—|to)\\s*((?:${MON}[a-z]*\\.?\\s+)?(?:19|20)\\d{2}|present|current|now)`;
  const DEGREE = /\b(ph\.?d|doctorate|master'?s?|m\.?sc|mba|bachelor'?s?|b\.?sc|b\.?s\.?c?s?|b\.?e\.?|bs ?cs|diploma)\b/gi;

  function splitSections(text) {
    const marks = [], re = /^[ \t]*([A-Za-z &\/]{3,40}):?[ \t]*$/gm; let m;
    while ((m = re.exec(text))) { const k = m[1].trim().toLowerCase(); if (HEAD2SEC[k]) marks.push([m.index, m.index + m[0].length, HEAD2SEC[k]]); }
    const sections = {};
    marks.forEach(([s, e, name], i) => { const end = i + 1 < marks.length ? marks[i + 1][0] : text.length; if (!(name in sections)) sections[name] = [e, end]; });
    return sections;
  }
  function toDate(tok, ref) {
    tok = tok.toLowerCase().trim();
    if (["present", "current", "now"].includes(tok)) return ref.getFullYear() + ref.getMonth() / 12;
    const y = parseInt(tok.match(/(?:19|20)\d{2}/)[0], 10), mm = tok.match(/^[a-z]{3}/);
    if (!mm) return y + 0.5;                       // year only -> mid-year (unbiased)
    const mi = MONTHS.indexOf(mm[0]); return y + (mi < 0 ? 6 : mi) / 12;
  }
  function yearsOf(text, sections) {
    const [s, e] = sections.experience || [0, text.length], seg = text.slice(s, e), ref = today(), iv = [];
    for (const m of seg.matchAll(new RegExp(DATE_RANGE_SRC, "gi"))) {
      const a = toDate(m[1], ref), b = toDate(m[2], ref);
      if (b >= a && b - a < 50) iv.push([a, b]);
    }
    iv.sort((x, y) => x[0] - y[0]);
    let total = 0, cur = null;
    for (const [a, b] of iv) { if (!cur) cur = [a, b]; else if (a <= cur[1]) cur[1] = Math.max(cur[1], b); else { total += cur[1] - cur[0]; cur = [a, b]; } }
    if (cur) total += cur[1] - cur[0];
    return [Math.round(total * 10) / 10, iv.length];
  }
  function titlesOf(text, sections) {
    if (!sections.experience) return [];
    const [s, e] = sections.experience, out = [];
    for (const line of text.slice(s, e).split("\n")) {
      if (new RegExp(DATE_RANGE_SRC, "i").test(line)) {
        let head = line.replace(new RegExp(DATE_RANGE_SRC, "gi"), "");
        head = head.split(/\s[|@,\-–—]\s|\sat\s/)[0].replace(/^[ |,\-–—()]+|[ |,\-–—()]+$/g, "");
        if (head.length >= 3 && head.length <= 60) out.push(head);
      }
    }
    return out;
  }
  function skillEvidence(blind, sections) {
    const best = {};
    for (const h of SK.findSkills(blind)) {
      let sec = "other";
      for (const [name, [s, e]] of Object.entries(sections)) if (h.start >= s && h.start < e) { sec = name; break; }
      const ls = blind.lastIndexOf("\n", h.start - 1) + 1; let le = blind.indexOf("\n", h.end); if (le < 0) le = blind.length;
      let w, kind;
      if (SK.WEAK_CONTEXT.test(blind.slice(ls, le))) [w, kind] = [0.3, "weak_claim"];
      else if (["experience", "projects", "summary"].includes(sec)) [w, kind] = [1.0, "used_in_context"];
      else if (sec === "skills") [w, kind] = [0.7, "listed"];
      else if (sec === "certifications") [w, kind] = [0.6, "certified"];
      else [w, kind] = [0.5, "mentioned"];
      const cur = best[h.canonical];
      if (!cur || w > cur.weight) best[h.canonical] = { ...h, section: sec, weight: w, kind, lineStart: ls, lineEnd: le };
    }
    return Object.values(best);
  }

  function parseText(text, filename, o) {
    o = o || {};
    const sanitize = o.sanitize !== false, method = o.method || "txt", hidden = o.hidden || [];
    const conf = { text: o.textConf == null ? 1.0 : o.textConf };
    const r = { candidateId: "cand_" + sha256hex(filename + "\n" + text).slice(0, 12), filename, parseMethod: method, text,
      blindText: "", name: null, email: null, phone: null, yearsExperience: 0, titles: [], degrees: [], sections: {}, skills: [],
      confidence: conf, flags: {}, needsReview: false, pages: o.pages || [[0, text.length]], createdAt: Date.now() };
    const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
    for (const l of lines.slice(0, 5)) {
      const toks = l.split(/\s+/);
      if (toks.length >= 2 && toks.length <= 4 && toks.every((t) => /^[A-Za-z.'-]+$/.test(t)) && !HEAD2SEC[l.toLowerCase()]) {
        r.name = l; conf.name = text.startsWith(l) ? 0.9 : 0.7; break;
      }
    }
    const em = text.match(C.EMAIL.source ? new RegExp(C.EMAIL.source) : /x/); if (em) { r.email = em[0]; conf.email = 0.99; }
    for (const m of text.matchAll(/(\+?\d[\d\s()-]{8,16}\d)/g)) {
      if (m[1].replace(/\D/g, "").length >= 10 && !new RegExp(DATE_RANGE_SRC, "i").test(m[1])) { r.phone = m[1].trim(); conf.phone = 0.9; break; }
    }
    r.sections = splitSections(text);
    const [yrs, nRanges] = yearsOf(text, r.sections);
    r.yearsExperience = yrs; conf.yearsExperience = nRanges ? 0.9 : 0.3;
    r.titles = titlesOf(text, r.sections);
    const [ds, de] = r.sections.education || [0, 0];
    r.degrees = [...new Set([...text.slice(ds, de).matchAll(DEGREE)].map((m) => m[0].toLowerCase()))].sort();
    conf.sections = Math.min(1, Object.keys(r.sections).length / 4);
    if (sanitize) {
      [r.blindText, r.flags] = C.blindView(text, r.name, hidden);
      if (hidden.length) {
        r.flags.hiddenText = hidden.map((h) => h.slice(0, 80));
        hidden.forEach((h) => r.flags.injection.push({ type: "hidden_text", start: 0, end: 0, text: h.slice(0, 80) }));
      }
    } else { r.blindText = text; r.flags = { pii: [], sensitive: [], injection: [] }; }   // evaluation-only: defences OFF
    r.skills = skillEvidence(r.blindText, r.sections);
    conf.skills = r.skills.length ? 0.9 : 0.2;
    r.needsReview = method === "pdf_unreadable" || Math.min(conf.text, conf.sections) < 0.5 || r.flags.injection.length > 0;
    return r;
  }

  // ------------------------------------------------------------- file readers
  function pdfLines(items) {
    const rows = new Map();
    for (const it of items) {
      if (!it.str || !it.str.trim()) continue;
      const key = Math.round(it.transform[5] / 3);
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(it);
    }
    return [...rows.keys()].sort((a, b) => b - a).map((k) =>
      rows.get(k).sort((a, b) => a.transform[4] - b.transform[4]).map((i) => i.str).join(" ").replace(/\(cid:(127|149)\)/g, "•"));
  }
  async function readPdf(buf) {
    const pdfjs = root.pdfjsLib; if (!pdfjs) throw new Error("pdf.js not loaded");
    if (pdfjs.GlobalWorkerOptions && !pdfjs.GlobalWorkerOptions.workerSrc) pdfjs.GlobalWorkerOptions.workerSrc = "lib/pdf.worker.min.js";
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf), useSystemFonts: true }).promise;
    let text = "", pages = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const content = await (await doc.getPage(p)).getTextContent(), start = text.length;
      for (const l of pdfLines(content.items)) text += l + "\n";
      pages.push([start, text.length]);
    }
    if (text.trim().length < 80) return { text, pages, method: "pdf_unreadable", textConf: 0.0, hidden: [] };
    return { text, pages, method: "pdf_layout", textConf: 0.98, hidden: [] };
  }
  const unesc = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  async function readDocx(buf) {
    const mammoth = root.mammoth, JSZip = root.JSZip; if (!mammoth || !JSZip) throw new Error("mammoth/JSZip not loaded");
    const text = (await mammoth.extractRawText({ arrayBuffer: buf })).value.replace(/\n\n/g, "\n") + "\n";
    const xml = await (await JSZip.loadAsync(buf)).file("word/document.xml").async("string");
    const hidden = [];
    for (const run of xml.match(/<w:r[ >][\s\S]*?<\/w:r>/g) || []) {
      if (/<w:color [^>]*w:val="FFFFFF"/i.test(run) || /<w:vanish\b/.test(run)) {
        const t = [...run.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map((m) => unesc(m[1])).join("").trim();
        if (t) hidden.push(t);
      }
    }
    return { text, pages: [[0, text.length]], method: "docx", textConf: 0.98, hidden };
  }
  async function readFile(file) {
    const name = file.name.toLowerCase();
    const buf = file.arrayBuffer ? await file.arrayBuffer() : file.buffer;
    if (name.endsWith(".pdf")) return Object.assign(await readPdf(buf), { filename: file.name });
    if (name.endsWith(".docx")) return Object.assign(await readDocx(buf), { filename: file.name });
    if (name.endsWith(".txt")) { const text = new TextDecoder().decode(buf); return { text, pages: [[0, text.length]], method: "txt", textConf: 1.0, hidden: [], filename: file.name }; }
    throw new Error("unsupported file type (use .pdf .docx .txt)");
  }
  ATS.parsing = { parseText, readFile, readPdf, readDocx, splitSections, yearsOf };
})(typeof window !== "undefined" ? window : globalThis);
