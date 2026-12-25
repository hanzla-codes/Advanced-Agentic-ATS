/* Tiny DOM helpers. Everything is built with textContent / createElement, never innerHTML:
   resume text is untrusted and must not be able to inject HTML or script into the page. */
(function (root) {
  const ATS = (root.ATS = root.ATS || {});
  function h(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === "class") e.className = v; else if (k.startsWith("on")) e.addEventListener(k.slice(2), v); else if (k === "html") throw new Error("innerHTML is not allowed"); else e.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c instanceof Node ? c : document.createTextNode(String(c)));
    return e;
  }
  const f3 = (x) => (x == null ? "-" : Number(x).toFixed(3)), f1 = (x) => (x == null ? "-" : Number(x).toFixed(1)), pc = (x) => (x * 100).toFixed(1) + "%";
  function table(head, rows, opts) {
    opts = opts || {};
    return h("div", { class: "scroll" }, h("table", {}, h("thead", {}, h("tr", {}, head.map((c) => h("th", { scope: "col" }, c)))),
      h("tbody", {}, rows.map((r, i) => h("tr", { class: opts.onRow ? "click" : "", tabindex: opts.onRow ? "0" : null, onclick: opts.onRow ? () => opts.onRow(i) : null, onkeydown: opts.onRow ? (e) => { if (e.key === "Enter") opts.onRow(i); } : null }, r.map((c) => h("td", {}, c)))))));
  }
  function bar(v) { return h("div", { class: "bar", role: "img", "aria-label": (v * 100).toFixed(0) + " percent" }, h("i", { style: "width:" + Math.max(0, Math.min(1, v)) * 100 + "%" })); }
  // grouped bar chart with CI whiskers, as SVG
  function chart(items, title) {
    const NS = "http://www.w3.org/2000/svg", W = 640, H = 250, L = 150, bw = 22, gap = 10, el = (t, a, txt) => { const e = document.createElementNS(NS, t); for (const [k, v] of Object.entries(a || {})) e.setAttribute(k, v); if (txt != null) e.textContent = txt; return e; };
    const svg = el("svg", { viewBox: `0 0 ${W} ${Math.max(H, items.length * (bw + gap) + 50)}`, width: "100%", role: "img", "aria-label": title });
    svg.append(el("text", { x: 4, y: 14, "font-weight": "600" }, title));
    const x = (v) => L + v * (W - L - 40);
    [0, 0.25, 0.5, 0.75, 1].forEach((t) => { svg.append(el("line", { x1: x(t), x2: x(t), y1: 24, y2: 24 + items.length * (bw + gap), stroke: "currentColor", opacity: 0.12 }), el("text", { x: x(t) - 8, y: 36 + items.length * (bw + gap) }, t.toFixed(2))); });
    items.forEach((it, i) => { const y = 28 + i * (bw + gap);
      svg.append(el("text", { x: L - 6, y: y + bw * 0.7, "text-anchor": "end" }, it.label), el("rect", { x: L, y, width: Math.max(1, x(it.value) - L), height: bw, fill: it.color || "#b4482a", rx: 3 }));
      if (it.lo != null) svg.append(el("line", { x1: x(it.lo), x2: x(it.hi), y1: y + bw / 2, y2: y + bw / 2, stroke: "currentColor", "stroke-width": 1.5 }), el("line", { x1: x(it.lo), x2: x(it.lo), y1: y + 4, y2: y + bw - 4, stroke: "currentColor" }), el("line", { x1: x(it.hi), x2: x(it.hi), y1: y + 4, y2: y + bw - 4, stroke: "currentColor" }));
      svg.append(el("text", { x: x(it.hi != null ? it.hi : it.value) + 6, y: y + bw * 0.7 }, it.value.toFixed(3))); });
    return svg;
  }
  ATS.ui = { h, table, bar, chart, f3, f1, pc };
})(typeof window !== "undefined" ? window : globalThis);
