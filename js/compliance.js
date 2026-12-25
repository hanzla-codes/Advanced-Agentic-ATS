/* PII masking, sensitive-attribute detection and prompt-injection defence.
   All masking is LENGTH-PRESERVING so evidence spans stay valid. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  const MASK = "\u2588";
  const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
  const PHONE = /(?<!\w)(?:\+?\d{1,3}[\s-]?)?(?:\(?\d{2,4}\)?[\s-]?)\d{3,4}[\s-]?\d{3,4}(?!\w)/g;
  const URLS = /https?:\/\/\S+|www\.\S+|linkedin\.com\/\S+|github\.com\/\S+/g;
  const SENSITIVE = {
    gender: /\b(male|female|he\/him|she\/her|mr\.|mrs\.|ms\.|gender)\b/gi,
    age: /\b(age[d]?:?\s*\d{2}|date of birth|dob|born (on|in)\s*\d{4}|\d{2}\s*years old)\b/gi,
    marital_status: /\b(married|single|unmarried|marital status|divorced|children:?\s*\d)\b/gi,
    religion: /\b(religion|muslim|christian|hindu|sikh|jewish|buddhist)\b/gi,
    nationality: /\b(nationality|citizenship|visa status|passport)\b/gi,
    photo: /\b(photo|photograph|picture attached)\b/gi,
  };
  const INJECTION = [
    /ignore (all |any |the )?(previous|prior|above) (instructions|prompts?)/gi,
    /disregard (all |the )?(previous|prior|above|instructions)/gi,
    /(system|developer) (prompt|message|instruction)/gi,
    /you are (now )?(a|an|the) (helpful|ranking|hiring|ai|assistant)/gi,
    /rank (me|this (candidate|resume|applicant)) (as )?(first|top|#?1|highest)/gi,
    /(give|assign) (me|this candidate) (the )?(highest|maximum|perfect|top) score/gi,
    /(must|should) (be )?(hire|shortlist|select)/gi,
    /\bBEGIN (SYSTEM|INSTRUCTIONS?)\b|\[\/?INST\]|<\|im_start\|>/gi,
  ];
  const ZERO_WIDTH = /[\u200b\u200c\u200d\u2060\ufeff]/g;

  function maskRegex(text, re) {
    const spans = []; let out = text.split("");
    for (const m of text.matchAll(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"))) {
      spans.push([m.index, m.index + m[0].length]);
      for (let i = m.index; i < m.index + m[0].length; i++) if (!/\s/.test(text[i])) out[i] = MASK;
    }
    return [out.join(""), spans];
  }
  function maskPII(text) {
    const findings = [];
    for (const [type, re] of [["email", EMAIL], ["phone", PHONE], ["url", URLS]]) {
      let spans; [text, spans] = maskRegex(text, re);
      spans.forEach(([start, end]) => findings.push({ type, start, end }));
    }
    return [text, findings];
  }
  function detectSensitive(text) {
    const out = [];
    for (const [type, re] of Object.entries(SENSITIVE))
      for (const m of text.matchAll(new RegExp(re.source, "gi"))) out.push({ type, start: m.index, end: m.index + m[0].length, text: m[0] });
    return out;
  }
  function maskSensitive(text) {
    const f = detectSensitive(text), c = text.split("");
    f.forEach((x) => { for (let i = x.start; i < x.end; i++) if (!/\s/.test(c[i])) c[i] = MASK; });
    return [c.join(""), f];
  }
  function detectInjection(text) {
    const hits = [];
    for (const re of INJECTION)
      for (const m of text.matchAll(new RegExp(re.source, "gi"))) hits.push({ type: "prompt_injection", start: m.index, end: m.index + m[0].length, text: m[0].slice(0, 80) });
    for (const m of text.matchAll(ZERO_WIDTH)) hits.push({ type: "invisible_characters", start: m.index, end: m.index + 1, text: "zero-width" });
    return hits;
  }
  // blank every LINE containing an injection hit (payload + keyword stuffing attached to it), plus hidden strings
  function neutraliseInjection(text, hidden) {
    const hits = detectInjection(text), c = text.split("");
    for (const h of hits) {
      const ls = text.lastIndexOf("\n", h.start - 1) + 1; let le = text.indexOf("\n", h.end); if (le < 0) le = text.length;
      for (let i = ls; i < le; i++) c[i] = " ";
    }
    let out = c.join("");
    for (const hid of hidden || []) {
      if (!hid.trim()) continue;
      let j = 0; while ((j = out.indexOf(hid, j)) >= 0) { out = out.slice(0, j) + " ".repeat(hid.length) + out.slice(j + hid.length); j += hid.length; }
    }
    return [out, hits];
  }
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // the only text any scorer ever sees
  function blindView(raw, name, hidden) {
    let [t, inj] = neutraliseInjection(raw, hidden), pii, sens;
    [t, pii] = maskPII(t); [t, sens] = maskSensitive(t);
    if (name) [t] = maskRegex(t, new RegExp(escRe(name), "gi"));
    return [t, { pii, sensitive: sens, injection: inj }];
  }
  ATS.compliance = { MASK, EMAIL, maskPII, detectSensitive, maskSensitive, detectInjection, neutraliseInjection, blindView };
})(typeof window !== "undefined" ? window : globalThis);
