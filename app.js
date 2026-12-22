/* Visor forense del pipeline. Sin dependencias externas: funciona abriendo index.html desde disco.
   Portada: diagrama de los cinco bloques. Un bloque se despliega en caminos y pasos; un paso muestra
   su auditoría (micro-trazas reales y comprobaciones recalculadas), el fragmento esencial de su
   función, sus dependencias directas, su evidencia y, si las tiene, sus referencias. */
(function () {
  "use strict";
  const D = window.VIEWER_DATA;
  if (!D || !D.meta) {
    document.body.innerHTML = "<p style='padding:2rem'>Falta <code>data.js</code>: ejecuta <code>build_viewer_data.py</code>.</p>";
    return;
  }
  const META = D.meta, SH = D.shared || {};
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const blockOf = Object.fromEntries(D.blocks.map((b) => [b.id, b]));
  const ORDER = D.blocks.flatMap((b) => b.paths.flatMap((p) => p.steps));
  const KIND = { caller: "Lo llama", delegate: "Delega en", config: "Configuración", input: "Recibe de una etapa anterior", output: "Produce" };
  const state = { block: null, step: null, route: null, ri: 0, debug: false, view: null, rep: null, elem: null, hs: null, back: null, lastTour: null, lastElem: null, ds: null, sb: "home", sc: "signal", seed: 47 };
  const mounted = []; // charts to redraw on resize
  const SVGNS = "http://www.w3.org/2000/svg";

  // ------------------------------------------------------------------ helpers
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const md = (s) => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>");
  function h(tag, attrs = {}, html = "") {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "on") for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v === true ? "" : v);
    }
    if (html) e.innerHTML = html;
    return e;
  }
  function s(tag, attrs = {}, text) {
    const e = document.createElementNS(SVGNS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "on") for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn);
      else if (v !== null && v !== undefined && v !== false) e.setAttribute(k, v);
    }
    if (text !== undefined) e.textContent = text;
    return e;
  }
  const add = (parent, ...kids) => { kids.flat().forEach((k) => k && parent.appendChild(k)); return parent; };
  const norm = (t) => String(t).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const CJK_CH = /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/;
  const vlen = (t) => { let n = 0; for (const ch of t) n += CJK_CH.test(ch) ? 1.9 : 1; return n; };
  function clip(text, n) { // translate first, then cut to the visual width (a CJK character counts ~2 Latin ones)
    const t = trString(text);
    if (HARVEST || vlen(t) <= n) return t;
    let out = "";
    for (const ch of t) { if (vlen(out + ch) > n - 1) break; out += ch; }
    return out + "…";
  }
  function wrap(text, max, lines = 2) {
    text = trString(text);
    if (HARVEST) return [String(text)];
    return wrapLines(String(text), max, lines);
  }
  function wrapLines(text, max, lines = 2) { // text already in the reading language (curated texts never go through the catalogue)
    const pieces = []; // [text, space before]; every CJK character can start a line, closing punctuation never does
    String(text).split(/[ \t\n]+/).filter(Boolean).forEach((w) => {
      (w.match(/[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]|[^\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]+/g) || [w]).forEach((pc, k) => {
        if (k && pieces.length && /^[、。，．：；！？）」』】》・,.:;!?)\]]/.test(pc)) pieces[pieces.length - 1][0] += pc;
        else if (k && pieces.length && /[（「『【《(\[]$/.test(pieces[pieces.length - 1][0])) pieces[pieces.length - 1][0] += pc;
        else pieces.push([pc, k === 0]);
      });
    });
    const out = [];
    let cur = "";
    for (const [pc, sp] of pieces) {
      const cand = cur ? cur + (sp ? " " : "") + pc : pc;
      if (!cur || vlen(cand) <= max) cur = cand;
      else { out.push(cur); cur = pc; }
    }
    if (cur) out.push(cur);
    if (out.length > lines) { out.length = lines; out[lines - 1] = out[lines - 1].replace(/.{0,2}$/, "…"); }
    return out;
  }
  function toast(msg) {
    const t = $("#toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove("show"), 2200);
  }
  function copy(text, what) {
    const done = () => toast(`Copiado: ${what || text}`);
    const fallback = () => {
      const ta = h("textarea", { readonly: true, style: "position:fixed;top:-1000px;opacity:0" });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
      ta.remove();
      if (ok) done(); else window.prompt("Copia con Ctrl+C:", text);
    };
    if (navigator.clipboard && window.isSecureContext !== false) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  }
  const btn = (label, onclick, cls = "btn btn-small", attrs = {}) => h("button", { class: cls, type: "button", ...attrs, on: { click: onclick } }, label);
  function more(title, kids, open = false, cls = "more") {
    const d = h("details", { class: cls, open });
    d.appendChild(h("summary", {}, title));
    add(d, add(h("div", { class: "inner" }), kids));
    return d;
  }
  function table(head, rows, fmt = md) {
    const t = h("table");
    t.innerHTML = "<thead><tr>" + head.map((c) => `<th>${esc(c)}</th>`).join("") + "</tr></thead><tbody>" +
      rows.map((r) => "<tr>" + r.map((c) => `<td>${fmt(c)}</td>`).join("") + "</tr>").join("") + "</tbody>";
    return add(h("div", { class: "table-wrap" }), t);
  }
  const shortHash = (x) => (x ? String(x).slice(0, 12) : "—");

  // ------------------------------------------------------------------ languages (Spanish is the source; en / ja / zh catalogues)
  // Every visible text is written in Spanish. A text unit (a text node, or an element whose children are text and inline
  // elements) becomes a key: inline elements, identifiers, file names, numbers and the titles of blocks, paths, steps and
  // routes become {N} placeholders. The key is looked up in the catalogue of the reading language (interface strings from
  // i18n.js, curated content and checks from data.js) and the placeholders are filled back with the original values, so
  // code, raw values and literal log lines are never rewritten. <pre>, <code> and translate="no" are never touched.
  const LANGS = [["es", "ES"], ["en", "EN"], ["ja", "日本語"], ["zh", "中文"]];
  const LOCALE = { es: "es-ES", en: "en-US", ja: "ja-JP", zh: "zh-CN" };
  const LANG_LABEL = { es: "Idioma", en: "Language", ja: "言語", zh: "语言" };
  const I18N = window.VIEWER_I18N || {};
  const CAT = {};
  for (const [l] of LANGS) if (l !== "es") CAT[l] = new Map(Object.entries(Object.assign({}, (I18N.ui || {})[l] || {}, ((D.i18n || {})[l]) || {})));
  let LANG = "es";
  const HARVEST = /[?&]harvest\b/.test(location.search) ? new Map() : null;
  const TOK_RX = new RegExp((D.i18n || {}).token_rx || I18N.token_rx || "(?!)", "g");
  const LETTERS = /[A-Za-zÀ-ÿ]{2,}/;
  const SKIP_SEL = "script,style,pre,code,kbd,samp,var,textarea,[translate='no'],#selftest-result";
  const INLINE = new Set(["b", "strong", "em", "i", "a", "span", "small", "sub", "sup", "abbr", "code", "kbd", "mark", "q", "u", "s", "var", "tspan", "br"]);
  const T_ATTRS = ["title", "aria-label", "placeholder", "alt"];
  const reEsc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ATOMS = [...new Set([...D.blocks.map((b) => b.title), ...Object.values(D.steps).flatMap((st) => [st.title, st.path]), ...D.routes.map((r) => r.title)])]
    .filter((t) => t && t.length >= 8).sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
  const ATOM_RX = ATOMS.length ? new RegExp(`(?<![A-Za-zÀ-ÿ0-9])(?:${ATOMS.map(reEsc).join("|")})(?![A-Za-zÀ-ÿ0-9])`, "g") : null;
  function maskParts(parts, atoms = true) { // → { key, slots, lead, trail }
    const slots = [];
    const ph = (slot) => { slots.push(slot); return `{${slots.length - 1}}`; };
    const maskText = (t) => t.replace(TOK_RX, (m) => ph({ k: "t", v: m }));
    let key = "";
    for (const p of parts) {
      if (typeof p !== "string") { key += ph({ k: "e", el: p }); continue; }
      if (atoms && ATOM_RX) {
        let last = 0, m;
        ATOM_RX.lastIndex = 0;
        while ((m = ATOM_RX.exec(p))) { key += maskText(p.slice(last, m.index)) + ph({ k: "a", v: m[0] }); last = m.index + m[0].length; }
        key += maskText(p.slice(last));
      } else key += maskText(p);
    }
    const lead = key.match(/^\s*/)[0], trail = key.match(/\s*$/)[0];
    key = key.replace(/\s+/g, " ").trim();
    if (key === "{0}" && slots.length === 1 && slots[0].k === "a") { const r = maskParts([slots[0].v], false); return { ...r, lead, trail }; }
    return { key, slots, lead, trail };
  }
  const hasWords = (key) => LETTERS.test(key.replace(/\{\d+\}/g, " "));
  const hasAtoms = (m) => m.slots.some((sl) => sl.k === "a");
  const lookup = (key, lang = LANG) => (CAT[lang] ? CAT[lang].get(key) : undefined);
  function record(m, example) {
    if (m.key && !HARVEST.has(m.key)) HARVEST.set(m.key, String(example).replace(/\s+/g, " ").trim().slice(0, 400));
    m.slots.forEach((sl) => { if (sl.k === "a") trString(sl.v, false); });
  }
  function fillTok(v) { // grouped numbers follow the reading language: «14 500» → «14,500» outside Spanish
    if (LANG !== "es" && /^[0-9]{1,3}(?:[   ][0-9]{3})+(?:[.,][0-9]+)?$/.test(v)) return v.replace(/,(?=[0-9]+$)/, ".").replace(/[   ]/g, ",");
    return v;
  }
  const slotText = (sl) => (!sl ? "" : sl.k === "a" ? trString(sl.v, false) : sl.k === "t" ? fillTok(sl.v) : sl.el.textContent);
  function trString(text, atoms = true, ctx = null) { // a string in the reading language; text without a translation stays as it is
    const raw = String(text);
    if (!HARVEST && LANG === "es") return raw;
    const m = maskParts([raw], atoms);
    if (!hasWords(m.key) && !hasAtoms(m)) return raw;
    if (HARVEST) { if (hasWords(m.key)) record(m, ctx && ctx.length > raw.length + 2 ? `${raw.trim()}  ⟦en: ${ctx}⟧` : raw); else record({ key: "", slots: m.slots }, ""); return raw; }
    const t = hasWords(m.key) ? lookup(m.key) : m.key;
    return t === undefined ? raw : m.lead + t.replace(/\{(\d+)\}/g, (_, i) => slotText(m.slots[+i])) + m.trail;
  }
  const ORIG_UNIT = new WeakMap(), ORIG_TXT = new WeakMap(), ORIG_ATTR = new WeakMap();
  function trUnit(el, kids) {
    const parts = kids.map((n) => (n.nodeType === 3 ? n.data : n)), m = maskParts(parts);
    if (!hasWords(m.key) && !hasAtoms(m)) return false;
    if (HARVEST) { record(hasWords(m.key) ? m : { key: "", slots: m.slots }, el.textContent); return true; }
    const t = hasWords(m.key) ? lookup(m.key) : m.key;
    if (t === undefined) return false;
    const full = m.lead + t + m.trail, out = [], used = new Set(), rx = /\{(\d+)\}/g;
    let last = 0, mm;
    while ((mm = rx.exec(full))) {
      if (mm.index > last) out.push(document.createTextNode(full.slice(last, mm.index)));
      const sl = m.slots[+mm[1]];
      if (sl && sl.k === "e") { if (!used.has(sl.el)) { out.push(sl.el); used.add(sl.el); } } else if (sl) out.push(document.createTextNode(slotText(sl)));
      last = mm.index + mm[0].length;
    }
    if (last < full.length) out.push(document.createTextNode(full.slice(last)));
    m.slots.forEach((sl) => { if (sl.k === "e" && !used.has(sl.el)) out.push(sl.el); }); // nothing the translation omits is lost
    if (!ORIG_UNIT.has(el)) ORIG_UNIT.set(el, parts);
    el.replaceChildren(...out);
    return true;
  }
  function trTextNode(n) {
    const t = trString(n.data, true, HARVEST && n.parentElement ? n.parentElement.textContent : null);
    if (t !== n.data) { if (!ORIG_TXT.has(n)) ORIG_TXT.set(n, n.data); n.data = t; }
  }
  function trAttrs(el) {
    for (const a of T_ATTRS) {
      if (!el.hasAttribute(a)) continue;
      const v = el.getAttribute(a), rec = ORIG_ATTR.get(el) || {};
      if (rec[a] && rec[a].out === v) continue;
      const t = trString(v);
      if (t !== v) { rec[a] = { orig: v, out: t }; ORIG_ATTR.set(el, rec); el.setAttribute(a, t); }
    }
  }
  const BLOCKY = "div,p,ul,ol,li,table,section,figure,svg,pre,details,button,h1,h2,h3,h4,dl";
  const skipped = (el) => !el || !!el.closest(SKIP_SEL);
  function trTree(root) {
    if (!root || (LANG === "es" && !HARVEST)) return;
    if (root.nodeType === 3) { if (!skipped(root.parentElement)) trTextNode(root); return; }
    if (root.nodeType !== 1 || skipped(root)) return;
    const stack = [root];
    while (stack.length) {
      const el = stack.pop();
      if (el.matches(SKIP_SEL)) continue;
      trAttrs(el);
      const kids = Array.from(el.childNodes);
      if (kids.some((n) => n.nodeType === 3 && LETTERS.test(n.data))) {
        const unit = kids.some((n) => n.nodeType === 1) &&
          kids.every((n) => n.nodeType === 3 || (n.nodeType === 1 && INLINE.has(n.localName) && !n.querySelector(BLOCKY)));
        if (!(unit && trUnit(el, kids))) kids.forEach((n) => { if (n.nodeType === 3) trTextNode(n); });
      }
      for (let i = el.children.length - 1; i >= 0; i--) stack.push(el.children[i]);
    }
  }
  function restoreTree(root) { // back to the Spanish source, in place (listeners and state are kept)
    for (const el of [root, ...root.querySelectorAll("*")]) {
      const o = ORIG_UNIT.get(el);
      if (o) { el.replaceChildren(...o.map((p) => (typeof p === "string" ? document.createTextNode(p) : p))); ORIG_UNIT.delete(el); }
      const ra = ORIG_ATTR.get(el);
      if (ra) { for (const [a, r] of Object.entries(ra)) if (el.getAttribute(a) === r.out) el.setAttribute(a, r.orig); ORIG_ATTR.delete(el); }
    }
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = w.nextNode())) { const o = ORIG_TXT.get(n); if (o !== undefined) { n.data = o; ORIG_TXT.delete(n); } }
  }
  function i18nHandle(recs) {
    if (LANG === "es" && !HARVEST) return;
    const roots = new Set();
    for (const r of recs) {
      if (r.type === "attributes") { if (r.target.isConnected && !skipped(r.target)) trAttrs(r.target); continue; }
      const t = r.type === "childList" ? r.target : r.target.parentElement;
      if (t && t.isConnected) { if (r.type === "childList") ORIG_UNIT.delete(t); roots.add(t); }
    }
    const list = [...roots];
    for (const t of list) if (!list.some((o) => o !== t && o.contains(t))) trTree(t);
    if (i18nObs) i18nObs.takeRecords();
  }
  const i18nObs = typeof MutationObserver === "function" ? new MutationObserver(i18nHandle) : null;
  const i18nFlush = () => { if (i18nObs) i18nHandle(i18nObs.takeRecords()); };
  const fmtLocale = () => LOCALE[LANG] || "es-ES";
  // a Spanish leftover: a catalogued Spanish text, accented Spanish letters or Spanish function words
  const ES_STRONG = /(?<![A-Za-zÀ-ÿ])(del|los|las|que|por|para|una|sin|sus|con|el|la|según|también|cada|entre|sobre|desde|hasta)(?![A-Za-zÀ-ÿ])/i;
  const ES_WEAK = /(?<![A-Za-zÀ-ÿ])(de|y|en|se|al|es|un|lo|o)(?![A-Za-zÀ-ÿ])/gi;
  function looksSpanish(text) {
    if (LANG === "es") return false;
    const m = maskParts([text]);
    if (m.slots.some((sl) => { if (sl.k !== "a") return false; const ak = maskParts([sl.v], false).key; return lookup(ak) !== ak; })) return true;
    if (!hasWords(m.key)) return false;
    const t = lookup(m.key);
    if (t !== undefined && t !== m.key) return true;
    const plain = m.key.replace(/\{\d+\}/g, " ");
    return /[áéíóúñÁÉÍÓÚÑ¿¡]/.test(plain) || ES_STRONG.test(plain) || (plain.match(ES_WEAK) || []).length >= 2;
  }

  // ------------------------------------------------------------------ curated four-language texts (content.toml)
  // Home page, help popovers, drawers, representations and comparison are written in the four languages at build time
  // and rendered directly in the reading language, inside translate="no" containers (no catalogue lookup).
  const C = D.content || { ui: {}, help: {}, intro: {}, reps: {}, mp: { rq: [], h: [] } };
  const REP = D.reps && D.reps.order && D.reps.order.length ? D.reps : null;
  const XREFS = D.refs || {};
  const pick = (o) => (o == null ? undefined : typeof o === "string" ? o : (o[LANG] ?? o.en ?? o.es));
  const T_MISSING = new Set(); // curated keys asked for but absent from content.toml (?selftest reports them)
  function T(key, ...args) {
    const o = C.ui[key];
    if (!o) T_MISSING.add(key);
    return String(o ? pick(o) : key).replace(/\{(\d+)\}/g, (_, i) => (args[+i] ?? ""));
  }
  const tn = (tag, attrs, text) => { const e = h(tag, { translate: "no", ...(attrs || {}) }); if (text !== undefined) e.textContent = text; return e; };
  const repName = (id) => (pick(C.reps[id]) || {}).name || id;
  const repBody = (id) => (pick(C.reps[id]) || {}).body || "";
  const numL = (v, d = 1) => (v == null || Number.isNaN(v) ? "—" : Number(v).toLocaleString(fmtLocale(), { minimumFractionDigits: d, maximumFractionDigits: d }));
  const pct = (v) => (v == null ? "—" : `${numL(v * 100, 1)} %`);
  const intL = (v) => (v == null ? "—" : Number(v).toLocaleString(fmtLocale()));
  const statTxt = (st, f = pct) => (!st || !st.n ? "—" : st.n >= 2 && st.sd != null ? `${f(st.mean)} ± ${f(st.sd)}` : f(st.mean));
  const repColor = (id) => `var(--rep-${(REP ? REP.order.indexOf(id) : 0) % 6 + 1})`;

  // ---- contextual help (?): what it is, where it comes from, how to read it
  const pop = $("#helppop");
  let popPinned = null;
  function placePop(anchor) {
    const a = anchor.getBoundingClientRect(), r = pop.getBoundingClientRect(), vw = document.documentElement.clientWidth;
    let x = Math.min(Math.max(8, a.left), vw - r.width - 8), y = a.bottom + 6;
    if (y + r.height > window.innerHeight - 8) y = Math.max(8, a.top - r.height - 6);
    pop.style.left = `${Math.max(8, x)}px`; pop.style.top = `${y}px`;
  }
  function showHelp(anchor, key) {
    const H = pick(C.help[key]);
    if (!H) return;
    pop.innerHTML = "";
    pop.appendChild(tn("div", { class: "hp-title" }, H.t));
    for (const [lab, f] of [["help_what", "what"], ["help_src", "src"], ["help_read", "read"]]) {
      pop.appendChild(add(h("div", { class: "hp-row" }), tn("b", {}, T(lab)), tn("span", {}, H[f])));
    }
    pop.hidden = false;
    pop.dataset.help = key;
    $$("button.help[aria-expanded='true']").forEach((b) => b.setAttribute("aria-expanded", "false"));
    anchor.setAttribute("aria-expanded", "true");
    placePop(anchor);
  }
  function hideHelp() { pop.hidden = true; popPinned = null; $$("button.help[aria-expanded='true']").forEach((b) => b.setAttribute("aria-expanded", "false")); }
  function helpBtn(key) {
    const H = pick(C.help[key]);
    if (!H) return null;
    const b = h("button", { type: "button", class: "help", "data-help": key, translate: "no", "aria-label": T("help_aria", H.t), "aria-expanded": "false" }, "?");
    b.addEventListener("pointerenter", () => { if (!popPinned) showHelp(b, key); });
    b.addEventListener("pointerleave", () => { if (!popPinned) { pop.hidden = true; b.setAttribute("aria-expanded", "false"); } });
    b.addEventListener("click", (e) => {
      e.preventDefault(); e.stopPropagation();
      if (popPinned === b) hideHelp(); else { popPinned = b; showHelp(b, key); }
    });
    return b;
  }
  document.addEventListener("click", (e) => { if (popPinned && !pop.contains(e.target) && !e.target.closest("button.help")) hideHelp(); });
  window.addEventListener("scroll", () => { if (!pop.hidden && !popPinned) pop.hidden = true; else if (popPinned && popPinned.isConnected) placePop(popPinned); }, { passive: true });
  const withHelp = (el, key) => { const b = helpBtn(key); if (b) el.appendChild(b); return el; };

  // ---- drawers: audit and bibliography, closed by default
  const SHIELD = '<svg aria-hidden="true" width="13" height="15" viewBox="0 0 14 16"><path d="M7 0 L14 3 L14 8 C14 12 11 15 7 16 C3 15 0 12 0 8 L0 3 Z" class="shield"/></svg>';
  function drawer(cls, title, hint, helpKey, kids, icon = "") {
    const d = h("details", { class: `drawer ${cls}` });
    const sum = h("summary", { translate: "no" }, icon);
    add(sum, tn("span", { class: "dr-title" }, title), hint ? tn("span", { class: "dr-hint" }, hint) : null, helpBtn(helpKey));
    d.appendChild(sum);
    d.appendChild(add(h("div", { class: "dr-inner" }), kids));
    return d;
  }
  const auditDrawer = (kids) => drawer("audit-drawer", T("audit_title"), T("audit_hint"), "audit", kids, SHIELD);
  function refCard(r) {
    const c = h("article", { class: "ref-card", "data-ref": r.id, translate: "no" });
    add(c, tn("div", { class: "ref-title" }, r.title), tn("div", { class: "ref-authors" }, r.authors));
    const cit = add(h("div", { class: "ref-cite", translate: "no" }), document.createTextNode(`${r.citation} · `));
    const link = /^10\./.test(r.doi) ? `https://doi.org/${r.doi}` : /^https?:\/\//.test(r.doi) ? r.doi : null;
    cit.appendChild(link ? h("a", { href: link, target: "_blank", rel: "noopener noreferrer" }, esc(r.doi)) : document.createTextNode(r.doi));
    c.appendChild(cit);
    c.appendChild(add(h("blockquote", { class: "ref-quote", translate: "no" }), tn("mark", {}, r.quote)));
    c.appendChild(add(h("div", { class: "ref-loc" }), tn("span", { class: "rl-k" }, T("biblio_where")), tn("span", { class: "rl-v" }, [r.chapter || "—", r.section, r.page].join(" · "))));
    c.appendChild(add(h("div", { class: "ref-why" }), tn("b", {}, `${T("biblio_why")}: `), tn("span", {}, pick(r.rationale))));
    c.appendChild(tn("div", { class: "ref-ok" }, `✓ ${T("biblio_verified")}`));
    return c;
  }
  // CHG-0029: a decision with no literal source in the corpus is said so ([[gap]] of references.toml), next to the quotes
  const GAPS = D.gaps || {};
  function refsDrawer(list, target) {
    const n = (list || []).length, gaps = (target && GAPS[target]) || [];
    if (!n && !gaps.length) return null;
    const kids = [];
    if (gaps.length) kids.push(add(h("div", { class: "ref-gaps", translate: "no" }),
      gaps.map((g) => add(h("p", { class: "ref-gap", "data-gap": g.id }), tn("b", {}, `${T("biblio_gap")}: `), tn("span", {}, pick(g.text))))));
    if (n) kids.push(add(h("div", { class: "refs", translate: "no" }), list.map(refCard)));
    return drawer("refs-drawer", n ? T("biblio_title_n", n) : T("biblio_gap_title"), n ? T("biblio_hint", n) : T("biblio_gap_hint"), "refs", kids,
      '<span class="dr-icon" aria-hidden="true">❝</span>');
  }

  // ------------------------------------------------------------------ tooltip
  const tip = $("#tooltip");
  function showTip(ev, title, rows) {
    tip.innerHTML = "";
    if (title) tip.appendChild(Object.assign(document.createElement("div"), { className: "tt-title", textContent: title }));
    for (const [label, value, color] of rows) {
      const r = h("div", { class: "tt-row" });
      if (color) r.appendChild(h("span", { class: "tt-key", style: `background:${color}` }));
      r.appendChild(Object.assign(document.createElement("b"), { textContent: value }));
      r.appendChild(Object.assign(document.createElement("span"), { textContent: label }));
      tip.appendChild(r);
    }
    tip.hidden = false;
    const pad = 14, r = tip.getBoundingClientRect();
    let x = (ev.clientX ?? 0) + pad, y = (ev.clientY ?? 0) + pad;
    if (ev.type === "focus" && ev.target.getBoundingClientRect) { const b = ev.target.getBoundingClientRect(); x = b.right + 6; y = b.top; }
    if (x + r.width > window.innerWidth - 8) x = Math.max(8, x - r.width - 2 * pad);
    if (y + r.height > window.innerHeight - 8) y = Math.max(8, y - r.height - 2 * pad);
    tip.style.left = x + "px"; tip.style.top = y + "px";
  }
  const hideTip = () => { tip.hidden = true; };

  // ------------------------------------------------------------------ syntax highlighting (Python, TOML)
  const PY_KW = new Set("def class return if elif else for while in not and or is None True False import from as with try except finally raise lambda yield pass break continue global nonlocal assert del async await".split(" "));
  const PY_RX = /(#[^\n]*)|([rbfuRBFU]{0,2}"""[\s\S]*?(?:"""|$)|[rbfuRBFU]{0,2}'''[\s\S]*?(?:'''|$)|[rbfuRBFU]{0,2}"(?:\\.|[^"\\\n])*"?|[rbfuRBFU]{0,2}'(?:\\.|[^'\\\n])*'?)|(@[\w.]+)|\b(\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?)\b|\b([A-Za-z_]\w*)\b/g;
  const TOML_RX = /(#[^\n]*)|("(?:\\.|[^"\\\n])*"?|'[^'\n]*'?)|(^[ \t]*\[[^\]\n]+\])|(^[ \t]*[\w.\-]+(?=\s*=))|\b(true|false)\b|(-?\b\d[\d_]*(?:\.\d+)?(?:e[+-]?\d+)?\b)/gm;
  function tokens(text, lang) {
    const out = [];
    let last = 0, m;
    const push = (cls, t) => { if (t) out.push([cls, t]); };
    if (lang === "py") {
      PY_RX.lastIndex = 0;
      while ((m = PY_RX.exec(text))) {
        push("", text.slice(last, m.index));
        if (m[1]) push("tk-com", m[1]);
        else if (m[2]) push("tk-str", m[2]);
        else if (m[3]) push("tk-dec", m[3]);
        else if (m[4]) push("tk-num", m[4]);
        else if (m[5]) {
          const w = m[5], next = text.slice(PY_RX.lastIndex).match(/^\s*\(/);
          const prev = text.slice(Math.max(0, m.index - 6), m.index);
          push(PY_KW.has(w) ? "tk-kw" : /(def|class)\s+$/.test(prev) ? "tk-def" : next ? "tk-fn" : /^(self|cls)$/.test(w) ? "tk-self" : "", w);
        }
        last = PY_RX.lastIndex;
      }
    } else if (lang === "toml") {
      TOML_RX.lastIndex = 0;
      while ((m = TOML_RX.exec(text))) {
        if (m[0] === "") { TOML_RX.lastIndex++; continue; }
        push("", text.slice(last, m.index));
        push(m[1] ? "tk-com" : m[2] ? "tk-str" : m[3] ? "tk-sec" : m[4] ? "tk-key" : m[5] ? "tk-kw" : "tk-num", m[0]);
        last = TOML_RX.lastIndex;
      }
    }
    push("", text.slice(last));
    return out;
  }
  function highlightLines(lines, lang) {
    if (lang !== "py" && lang !== "toml") return lines.map(esc);
    const out = [""];
    for (const [cls, t] of tokens(lines.join("\n"), lang)) {
      t.split("\n").forEach((part, i) => {
        if (i) out.push("");
        if (part) out[out.length - 1] += cls ? `<span class="${cls}">${esc(part)}</span>` : esc(part);
      });
    }
    return out;
  }

  // ------------------------------------------------------------------ item renderers
  function codeActions(item, where) {
    const box = h("div", { class: "actions" });
    if (item.vscode) box.appendChild(h("a", { class: "btn btn-small", href: item.vscode, title: "Abre el editor en esta línea" }, "Abrir en el editor"));
    box.appendChild(btn("Copiar ubicación", () => copy(where, where), "btn btn-small", { "data-copy": "where" }));
    return box;
  }
  function codeBlock(ref, title) {
    const box = h("div", { class: "codeblock", "data-line": ref.line });
    const head = h("div", { class: "codehead" });
    const fn = title || ref.func;
    head.appendChild(h("span", { class: "where" }, (fn ? `<span class="fn">${esc(fn)}</span>` : "") + esc(`${ref.file}:${ref.line}`) +
      (ref.func_range ? ` <span class="range">función en líneas ${ref.func_range[0]}–${ref.func_range[1]}</span>` : "")));
    head.appendChild(codeActions(ref, ref.abs ? `${ref.abs}:${ref.line}` : `${ref.file}:${ref.line}`));
    withHelp(head, "code");
    box.appendChild(head);
    const pre = h("pre", { class: "code", tabindex: "0" });
    const html = highlightLines(ref.snippet.map((l) => l.t), ref.lang);
    pre.innerHTML = ref.snippet.map((l, i) => `<span class="ln${l.n === ref.line ? " hit" : ""}"><span class="n">${l.n}</span>${html[i] || ""}</span>`).join("");
    box.appendChild(pre);
    return box;
  }
  function fileBlock(f) {
    const wrapEl = h("div", { class: "fileblock" });
    const lab = h("div", { class: "filelabel" }, `<span class="kind">${esc(f.kind)}</span><span>${esc(f.label)}</span>`);
    if (f.vscode) lab.appendChild(h("a", { class: "btn btn-small", href: f.vscode }, "Abrir en el editor"));
    lab.appendChild(btn("Copiar ruta", () => copy(f.abs || f.path, f.path)));
    wrapEl.appendChild(lab);
    const pre = h("pre", { class: "file" });
    pre.textContent = f.text;
    wrapEl.appendChild(pre);
    return wrapEl;
  }
  function noteBlock(n) {
    const pre = h("pre", { class: "file" });
    pre.textContent = n.text;
    return add(h("div", { class: "noteblock" }), add(h("div", { class: "filelabel" }), btn("Copiar", () => copy(n.text, "texto"))), pre);
  }
  const itemBlock = (it) => (it.type === "code" ? codeBlock(it) : it.type === "file" ? fileBlock(it) : noteBlock(it));
  const itemWhere = (it) => (it.type === "code" ? `${it.file}:${it.line}` : it.type === "file" ? it.label : "");

  function depBlock(d) {
    const det = h("details", { class: "dep", "data-kind": d.kind });
    det.appendChild(h("summary", {}, `<span class="dk ${d.kind}">${esc(KIND[d.kind])}</span><span>${md(d.label)}</span><span class="dloc">${esc(itemWhere(d.item))}</span>`));
    const body = add(h("div", { class: "dbody" }), itemBlock(d.item));
    if (d.step) body.appendChild(btn(`Ir al paso: ${esc(D.steps[d.step].title)} →`, () => selectStep(d.step, { from: "dep" }), "btn btn-small btn-accent", { "data-goto": d.step }));
    det.appendChild(body);
    return det;
  }

  // ------------------------------------------------------------------ charts
  function figure(title, caption, draw, tableHead, tableRows) {
    const fig = h("figure", { class: "chart" });
    fig.appendChild(withHelp(h("figcaption", { class: "chart-title" }, esc(title)), "traces"));
    const host = h("div", { class: "chart-host" });
    fig.appendChild(host);
    if (caption) fig.appendChild(h("p", { class: "chart-caption" }, md(caption)));
    if (tableHead) fig.appendChild(more("Ver los datos en tabla", [table(tableHead, tableRows, esc)], false, "more chart-table"));
    const entry = { host, draw };
    mounted.push(entry);
    requestAnimationFrame(() => redraw(entry));
    return fig;
  }
  function redraw(entry) {
    if (!entry.host.isConnected) return;
    const w = Math.max(280, Math.floor(entry.host.clientWidth || 640));
    entry.host.innerHTML = "";
    entry.host.appendChild(entry.draw(w));
  }
  function legend(items) {
    return add(h("div", { class: "legend-row" }), items.map(([label, color, shape]) =>
      add(h("span", { class: "lg" }), h("span", { class: `lg-key ${shape || "dot"}`, style: `--c:${color}` }), document.createTextNode(label))));
  }
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  // Pen strokes (CHG-0025): the straight segments of arrows and connectors bow slightly, like the pen lines of a
  // histological plate (at most 2 px, deterministic from the coordinates), and arrowheads are concave pen barbs.
  const PEN_HEAD = "M0,1.2 Q4.4,4 10,5 Q4.4,6 0,8.8 Q2.4,5 0,1.2 z";
  function pen(d) {
    const tok = String(d).match(/[MLHVC]|-?\d*\.?\d+/g) || [], r = (v) => Math.round(v * 10) / 10, out = [];
    let i = 0, x = 0, y = 0, cmd = "";
    const num = () => +tok[i++];
    while (i < tok.length) {
      if (/[MLHVC]/.test(tok[i])) cmd = tok[i++];
      if (cmd === "M") { x = num(); y = num(); out.push(`M${x},${y}`); continue; }
      if (cmd === "C") { const a = [num(), num(), num(), num(), num(), num()]; out.push(`C${a[0]},${a[1]} ${a[2]},${a[3]} ${a[4]},${a[5]}`); x = a[4]; y = a[5]; continue; }
      let nx = x, ny = y;
      if (cmd === "L") { nx = num(); ny = num(); } else if (cmd === "H") nx = num(); else ny = num();
      const dx = nx - x, dy = ny - y, len = Math.hypot(dx, dy);
      if (len < 10) out.push(`L${nx},${ny}`);
      else {
        const b = Math.min(2, Math.max(0.6, len * 0.02)) * (Math.abs(Math.round(x + 3 * y + 7 * nx + 11 * ny)) % 2 ? 1 : -1);
        out.push(`Q${r(x + dx / 2 - (dy / len) * b)},${r(y + dy / 2 + (dx / len) * b)} ${nx},${ny}`);
      }
      x = nx; y = ny;
    }
    return out.join(" ");
  }
  const SERIES = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];
  function scale(d0, d1, r0, r1) { const k = (r1 - r0) / ((d1 - d0) || 1); return (v) => r0 + (v - d0) * k; }
  function ticks(lo, hi, n = 5) {
    const span = hi - lo || 1, step0 = Math.pow(10, Math.floor(Math.log10(span / n))), err = span / n / step0;
    const step = step0 * (err >= 7.5 ? 10 : err >= 3.5 ? 5 : err >= 1.5 ? 2 : 1);
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-12; v += step) out.push(+v.toFixed(10));
    return out;
  }
  const fmt = (v, d = 4) => (Math.abs(v) >= 1000 ? v.toFixed(0) : Number(v.toPrecision(d)).toString());

  // calendar of the forward-chaining blocks
  function chartFolds(c) {
    const F = SH[c.ref];
    const ses = F.sessions, t = (x) => Date.parse(x);
    const lo = t(ses[0].start), hi = t(ses[ses.length - 1].end), pad = (hi - lo) * 0.015;
    const head = ["Bloque", "Entrenamiento", "Prueba", "Ensayos train / test"];
    const rows = F.blocks.map((b) => [b.block, `${b.train[0]} … ${b.train[b.train.length - 1]} (${b.train.length})`, b.test.join(", "), `${b.n_train} / ${b.n_test}`]);
    return figure(c.title, c.caption, (W) => {
      const left = W < 520 ? 34 : 70, rowH = 18, gap = 7, top = 30, H = top + F.blocks.length * (rowH + gap) + 8;
      const x = scale(lo - pad, hi + pad, left, W - 8);
      const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "svg-chart", role: "img", "aria-label": c.title });
      const months = [];
      const d0 = new Date(lo); d0.setDate(1);
      for (let d = new Date(d0); d.getTime() <= hi; d.setMonth(d.getMonth() + 1)) months.push(new Date(d));
      const every = Math.ceil(months.length / Math.max(2, Math.floor((W - left) / 70)));
      months.forEach((m, i) => {
        const X = x(m.getTime());
        if (X < left) return;
        svg.appendChild(s("line", { x1: X, x2: X, y1: top - 6, y2: H - 6, class: "grid" }));
        if (i % every === 0) svg.appendChild(s("text", { x: X + 3, y: top - 12, class: "axis-text" }, m.toLocaleDateString(fmtLocale(), { month: "short", year: "2-digit" })));
      });
      F.blocks.forEach((b, k) => {
        const y = top + k * (rowH + gap);
        svg.appendChild(s("text", { x: left - 8, y: y + rowH - 5, class: "axis-text", "text-anchor": "end" }, W < 520 ? `B${b.block}` : `Bloque ${b.block}`));
        const train = new Set(b.train), test = new Set(b.test);
        ses.forEach((se) => {
          const side = train.has(se.name) ? "train" : test.has(se.name) ? "test" : "none";
          const X = x(t(se.start)), w = Math.max(3, x(t(se.end)) - X);
          const g = s("g", { class: `cell ${side}`, tabindex: side === "none" ? null : "0" });
          g.appendChild(s("rect", { x: X - 3, y: y - 2, width: w + 6, height: rowH + 4, class: "hit" }));
          g.appendChild(s("rect", { x: X, y: side === "none" ? y + rowH / 2 - 1 : y, width: w, height: side === "none" ? 2 : rowH, rx: 1.5, class: "mark" }));
          const info = (ev) => showTip(ev, `${se.name} · bloque ${b.block}`, [["lado", side === "train" ? "entrenamiento" : side === "test" ? "prueba" : "aún no usada"], ["inicio", se.start.replace("T", " ")], ["ensayos", String(se.n)]]);
          g.addEventListener("pointermove", info); g.addEventListener("focus", info);
          g.addEventListener("pointerleave", hideTip); g.addEventListener("blur", hideTip);
          svg.appendChild(g);
        });
      });
      return add(h("div"), svg, legend([["entrenamiento", "var(--series-1)", "bar"], ["prueba", "var(--series-2)", "bar"], ["sesión futura (no usada en ese bloque)", "var(--muted)", "line"]]));
    }, head, rows);
  }

  // one channel of one trial through the preprocessing stages
  function chartStages(c) {
    const S0 = SH[c.ref];
    const times = [-700, -600, -500, -250, -1];
    const head = ["Etapa", ...times.map((t) => `${t} ms`)];
    const valueAt = (se, tms) => { const i = Math.round(tms * S0.fs / 1000) - se.t0; return i >= 0 && i < se.values.length ? se.values[i] : null; };
    const rows = S0.series.map((se) => [se.name + ` (${se.unit})`, ...times.map((t) => { const v = valueAt(se, t); return v === null ? "—" : fmt(v, 6); })]);
    return figure(c.title, c.caption, (W) => {
      const left = W < 520 ? 44 : 150, right = 10, rowH = 64, gap = 12, top = 6;
      const H = top + S0.series.length * (rowH + gap) + 22;
      const x = scale(-700, 0, left, W - right);
      const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "svg-chart stages", role: "img", "aria-label": c.title });
      S0.series.forEach((se, k) => {
        const y0 = top + k * (rowH + gap), vals = se.values;
        const lo = Math.min(...vals), hi = Math.max(...vals), m = (hi - lo) * 0.08 || 1;
        const y = scale(lo - m, hi + m, y0 + rowH, y0);
        const focus = se.id === c.focus;
        const g = s("g", { class: "stage" + (focus ? " focus" : "") });
        g.appendChild(s("rect", { x: left, y: y0, width: W - left - right, height: rowH, class: "plot-bg" }));
        if (S0.baseline && se.t0 <= S0.baseline[0]) g.appendChild(s("rect", { x: x(S0.baseline[0]), y: y0, width: x(S0.baseline[1]) - x(S0.baseline[0]), height: rowH, class: "band" }));
        if (lo < 0 && hi > 0) g.appendChild(s("line", { x1: left, x2: W - right, y1: y(0), y2: y(0), class: "zero" }));
        const d = vals.map((v, i) => `${i ? "L" : "M"}${x((se.t0 + i) * 1000 / S0.fs).toFixed(1)},${y(v).toFixed(1)}`).join("");
        g.appendChild(s("path", { d, class: "line" }));
        const label = W < 520 ? se.id : se.name;
        g.appendChild(s("text", { x: W < 520 ? 4 : 8, y: y0 + 14, class: "stage-label" }, label));
        g.appendChild(s("text", { x: W < 520 ? 4 : 8, y: y0 + 30, class: "axis-text" }, se.unit));
        svg.appendChild(g);
      });
      const yAxis = top + S0.series.length * (rowH + gap) + 4;
      for (const tms of [-700, -600, -500, -400, -300, -200, -100, 0]) {
        svg.appendChild(s("text", { x: x(tms), y: yAxis + 10, class: "axis-text", "text-anchor": "middle" }, W < 520 && tms % 200 ? "" : `${tms}`));
      }
      svg.appendChild(s("text", { x: W - right, y: yAxis + 10, class: "axis-text", "text-anchor": "end", dy: "1.1em" }, "ms respecto al onset"));
      const cross = s("line", { y1: top, y2: yAxis - 6, class: "crosshair", visibility: "hidden" });
      svg.appendChild(cross);
      const overlay = s("rect", { x: left, y: top, width: W - left - right, height: yAxis - top - 6, class: "overlay" });
      overlay.addEventListener("pointermove", (ev) => {
        const r = svg.getBoundingClientRect(), px = ev.clientX - r.left;
        const tms = Math.max(-700, Math.min(-1, Math.round(-700 + (px - left) / (W - left - right) * 700)));
        cross.setAttribute("x1", x(tms)); cross.setAttribute("x2", x(tms)); cross.setAttribute("visibility", "visible");
        showTip(ev, `${S0.channel} · ${tms} ms`, S0.series.map((se) => { const v = valueAt(se, tms); return [se.name, v === null ? "fuera de la ventana" : `${fmt(v, 6)} ${se.unit}`]; }));
      });
      overlay.addEventListener("pointerleave", () => { cross.setAttribute("visibility", "hidden"); hideTip(); });
      svg.appendChild(overlay);
      return svg;
    }, head, rows);
  }

  // per-channel dot plot (two series)
  function chartChannels(c) {
    const ch = c.channels, ser = c.series;
    const head = ["Canal", ...ser.map((x) => x.name)];
    const rows = ch.map((name, i) => [name, ...ser.map((x) => fmt(x.values[i], 6))]);
    return figure(c.title, c.caption, (W) => {
      const left = 52, right = 8, top = 10, H = 210, bottom = 34;
      const all = ser.flatMap((x) => x.values).concat(c.ref_line !== undefined ? [c.ref_line] : []);
      let lo = Math.min(...all), hi = Math.max(...all);
      const m = (hi - lo) * 0.1 || Math.abs(hi) * 0.1 || 0.1; lo -= m; hi += m;
      const band = (W - left - right) / ch.length;
      const xc = (i) => left + band * (i + 0.5), y = scale(lo, hi, H - bottom, top);
      const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "svg-chart", role: "img", "aria-label": c.title });
      for (const tv of ticks(lo, hi, 4)) {
        svg.appendChild(s("line", { x1: left, x2: W - right, y1: y(tv), y2: y(tv), class: "grid" }));
        svg.appendChild(s("text", { x: left - 6, y: y(tv) + 4, class: "axis-text", "text-anchor": "end" }, fmt(tv, 3)));
      }
      if (c.ref_line !== undefined) svg.appendChild(s("line", { x1: left, x2: W - right, y1: y(c.ref_line), y2: y(c.ref_line), class: "refline" }));
      const step = Math.ceil(ch.length / Math.max(4, Math.floor((W - left) / 34)));
      ch.forEach((name, i) => {
        if (i % step === 0) svg.appendChild(s("text", { x: xc(i), y: H - bottom + 16, class: "axis-text", "text-anchor": "middle" }, name.replace("CH", "")));
        const g = s("g", { class: "col", tabindex: "0" });
        g.appendChild(s("rect", { x: xc(i) - band / 2, y: top, width: band, height: H - bottom - top, class: "hit" }));
        ser.forEach((x, k) => g.appendChild(s("circle", { cx: xc(i) + (k - (ser.length - 1) / 2) * Math.min(5, band / 4), cy: y(x.values[i]), r: 4, class: "dot", style: `fill:${SERIES[k]}` })));
        const info = (ev) => showTip(ev, name, ser.map((x, k) => [x.name, `${fmt(x.values[i], 6)} ${c.unit || ""}`, SERIES[k]]));
        g.addEventListener("pointermove", info); g.addEventListener("focus", info);
        g.addEventListener("pointerleave", hideTip); g.addEventListener("blur", hideTip);
        svg.appendChild(g);
      });
      svg.appendChild(s("text", { x: left, y: H - 4, class: "axis-text" }, `canal (CHxx) · ${c.unit || ""}`));
      return add(h("div"), legend(ser.map((x, k) => [x.name, SERIES[k], "dot"])), svg);
    }, head, rows);
  }

  // metrics per classifier: seed dots + mean ± sd
  function chartMetrics(c) {
    const M = SH[c.ref];
    const cl = [...M.classifiers].sort((a, b) => b.mean - a.mean);
    const head = ["Clasificador", ...M.seeds.map((x) => `semilla ${x}`), "media", "DE (n − 1)"];
    const rows = cl.map((x) => [x.name, ...x.seeds.map((v) => v.toFixed(4)), x.mean.toFixed(4), x.sd.toFixed(4)]);
    return figure(c.title, c.caption, (W) => {
      const left = W < 520 ? 120 : 170, right = 14, rowH = 26, top = 8, bottom = 30;
      const H = top + cl.length * rowH + bottom;
      const vals = cl.flatMap((x) => x.seeds.concat([x.mean - x.sd, x.mean + x.sd, M.chance]));
      const lo = Math.min(...vals) - 0.01, hi = Math.max(...vals) + 0.01;
      const x = scale(lo, hi, left, W - right);
      const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "svg-chart", role: "img", "aria-label": c.title });
      for (const tv of ticks(lo, hi, 5)) {
        svg.appendChild(s("line", { x1: x(tv), x2: x(tv), y1: top, y2: H - bottom, class: "grid" }));
        svg.appendChild(s("text", { x: x(tv), y: H - bottom + 14, class: "axis-text", "text-anchor": "middle" }, tv.toFixed(2)));
      }
      svg.appendChild(s("line", { x1: x(M.chance), x2: x(M.chance), y1: top, y2: H - bottom, class: "refline" }));
      svg.appendChild(s("text", { x: x(M.chance) + 4, y: top + 10, class: "axis-text" }, "azar"));
      cl.forEach((c2, k) => {
        const yc = top + k * rowH + rowH / 2;
        const g = s("g", { class: "row", tabindex: "0" });
        g.appendChild(s("rect", { x: 0, y: yc - rowH / 2, width: W, height: rowH, class: "hit" }));
        g.appendChild(s("text", { x: left - 10, y: yc + 4, class: "row-label", "text-anchor": "end" }, c2.name));
        g.appendChild(s("line", { x1: x(c2.mean - c2.sd), x2: x(c2.mean + c2.sd), y1: yc, y2: yc, class: "range" }));
        g.appendChild(s("line", { x1: x(c2.mean), x2: x(c2.mean), y1: yc - 7, y2: yc + 7, class: "mean" }));
        c2.seeds.forEach((v, i) => g.appendChild(s("circle", { cx: x(v), cy: yc, r: 4.5, class: "dot", style: `fill:${SERIES[i]}` })));
        const info = (ev) => showTip(ev, c2.name, [["media ± DE", `${c2.mean.toFixed(4)} ± ${c2.sd.toFixed(4)}`], ...c2.seeds.map((v, i) => [`semilla ${M.seeds[i]}`, v.toFixed(4), SERIES[i]])]);
        g.addEventListener("pointermove", info); g.addEventListener("focus", info);
        g.addEventListener("pointerleave", hideTip); g.addEventListener("blur", hideTip);
        svg.appendChild(g);
      });
      svg.appendChild(s("text", { x: W - right, y: H - 4, class: "axis-text", "text-anchor": "end" }, M.metric));
      return add(h("div"), legend(M.seeds.map((x, i) => [`semilla ${x}`, SERIES[i], "dot"]).concat([["media ± DE", "var(--text)", "line"]])), svg);
    }, head, rows);
  }

  function chartConfusion(c) {
    const m = c.matrix, max = Math.max(...m.flat());
    const head = ["verdadera \\ asignada", ...c.classes];
    const rows = m.map((r, i) => [c.classes[i], ...r.map(String)]);
    return figure(c.title, c.caption, (W) => {
      const cell = Math.min(110, (W - 140) / 2), left = 130, top = 26, H = top + cell * 2 + 12;
      const svg = s("svg", { width: Math.min(W, left + cell * 2 + 10), height: H, class: "svg-chart", role: "img", "aria-label": c.title });
      c.classes.forEach((name, j) => svg.appendChild(s("text", { x: left + cell * (j + 0.5), y: top - 8, class: "axis-text", "text-anchor": "middle" }, name)));
      m.forEach((r, i) => {
        svg.appendChild(s("text", { x: left - 8, y: top + cell * (i + 0.5) + 4, class: "axis-text", "text-anchor": "end" }, c.classes[i]));
        r.forEach((v, j) => {
          const a = 0.12 + 0.75 * v / max;
          svg.appendChild(s("rect", { x: left + cell * j + 1, y: top + cell * i + 1, width: cell - 2, height: cell - 2, rx: 4, class: "cm-cell", style: `fill-opacity:${a.toFixed(2)}` }));
          svg.appendChild(s("text", { x: left + cell * (j + 0.5), y: top + cell * (i + 0.5) + 5, class: "cm-text" + (a > 0.55 ? " on-dark" : ""), "text-anchor": "middle" }, String(v)));
        });
      });
      return svg;
    }, head, rows);
  }

  function chartShapes(c) {
    const items = SH[c.ref];
    const fig = h("figure", { class: "chart" });
    fig.appendChild(h("figcaption", { class: "chart-title" }, esc(c.title)));
    const row = h("div", { class: "shapes" });
    items.forEach((it, i) => {
      if (i) row.appendChild(h("span", { class: "shape-arrow", "aria-hidden": "true" }, "→"));
      row.appendChild(h("div", { class: "shape" }, `<b>${esc(it.label)}</b><code>${esc(it.shape)}</code><small>${esc(it.note)}</small>`));
    });
    fig.appendChild(row);
    return fig;
  }

  // ------------------------------------------------------------------ typed visuals (one per side of a step)
  const KIND_LABEL = { table: "tabla", tensor: "tensor", waveform: "señal temporal", spectrum: "espectro", figure: "figura", schema: "esquema", hierarchy: "jerarquía" };
  const KIND_ICON = { table: "▦", tensor: "◫", waveform: "∿", spectrum: "≋", figure: "▣", schema: "◇", hierarchy: "⋔" };
  const SIDE_LABEL = { in: "Entrada", out: "Salida", "in→out": "Entrada → salida" };
  const SIDE_ORDER = { in: 0, "in→out": 1, out: 2 };
  const kindBadge = (k) => `<span class="vk vk-${esc(k)}"><span aria-hidden="true">${KIND_ICON[k] || "·"}</span> ${esc(KIND_LABEL[k] || k)}</span>`;
  const intEs = (n) => Number(n).toLocaleString(fmtLocale());
  function vshell(v) {
    const fig = h("figure", { class: "chart visual", "data-kind": v.kind, "data-side": v.side || "" });
    fig.appendChild(withHelp(h("figcaption", { class: "vhead" }, `<span class="vside">${esc(SIDE_LABEL[v.side] || "")}</span>${kindBadge(v.kind)}<span class="vtitle">${esc(v.title || "")}</span>`), `v_${v.kind}`));
    return fig;
  }
  function mount(host, draw) {
    const entry = { host, draw };
    mounted.push(entry);
    requestAnimationFrame(() => redraw(entry));
    return entry;
  }

  // ---- table card: TSV / CSV / JSON artifact
  function tableCard(v) {
    const fig = vshell(v), json = v.format === "json";
    fig.appendChild(h("div", { class: "tc-meta" },
      `<span class="tc-src"><span class="fmt">${esc(v.format)}</span><code>${esc(v.source)}</code></span>` +
      `<span class="dims" title="dimensiones reales del archivo">${json ? `${intEs(v.n_rows)} claves` : `${intEs(v.n_rows)} filas × ${intEs(v.n_cols)} columnas`}</span>`));
    if (!json) {
      const shown = new Set(v.shown), MAX = 14;
      const cols = h("div", { class: "tc-cols", "aria-label": "columnas del archivo" });
      v.columns.slice(0, MAX).forEach((c) => cols.appendChild(h("span", { class: "col-chip" + (shown.has(c) ? " on" : "") }, esc(c))));
      if (v.columns.length > MAX) cols.appendChild(h("span", { class: "col-chip more", title: v.columns.slice(MAX).join(", ") }, `+${v.columns.length - MAX} más`));
      fig.appendChild(cols);
    }
    const head = (v.row_index ? ["fila"] : []).concat(v.shown);
    const rows = v.rows.map((r, i) => (v.row_index ? [String(v.row_index[i] + 1)] : []).concat(r));
    const t = table(head, rows, esc);
    t.classList.add("tc-table");
    fig.appendChild(t);
    const shownRows = v.row_index ? v.row_index.map((i) => i + 1) : null;
    fig.appendChild(h("p", { class: "chart-caption tc-foot" }, json
      ? `${v.rows.length} de ${intEs(v.n_rows)} claves, con su tipo, tamaño y un extracto real.`
      : `Filas ${shownRows.join(", ")} de ${intEs(v.n_rows)} · ${v.shown.length < v.n_cols ? `${v.shown.length} de ${v.n_cols} columnas · ` : ""}valores reales del archivo.`));
    if (v.caption) fig.appendChild(h("p", { class: "chart-caption" }, md(v.caption)));
    return fig;
  }

  // ---- diverging colour scale (two hues and a neutral midpoint, from the theme tokens)
  function hex(c) { const m = /^#?([0-9a-f]{6})$/i.exec(c.trim()); const n = m ? parseInt(m[1], 16) : 0x888888; return [n >> 16, (n >> 8) & 255, n & 255]; }
  function diverging() {
    const neg = hex(css("--div-neg")), mid = hex(css("--div-mid")), pos = hex(css("--div-pos"));
    return (t) => { t = Math.max(-1, Math.min(1, t)); const a = t < 0 ? neg : pos, k = Math.abs(t); return [0, 1, 2].map((i) => Math.round(mid[i] + (a[i] - mid[i]) * k)); };
  }

  // ---- tensor: shape schematic with named axes + heatmaps of real slices
  function tensorShape(st) {
    const f = (n) => 14 + 20 * Math.log10(Math.max(1, n));
    const W = 220, H = 136, d = st.shape, ax = st.axes || [];
    const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "tensor-svg", role: "img", "aria-label": `${st.label}: forma (${d.join(", ")})` });
    if (d.length >= 3) {
      const w = Math.min(118, Math.max(46, f(d[2]) * 1.5)), hh = Math.min(70, Math.max(26, f(d[1]) * 1.2)), dep = Math.min(34, Math.max(10, f(d[0]) * 0.5));
      const x = 46, y = 18 + dep * 0.65, dx = dep * 0.9, dy = -dep * 0.65;
      svg.appendChild(s("path", { d: `M${x},${y} L${x + dx},${y + dy} L${x + dx + w},${y + dy} L${x + w},${y} Z`, class: "t-top" }));
      svg.appendChild(s("path", { d: `M${x + w},${y} L${x + w + dx},${y + dy} L${x + w + dx},${y + dy + hh} L${x + w},${y + hh} Z`, class: "t-side" }));
      for (let k = 1; k < 4; k++) svg.appendChild(s("path", { d: `M${x + dx * k / 4},${y + dy * k / 4} l${w},0`, class: "t-slice" }));
      svg.appendChild(s("rect", { x, y, width: w, height: hh, class: "t-front" }));
      svg.appendChild(s("text", { x: x + w / 2, y: y + hh + 14, class: "t-lab", "text-anchor": "middle" }, `${intEs(d[2])} ${ax[2] || ""}`));
      svg.appendChild(s("text", { x: x - 6, y: y + hh / 2 + 4, class: "t-lab", "text-anchor": "end" }, intEs(d[1])));
      svg.appendChild(s("text", { x: x - 6, y: y + hh / 2 + 16, class: "t-lab sub", "text-anchor": "end" }, ax[1] || ""));
      svg.appendChild(s("text", { x: x + dx / 2, y: y + dy - 4, class: "t-lab" }, `${intEs(d[0])} ${ax[0] || ""}`));
    } else if (d.length === 2) {
      const w = Math.min(150, Math.max(40, f(d[1]) * 1.6)), hh = Math.min(84, Math.max(20, f(d[0]) * 1.1)), x = 52, y = 14;
      svg.appendChild(s("rect", { x, y, width: w, height: hh, class: "t-front" }));
      for (let k = 1; k < 5; k++) svg.appendChild(s("line", { x1: x, x2: x + w, y1: y + hh * k / 5, y2: y + hh * k / 5, class: "t-slice" }));
      svg.appendChild(s("text", { x: x + w / 2, y: y + hh + 14, class: "t-lab", "text-anchor": "middle" }, `${intEs(d[1])} ${ax[1] || ""}`));
      svg.appendChild(s("text", { x: x - 6, y: y + hh / 2 + 4, class: "t-lab", "text-anchor": "end" }, intEs(d[0])));
      svg.appendChild(s("text", { x: x - 6, y: y + hh / 2 + 16, class: "t-lab sub", "text-anchor": "end" }, ax[0] || ""));
    } else {
      const hh = Math.min(90, Math.max(24, f(d[0]) * 1.2)), x = 90, y = 14;
      svg.appendChild(s("rect", { x, y, width: 14, height: hh, class: "t-front" }));
      svg.appendChild(s("text", { x: x - 6, y: y + hh / 2 + 4, class: "t-lab", "text-anchor": "end" }, intEs(d[0])));
      svg.appendChild(s("text", { x: x - 6, y: y + hh / 2 + 16, class: "t-lab sub", "text-anchor": "end" }, ax[0] || ""));
    }
    const box = h("div", { class: "tshape" });
    box.appendChild(svg);
    box.appendChild(h("div", { class: "tshape-text" }, `<b>${esc(st.label)}</b><code>(${d.join(", ")})</code>` +
      `<small>${st.unit ? esc(st.unit) + (st.note ? " · " : "") : ""}${md(st.note || "")}</small>`));
    return box;
  }
  function drawHeat(hm, W) {
    const narrow = W < 520, left = narrow ? 42 : 58, right = 10, top = 6, bottom = 34;
    const cw = (W - left - right) / hm.cols, ch = Math.max(3, Math.min(9, 230 / hm.rows));
    const plotW = cw * hm.cols, plotH = ch * hm.rows, H = top + plotH + bottom + 30;
    const color = diverging();
    const cv = document.createElement("canvas");
    cv.width = hm.cols; cv.height = hm.rows;
    const ctx2 = cv.getContext("2d"), img = ctx2.createImageData(hm.cols, hm.rows);
    hm.values.forEach((val, i) => { const [r, g, b] = color(val / hm.lim); img.data.set([r, g, b, 255], i * 4); });
    ctx2.putImageData(img, 0, 0);
    const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "svg-chart heat-svg", role: "img", "aria-label": `Mapa de calor ${hm.rows} × ${hm.cols}` });
    svg.appendChild(s("image", { x: left, y: top, width: plotW, height: plotH, href: cv.toDataURL(), preserveAspectRatio: "none", style: "image-rendering:pixelated;image-rendering:crisp-edges" }));
    svg.appendChild(s("rect", { x: left, y: top, width: plotW, height: plotH, class: "heat-frame" }));
    const every = Math.ceil(hm.rows * 12 / plotH);
    hm.row_labels.forEach((lab, i) => { if (i % every === 0) svg.appendChild(s("text", { x: left - 5, y: top + ch * (i + 0.5) + 3.5, class: "axis-text", "text-anchor": "end" }, lab)); });
    if (hm.x0 !== null && hm.x0 !== undefined && hm.dx) {
      const x1 = hm.x0 + hm.dx * hm.cols, step = (x1 - hm.x0) > 600 ? 100 : 50;
      for (let t = Math.ceil(hm.x0 / step) * step; t <= x1 + 1e-9; t += step) {
        const X = left + (t - hm.x0) / hm.dx * cw;
        svg.appendChild(s("line", { x1: X, x2: X, y1: top + plotH, y2: top + plotH + 4, class: "grid" }));
        if (!narrow || t % 200 === 0) svg.appendChild(s("text", { x: X, y: top + plotH + 15, class: "axis-text", "text-anchor": "middle" }, String(t)));
      }
    } else if (hm.col_labels) {
      let prev = null, seg = 0;
      hm.col_labels.forEach((lab, j) => {
        const chName = lab.split(" @ ")[0];
        if (chName !== prev) {
          const X = left + j * cw;
          if (j) svg.appendChild(s("line", { x1: X, x2: X, y1: top, y2: top + plotH, class: "heat-sep" }));
          if (seg % Math.max(1, Math.ceil(34 / (cw * hm.cols / 29))) === 0) svg.appendChild(s("text", { x: X + 2, y: top + plotH + 15, class: "axis-text" }, chName.replace("CH", "")));
          prev = chName; seg += 1;
        }
      });
    }
    svg.appendChild(s("text", { x: left, y: top + plotH + 29, class: "axis-text" }, `${hm.col_title}${hm.col_labels ? " (canal)" : ""} · filas: ${hm.row_title}`));
    // colour legend
    const lgW = Math.min(170, W - left - right - 150), lx = W - right - lgW - 44, ly = top + plotH + 24;
    if (lgW > 60) {
      const n = 24;
      for (let k = 0; k < n; k++) { const [r, g, b] = color(-1 + 2 * (k + 0.5) / n); svg.appendChild(s("rect", { x: lx + k * lgW / n, y: ly, width: lgW / n + 0.5, height: 7, style: `fill:rgb(${r},${g},${b})` })); }
      svg.appendChild(s("text", { x: lx - 4, y: ly + 7, class: "axis-text", "text-anchor": "end" }, `−${fmt(hm.lim, 3)}`));
      svg.appendChild(s("text", { x: lx + lgW + 4, y: ly + 7, class: "axis-text" }, `+${fmt(hm.lim, 3)} ${hm.unit}`));
      svg.appendChild(s("line", { x1: lx + lgW / 2, x2: lx + lgW / 2, y1: ly - 2, y2: ly + 9, class: "grid" }));
    }
    const overlay = s("rect", { x: left, y: top, width: plotW, height: plotH, class: "overlay" });
    overlay.addEventListener("pointermove", (ev) => {
      const r = svg.getBoundingClientRect(), j = Math.min(hm.cols - 1, Math.max(0, Math.floor((ev.clientX - r.left - left) / cw))), i = Math.min(hm.rows - 1, Math.max(0, Math.floor((ev.clientY - r.top - top) / ch)));
      const where = hm.col_labels ? hm.col_labels[j] : `${fmt(hm.x0 + hm.dx * j, 5)} ms`;
      showTip(ev, `${hm.row_title} ${hm.row_labels[i]}`, [[hm.col_labels ? "columna" : "tiempo", where], ["valor", `${fmt(hm.values[i * hm.cols + j], 5)} ${hm.unit}`]]);
    });
    overlay.addEventListener("pointerleave", hideTip);
    svg.appendChild(overlay);
    return svg;
  }
  function heatBlock(hm, label) {
    const box = h("div", { class: "heat" });
    box.appendChild(h("div", { class: "heat-title" }, `<b>${esc(label)}</b>${hm.note ? ` · ${md(hm.note)}` : ""}<span class="muted"> · escala divergente simétrica (percentil 98 de |valor|)</span>`));
    const host = h("div", { class: "chart-host" });
    box.appendChild(host);
    mount(host, (W) => drawHeat(hm, W));
    const pickCols = Array.from(new Set([0, 1, 2, 3, 4, 5, 6, 7].map((k) => Math.round(k * (hm.cols - 1) / 7))));
    const colName = (j) => (hm.col_labels ? hm.col_labels[j] : `${fmt(hm.x0 + hm.dx * j, 5)} ms`);
    box.appendChild(more("Ver los datos en tabla", [table([hm.row_title, ...pickCols.map(colName)], hm.row_labels.map((lab, i) => [lab, ...pickCols.map((j) => fmt(hm.values[i * hm.cols + j], 5))]), esc)], false, "more chart-table"));
    return box;
  }
  function tensorVisual(v) {
    const fig = vshell(v), row = h("div", { class: "tensor-row" });
    v.stages.forEach((st, i) => {
      if (i) row.appendChild(h("div", { class: "tensor-op" }, `<code>${esc(v.stages[i - 1].op || "")}</code><b aria-hidden="true">→</b>`));
      row.appendChild(tensorShape(st));
    });
    fig.appendChild(row);
    v.stages.filter((st) => st.heat).forEach((st) => fig.appendChild(heatBlock(st.heat, st.label)));
    if (v.caption) fig.appendChild(h("p", { class: "chart-caption" }, md(v.caption)));
    return fig;
  }

  // ---- waveform: stacked channels, before / after, ms against the onset
  function waveformVisual(v) {
    const fig = vshell(v), ser = v.series, chs = v.channels;
    const tOf = (se, i) => se.t0 + i * 1000 / v.fs;
    const lo = v.range ? v.range[0] : Math.min(...ser.map((se) => se.t0)), hi = v.range ? v.range[1] : Math.max(...ser.map((se) => tOf(se, se.values[0].length)));
    const color = (se) => (se.role === "before" ? "var(--muted)" : "var(--series-1)");
    fig.appendChild(legend(ser.map((se) => [se.name, color(se), "line"]).concat((v.bands || []).map((b) => [b.label, "var(--series-2)", "bar"])).concat(v.keep ? [["se conserva", "var(--series-3)", "bar"]] : [])));
    const host = h("div", { class: "chart-host" });
    fig.appendChild(host);
    const valueAt = (se, k, t) => { const i = Math.round((t - se.t0) * v.fs / 1000); return i >= 0 && i < se.values[k].length ? se.values[k][i] : null; };
    mount(host, (W) => {
      const narrow = W < 520, left = narrow ? 46 : 92, right = 10, laneH = narrow ? 58 : 66, gap = 10, top = 16;
      const H = top + chs.length * (laneH + gap) + 26;
      const x = scale(lo, hi, left, W - right);
      const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "svg-chart wave", role: "img", "aria-label": v.title });
      const bottom = top + chs.length * (laneH + gap) - gap;
      (v.bands || []).forEach((b) => { svg.appendChild(s("rect", { x: x(b.from), y: top, width: x(b.to) - x(b.from), height: bottom - top, class: "wband" })); svg.appendChild(s("text", { x: x(b.from) + 3, y: top - 4, class: "axis-text" }, b.label)); });
      if (v.keep) { svg.appendChild(s("rect", { x: x(v.keep[0]), y: top, width: x(v.keep[1]) - x(v.keep[0]), height: bottom - top, class: "wkeep" })); svg.appendChild(s("text", { x: x(v.keep[1]) - 3, y: top - 4, class: "axis-text", "text-anchor": "end" }, "se conserva")); }
      chs.forEach((name, k) => {
        const y0 = top + k * (laneH + gap), vals = ser.flatMap((se) => se.values[k]);
        const vlo = Math.min(...vals), vhi = Math.max(...vals), m = (vhi - vlo) * 0.08 || 1, y = scale(vlo - m, vhi + m, y0 + laneH, y0);
        svg.appendChild(s("rect", { x: left, y: y0, width: W - left - right, height: laneH, class: "plot-bg" }));
        if (vlo < 0 && vhi > 0) svg.appendChild(s("line", { x1: left, x2: W - right, y1: y(0), y2: y(0), class: "zero" }));
        ser.forEach((se) => {
          const d = se.values[k].map((val, i) => `${i ? "L" : "M"}${x(tOf(se, i)).toFixed(1)},${y(val).toFixed(1)}`).join("");
          svg.appendChild(s("path", { d, class: `wl ${se.role}` }));
        });
        svg.appendChild(s("text", { x: 4, y: y0 + 15, class: "stage-label" }, name));
        if (!narrow) svg.appendChild(s("text", { x: 4, y: y0 + 30, class: "axis-text" }, v.groups ? v.groups[k] : ""));
        svg.appendChild(s("text", { x: 4, y: y0 + (narrow ? 30 : 45), class: "axis-text" }, `${fmt(vhi - vlo, 3)} ${v.unit}`));
      });
      (v.marks || []).forEach((mk) => { svg.appendChild(s("line", { x1: x(mk.t), x2: x(mk.t), y1: top - 6, y2: bottom, class: "wmark" })); svg.appendChild(s("text", { x: x(mk.t) - 3, y: H - 4, class: "axis-text", "text-anchor": "end" }, `${mk.label} (0 ms)`)); });
      const span = hi - lo, stepT = span > 600 ? 100 : 50;
      for (let t = Math.ceil(lo / stepT) * stepT; t < hi - 1e-9; t += stepT) if (!narrow || t % 200 === 0) svg.appendChild(s("text", { x: x(t), y: bottom + 14, class: "axis-text", "text-anchor": "middle" }, String(t)));
      svg.appendChild(s("text", { x: left, y: H - 4, class: "axis-text" }, clip("ms respecto al onset · escala vertical propia de cada canal", Math.floor((W - left - 4) / 6))));
      const cross = s("line", { y1: top, y2: bottom, class: "crosshair", visibility: "hidden" });
      svg.appendChild(cross);
      const overlay = s("rect", { x: left, y: top, width: W - left - right, height: bottom - top, class: "overlay" });
      overlay.addEventListener("pointermove", (ev) => {
        const r = svg.getBoundingClientRect(), t = Math.max(lo, Math.min(hi - 1000 / v.fs, Math.round(lo + (ev.clientX - r.left - left) / (W - left - right) * (hi - lo))));
        cross.setAttribute("x1", x(t)); cross.setAttribute("x2", x(t)); cross.setAttribute("visibility", "visible");
        showTip(ev, `${t} ms`, chs.flatMap((name, k) => ser.map((se) => { const val = valueAt(se, k, t); return [`${name} · ${se.name}`, val === null ? "—" : `${fmt(val, 5)} ${v.unit}`, color(se)]; })));
      });
      overlay.addEventListener("pointerleave", () => { cross.setAttribute("visibility", "hidden"); hideTip(); });
      svg.appendChild(overlay);
      return svg;
    });
    const times = [-700, -600, -500, -400, -250, -1].filter((t) => t >= lo && t < hi);
    fig.appendChild(more("Ver los datos en tabla", [table(["canal", "serie", ...times.map((t) => `${t} ms`)],
      chs.flatMap((name, k) => ser.map((se) => [name, se.name, ...times.map((t) => { const val = valueAt(se, k, t); return val === null ? "—" : fmt(val, 6); })])), esc)], false, "more chart-table"));
    if (v.caption) fig.appendChild(h("p", { class: "chart-caption" }, md(v.caption)));
    return fig;
  }

  // ---- spectrum: frequency representation, or a verified "not in this branch"
  function spectrumVisual(v) {
    const fig = vshell(v);
    const flow = h("div", { class: "spec-flow", "aria-label": "Camino de la señal en esta rama" });
    v.path.concat(["modelo"]).forEach((p, i) => { if (i) flow.appendChild(h("span", { class: "spec-arrow", "aria-hidden": "true" }, "→")); flow.appendChild(h("span", { class: "spec-step" + (i === v.path.length ? " end" : "") }, esc(p))); });
    fig.appendChild(flow);
    if (!v.applicable) {
      const no = h("div", { class: "spec-absent" });
      no.appendChild(h("span", { class: "spec-no" }, "No se ejecuta en EXP-0002:"));
      v.absent.forEach((a) => no.appendChild(h("del", { class: "spec-step off" }, esc(a))));
      fig.appendChild(no);
    }
    fig.appendChild(h("dl", { class: "kv spec-facts" }, v.facts.map(([k, val]) => `<dt>${esc(k)}</dt><dd>${md(val)}</dd>`).join("")));
    if (v.caption) fig.appendChild(h("p", { class: "chart-caption" }, md(v.caption)));
    return fig;
  }

  // ---- figure: static image under figures/ (light and dark versions, swapped with the page theme)
  const isDark = () => document.documentElement.dataset.theme === "dark" || (!document.documentElement.dataset.theme && matchMedia("(prefers-color-scheme: dark)").matches);
  function themedImages() { $$("img[data-dark]").forEach((im) => { const want = isDark() ? im.dataset.dark : im.dataset.light; if (im.getAttribute("src") !== want) im.setAttribute("src", want); }); }
  function figureVisual(f) {
    const fig = vshell(f);
    fig.appendChild(add(h("div", { class: "fig-plate" }), h("img", { src: f.src_dark && isDark() ? f.src_dark : f.src, "data-light": f.src, "data-dark": f.src_dark || null,
      alt: f.alt || f.caption || "", loading: "lazy", decoding: "async" })));
    if (f.caption) fig.appendChild(h("p", { class: "chart-caption" }, md(f.caption)));
    return fig;
  }

  // ---- schema: clickable flow; each node opens its code and its real parameters
  function schemaVisual(v, st) {
    const S = SH.schemas && SH.schemas[v.ref];
    if (!S) return null;
    const fig = vshell(v);
    fig.dataset.schema = v.ref;
    const ui = keepUi({ variant: v.variant || (S.variants ? S.variants[0].id : null), sel: v.focus });
    const nodeOf = Object.fromEntries(S.nodes.map((n) => [n.id, n]));
    const variant = () => (S.variants || []).find((x) => x.id === ui.variant) || null;
    const isOff = (n) => !!((n.branch && variant() && !variant().branches.includes(n.branch)) || (variant() && variant().role === "notrun"));
    let chips = null, note = null;
    if (S.variants) {
      chips = h("div", { class: "chips", role: "radiogroup", "aria-label": S.variant_label || "Variante" });
      chips.appendChild(h("span", { class: "chips-label" }, esc(S.variant_label || "Variante")));
      S.variants.forEach((x) => chips.appendChild(h("button", { type: "button", class: "chip" + (x.role ? ` role-${x.role}` : ""), role: "radio", "data-variant": x.id, "data-role": x.role || null, "aria-checked": String(x.id === ui.variant),
        on: { click: () => { ui.variant = x.id; refresh(true); } } }, esc(x.label))));
      note = h("p", { class: "schema-note" });
      fig.append(chips, note);
    }
    const scroller = h("div", { class: "schema-scroll" }), host = h("div", { class: "chart-host" });
    scroller.appendChild(host);
    fig.appendChild(scroller);
    const archWrap = h("div", { class: "arch-wrap" });
    if (S.variants && S.variants.some((x) => x.arch)) fig.appendChild(archWrap);
    const panel = h("div", { class: "schema-panel", "aria-live": "polite" });
    fig.appendChild(panel);
    const archPart = () => { const A = variant() && variant().arch, id = String(ui.sel).startsWith("arch:") ? ui.sel.slice(5) : null;
      return A && id ? (id === "hp" ? A.hp : A.parts.find((x) => x.id === id)) || null : null; };
    function pickArch(id) { ui.sel = `arch:${id}`; refresh(false); }
    if (S.caption) fig.appendChild(h("p", { class: "chart-caption" }, md(S.caption)));
    let svgEl = null;
    function draw(W0) {
      const W = Math.max(W0, S.min_width || 0), pad = 6, bandGap = S.bands ? 18 : 0;
      const colW = (W - 2 * pad) / S.cols, rowH = 62, nw = Math.min(152, colW - 20), nh = 44;
      const bandsBefore = (r) => (S.bands || []).filter((b) => b.from <= r).length;
      const yRow = (r) => 6 + r * rowH + bandsBefore(r) * bandGap;
      const H = yRow(S.rows - 1) + rowH + 6;
      const P = {};
      S.nodes.forEach((n) => { P[n.id] = { x: pad + n.col * colW + (colW - nw) / 2, y: yRow(n.row) + (rowH - nh) / 2, w: nw, h: nh }; });
      const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "schema", role: "group", "aria-label": v.title });
      const defs = s("defs"), mk = s("marker", { id: `sah-${v.ref}`, viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "6.5", markerHeight: "6.5", orient: "auto-start-reverse" });
      mk.appendChild(s("path", { d: PEN_HEAD, class: "sah" }));
      defs.appendChild(mk); svg.appendChild(defs);
      (S.bands || []).forEach((b) => {
        const y1 = yRow(b.from) - bandGap + 2, y2 = yRow(b.to) + rowH;
        svg.appendChild(s("rect", { x: 1, y: y1, width: W - 2, height: y2 - y1, rx: 10, class: `sband ${b.cls}` }));
        svg.appendChild(s("text", { x: 10, y: y1 + 13, class: `sband-label ${b.cls}` }, b.label));
      });
      S.edges.forEach((e) => {
        const a = P[e.from], c = P[e.to], off = (e.branch && variant() && !variant().branches.includes(e.branch));
        let d, lx, ly;
        if (nodeOf[e.from].col === nodeOf[e.to].col) {
          const down = c.y > a.y, x1 = a.x + a.w / 2, y1 = down ? a.y + a.h : a.y, y2 = down ? c.y - 2 : c.y + c.h + 2;
          d = `M${x1},${y1} L${x1},${y2}`; lx = x1 + 4; ly = (y1 + y2) / 2;
        } else {
          const x1 = a.x + a.w, y1 = a.y + a.h / 2, x2 = c.x - 2, y2 = c.y + c.h / 2, mx = (x1 + x2) / 2;
          d = `M${x1},${y1} C${mx},${y1} ${mx},${y2} ${x2},${y2}`; lx = mx; ly = (y1 + y2) / 2 - 4;
        }
        svg.appendChild(s("path", { d: pen(d), class: "sedge" + (e.cross ? " cross" : "") + (off ? " off" : ""), "marker-end": `url(#sah-${v.ref})`, "data-from": e.from, "data-to": e.to }));
        if (e.label && !off) svg.appendChild(s("text", { x: lx, y: ly, class: "sedge-label", "text-anchor": "middle" }, e.label));
      });
      S.nodes.forEach((n) => {
        const p = P[n.id], sub = (variant() && variant().subs && variant().subs[n.id]) || n.sub || "";
        const g = s("g", { class: `snode ${n.role}` + (n.id === v.focus ? " here" : "") + (n.id === ui.sel ? " sel" : "") + (isOff(n) ? " off" : ""), tabindex: "0", role: "button", "data-node": n.id,
          "aria-pressed": String(n.id === ui.sel), "aria-label": `${n.label}${sub ? ` (${sub})` : ""}${isOff(n) ? ", no aplica a este modelo" : ""}: ver código` });
        g.appendChild(s("rect", { x: p.x, y: p.y, width: p.w, height: p.h, rx: n.role === "data" ? 14 : 8, class: "sbox" }));
        if (n.role === "artifact") g.appendChild(s("path", { d: `M${p.x + p.w - 12},${p.y} L${p.x + p.w},${p.y + 12}`, class: "sfold" }));
        const maxc = Math.floor((p.w - 14) / 6.4);
        g.appendChild(s("text", { x: p.x + 9, y: p.y + 18, class: "slabel" }, clip(n.label, maxc + 2)));
        g.appendChild(s("text", { x: p.x + 9, y: p.y + 34, class: "ssub" }, clip(sub, maxc)));
        if (n.id === v.focus) g.appendChild(s("circle", { cx: p.x + p.w - 8, cy: p.y + p.h - 8, r: 3.5, class: "shere" }));
        const pick = () => { ui.sel = n.id; refresh(false); };
        g.addEventListener("click", pick);
        g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pick(); } });
        g.addEventListener("pointermove", (ev) => showTip(ev, n.label, [["", sub], ["", isOff(n) ? "no aplica a este modelo" : "pulsa para ver el código"]]));
        g.addEventListener("pointerleave", hideTip);
        svg.appendChild(g);
      });
      svgEl = svg;
      return svg;
    }
    const entry = mount(host, draw);
    const roleLine = (V) => add(h("div", { class: `sp-role ${V.role}`, translate: "no" }), tn("span", { class: `tag ${V.role === "test" ? "ok" : V.role === "reference" ? "warn" : "off"}` }, T(`bat_role_${V.role}`)), tn("span", {}, ` ${V.tnote || ""}`));
    function renderPanel() {
      const n = nodeOf[ui.sel], ap = archPart();
      panel.innerHTML = "";
      if (ap) {
        panel.appendChild(h("div", { class: "sp-head" }, `<b>${esc(ap.label)}</b> <code>${esc(ap.sub)}</code> <span class="badge ok">arquitectura · ${esc(variant().label)}</span>`));
        if (variant().role) panel.appendChild(roleLine(variant()));
        if (ap.tdesc) panel.appendChild(tn("p", { class: "sp-desc" }, ap.tdesc));
        else if (ap.desc) panel.appendChild(h("p", { class: "sp-desc" }, md(ap.desc)));
        if (ap.params.length) panel.appendChild(add(h("div", { class: "sp-params" }), h("div", { class: "sp-params-title" }, `Parámetros efectivos · ${esc(variant().label)}`),
          table(["parámetro", "valor", "origen"], ap.params, esc)));
        panel.appendChild(codeBlock(ap.code));
        if (ap.step && ap.step !== st.id && D.steps[ap.step]) panel.appendChild(btn(`Ir al paso: ${esc(D.steps[ap.step].title)} →`, () => selectStep(ap.step, { from: "dep" }), "btn btn-small btn-accent", { "data-goto": ap.step }));
        return;
      }
      if (!n) return;
      const sub = (variant() && variant().subs && variant().subs[n.id]) || n.sub || "";
      panel.appendChild(h("div", { class: "sp-head" }, `<b>${esc(n.label)}</b>${sub ? ` <code>${esc(sub)}</code>` : ""}` +
        (isOff(n) ? ` <span class="badge bad">no aplica a ${esc(variant().label)}</span>` : "") + (n.id === v.focus ? ' <span class="badge ok">este paso</span>' : "")));
      const V = variant();
      if (V && V.role) {
        panel.appendChild(roleLine(V));
        if (V.role === "notrun") return;
      }
      if (n.desc) panel.appendChild(h("p", { class: "sp-desc" }, md(n.desc)));
      const params = (variant() && variant().params && variant().params[n.id]) || n.params || [];
      if (params.length && !isOff(n)) {
        const three = params.some((r) => r.length > 2);
        panel.appendChild(add(h("div", { class: "sp-params" }), h("div", { class: "sp-params-title" }, variant() && variant().params && variant().params[n.id] ? `Parámetros registrados por el run · ${esc(variant().label)}` : "Valores registrados por el run"),
          table(three ? ["parámetro", "valor", "origen"] : ["parámetro", "valor"], params, esc)));
      }
      if (n.code) panel.appendChild(codeBlock(n.code));
      if (n.step && n.step !== st.id && D.steps[n.step]) panel.appendChild(btn(`Ir al paso: ${esc(D.steps[n.step].title)} →`, () => selectStep(n.step, { from: "dep" }), "btn btn-small btn-accent", { "data-goto": n.step }));
    }
    function refresh(full) {
      if (chips) $$(".chip", chips).forEach((c) => c.setAttribute("aria-checked", String(c.dataset.variant === ui.variant)));
      if (note) {
        const V = variant();
        if (V && V.tnote) { note.setAttribute("translate", "no"); note.textContent = V.tnote; } else { note.removeAttribute("translate"); note.innerHTML = md(V ? V.note : ""); }
      }
      if (full && String(ui.sel).startsWith("arch:") && !archPart()) ui.sel = v.focus;
      if (full || !svgEl || !svgEl.isConnected) redraw(entry);
      else $$(".snode", svgEl).forEach((g) => { const on = g.dataset.node === ui.sel; g.classList.toggle("sel", on); g.setAttribute("aria-pressed", String(on)); });
      const A = variant() && variant().arch;
      if (A && (full || !archWrap.firstChild)) { archWrap.innerHTML = ""; archWrap.appendChild(archVisual(A, variant().id, ui, pickArch)); }
      else if (!A) archWrap.replaceChildren();
      $$(".apart", archWrap).forEach((g) => { const on = `arch:${g.dataset.part}` === ui.sel; g.classList.toggle("sel", on); g.setAttribute("aria-pressed", String(on)); });
      renderPanel();
    }
    refresh(false);
    return fig;
  }


  // ---- continuous run: real EDF signal of four channels + every events.tsv mark + the window cut around each event
  const CLS_VAR = (lab) => (lab === "left_button" ? "var(--cls-left)" : lab === "right_button" ? "var(--cls-right)" : "var(--muted)");
  const CLS_SHORT = { left_button: "izq.", right_button: "der." };
  const shortTrial = (tid) => (tid.includes("#") ? "#" + tid.split("#").pop() : tid.split("_").pop());
  function stripVisual(fig) { // a waveform figure re-used inside another visual: no header, not counted as a visual
    const cap = fig.querySelector("figcaption");
    if (cap) cap.remove();
    fig.className = "sub-wave";
    delete fig.dataset.kind;
    delete fig.dataset.side;
    return fig;
  }
  function continuousVisual(v) {
    const C = SH[v.ref], fig = vshell(v), W8 = C.window;
    fig.dataset.mode = "continuous";
    const evs = C.events, wins = evs.filter((e) => e.trial);
    const ui = keepUi({ sel: wins.length ? wins[0].trial : null });
    const focusText = {
      events: `Cada línea vertical es una fila de \`events.tsv\` (columna \`onset\`) colocada sobre la señal real; el color y la etiqueta dicen su \`response_type\`.`,
      selection: `Se seleccionan las filas \`${C.event_kind}\` con \`response_type\` en {${C.labels.join(", ")}}: aquí ${evs.filter((e) => e.selected).length} de ${evs.length}. En toda la grabación, ${C.n_selected} de ${C.n_events}.`,
      windows: `Alrededor de cada evento seleccionado se recorta [${W8.start_ms}, 0) ms: la franja de línea base [${W8.base_ms[0]}, ${W8.base_ms[1]}) ms y el tramo útil de ${-W8.keep_ms[0]} ms. Pulsa una marca para ampliar su ventana.`,
    };
    fig.appendChild(h("p", { class: "schema-note" }, md(focusText[v.focus] || "")));
    const items = [["left_button", "var(--cls-left)", "line"], ["right_button", "var(--cls-right)", "dash"],
      [`línea base [${W8.base_ms[0]}, ${W8.base_ms[1]}) ms`, "var(--series-2)", "bar"], [`tramo útil [${W8.keep_ms[0]}, 0) ms`, "var(--series-3)", "bar"]];
    if (evs.some((e) => !e.selected)) items.push(["evento no seleccionado", "var(--muted)", "line"]);
    fig.appendChild(legend(items));
    const host = h("div", { class: "chart-host" });
    fig.appendChild(host);
    const zoom = h("div", { class: "cont-zoom", "aria-live": "polite" });
    fig.appendChild(zoom);
    const t0 = C.t_start, t1 = C.t_stop, n = C.values[0].length;
    let svgEl = null;
    const entry = mount(host, (W) => {
      const narrow = W < 520, left = narrow ? 46 : 92, right = 10, laneH = narrow ? 50 : 60, gap = 8, top = 34;
      const bottom = top + C.channels.length * (laneH + gap) - gap, H = bottom + 34;
      const x = scale(t0, t1, left, W - right), xs = (on, msv) => x(on + msv / 1000);
      const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: `svg-chart wave cont focus-${v.focus}`, role: "group", "aria-label": v.title });
      C.channels.forEach((_, k) => svg.appendChild(s("rect", { x: left, y: top + k * (laneH + gap), width: W - left - right, height: laneH, class: "plot-bg" })));
      wins.forEach((e) => {
        svg.appendChild(s("rect", { x: xs(e.onset, W8.base_ms[0]), y: top, width: Math.max(1, xs(e.onset, W8.base_ms[1]) - xs(e.onset, W8.base_ms[0])), height: bottom - top, class: "wband", "data-trial": e.trial }));
        svg.appendChild(s("rect", { x: xs(e.onset, W8.keep_ms[0]), y: top, width: Math.max(1, xs(e.onset, W8.keep_ms[1]) - xs(e.onset, W8.keep_ms[0])), height: bottom - top, class: "wkeep", "data-trial": e.trial }));
      });
      const px = Math.max(1, Math.round(W - left - right)), per = n / px;
      C.channels.forEach((name, k) => {
        const y0 = top + k * (laneH + gap), vals = C.values[k];
        let vlo = Infinity, vhi = -Infinity;
        for (const val of vals) { if (val < vlo) vlo = val; if (val > vhi) vhi = val; }
        const m = (vhi - vlo) * 0.06 || 1, y = scale(vlo - m, vhi + m, y0 + laneH, y0);
        let d = ""; // min / max of the samples under each pixel: crisp at any width, no sample hidden
        for (let p = 0; p < px; p++) {
          const a = Math.floor(p * per), b = Math.min(n, Math.max(a + 1, Math.floor((p + 1) * per)));
          let lo = Infinity, hi = -Infinity;
          for (let i = a; i < b; i++) { const val = vals[i]; if (val < lo) lo = val; if (val > hi) hi = val; }
          if (lo === Infinity) continue;
          const X = (left + p + 0.5).toFixed(1);
          d += `${d ? "L" : "M"}${X},${y(hi).toFixed(1)}L${X},${y(lo).toFixed(1)}`;
        }
        svg.appendChild(s("path", { d, class: "wl after cont-line" }));
        svg.appendChild(s("text", { x: 4, y: y0 + 14, class: "stage-label" }, name));
        if (!narrow) svg.appendChild(s("text", { x: 4, y: y0 + 28, class: "axis-text" }, C.groups[k]));
        svg.appendChild(s("text", { x: 4, y: y0 + (narrow ? 28 : 42), class: "axis-text" }, `${fmt(vhi - vlo, 3)} ${C.unit}`));
      });
      const tk = ticks(t0, t1, narrow ? 4 : 8);
      tk.forEach((tv) => { svg.appendChild(s("line", { x1: x(tv), x2: x(tv), y1: bottom, y2: bottom + 4, class: "grid" })); svg.appendChild(s("text", { x: x(tv), y: bottom + 15, class: "axis-text", "text-anchor": "middle" }, fmt(tv, 5))); });
      svg.appendChild(s("text", { x: left, y: H - 4, class: "axis-text" }, clip(narrow ? "s del run · escala propia por canal" : `s desde el inicio del run · ${fmt(C.fs, 4)} Hz para dibujar · escala vertical propia de cada canal`, Math.floor((W - left - 4) / 6))));
      const cross = s("line", { y1: top, y2: bottom, class: "crosshair", visibility: "hidden" });
      svg.appendChild(cross);
      const overlay = s("rect", { x: left, y: top, width: W - left - right, height: bottom - top, class: "overlay" });
      overlay.addEventListener("pointermove", (ev) => {
        const r = svg.getBoundingClientRect(), i = Math.max(0, Math.min(n - 1, Math.round((ev.clientX - r.left - left) / (W - left - right) * (n - 1))));
        const tt = t0 + i / C.fs, X = x(tt);
        cross.setAttribute("x1", X); cross.setAttribute("x2", X); cross.setAttribute("visibility", "visible");
        showTip(ev, `${fmt(tt, 6)} s del run`, C.channels.map((name, k) => [name, `${fmt(C.values[k][i], 5)} ${C.unit}`]));
      });
      overlay.addEventListener("pointerleave", () => { cross.setAttribute("visibility", "hidden"); hideTip(); });
      svg.appendChild(overlay);
      evs.forEach((e, j) => {
        const X = x(e.onset), lab = e.response_type, has = !!e.trial;
        const g = s("g", { class: `cev ${e.selected ? "sel" : "unsel"}${has ? " haswin" : ""}${has && e.trial === ui.sel ? " on" : ""}`, "data-ev": String(j), "data-trial": e.trial || "",
          style: `--c:${e.selected ? CLS_VAR(lab) : "var(--muted)"}`, tabindex: has ? "0" : null, role: has ? "button" : null,
          "aria-pressed": has ? String(e.trial === ui.sel) : null, "aria-label": `${e.trial_type} ${lab} en ${e.onset} s${has ? ": ampliar su ventana" : ""}` });
        if (has) g.appendChild(s("rect", { x: xs(e.onset, W8.start_ms) - 5, y: top - 30, width: X - xs(e.onset, W8.start_ms) + 10, height: bottom - top + 30, class: "hit" }));
        g.appendChild(s("line", { x1: X, x2: X, y1: top - 10, y2: bottom, class: "cmark" + (lab === "right_button" ? " dash" : "") }));
        g.appendChild(s("text", { x: X, y: top - 14, class: "cev-label", "text-anchor": "middle" }, `${CLS_SHORT[lab] || lab}${has ? " " + shortTrial(e.trial) : ""}`));
        const info = (ev) => showTip(ev, `${e.trial_type} · ${lab}`, [["onset", `${e.onset} s`], ["seleccionado", e.selected ? "sí" : "no"]].concat(has ? [["ensayo", e.trial], ["fila en trials/*.npz", String(e.row)], ["ventana", `[${fmt(e.onset + W8.start_ms / 1000, 6)}, ${e.onset}) s`]] : []));
        g.addEventListener("pointermove", info);
        g.addEventListener("pointerleave", hideTip);
        if (has) {
          const pick = () => { ui.sel = e.trial; refresh(); };
          g.addEventListener("click", pick);
          g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pick(); } });
        }
        svg.appendChild(g);
      });
      svgEl = svg;
      return svg;
    });
    function renderZoom() {
      zoom.innerHTML = "";
      const e = wins.find((w) => w.trial === ui.sel);
      if (!e) return;
      zoom.appendChild(h("div", { class: "cz-head" }, `<b>Ventana ampliada · ensayo ${esc(shortTrial(e.trial))}</b>` +
        `<span class="cls-tag" style="--c:${CLS_VAR(e.response_type)}">${esc(e.response_type)}</span>` +
        `<span class="muted">onset ${e.onset} s → muestra ${intEs(e.onset_sample)} · fila ${e.row} de <code>trials/&lt;grabación&gt;.npz</code> · ${intEs(C.zoom[e.trial][0].length)} muestras originales</span>`));
      const inner = waveformVisual({ kind: "waveform", title: "", fs: C.zoom_fs, unit: C.unit, channels: C.channels, groups: C.groups, marks: [{ t: 0, label: "onset" }],
        series: [{ name: `ventana del ensayo ${shortTrial(e.trial)}`, role: "after", t0: W8.start_ms, values: C.zoom[e.trial] }],
        bands: [{ from: W8.base_ms[0], to: W8.base_ms[1], label: "línea base" }], keep: W8.keep_ms });
      zoom.appendChild(stripVisual(inner));
    }
    function refresh() {
      if (svgEl && svgEl.isConnected) $$(".cev.haswin", svgEl).forEach((g) => { const on = g.dataset.trial === ui.sel; g.classList.toggle("on", on); g.setAttribute("aria-pressed", String(on)); });
      else redraw(entry);
      renderZoom();
    }
    renderZoom();
    fig.appendChild(more("Ver los eventos del tramo en tabla", [table(["onset (s)", "trial_type", "response_type", "seleccionado", "ensayo", "fila npz", "ventana (s)"],
      evs.map((e) => [String(e.onset), e.trial_type, e.response_type, e.selected ? "sí" : "no", e.trial ? shortTrial(e.trial) : "—", e.trial ? String(e.row) : "—",
        e.trial ? `[${fmt(e.onset + W8.start_ms / 1000, 6)}, ${e.onset})` : "—"]), esc)], false, "more chart-table"));
    if (v.caption) fig.appendChild(h("p", { class: "chart-caption" }, md(v.caption)));
    return fig;
  }

  // ---- chained comparator: the same trial and channels through the five preprocessing stages
  function chainVisual(v, st) {
    const C = SH[v.ref], S = C.stages, fig = vshell(v);
    fig.dataset.mode = "chain";
    const ui = keepUi({ k: Math.max(0, S.findIndex((x) => x.id === v.focus)) });
    const chain = h("div", { class: "chain", role: "radiogroup", "aria-label": "Etapa del preprocesado" });
    S.forEach((x, i) => {
      if (i) chain.appendChild(h("span", { class: "chain-arrow", "aria-hidden": "true" }, "→"));
      chain.appendChild(h("button", { type: "button", class: "chain-step" + (x.id === v.focus ? " here" : ""), role: "radio", "data-stage": x.id, "aria-checked": "false", title: x.op,
        on: { click: () => { ui.k = i; refresh(); }, keydown: (ev) => {
          const d = ev.key === "ArrowRight" ? 1 : ev.key === "ArrowLeft" ? -1 : 0;
          if (d) { ev.preventDefault(); ui.k = (ui.k + d + S.length) % S.length; refresh(); const b = $(`.chain-step[data-stage="${S[ui.k].id}"]`, chain); if (b) b.focus(); }
        } } }, `<b>${x.n}.</b> ${esc(x.name)} <small>${esc(x.unit)}</small>`));
    });
    const info = h("div", { class: "chain-info" }), plot = h("div", { class: "chain-plot" });
    fig.append(chain, info, plot);
    function refresh() {
      const cur = S[ui.k], prev = ui.k ? S[ui.k - 1] : null, overlay = !!prev && prev.unit === cur.unit;
      $$(".chain-step", chain).forEach((b) => b.setAttribute("aria-checked", String(b.dataset.stage === cur.id)));
      info.innerHTML = "";
      info.appendChild(h("div", { class: "ci-head" }, `<b>${cur.n}. ${esc(cur.name)}</b> <span class="muted">operación</span> <code>${esc(cur.op)}</code> <span class="muted">archivo</span> <code>${esc(cur.source)}</code>`));
      // CHG-0041 follow-up: input (grey) and result (blue) named by number and role, and what the operation subtracted in this trial
      if (prev) info.appendChild(h("p", { class: "ci-io" }, `<span class="muted">entrada</span> <b>${esc(prev.in)}</b> → <span class="muted">resultado</span> <b>${esc(cur.out)}</b>`));
      if (cur.id === "car" && C.car_ref) info.appendChild(h("p", { class: "ci-ops", "data-op": "car" }, `Referencia espacial restada (media en el tiempo, ensayo ${esc(C.short)}): ${C.car_ref.map(([g, , val]) => `<code>${esc(g)} = ${fmt(val, 4)} µV</code>`).join(" · ")}. En cada instante es la media de los canales de su grupo.`));
      if (cur.id === "base" && C.base_off) info.appendChild(h("p", { class: "ci-ops", "data-op": "base" }, `Media restada en <code>[${fmt(C.base_win[0], 4)}, ${fmt(C.base_win[1], 4)}) ms</code>: ${C.base_off.map(([c, val]) => `<code>${esc(c)} = ${fmt(val, 4)} µV</code>`).join(" · ")}.`));
      info.appendChild(h("p", { class: "ci-note" }, cur.id === "crop" ? `En gris, la señal completa de ${C.n_full} muestras; la franja marcada se descarta (${C.n_full - C.n_crop} muestras) y en azul queda la señal recortada de ${C.n_crop} muestras, sobre el mismo eje.`
        : overlay ? `En gris, la etapa ${prev.n} (${esc(prev.name)}) sobre el mismo eje: lo que cambia es exactamente lo que hace esta operación.`
        : prev ? `El z-score resta a cada canal su μ de entrenamiento y lo divide por su σ (tabla de abajo), ambas constantes: la forma de onda se conserva y el eje vertical pasa de µV a z, desviaciones típicas respecto a la media de entrenamiento. Arriba, la entrada en µV; abajo, el resultado en z.` : "Primera etapa: la ventana tal como se leyó del EDF."));
      if (cur.params) info.appendChild(add(h("div", { class: "sp-params" }), h("div", { class: "ci-title" }, "μ y σ de entrenamiento de estos canales, leídas de zscore/fold-00/fit.json"), table(["canal", "μ_train (µV)", "σ_train (µV)"], cur.params.map((r) => r.map(String)), esc)));
      if (cur.step !== st.id && D.steps[cur.step]) info.appendChild(btn(`Ir al paso de esta etapa: ${esc(D.steps[cur.step].title)} →`, () => selectStep(cur.step, { from: "dep" }), "btn btn-small btn-accent", { "data-goto": cur.step }));
      plot.innerHTML = "";
      const wv = (series, unit, bands) => stripVisual(waveformVisual({ kind: "waveform", title: "", fs: C.fs, unit, channels: C.channels, groups: C.groups, range: [S[0].t0, 0],
        marks: [{ t: 0, label: "onset" }], series, bands }));
      if (prev && !overlay) plot.appendChild(wv([{ ...prev, role: "before", name: prev.in }], prev.unit, [])); // the input on its own axis (another unit)
      plot.appendChild(wv((overlay ? [{ ...prev, role: "before", name: prev.in }] : []).concat([{ ...cur, role: "after", name: cur.out }]), cur.unit, cur.bands || []));
    }
    refresh();
    if (v.caption) fig.appendChild(h("p", { class: "chart-caption" }, md(v.caption)));
    return fig;
  }

  // ---- hierarchy: days → runs → trials → train / test, for the block chosen
  function hierarchyVisual(v) {
    const Hd = SH[v.ref], fig = vshell(v), days = Hd.days, byName = Object.fromEntries(days.map((d) => [d.name, d]));
    fig.dataset.mode = "hierarchy";
    const tms = (x) => Date.parse(x), NAME = { train: "entrenamiento", test: "prueba", future: "posterior (no usado)" };
    const ui = keepUi({ b: 0, open: null });
    const fold = () => Hd.folds[ui.b];
    const sideOf = (name) => (fold().train.includes(name) ? "train" : fold().test.includes(name) ? "test" : "future");
    const defaults = () => new Set([fold().train[fold().train.length - 1], fold().test[0]]);
    if (!ui.open) ui.open = defaults();
    const chips = h("div", { class: "chips", role: "radiogroup", "aria-label": "Bloque (fold)" });
    chips.appendChild(h("span", { class: "chips-label" }, "Bloque"));
    Hd.folds.forEach((f, k) => chips.appendChild(h("button", { type: "button", class: "chip", role: "radio", "data-block": String(k), "aria-checked": String(k === ui.b), title: `bloque ${f.block}`,
      on: { click: () => { ui.b = k; ui.open = defaults(); refresh(); } } }, `fold-${String(k).padStart(2, "0")}`)));
    const sum = h("p", { class: "schema-note hsum" });
    const host = h("div", { class: "chart-host" });
    const tableBox = h("div");
    fig.append(chips, sum, legend([["entrenamiento", "var(--series-1)", "bar"], ["prueba", "var(--series-2)", "bar"], ["posterior: aún no usado en este bloque", "var(--muted)", "bar"]]), host, tableBox);
    const totals = (names) => ({ days: names.length, runs: names.reduce((a, nm) => a + byName[nm].runs.length, 0), trials: names.reduce((a, nm) => a + byName[nm].n, 0) });
    const date = (x) => x.slice(0, 10), clock = (x) => (x ? x.slice(11, 19) : "—");
    function toggle(name) { if (ui.open.has(name)) ui.open.delete(name); else ui.open.add(name); redraw(entry); }
    const entry = mount(host, (W) => {
      const f = fold(), narrow = W < 600, pad = 6;
      const svg = s("svg", { width: W, height: 100, class: "svg-chart hier", role: "group", "aria-label": v.title });
      const defs = s("defs"), mk = s("marker", { id: "hah", viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" });
      mk.appendChild(s("path", { d: PEN_HEAD, class: "hah" })); defs.appendChild(mk); svg.appendChild(defs);
      // level 1: the days on their real dates
      svg.appendChild(s("text", { x: pad, y: 13, class: "hlevel" }, narrow ? "1 · Días en su fecha real" : "1 · Días (sesiones) en su fecha real · scans.tsv"));
      const lo = tms(days[0].start), hi = tms(days[days.length - 1].start), padT = (hi - lo) * 0.02;
      const x = scale(lo - padT, hi + padT, pad + 6, W - pad - 6), X = days.map((d) => x(tms(d.start)));
      let gapMin = Infinity;
      for (let i = 1; i < X.length; i++) gapMin = Math.min(gapMin, X[i] - X[i - 1]);
      const bw = Math.max(3, Math.min(9, gapMin - 1)), barY = 44, barH = 24;
      const lastTrain = byName[f.train[f.train.length - 1]], firstTest = byName[f.test[0]];
      const xb = (x(tms(lastTrain.end)) + x(tms(firstTest.start))) / 2;
      const trX = [X[days.indexOf(byName[f.train[0]])], X[days.indexOf(lastTrain)]], teX = [X[days.indexOf(firstTest)], X[days.indexOf(byName[f.test[f.test.length - 1]])]];
      svg.appendChild(s("path", { d: `M${trX[0] - bw / 2},${barY - 6} v-4 H${trX[1] + bw / 2} v4`, class: "hbracket train" }));
      svg.appendChild(s("path", { d: `M${teX[0] - bw / 2},${barY - 6} v-4 H${teX[1] + bw / 2} v4`, class: "hbracket test" }));
      const tt = totals(f.train), te = totals(f.test);
      svg.appendChild(s("text", { x: Math.min(xb - 6, Math.max(trX[0], (trX[0] + trX[1]) / 2 + 60)), y: barY - 14, class: "axis-text", "text-anchor": "end" }, `entrenamiento · ${tt.days} días`));
      svg.appendChild(s("text", { x: Math.min(W - pad, Math.max(xb + 6, teX[0])), y: barY - 14, class: "axis-text", "text-anchor": W - xb < 90 ? "end" : "start" }, `prueba · ${te.days}`));
      const months = [], d0 = new Date(lo); d0.setDate(1);
      for (let d = new Date(d0); d.getTime() <= hi; d.setMonth(d.getMonth() + 1)) months.push(new Date(d));
      const every = Math.ceil(months.length / Math.max(2, Math.floor((W - 2 * pad) / 64)));
      months.forEach((mo, i) => { const mx = x(mo.getTime()); if (mx < pad || i % every) return; svg.appendChild(s("line", { x1: mx, x2: mx, y1: barY + barH + 2, y2: barY + barH + 6, class: "grid" })); svg.appendChild(s("text", { x: mx + 2, y: barY + barH + 17, class: "axis-text" }, mo.toLocaleDateString(fmtLocale(), { month: "short", year: "2-digit" }))); });
      svg.appendChild(s("line", { x1: xb, x2: xb, y1: barY - 18, y2: barY + barH + 22, class: "hbound" }));
      svg.appendChild(s("text", { x: xb, y: barY + barH + 33, class: "hbound-label", "text-anchor": xb < 80 ? "start" : xb > W - 80 ? "end" : "middle" }, narrow ? "frontera temporal" : "frontera temporal: pasado → entrenamiento | futuro → prueba"));
      days.forEach((d, i) => {
        const side = sideOf(d.name), open = ui.open.has(d.name);
        const g = s("g", { class: `hday ${side}${open ? " open" : ""}`, "data-day": d.name, tabindex: "0", role: "button", "aria-pressed": String(open),
          "aria-label": `${d.name}, ${date(d.start)}, ${NAME[side]}, ${d.runs.length} runs, ${d.n} ensayos: ${open ? "cerrar" : "abrir"} sus runs` });
        const hw = Math.max(bw, Math.min(16, gapMin)) / 2 + 1;
        g.appendChild(s("rect", { x: X[i] - hw, y: barY - 4, width: 2 * hw, height: barH + 8, class: "hit" }));
        g.appendChild(s("rect", { x: X[i] - bw / 2, y: barY, width: bw, height: barH, rx: 1.5, class: "mark" }));
        g.addEventListener("click", () => toggle(d.name));
        g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(d.name); } });
        const info = (ev) => showTip(ev, `ses-${d.name} · ${date(d.start)}`, [["lado", NAME[side]], ["runs", d.runs.map((r) => `${r.run} (${r.n})`).join(" · ")], ["ensayos", String(d.n)], ["", open ? "pulsa para cerrar" : "pulsa para abrir sus runs"]]);
        g.addEventListener("pointermove", info); g.addEventListener("focus", info);
        g.addEventListener("pointerleave", hideTip); g.addEventListener("blur", hideTip);
        svg.appendChild(g);
      });
      // level 2: the open days with their runs, one column per side
      let y = barY + barH + 52;
      svg.appendChild(s("text", { x: pad, y, class: "hlevel" }, narrow ? "2 · Runs (pulsa un día para abrirlo)" : "2 · Runs de cada día abierto (pulsa un día de la línea para abrirlo o cerrarlo)"));
      y += 12;
      const sides = ["train", "test"].concat(days.some((d) => sideOf(d.name) === "future") ? ["future"] : []);
      const gapC = 14, colW = narrow ? W - 2 * pad : (W - 2 * pad - gapC * (sides.length - 1)) / sides.length;
      const cardH = (d) => 24 + d.runs.length * 19 + 22;
      const maxRun = Math.max(...days.flatMap((d) => d.runs.map((r) => r.n)), 1);
      const links = [], subsets = [];
      const place = (side, c, startY) => {
        const cx = narrow ? pad : pad + c * (colW + gapC), names = days.filter((d) => sideOf(d.name) === side).map((d) => d.name);
        const open = names.filter((nm) => ui.open.has(nm)), rest = names.filter((nm) => !ui.open.has(nm));
        let cy = startY;
        const rail = cx + 7, inner = cx + 18, iw = colW - 18, joins = [];
        svg.appendChild(s("text", { x: cx, y: cy + 11, class: `hcol-label ${side}` }, `${NAME[side]} · ${names.length} días`));
        cy += 18;
        open.forEach((nm) => {
          const d = byName[nm], hgt = cardH(d), g = s("g", { class: `hcard ${side}`, "data-day": nm });
          g.appendChild(s("rect", { x: inner, y: cy, width: iw, height: hgt, rx: 8, class: "hcard-box" }));
          const head = s("g", { class: "hcard-head", tabindex: "0", role: "button", "aria-label": `cerrar ${nm}` });
          head.appendChild(s("rect", { x: inner, y: cy, width: iw, height: 22, rx: 8, class: "hit" }));
          head.appendChild(s("text", { x: inner + 8, y: cy + 15, class: "hcard-title" }, `ses-${nm} · ${date(d.start)}`));
          head.appendChild(s("text", { x: inner + iw - 8, y: cy + 15, class: "hcard-x", "text-anchor": "end" }, "×"));
          head.addEventListener("click", () => toggle(nm));
          head.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); toggle(nm); } });
          g.appendChild(head);
          const barX = inner + Math.min(150, iw * 0.52), barW = Math.max(30, inner + iw - 44 - barX);
          d.runs.forEach((r, j) => {
            const ry = cy + 24 + j * 19, rg = s("g", { class: "hrun", "data-run": r.run });
            rg.appendChild(s("text", { x: inner + 10, y: ry + 13, class: "hrun-name" }, r.run));
            rg.appendChild(s("text", { x: inner + 58, y: ry + 13, class: "axis-text" }, clock(r.acq)));
            rg.appendChild(s("rect", { x: barX, y: ry + 5, width: Math.max(2, barW * r.n / maxRun), height: 9, rx: 2, class: "hrun-bar" }));
            rg.appendChild(s("text", { x: barX + Math.max(2, barW * r.n / maxRun) + 4, y: ry + 13, class: "axis-text" }, String(r.n)));
            rg.addEventListener("pointermove", (ev) => showTip(ev, `ses-${nm} · ${r.run}`, [["acq_time (scans.tsv)", r.acq || "—"], ["ensayos válidos", String(r.n)], ["lado", NAME[side]]]));
            rg.addEventListener("pointerleave", hideTip);
            g.appendChild(rg);
          });
          g.appendChild(s("text", { x: inner + 10, y: cy + hgt - 7, class: `hcard-foot ${side}` }, `día completo → ${NAME[side]} · ${d.n} ensayos`));
          svg.appendChild(g);
          joins.push(cy + 11);
          links.push([X[days.indexOf(d)], barY + barH, inner + iw / 2, cy]);
          cy += hgt + 8;
        });
        if (rest.length) {
          const t = totals(rest), g = s("g", { class: `hghost ${side}` });
          g.appendChild(s("rect", { x: inner, y: cy, width: iw, height: 30, rx: 8, class: "hcard-box" }));
          g.appendChild(s("text", { x: inner + 10, y: cy + 19, class: "axis-text" }, `${open.length ? "+ " : ""}${t.days} días · ${t.runs} runs · ${intEs(t.trials)} ensayos${open.length ? " más" : ""}`));
          svg.appendChild(g);
          joins.push(cy + 15);
          cy += 38;
        }
        return { side, cx, cy, rail, inner, iw, joins, names };
      };
      // level 3: the subsets of the block (wide: side by side, aligned; narrow: each side stacked under its days)
      const subset = (c, sy) => {
        const isSet = c.side !== "future", t = totals(c.names), sh = isSet ? 66 : 44;
        if (c.joins.length) {
          svg.appendChild(s("path", { d: pen(`M${c.rail},${c.joins[0]} V${sy - 3}`), class: `hrail ${c.side}`, "marker-end": isSet ? "url(#hah)" : null }));
          c.joins.forEach((jy) => svg.appendChild(s("path", { d: `M${c.rail},${jy} H${c.inner}`, class: `hrail ${c.side}` })));
        }
        const g = s("g", { class: isSet ? `hsubset ${c.side}` : `hunused`, "data-side": c.side, "data-n": String(isSet ? f[`n_${c.side}`] : t.trials) });
        g.appendChild(s("rect", { x: c.cx, y: sy, width: c.inner + c.iw - c.cx, height: sh, rx: 10, class: "hsub-box" }));
        if (isSet) {
          const N = f[`n_${c.side}`];
          g.appendChild(s("text", { x: c.cx + 10, y: sy + 18, class: "hsub-title" }, `Subconjunto de ${NAME[c.side]}`));
          g.appendChild(s("text", { x: c.cx + 10, y: sy + 36, class: "hsub-n" }, `${intEs(N)} ensayos · forma (${intEs(N)}, ${Hd.channels}, ${Hd.samples})`));
          g.appendChild(s("text", { x: c.cx + 10, y: sy + 54, class: "axis-text" }, `${t.days} días · ${t.runs} runs · fold-${String(ui.b).padStart(2, "0")}.json → ${c.side}`));
        } else {
          g.appendChild(s("text", { x: c.cx + 10, y: sy + 18, class: "hsub-title muted-t" }, "Fuera de este bloque"));
          g.appendChild(s("text", { x: c.cx + 10, y: sy + 35, class: "axis-text" }, `${t.days} días posteriores: se usarán en bloques siguientes`));
        }
        svg.appendChild(g);
        return sy + sh;
      };
      let yN = y;
      if (narrow) {
        sides.forEach((side, c) => { const col = place(side, c, yN); if (c === 0) svg.appendChild(s("text", { x: pad + 20, y: col.cy + 12, class: "hlevel" }, `3 · Subconjunto`)); yN = subset(col, col.cy + 18) + 22; });
        yN -= 22;
      } else {
        const cols = sides.map((side, c) => place(side, c, y)), subY = Math.max(...cols.map((c) => c.cy)) + 30;
        svg.appendChild(s("text", { x: pad + 20, y: subY - 12, class: "hlevel" }, `3 · Subconjuntos del bloque ${f.block}`));
        cols.forEach((c) => { yN = Math.max(yN, subset(c, subY)); });
      }
      links.forEach(([x1, y1, x2, y2]) => svg.insertBefore(s("path", { d: `M${x1},${y1 + 2} C${x1},${(y1 + y2) / 2} ${x2},${(y1 + y2) / 2} ${x2},${y2}`, class: "hlink" }), svg.children[1]));
      const H = yN + 8;
      svg.setAttribute("height", H); svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      return svg;
    });
    function refresh() {
      const f = fold(), tr = totals(f.train), te = totals(f.test), fu = days.length - tr.days - te.days;
      $$(".chip", chips).forEach((c) => c.setAttribute("aria-checked", String(+c.dataset.block === ui.b)));
      sum.innerHTML = esc(`Bloque ${f.block}`).replace(/^/, "<b>").replace(/$/, "</b>") + esc(` · entrenamiento: ${tr.days} días, ${tr.runs} runs, ${intEs(f.n_train)} ensayos · prueba: ${te.days} días, ${te.runs} runs, ${intEs(f.n_test)} ensayos` +
        (fu ? ` · ${fu} días posteriores sin usar` : " · último bloque: se usan todos los días"));
      redraw(entry);
      tableBox.innerHTML = "";
      tableBox.appendChild(more("Ver los días del bloque en tabla", [table(["día", "fecha", "lado", "runs (hora · ensayos)", "ensayos"],
        days.map((d) => [d.name, date(d.start), NAME[sideOf(d.name)], d.runs.map((r) => `${r.run} ${clock(r.acq)} · ${r.n}`).join(" | "), String(d.n)]), esc)], false, "more chart-table"));
    }
    refresh();
    if (v.caption) fig.appendChild(h("p", { class: "chart-caption" }, md(v.caption)));
    return fig;
  }

  // ---- b1: the BIDS dataset as an expandable tree (dataset → subjects → tasks → days → runs → the four files)
  const fmtBytes = (b) => (b == null ? "—" : b >= 1e6 ? `${(b / 1e6).toLocaleString(fmtLocale(), { maximumFractionDigits: 1 })} MB`
    : b >= 1e3 ? `${(b / 1e3).toLocaleString(fmtLocale(), { maximumFractionDigits: 1 })} kB` : `${b} B`);
  function treeVisual(v) {
    const B = SH[v.ref], fig = vshell(v), ds = B.dataset;
    fig.dataset.mode = "tree";
    const ui = keepUi({ open: new Set(["ds", `sub:${B.subject}`, `task:${B.subject}:${B.task}`]), days: new Set(B.defaults) });
    const withTrials = B.days.filter((d) => d.trials).length;
    fig.appendChild(h("p", { class: "schema-note" }, md(`Despliega cada nivel. EXP-0002 se queda con \`sub-${B.subject}\` y \`task-${B.task}\`: ${B.n_scope} runs en ${B.days.length} días, ` +
      `${withTrials} de ellos con ensayos \`${B.event_kind}\` (${intEs(B.n_trials)} en total). Lo que queda fuera se muestra atenuado.`)));
    fig.appendChild(legend([["entra en EXP-0002", "var(--accent)", "bar"], ["fuera del filtro", "var(--muted)", "bar"], ["left_button", "var(--cls-left)", "dot"], ["right_button", "var(--cls-right)", "dot"]]));
    const root = h("div", { class: "btree", role: "tree", "aria-label": v.title });
    fig.appendChild(root);
    const bar = (n, of) => `<span class="bt-bar" aria-hidden="true"><i style="width:${Math.max(2, Math.round(100 * n / (of || 1)))}%"></i></span>`;
    const clsDot = (lab) => `<span class="bt-cls" style="--c:${CLS_VAR(lab)}" aria-hidden="true"></span>`;
    function node(key, level, lvl, headHtml, kids, cls = "") {
      const open = ui.open.has(key), item = h("div", { class: `bt-node bt-${level}${cls ? " " + cls : ""}`, "data-key": key, "data-level": level, role: "treeitem", "aria-expanded": kids ? String(open) : null });
      const head = h(kids ? "button" : "div", { type: kids ? "button" : null, class: "bt-head" + (kids ? "" : " leaf"), "aria-expanded": kids ? String(open) : null },
        `<span class="bt-caret" aria-hidden="true">${kids ? "▸" : "•"}</span><span class="bt-lvl">${esc(lvl)}</span>${headHtml}`);
      item.appendChild(head);
      if (kids) {
        const box = add(h("div", { class: "bt-kids", role: "group" }), kids());
        box.hidden = !open;
        head.addEventListener("click", () => {
          const now = box.hidden; box.hidden = !now;
          head.setAttribute("aria-expanded", String(now)); item.setAttribute("aria-expanded", String(now));
          if (now) ui.open.add(key); else ui.open.delete(key);
        });
        item.appendChild(box);
      }
      return item;
    }
    const maxRuns = Math.max(...B.subjects.map((x) => x.n_runs));
    root.appendChild(node("ds", "dataset", "1 · dataset",
      `<span class="bt-name">${esc(ds.id)}</span><span class="bt-badge">BIDS ${esc(ds.bids)}</span><span class="bt-stats">${intEs(ds.n_subjects)} sujetos · ${ds.tasks.length} tareas · ` +
      `${intEs(ds.n_sessions)} sesiones · ${intEs(ds.n_edf)} archivos .edf</span><span class="bt-desc">${esc(ds.name)}</span>`,
      () => [h("p", { class: "bt-note" }, md(`Tareas: ${ds.tasks.map((t) => `\`${t}\``).join(", ")}. ` + (ds.not_read.length ? `Carpetas que el pipeline no lee: ${ds.not_read.map((t) => `\`${t}/\``).join(", ")}.` : "")))]
        .concat(B.subjects.map((sj) => node(`sub:${sj.name}`, "subject", "2 · sujeto",
          `<span class="bt-name">sub-${esc(sj.name)}</span><span class="bt-badge ${sj.selected ? "in" : "out"}">${sj.selected ? "seleccionado en EXP-0002" : "no incluido"}</span>` +
          `<span class="bt-stats">${intEs(sj.n_days)} días · ${intEs(sj.n_runs)} runs${sj.species ? ` · ${esc(sj.species)}` : ""}${sj.sex ? `, ${esc(sj.sex)}` : ""}${sj.age ? `, ${esc(sj.age)} años` : ""}</span>${bar(sj.n_runs, maxRuns)}`,
          () => sj.tasks.map((t) => node(`task:${sj.name}:${t.task}`, "task", "3 · tarea",
            `<span class="bt-name">task-${esc(t.task)}</span><span class="bt-badge ${t.selected ? "in" : "out"}">${t.selected ? `filtro task-${esc(t.task)}` : "fuera del filtro"}</span>` +
            `<span class="bt-stats">${intEs(t.n_days)} días · ${intEs(t.n_runs)} runs</span>${bar(t.n_runs, sj.n_runs)}`,
            t.selected ? () => [daysLevel()] : null, t.selected ? "sel" : "off")), sj.selected ? "sel" : "off")))));

    function daysLevel() {
      const box = h("div", { class: "bt-daysbox" });
      box.appendChild(h("div", { class: "bt-days-head" }, `<span class="bt-lvl">4 · días y runs</span><span class="bt-stats">${B.days.length} días con runs task-${esc(B.task)} · ` +
        `${withTrials} aportan ensayos · pulsa un día para abrir sus runs</span>`));
      const grid = h("div", { class: "bt-days", role: "group", "aria-label": "Días de registro" });
      const cards = h("div", { class: "bt-cards", "aria-live": "polite" });
      B.days.forEach((d) => {
        const on = ui.days.has(d.name);
        grid.appendChild(h("button", { type: "button", class: `bt-day ${d.trials ? "has" : "none"}`, "data-day": d.name, "aria-pressed": String(on),
          title: `ses-${d.name} · ${d.date} · ${d.runs.filter((r) => r.selected).length} runs task-${B.task} · ${d.trials} ensayos`,
          on: { click: () => { if (ui.days.has(d.name)) ui.days.delete(d.name); else ui.days.add(d.name); renderCards(); } } }, esc(d.name.replace(/^day/, ""))));
      });
      box.append(h("p", { class: "bt-note" }, md(`Número de día de cada sesión (\`ses-dayNN\`). Relleno: el día aporta ensayos; contorno: sus runs solo tienen eventos de otro tipo.`)), grid, cards);
      function renderCards() {
        $$(".bt-day", grid).forEach((b) => b.setAttribute("aria-pressed", String(ui.days.has(b.dataset.day))));
        cards.innerHTML = "";
        B.days.filter((d) => ui.days.has(d.name)).forEach((d) => cards.appendChild(dayCard(d)));
      }
      function dayCard(d) {
        const sel = d.runs.filter((r) => r.selected), card = h("div", { class: "bt-daycard", "data-day": d.name });
        const head = h("div", { class: "bt-dc-head" }, `<span class="bt-name">ses-${esc(d.name)}</span><span class="bt-stats">${esc(d.date)} · ${sel.length} runs task-${esc(B.task)}` +
          `${d.runs.length > sel.length ? ` (+${d.runs.length - sel.length} de otras tareas)` : ""} · ${intEs(d.trials)} ensayos</span>`);
        head.appendChild(btn("×", () => { ui.days.delete(d.name); renderCards(); }, "bt-close", { "aria-label": `cerrar ses-${d.name}`, "data-close": d.name }));
        card.appendChild(head);
        d.runs.forEach((r) => {
          const ex = `sub-${B.subject}_ses-${d.name}_${r.key}` === B.recording;
          const row = h("div", { class: `bt-run ${r.selected ? "sel" : "off"}${ex ? " example" : ""}`, "data-run": r.key });
          const labs = Object.entries(r.by_label || {});
          row.appendChild(h("div", { class: "bt-run-head" },
            `<span class="bt-name">${esc(r.run)}</span><span class="bt-tk">task-${esc(r.task)}</span><span class="bt-time" title="acq_time en scans.tsv">${esc(r.acq ? r.acq.slice(11, 19) : "—")}</span>` +
            `<span class="bt-stats">${r.dur_s.toLocaleString(fmtLocale())} s · ${r.n_signals} señales</span>` + (ex ? `<span class="bt-badge in">grabación de ejemplo</span>` : "")));
          if (r.selected) {
            row.appendChild(h("div", { class: "bt-ev" },
              `<span>events.tsv: <b>${intEs(r.rows)}</b> filas</span><span><b>${intEs(r.kind_rows)}</b> <code>${esc(B.event_kind)}</code></span>` +
              labs.map(([lab, n]) => `<span>${clsDot(lab)}${esc(CLS_SHORT[lab] || lab)} <b>${intEs(n)}</b></span>`).join("") +
              `<span class="bt-trials">→ <b>${intEs(r.trials)}</b> ensayos en EXP-0002</span>`));
            const files = h("ul", { class: "bt-files" });
            r.files.forEach((fl) => files.appendChild(h("li", { class: "bt-file", "data-role": fl.role },
              `<span class="bt-role">${esc(fl.role)}</span><code>${esc(fl.name)}</code><span class="bt-size">${esc(fmtBytes(fl.size))}</span>`)));
            row.appendChild(files);
          } else {
            row.appendChild(h("div", { class: "bt-ev off" }, `events.tsv: ${intEs(r.rows)} filas · fuera del filtro <code>task-${esc(B.task)}</code>: no se abre`));
          }
          card.appendChild(row);
        });
        return card;
      }
      renderCards();
      return box;
    }
    const tbl = B.days.map((d) => [`ses-${d.name}`, d.date, d.runs.filter((r) => r.selected).map((r) => `${r.run} ${r.acq ? r.acq.slice(11, 19) : "—"} · ${r.kind_rows} ev.`).join(" | "), String(d.trials)]);
    fig.appendChild(more("Ver los días task-" + B.task + " en tabla", [table(["día", "fecha", "runs (hora · eventos)", "ensayos"], tbl, esc)], false, "more chart-table"));
    if (v.caption) fig.appendChild(h("p", { class: "chart-caption" }, md(v.caption)));
    return fig;
  }

  // ---- t4–t8: internal architecture of the model chosen in the schema (one diagram per family)
  function wrapA(text, max, lines) { // like wrap, but never breaks inside a grouped number ("1 450 100")
    return wrap(String(text).replace(/(\d) (?=\d{3}\b)/g, "$1\u00a0"), max, lines).map((t) => t.replace(/\u00a0/g, " "));
  }
  function rng(seed) { let x = (seed >>> 0) || 1; return () => ((x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 4294967296); }
  const CLS2 = ["var(--cls-left)", "var(--cls-right)"];
  function miniTree(out, cx, top, tw, th, r, cls = "") {
    const y1 = top, y2 = top + th / 2, y3 = top + th, dx = tw / 4, dx2 = tw / 8;
    const kids = [[cx - dx, y2], [cx + dx, y2]];
    kids.forEach(([x, y]) => out.push(s("line", { x1: cx, y1, x2: x, y2: y, class: "g-edge" + cls })));
    kids.forEach(([x, y]) => [[x - dx2, y3], [x + dx2, y3]].forEach(([lx, ly]) => {
      out.push(s("line", { x1: x, y1: y, x2: lx, y2: ly, class: "g-edge" + cls }));
      out.push(s("rect", { x: lx - 3, y: ly - 3, width: 6, height: 6, rx: 1, class: "g-leaf", style: `fill:${CLS2[r() < 0.5 ? 0 : 1]}` }));
    }));
    out.push(s("circle", { cx, cy: y1, r: 3.6, class: "g-split" }));
    kids.forEach(([x, y]) => out.push(s("circle", { cx: x, cy: y, r: 3.2, class: "g-split" })));
  }
  const GLYPH = {
    vector(p, x, y, w, H) {
      const o = [], n = 24, cw = (w - 8) / n, r = rng(11);
      for (let i = 0; i < n; i++) o.push(s("rect", { x: x + 4 + i * cw, y: y + H / 2 - 14, width: Math.max(1, cw - 1), height: 22, class: "g-cell", "fill-opacity": (0.2 + 0.8 * r()).toFixed(2) }));
      o.push(s("text", { x: x + 4, y: y + H / 2 + 22, class: "g-t" }, "x₁"));
      o.push(s("text", { x: x + w - 4, y: y + H / 2 + 22, class: "g-t", "text-anchor": "end" }, `x${intEs(p.data.n)}`));
      return o;
    },
    neurons(p, x, y, w, H, ctx) {
      const o = [], n = p.data.n, many = n > 7, shown = many ? 6 : n, cx = x + w * 0.5, r0 = 5.2, slots = shown + (many ? 1 : 0), gap = Math.min(8, (H - 28) / Math.max(1, slots - 1));
      const ys = [], mid = y + 14 + (H - 28) / 2;
      for (let i = 0; i < slots; i++) ys.push(mid + (i - (slots - 1) / 2) * gap);
      const cy = many ? ys.filter((_, i) => i !== 3) : ys;
      if (ctx.prevNeurons) cy.forEach((yy) => [0.25, 0.5, 0.75].forEach((f) => o.push(s("line", { x1: x, y1: y + H * f, x2: cx - r0, y2: yy, class: "g-wire" }))));
      if (ctx.nextNeurons) cy.forEach((yy) => [0.25, 0.5, 0.75].forEach((f) => o.push(s("line", { x1: cx + r0, y1: yy, x2: x + w, y2: y + H * f, class: "g-wire" }))));
      cy.forEach((yy) => o.push(s("circle", { cx, cy: yy, r: r0 - 1.6, class: "g-neuron" })));
      if (many) o.push(s("text", { x: cx, y: ys[3] + 3, class: "g-t", "text-anchor": "middle" }, "⋮"));
      o.push(s("text", { x: cx, y: y + 8, class: "g-t", "text-anchor": "middle" }, `${intEs(n)} ${n === 1 ? "neurona" : "neuronas"}`));
      if (p.data.act) o.push(s("text", { x: cx, y: y + H - 1, class: "g-t", "text-anchor": "middle" }, p.data.act));
      return o;
    },
    forest(p, x, y, w, H) {
      const o = [], r = rng(5), T = 4, x0 = x + 14, tw = (w - 34) / T, ix = x + 4, iy = y + H / 2;
      for (let t = 0; t < T; t++) {
        const cx = x0 + tw * (t + 0.5);
        o.push(s("line", { x1: ix, y1: iy, x2: cx, y2: y + 10, class: "g-wire" }));
        miniTree(o, cx, y + 10, tw - 4, H - 24, r);
      }
      o.push(s("circle", { cx: ix, cy: iy, r: 3, class: "g-in" }));
      o.push(s("text", { x: x + w - 2, y: y + H / 2 + 4, class: "g-t", "text-anchor": "end" }, "…"));
      o.push(s("text", { x: x + w - 2, y: y + H - 1, class: "g-t", "text-anchor": "end" }, `×${intEs(p.data.n)}`));
      return o;
    },
    boost(p, x, y, w, H) {
      const o = [], r = rng(9), T = 3, tw = (w - 40) / T;
      for (let t = 0; t < T; t++) {
        const cx = x + 4 + tw * (t + 0.5);
        miniTree(o, cx, y + 14, tw - 10, H - 30, r);
        if (t < T - 1) o.push(s("text", { x: cx + tw / 2, y: y + H / 2 + 4, class: "g-t g-op", "text-anchor": "middle" }, "+"));
      }
      o.push(s("text", { x: x + 4, y: y + 8, class: "g-t" }, `η = ${p.data.lr} ·`));
      o.push(s("text", { x: x + w - 2, y: y + H / 2 + 4, class: "g-t", "text-anchor": "end" }, `… ×${intEs(p.data.n)}`));
      return o;
    },
    bins(p, x, y, w, H) {
      const o = [], r = rng(3), n = 14, bw = (w - 12) / n;
      for (let i = 0; i < n; i++) {
        const hh = 6 + (H - 22) * Math.exp(-(((i - n / 2) / (n / 4)) ** 2)) * (0.75 + 0.25 * r());
        o.push(s("rect", { x: x + 6 + i * bw, y: y + H - 10 - hh, width: bw - 1.5, height: hh, class: "g-cell", "fill-opacity": "0.55" }));
      }
      o.push(s("line", { x1: x + 4, x2: x + w - 4, y1: y + H - 10, y2: y + H - 10, class: "g-axis" }));
      return o;
    },
    mean(p, x, y, w, H) {
      const o = [], cx = x + w * 0.62, cy = y + H / 2;
      [0.18, 0.39, 0.61, 0.82].forEach((f) => o.push(s("line", { x1: x + 4, y1: y + H * f, x2: cx - 14, y2: cy, class: "g-wire" })));
      o.push(s("circle", { cx, cy, r: 15, class: "g-node" }));
      o.push(s("text", { x: cx, y: cy + 4, class: "g-t g-op", "text-anchor": "middle" }, "Σ/N"));
      return o;
    },
    sum(p, x, y, w, H) {
      const o = [], cx = x + w * 0.6, cy = y + H / 2;
      [0.25, 0.5, 0.75].forEach((f) => o.push(s("line", { x1: x + 4, y1: y + H * f, x2: cx - 14, y2: cy, class: "g-wire" })));
      o.push(s("circle", { cx, cy, r: 15, class: "g-node" }));
      o.push(s("text", { x: cx, y: cy + 5, class: "g-t g-op", "text-anchor": "middle" }, "Σ"));
      return o;
    },
    sigmoid(p, x, y, w, H) {
      const o = [], x0 = x + 10, x1 = x + w - 10, y0 = y + H - 8, y1 = y + 6;
      o.push(s("line", { x1: x0, x2: x1, y1: y0, y2: y0, class: "g-axis" }), s("line", { x1: (x0 + x1) / 2, x2: (x0 + x1) / 2, y1: y0, y2: y1, class: "g-axis" }));
      let d = "";
      for (let i = 0; i <= 40; i++) { const t = -6 + 12 * i / 40, px = x0 + (x1 - x0) * i / 40, py = y0 - (y0 - y1) / (1 + Math.exp(-t)); d += `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`; }
      o.push(s("path", { d, class: "g-curve" }));
      o.push(s("text", { x: x0, y: y1 + 8, class: "g-t" }, p.data.platt ? "σ(−(a·d+b))" : "σ"));
      return o;
    },
    dot(p, x, y, w, H) {
      const o = [], r = rng(13), n = 26, bw = (w - 12) / n, mid = y + H / 2;
      for (let i = 0; i < n; i++) {
        const v = (r() - 0.5) * (H - 18);
        o.push(s("rect", { x: x + 6 + i * bw, y: v < 0 ? mid + v : mid, width: Math.max(1, bw - 1.2), height: Math.abs(v) + 0.5, class: "g-cell", style: `fill:${v < 0 ? CLS2[0] : CLS2[1]}`, "fill-opacity": "0.75" }));
      }
      o.push(s("line", { x1: x + 4, x2: x + w - 4, y1: mid, y2: mid, class: "g-axis" }));
      o.push(s("text", { x: x + 4, y: y + 9, class: "g-t" }, "w"));
      return o;
    },
    lda(p, x, y, w, H) {
      const o = [], cy = y + H / 2;
      [[x + w * 0.36, cy + 6, 0], [x + w * 0.62, cy - 6, 1]].forEach(([cx, yy, c]) => o.push(s("ellipse", { cx, cy: yy, rx: w * 0.2, ry: H * 0.22, transform: `rotate(-24 ${cx} ${yy})`, class: "g-blob", style: `stroke:${CLS2[c]};fill:${CLS2[c]}` })));
      [[x + w * 0.36, cy + 6, 0], [x + w * 0.62, cy - 6, 1]].forEach(([cx, yy, c]) => o.push(s("circle", { cx, cy: yy, r: 2.6, style: `fill:${CLS2[c]}` })));
      o.push(s("line", { x1: x + w * 0.42, y1: y + H - 3, x2: x + w * 0.56, y2: y + 3, class: "g-sep" }));
      return o;
    },
    kernel(p, x, y, w, H) {
      const o = [], cx = x + w / 2, cy = y + H / 2, sv = p.data.sv || [1, 1], tot = sv[0] + sv[1], n = 12;
      for (let i = 0; i < n; i++) {
        const a = (i / n) * 2 * Math.PI, px = cx + Math.cos(a) * (w * 0.36), py = cy + Math.sin(a) * (H * 0.4), c = i < Math.round(n * sv[0] / tot) ? 0 : 1;
        o.push(s("line", { x1: cx, y1: cy, x2: px, y2: py, class: "g-wire" }));
        o.push(s("circle", { cx: px, cy: py, r: 3.4, class: "g-sv", style: `fill:${CLS2[c]}` }));
      }
      o.push(s("rect", { x: cx - 4.5, y: cy - 4.5, width: 9, height: 9, transform: `rotate(45 ${cx} ${cy})`, class: "g-in" }));
      return o;
    },
    gauss(p, x, y, w, H) {
      const o = [], x0 = x + 6, x1 = x + w - 6, base = y + H - 8;
      [[0.4, 0], [0.6, 1]].forEach(([m, c]) => {
        let d = "";
        for (let i = 0; i <= 40; i++) { const t = i / 40, px = x0 + (x1 - x0) * t, py = base - (H - 18) * Math.exp(-(((t - m) / 0.13) ** 2) / 2) * (c ? 0.92 : 1); d += `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`; }
        o.push(s("path", { d, class: "g-curve", style: `stroke:${CLS2[c]}` }));
      });
      o.push(s("line", { x1: x0, x2: x1, y1: base, y2: base, class: "g-axis" }));
      o.push(s("text", { x: x0, y: y + 9, class: "g-t" }, "xⱼ | c"));
      return o;
    },
    knn(p, x, y, w, H) {
      const o = [], r = rng(21), qx = x + w * 0.5, qy = y + H * 0.5, R = Math.min(w, H) * 0.3;
      for (let i = 0; i < 46; i++) {
        const px = x + 6 + r() * (w - 12), py = y + 4 + r() * (H - 8), c = (px - x) / w + (r() - 0.5) * 0.5 > 0.5 ? 1 : 0;
        o.push(s("circle", { cx: px, cy: py, r: 2.3, class: "g-pt", style: `fill:${CLS2[c]}` }));
      }
      o.push(s("circle", { cx: qx, cy: qy, r: R, class: "g-ring" }));
      o.push(s("rect", { x: qx - 4.5, y: qy - 4.5, width: 9, height: 9, transform: `rotate(45 ${qx} ${qy})`, class: "g-in" }));
      return o;
    },
    vote(p, x, y, w, H, ctx) {
      const o = [], k = p.data.k, ex = ctx.example, cols = Math.min(10, k), rows = Math.ceil(k / cols), cs = Math.min(12, (w - 10) / cols - 2);
      const left = ex ? Math.round(ex.p[ex.classes.indexOf("left_button")] * k) : Math.round(k / 2);
      for (let i = 0; i < k; i++) {
        const cx = x + 6 + (i % cols) * (cs + 2), cy = y + 6 + Math.floor(i / cols) * (cs + 2);
        o.push(s("rect", { x: cx, y: cy, width: cs, height: cs, rx: 2, class: "g-cell", style: `fill:${CLS2[i < left ? 0 : 1]}` }));
      }
      if (ex) o.push(s("text", { x: x + 6, y: y + 6 + rows * (cs + 2) + 12, class: "g-t" }, `${ex.trial}: ${left} izq. · ${k - left} der.`));
      return o;
    },
    train(p, x, y, w, H) {
      const o = [], x0 = x + 8, x1 = x + w - 8, y0 = y + H - 8, y1 = y + 6;
      o.push(s("line", { x1: x0, x2: x1, y1: y0, y2: y0, class: "g-axis" }), s("line", { x1: x0, x2: x0, y1: y0, y2: y1, class: "g-axis" }));
      let d = "";
      for (let i = 0; i <= 30; i++) { const t = i / 30, px = x0 + (x1 - x0) * t, py = y0 - 4 - (y0 - y1 - 6) * Math.exp(-4 * t); d += `${i ? "L" : "M"}${px.toFixed(1)},${py.toFixed(1)}`; }
      o.push(s("path", { d, class: "g-curve" }));
      o.push(s("text", { x: x1, y: y1 + 8, class: "g-t", "text-anchor": "end" }, "pérdida (esquema)"));
      return o;
    },
    prob(p, x, y, w, H) {
      const o = [], ex = p.data.example;
      if (!ex) return o;
      const bw = w - 70;
      ex.classes.forEach((c, i) => {
        const yy = y + 10 + i * 22, v = ex.p[i];
        o.push(s("text", { x: x + 4, y: yy + 9, class: "g-t" }, CLS_SHORT[c] || c));
        o.push(s("rect", { x: x + 30, y: yy, width: bw, height: 12, rx: 2, class: "g-track" }));
        o.push(s("rect", { x: x + 30, y: yy, width: Math.max(1, bw * v), height: 12, rx: 2, class: "g-cell", style: `fill:${CLS_VAR(c)}` }));
        o.push(s("text", { x: x + 34 + bw, y: yy + 10, class: "g-t" }, fmt(v, 3)));
      });
      o.push(s("text", { x: x + 4, y: y + H - 2, class: "g-t" }, `${ex.trial} → ${CLS_SHORT[ex.predicted] || ex.predicted}`));
      return o;
    },
  };
  function archVisual(A, model, ui, pick) {
    const box = h("div", { class: "arch", "data-family": A.family, "data-model": model });
    box.appendChild(h("div", { class: "arch-head" }, `<b>${esc(A.title)}</b><span class="muted">Pulsa una parte: su código y sus parámetros efectivos aparecen abajo. Los dibujos son esquemáticos; los números, los registrados por el run.</span>`));
    { const sb = simButton(A, box); if (sb) box.appendChild(sb); }
    const host = h("div", { class: "chart-host" });
    box.appendChild(host);
    const example = (A.parts.find((p) => p.id === "out") || { data: {} }).data.example;
    mount(host, (W) => {
      const parts = A.parts, gap = 28, minW = 176, pad = 3, gh = 66;
      const k = Math.max(1, Math.min(parts.length, Math.floor((W - 2 * pad + gap) / (minW + gap))));
      const sw = Math.min(230, (W - 2 * pad - (k - 1) * gap) / k), used = k * sw + (k - 1) * gap, x0 = pad + (W - 2 * pad - used) / 2;
      const cpl = Math.max(16, Math.floor((sw - 16) / 5.9)), cplL = Math.max(12, Math.floor((sw - 16) / 7.4));
      const lines = parts.map((p) => p.lines.flatMap((t) => wrapA(t, cpl, 4)));
      const subs = parts.map((p) => wrapA(p.sub, cpl, 2)), top = 40 + (subs.some((x) => x.length > 1) ? 12 : 0);
      const hOf = (i) => top + gh + 8 + lines[i].length * 13.5 + 6;
      const rows = [];
      for (let i = 0; i < parts.length; i += k) rows.push(parts.slice(i, i + k).map((_, j) => i + j));
      const rowH = rows.map((r) => Math.max(...r.map(hOf))), rowGap = 34;
      const pos = [];
      let yy = 6;
      rows.forEach((r, ri) => { r.forEach((i, j) => pos[i] = { x: x0 + j * (sw + gap), y: yy, h: rowH[ri] }); yy += rowH[ri] + rowGap; });
      const hpLines = wrapA(A.hp.lines.join(" · "), Math.floor((used - 20) / 5.9), 6);
      const hpY = yy - rowGap + 18, hpH = 38 + hpLines.length * 13.5, H = hpY + hpH + 4;
      const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "archsvg", role: "group", "aria-label": A.title });
      const defs = s("defs"), mk = s("marker", { id: `aah-${model}`, viewBox: "0 0 10 10", refX: "9", refY: "5", markerWidth: "6.5", markerHeight: "6.5", orient: "auto-start-reverse" });
      mk.appendChild(s("path", { d: PEN_HEAD, class: "aah" })); defs.appendChild(mk); svg.appendChild(defs);
      for (let i = 0; i + 1 < parts.length; i++) {
        const a = pos[i], b = pos[i + 1], ya = a.y + top + gh / 2;
        let d;
        if (Math.abs(a.y - b.y) < 1) d = `M${a.x + sw},${ya} L${b.x - 2},${b.y + top + gh / 2}`;
        else { const yb = a.y + a.h + rowGap / 2; d = `M${a.x + sw / 2},${a.y + a.h} V${yb} H${b.x + sw / 2} V${b.y - 2}`; }
        svg.appendChild(s("path", { d: pen(d), class: "aedge", "marker-end": `url(#aah-${model})` }));
      }
      const group = (p, x, y, w, hh, inner) => {
        const g = s("g", { class: "apart" + (ui.sel === `arch:${p.id}` ? " sel" : ""), "data-part": p.id, tabindex: "0", role: "button", "aria-pressed": String(ui.sel === `arch:${p.id}`),
          "aria-label": `${p.label}: ${p.sub}. Ver su código y sus parámetros` });
        g.appendChild(s("rect", { x, y, width: w, height: hh, rx: 9, class: "abox" }));
        inner(g);
        g.addEventListener("click", () => pick(p.id));
        g.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); pick(p.id); } });
        svg.appendChild(g);
      };
      parts.forEach((p, i) => {
        const P = pos[i], ctx = { prevNeurons: i > 0 && parts[i - 1].glyph === "neurons", nextNeurons: i + 1 < parts.length && parts[i + 1].glyph === "neurons", example };
        group(p, P.x, P.y, sw, P.h, (g) => {
          const lab = clip(p.label, cplL);
          g.appendChild(s("text", { x: P.x + 9, y: P.y + 17, class: "alabel" }, lab));
          subs[i].forEach((t, j) => g.appendChild(s("text", { x: P.x + 9, y: P.y + 32 + j * 12, class: "asub" }, t)));
          add(g, (GLYPH[p.glyph] || (() => []))(p, P.x + 8, P.y + top, sw - 16, gh, ctx));
          lines[i].forEach((t, j) => g.appendChild(s("text", { x: P.x + 9, y: P.y + top + gh + 18 + j * 13.5, class: "aline" }, t)));
        });
      });
      group(A.hp, x0, hpY, used, hpH, (g) => {
        g.appendChild(s("text", { x: x0 + 10, y: hpY + 17, class: "alabel" }, A.hp.label));
        g.appendChild(s("text", { x: x0 + 10, y: hpY + 31, class: "asub" }, wrap(A.hp.sub, Math.floor((used - 20) / 5.9), 1)[0]));
        hpLines.forEach((t, j) => g.appendChild(s("text", { x: x0 + 10, y: hpY + 48 + j * 13.5, class: "aline" }, t)));
      });
      return svg;
    });
    return box;
  }

  let VKEY = null, keepingUi = false;
  const UI_KEEP = new Map();
  function keepUi(init) { // the state of a visual (model, fold, selection) is reused when the page is redrawn in another language
    if (!VKEY) return init;
    if (keepingUi && UI_KEEP.has(VKEY)) return UI_KEEP.get(VKEY);
    UI_KEEP.set(VKEY, init);
    return init;
  }
  function visualBlock(v, st) {
    if (v.kind === "table") return tableCard(v);
    if (v.kind === "tensor") return tensorVisual(v);
    if (v.kind === "waveform") return v.mode === "continuous" ? continuousVisual(v) : v.mode === "chain" ? chainVisual(v, st) : waveformVisual(v);
    if (v.kind === "hierarchy") return v.mode === "tree" ? treeVisual(v) : hierarchyVisual(v);
    if (v.kind === "spectrum") return spectrumVisual(v);
    if (v.kind === "figure") return figureVisual(v);
    if (v.kind === "schema") return schemaVisual(v, st);
    return null;
  }
  const stepVisuals = (st) => (st.visuals || []).concat(st.figures || []).map((v, i) => [v, i])
    .sort((a, b) => (SIDE_ORDER[a[0].side] ?? 1) - (SIDE_ORDER[b[0].side] ?? 1) || (a[0].kind === "schema" ? -1 : 0) - (b[0].kind === "schema" ? -1 : 0) || a[1] - b[1]).map((x) => x[0]);

  const CHARTS = { folds: chartFolds, stages: chartStages, channels: chartChannels, metrics: chartMetrics, confusion: chartConfusion, shapes: chartShapes };

  // ------------------------------------------------------------------ the flow diagram (overview and block lanes)
  const counts = (b) => {
    const st = b.paths.flatMap((p) => p.steps).map((x) => D.steps[x]);
    return { steps: st.length, checks: st.reduce((a, x) => a + x.checks.length, 0), audit: st.filter((x) => x.audit).length };
  };
  function renderFlow(host) {
    const W = Math.max(300, host.clientWidth || 1000), vertical = W < 760;
    const n = D.blocks.length, gap = vertical ? 26 : 34;
    const cw = vertical ? W - 2 : (W - gap * (n - 1)) / n, ch = vertical ? 92 : 160;
    const H = vertical ? n * ch + (n - 1) * gap + 4 : ch + 6;
    const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "flow", role: "list", "aria-label": "Los cinco bloques del pipeline, en orden de ejecución" });
    const defs = s("defs");
    const mk = s("marker", { id: "ah", viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "7", markerHeight: "7", orient: "auto-start-reverse" });
    mk.appendChild(s("path", { d: PEN_HEAD, class: "ah" }));
    defs.appendChild(mk);
    svg.appendChild(defs);
    D.blocks.forEach((b, i) => {
      const x = vertical ? 1 : i * (cw + gap), y = vertical ? i * (ch + gap) + 1 : 1;
      const k = counts(b);
      const g = s("g", { class: "fblock", role: "listitem", tabindex: "0", "data-block": b.id, "aria-label": `${i + 1}. ${b.title}: ${b.blurb}` });
      g.appendChild(s("rect", { x, y, width: cw, height: ch, rx: 14, class: "card" }));
      g.appendChild(s("circle", { cx: x + 24, cy: y + 24, r: 13, class: "num-bg" }));
      g.appendChild(s("text", { x: x + 24, y: y + 29, class: "num", "text-anchor": "middle" }, String(i + 1)));
      const maxc = Math.floor((cw - 26) / 6.5);
      const tl = wrap(b.title, Math.floor((cw - 56) / 8.3), 2);
      tl.forEach((t, j) => g.appendChild(s("text", { x: x + 46, y: y + 29 + j * 18, class: "ftitle" }, t)));
      if (!vertical) {
        wrap(b.blurb, maxc, 5).forEach((t, j) => g.appendChild(s("text", { x: x + 14, y: y + 30 + tl.length * 18 + 10 + j * 16, class: "fblurb" }, t)));
      } else {
        wrap(b.blurb, Math.floor((cw - 60) / 6.5), 2).forEach((t, j) => g.appendChild(s("text", { x: x + 46, y: y + 29 + tl.length * 18 + 4 + j * 15, class: "fblurb" }, t)));
      }
      g.appendChild(s("text", { x: x + (vertical ? cw - 12 : 14), y: y + ch - 14, class: "fmeta", "text-anchor": vertical ? "end" : "start" },
        `${k.steps} pasos · ✓ ${k.checks} comprobaciones`));
      const open = () => openBlock(b.id);
      g.addEventListener("click", open);
      g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); } });
      svg.appendChild(g);
      if (i < n - 1) {
        const p = vertical ? `M${W / 2},${y + ch + 2} L${W / 2},${y + ch + gap - 3}` : `M${x + cw + 3},${y + ch / 2} L${x + cw + gap - 3},${y + ch / 2}`;
        svg.appendChild(s("path", { d: pen(p), class: "flow-arrow", "marker-end": "url(#ah)" }));
      }
    });
    return svg;
  }

  function renderLanes(b, host) {
    const W = Math.max(300, host.clientWidth || 1000), narrow = W < 700;
    const maxSteps = Math.max(...b.paths.map((p) => p.steps.length));
    const labelW = narrow ? 0 : 200, gap = narrow ? 0 : 30, nh = narrow ? 46 : 62, laneGap = narrow ? 34 : 22;
    const nw = narrow ? W - 34 : Math.min(210, (W - labelW - gap * (maxSteps - 1) - 4) / maxSteps);
    const pos = {};
    let y = 4;
    const lanes = b.paths.map((p) => {
      const lane = { p, y };
      if (narrow) {
        y += 22;
        p.steps.forEach((sid, k) => { pos[sid] = { x: 2, y: y + k * (nh + 14), w: nw, h: nh }; });
        y += p.steps.length * (nh + 14) - 14 + laneGap;
      } else {
        p.steps.forEach((sid, k) => { pos[sid] = { x: labelW + k * (nw + gap), y, w: nw, h: nh }; });
        y += nh + laneGap;
      }
      return lane;
    });
    const H = y - laneGap + 6;
    const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "lanes", role: "group", "aria-label": `Pasos del bloque ${b.title}` });
    const defs = s("defs");
    const mk = s("marker", { id: "ah2", viewBox: "0 0 10 10", refX: "8", refY: "5", markerWidth: "6", markerHeight: "6", orient: "auto-start-reverse" });
    mk.appendChild(s("path", { d: PEN_HEAD, class: "ah" }));
    defs.appendChild(mk);
    svg.appendChild(defs);
    lanes.forEach((l, li) => {
      if (li) svg.appendChild(s("line", { x1: 0, x2: W, y1: l.y - laneGap / 2, y2: l.y - laneGap / 2, class: "lane-sep" }));
      const lt = "lane-title" + (l.p.steps.includes(state.step) ? " current" : ""); // the same path is marked in the step groups above
      if (narrow) svg.appendChild(s("text", { x: 2, y: l.y + 14, class: lt, "data-path": li }, `${li + 1} · ${l.p.title}`));
      else wrap(l.p.title, 24, 2).forEach((t, j) => svg.appendChild(s("text", { x: 0, y: l.y + nh / 2 + 5 + (j - 0.5 * (Math.min(2, wrap(l.p.title, 24, 2).length) - 1)) * 16, class: lt, "data-path": li }, (j ? "" : `${li + 1} · `) + t)));
    });
    // in-lane arrows
    b.paths.forEach((p) => p.steps.forEach((sid, k) => {
      if (k === p.steps.length - 1) return;
      const a = pos[sid], c = pos[p.steps[k + 1]];
      const d = narrow ? `M${a.x + 24},${a.y + a.h + 1} L${c.x + 24},${c.y - 3}` : `M${a.x + a.w + 2},${a.y + a.h / 2} L${c.x - 3},${c.y + c.h / 2}`;
      svg.appendChild(s("path", { d: pen(d), class: "lane-arrow", "marker-end": "url(#ah2)", "data-from": sid }));
    }));
    // cross edges: inputs from other lanes of the same block
    const xedges = [];
    for (const p of b.paths) for (const sid of p.steps) for (const d of D.steps[sid].deps) {
      if (!d.step || !pos[d.step] || d.step === sid) continue;
      const sameLaneNext = b.paths.some((q) => { const i = q.steps.indexOf(d.step); return i >= 0 && q.steps[i + 1] === sid; });
      if (sameLaneNext || xedges.some((e) => e.from === d.step && e.to === sid)) continue;
      xedges.push({ from: d.step, to: sid });
    }
    const xg = s("g", { class: "xedges" });
    xedges.forEach((e) => {
      const a = pos[e.from], c = pos[e.to];
      let d;
      if (narrow) d = `M${a.x + a.w},${a.y + a.h / 2} C${a.x + a.w + 24},${a.y + a.h / 2} ${c.x + c.w + 24},${c.y + c.h / 2} ${c.x + c.w + 3},${c.y + c.h / 2}`;
      else { const x1 = a.x + a.w / 2, y1 = a.y + (c.y > a.y ? a.h : 0), x2 = c.x + c.w / 2, y2 = c.y + (c.y > a.y ? 0 : c.h); const my = (y1 + y2) / 2; d = `M${x1},${y1} C${x1},${my} ${x2},${my} ${x2},${y2 + (c.y > a.y ? -3 : 3)}`; }
      xg.appendChild(s("path", { d: pen(d), class: "xedge", "data-from": e.from, "data-to": e.to, "marker-end": "url(#ah2)" }));
    });
    svg.appendChild(xg);
    const routeSteps = state.route ? new Set(D.routes.find((r) => r.id === state.route).steps) : new Set();
    const lightEdges = (sid, on) => $$(".xedge", svg).forEach((e) => e.classList.toggle("on", on && (e.dataset.from === sid || e.dataset.to === sid)));
    for (const sid of Object.keys(pos)) {
      const st = D.steps[sid], P = pos[sid];
      const bm = batMode(sid);
      const g = s("g", { class: "node" + (sid === state.step ? " active" : "") + (routeSteps.has(sid) ? " onroute" : "") + (st.audit ? " audit" : "") + (isBattery() ? ` bat-${bm}` : "") + (sid === BAT_STEP ? " bat-step" : ""),
        style: sid === BAT_STEP && REP ? `--c:${repColor(state.rep)}` : null, "data-bat": REP ? bm : null,
        tabindex: "0", role: "button", "data-step": sid, "aria-label": `${st.title}${st.audit ? " (paso crítico de auditoría)" : ""}`, "aria-current": sid === state.step ? "step" : null });
      g.appendChild(s("rect", { x: P.x, y: P.y, width: P.w, height: P.h, rx: 10, class: "nbox" }));
      const lines = wrap(st.title, Math.floor((P.w - (st.audit ? 34 : 18)) / 7.3), narrow ? 1 : 2);
      lines.forEach((t, j) => g.appendChild(s("text", { x: P.x + 10, y: P.y + (narrow ? 28 : 24 + j * 16 - (lines.length - 1) * 2), class: "ntext" }, t)));
      if (st.audit) {
        const sx = P.x + P.w - 22, sy = P.y + 7;
        g.appendChild(s("path", { d: `M${sx + 7},${sy} L${sx + 14},${sy + 3} L${sx + 14},${sy + 8} C${sx + 14},${sy + 12} ${sx + 11},${sy + 15} ${sx + 7},${sy + 16} C${sx + 3},${sy + 15} ${sx},${sy + 12} ${sx},${sy + 8} L${sx},${sy + 3} Z`, class: "shield" }));
      }
      if (st.checks.length && !narrow) g.appendChild(s("text", { x: P.x + P.w - 8, y: P.y + P.h - 8, class: "nchecks", "text-anchor": "end" }, `✓ ${st.checks.length}`));
      if (sid === BAT_STEP && REP) { const it = REP.items[state.rep]; g.appendChild(s("text", { x: P.x + 10, y: P.y + P.h - 8, class: "nrep", translate: "no" }, `${state.rep} · (N, ${it.dims_in.join(", ")}) → (N, ${it.dims_out})`)); }
      g.addEventListener("click", () => selectStep(sid));
      g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectStep(sid); } });
      const chip = (on) => $$(`#map .sc[data-step="${sid}"]`).forEach((x) => x.classList.toggle("hl", on));
      g.addEventListener("pointerenter", () => { lightEdges(sid, true); chip(true); });
      g.addEventListener("pointerleave", () => { lightEdges(state.step, true); chip(false); });
      g.addEventListener("focus", () => { lightEdges(sid, true); chip(true); });
      g.addEventListener("blur", () => chip(false));
      svg.appendChild(g);
    }
    if (state.step) lightEdges(state.step, true);
    return svg;
  }

  // ------------------------------------------------------------------ map
  function renderMap() {
    const map = $("#map");
    map.innerHTML = "";
    map.className = "map" + (state.block ? " expanded" : state.elem ? " synth" : " overview");
    if (state.elem) { if (D.elements) map.appendChild(elemPanel()); return; } // mode 2: one sheet of the elements of the study
    if (!state.block) {
      map.appendChild(add(h("div", { class: "sec-head", translate: "no" }), tn("h2", {}, T("pipeline_title")), helpBtn("flow")));
      map.appendChild(tn("p", { class: "legend" }, T("pipeline_legend")));
      const host = h("div", { class: "flow-host clickable-hint" });
      map.appendChild(host);
      const entry = { host, draw: () => renderFlow(host) };
      mounted.push(entry);
      requestAnimationFrame(() => { host.innerHTML = ""; host.appendChild(renderFlow(host)); });
      add(map, tourBar());
      // CHG-0032 / CHG-0033: the synthetic check and the external benchmark, one click away, below the flow (which stays on the first screen)
      const cs = [dsCard("home"), bcCard("home")].filter(Boolean);
      if (cs.length) map.appendChild(add(h("div", { class: "ds-cards" }), cs));
      return;
    }
    const b = blockOf[state.block], bi = D.blocks.indexOf(b), k = counts(b);
    // CHG-0028: the steps of the open block, grouped by path in labelled boxes and in step with the lanes below;
    // they stay at the top, under the navigation bar, while a step is read
    const groups = h("div", { class: "stepgroups", role: "toolbar", "aria-label": T("sg_label"), translate: "no" });
    const hl = (sid, on) => $$(`#map [data-step="${sid}"]`).forEach((x) => x.classList.toggle("hl", on));
    b.paths.forEach((pa, pi) => {
      if (pi) groups.appendChild(h("span", { class: "sg-arrow", "aria-hidden": "true" }, "→"));
      const row = h("div", { class: "sg-steps" });
      pa.steps.forEach((sid) => {
        const c = h("button", { type: "button", class: "sc" + (sid === state.step ? " current" : "") + (D.steps[sid].audit ? " sc-audit" : ""), "data-step": sid,
          "aria-current": sid === state.step ? "step" : null, on: { click: () => selectStep(sid, { from: "chips" }), pointerenter: () => hl(sid, true), pointerleave: () => hl(sid, false), focus: () => hl(sid, true), blur: () => hl(sid, false) } });
        c.textContent = trString(D.steps[sid].title);
        row.appendChild(c);
      });
      groups.appendChild(add(h("div", { class: "sg" + (pa.steps.includes(state.step) ? " current" : ""), role: "group", "data-path": String(pi) }),
        tn("span", { class: "sg-label" }, `${pi + 1} · ${trString(pa.title)}`), row));
    });
    map.appendChild(add(h("div", { class: "stepbar" }), groups));
    const exp = h("div", { class: "expansion", "data-block": b.id });
    exp.appendChild(add(h("div", { class: "exp-head" }),
      add(h("div"), h("h2", {}, `${bi + 1} · ${esc(b.title)}`), h("p", { class: "legend" }, md(b.blurb) + ` <span class="muted">· ${k.steps} pasos · ${k.audit} críticos · ✓ ${k.checks}</span>`)),
      tn("span", { class: "tour-pos", "data-tour": "pos" }, tourPos(tourIndex()))));
    if (REP && (isBattery() || b.id === "carga")) exp.appendChild(batBanner(b.id));
    if (REP && isBattery() && (b.id === "eval" || b.id === "res") && !state.step) exp.appendChild(prelimNote());
    if (REP && b.id === "res") exp.appendChild(add(h("div", { class: "res-cmp", translate: "no" }), btn(esc(T("res_cmp")), openCmp, "btn btn-small btn-accent", { "data-open-cmp": "1" })));
    const host = h("div", { class: "lanes-host" });
    exp.appendChild(withHelp(add(h("div", { class: "lanes-wrap" }), host), "lanes"));
    exp.appendChild(h("p", { class: "legend small" }, "Flechas continuas: orden dentro del camino. Discontinuas (al pasar el ratón o seleccionar): un paso recibe datos de otro camino."));
    if (!state.step) add(exp, tourBar());
    map.appendChild(exp);
    const entry = { host, draw: () => renderLanes(b, host) };
    mounted.push(entry);
    requestAnimationFrame(() => { host.innerHTML = ""; host.appendChild(renderLanes(b, host)); });
  }

  // ------------------------------------------------------------------ integrity card (overview)
  function renderIntegrity() {
    const sec = $("#integrity");
    sec.hidden = !!(state.block || state.debug || state.view || state.elem);
    if (sec.hidden) return;
    sec.innerHTML = "";
    const nChecks = Object.values(D.steps).reduce((a, x) => a + x.checks.length, 0);
    const nAudit = Object.values(D.steps).filter((x) => x.audit).length;
    const files = META.pipeline_files || [];
    const card = h("div", { class: "integrity-card" });
    add(card, h("h2", {}, "Integridad de la evidencia"),
      add(h("div", { class: "stats" }),
        h("div", { class: "stat" }, `<b>${nChecks}</b><span>comprobaciones recalculadas desde los artefactos, todas superadas</span>`),
        h("div", { class: "stat" }, `<b>${files.filter((f) => f.ok).length}/${files.length}</b><span>archivos de código idénticos (SHA-256) a los ejecutados</span>`),
        h("div", { class: "stat" }, `<b>${META.n_refs}</b><span>fragmentos de código localizados por ancla, no por número de línea</span>`),
        h("div", { class: "stat" }, `<b>${nAudit}</b><span>pasos críticos de auditoría</span>`),
        h("div", { class: "stat" }, `<b>${META.n_visuals || 0}</b><span>representaciones tipadas de los datos (tabla, tensor, señal, espectro, figura, esquema)</span>`)),
      h("dl", { class: "kv" },
        `<dt>Ejecución</dt><dd><code>${esc(META.run_id)}</code> · inicio ${esc(META.run_started)}</dd>` +
        `<dt>code_sha256</dt><dd><code>${esc(META.code_sha256)}</code></dd>` +
        `<dt>pipeline_sha256</dt><dd><code>${esc(META.pipeline_sha256)}</code></dd>` +
        (META.commit ? `<dt>commit (local)</dt><dd><code>${esc(META.commit)}</code></dd>` : "") +
        `<dt>Configuración</dt><dd>${esc(META.configs || "")}</dd>` +
        (META.samples && META.samples.recording ? `<dt>Ensayos de muestra</dt><dd>${esc(META.samples.train_trials.map((t) => t.split("_").pop()).join(", "))} de <code>${esc(META.samples.recording)}</code> (entrenamiento) · primeros ${META.samples.test_trials.length} de prueba del bloque 1 · unidad <code>${esc(META.samples.unit)}</code></dd>` : "")),
      more(`Archivos del pipeline comprobados (${files.length})`, [table(["Archivo", "SHA-256", ""], files.map((f) => [f.file, f.sha256, f.ok ? "✓" : "✗"]), esc)]));
    withHelp(card.querySelector("h2"), "integrity");
    const d = drawer("audit-drawer integrity-drawer", T("audit_title"), T("integrity_short", nChecks, files.filter((f) => f.ok).length, files.length), "audit", [card], SHIELD);
    sec.appendChild(d);
  }

  // ------------------------------------------------------------------ crumbs and route bar
  function renderCrumbs() {
    const c = $("#crumbs");
    c.innerHTML = "";
    c.hidden = !(state.block || state.debug || state.view);
    const parts = [["Vista general", state.block || state.debug || state.view ? overview : null]];
    if (state.debug) parts.push(["Depuración", null]);
    if (state.view) parts.push([viewTitle(state.view), null]);
    if (state.block) {
      parts.push([blockOf[state.block].title, state.step ? () => openBlock(state.block) : null]);
      if (state.step) { parts.push([D.steps[state.step].path, () => openBlock(state.block)]); parts.push([D.steps[state.step].title, null]); }
    }
    parts.forEach(([label, fn], i) => {
      if (i) c.appendChild(h("span", { class: "sep" }, "›"));
      c.appendChild(fn ? btn(esc(label), fn, "", { "data-crumb": i }) : h("span", { class: "here" }, esc(label)));
    });
  }
  function renderRouteBar() {
    const bar = $("#routebar");
    if (!state.route) { bar.hidden = true; return; }
    const r = D.routes.find((x) => x.id === state.route);
    bar.hidden = false;
    bar.innerHTML = "";
    const off = state.step !== r.steps[state.ri];
    add(bar, h("span", { class: "title" }, `Recorrido: ${esc(r.title)}`),
      btn("◀", () => routeGo(state.ri - 1), "btn btn-small", { "data-route": "prev", disabled: state.ri === 0 && !off, "aria-label": "Paso anterior del recorrido" }),
      h("span", { "data-route": "pos" }, off ? `Fuera del recorrido (paso ${state.ri + 1} de ${r.steps.length})` : `Paso ${state.ri + 1} de ${r.steps.length}`),
      off ? btn("Volver al recorrido", () => routeGo(state.ri), "btn btn-small btn-accent") : null,
      btn("▶", () => routeGo(state.ri + 1), "btn btn-small", { "data-route": "next", disabled: state.ri === r.steps.length - 1 && !off, "aria-label": "Paso siguiente del recorrido" }),
      btn("Salir", () => { state.route = null; render(); }, "btn btn-small"));
  }

  // ------------------------------------------------------------------ detail
  function traceBlock(t) {
    if (t.type === "table") {
      const kids = [table(t.head, t.rows, esc)];
      if (t.caption) kids.push(h("p", { class: "chart-caption" }, md(t.caption)));
      return add(h("div", { class: "trace" + (t.sample ? " sample" : "") }), withHelp(add(h("div", { class: "trace-head" }), h("div", { class: "trace-title" }, (t.sample ? '<span class="tag">muestra real</span>' : '<span class="tag agg">agregado</span>') + esc(t.title))), "traces"), kids);
    }
    if (t.type === "chart" && CHARTS[t.chart]) return CHARTS[t.chart](t);
    return null;
  }
  function checksBlock(checks) {
    const ok = checks.filter((c) => c.ok).length;
    const fold = checks.length > 6 && ok === checks.length;
    const box = h(fold ? "details" : "div", { class: "checks" });
    box.appendChild(h(fold ? "summary" : "div", { class: "checks-head" }, `<span class="badge ${ok === checks.length ? "ok" : "bad"}">${ok === checks.length ? "✓" : "✗"} ${ok}/${checks.length}</span> comprobaciones recalculadas por la guía al compilar` +
      (fold ? ' <span class="muted">· desplegar</span>' : "")));
    const ul = h("ul", { class: "checklist" });
    for (const c of checks) {
      const li = h("li", { class: c.ok ? "ok" : "bad" });
      li.appendChild(h("span", { class: "ck", "aria-label": c.ok ? "superada" : "fallida" }, c.ok ? "✓" : "✗"));
      const body = h("div");
      body.appendChild(h("div", { class: "ck-text" }, md(c.text)));
      body.appendChild(h("div", { class: "ck-vals" }, `<span>esperado</span> <code>${esc(c.expected)}</code> <span>observado</span> <code>${esc(c.observed)}</code>`));
      li.appendChild(body);
      ul.appendChild(li);
    }
    box.appendChild(ul);
    return box;
  }
  function renderDetail() {
    const box = $("#detail");
    if (!state.step) { box.hidden = true; box.innerHTML = ""; return; }
    const st = D.steps[state.step];
    box.hidden = false;
    box.innerHTML = "";
    box.classList.remove("enter"); void box.offsetWidth; box.classList.add("enter");
    box.dataset.step = st.id;
    const mode = batMode(st.id), folded = mode === "battery" || mode === "replaced" || mode === "notrun";
    box.dataset.bat = mode;
    delete box.dataset.rep;
    add(box, add(h("div", { class: "step-head" }), h("div", { class: "where-am-i" }, `${esc(blockOf[st.block].title)} › ${esc(st.path)}`), xlinks(st.id)), withHelp(h("h2", {}, esc(st.title)), "step"));
    const summary = h("p", { class: "summary" }, md(st.summary));
    if (st.id === BAT_STEP && REP) { box.appendChild(tourBar(true)); box.appendChild(summary); repStep(box); box.appendChild(tourBar()); return; }
    if (folded) box.appendChild(batLead(st.id, mode));
    else { box.appendChild(summary); const tag = batTag(st); if (tag) box.appendChild(tag); }
    const out = h("div", { class: "step-body" });
    if (st.io) {
      const kb = (k) => (k ? `<button type="button" class="vk-link" data-vk="${esc(k)}" title="Ir a su representación">${kindBadge(k)}</button> ` : "");
      const k = st.io.kinds || {};
      const io = h("dl", { class: "io" }, `<dt>Entra</dt><dd>${kb(k.in)}<span class="io-text">${md(st.io.in)}</span></dd><dt>Sale</dt><dd>${kb(k.out)}<span class="io-text">${md(st.io.out)}</span></dd>`);
      $$(".vk-link", io).forEach((b) => b.addEventListener("click", () => {
        const t = $(`#detail .visual[data-kind="${b.dataset.vk}"]`);
        if (t) { t.scrollIntoView({ block: "center", behavior: "smooth" }); t.classList.toggle("flash", false); void t.offsetWidth; t.classList.add("flash"); }
      }));
      out.appendChild(withHelp(add(h("div", { class: "io-wrap" }), io), "io"));
    }
    for (const [k, name] of [["trial", "Ensayo de ejemplo"], ["rf", "Unidad de ejemplo"]]) {
      if (st.examples && st.examples[k]) out.appendChild(h("div", { class: "example" }, `<b>${name}:</b> ${md(st.examples[k])}`));
    }
    // 0. what the data looks like on each side of the step
    const vis = stepVisuals(st);
    if (vis.length) {
      const sec = h("section", { class: "repr", "aria-label": "Representación de los datos" });
      sec.appendChild(withHelp(h("h3", {}, "Representación de los datos"), "visuals"));
      const grid = h("div", { class: "visuals" });
      vis.forEach((v, k) => { VKEY = `${st.id}#${k}`; const el = visualBlock(v, st); VKEY = null; if (el) grid.appendChild(el); });
      sec.appendChild(grid);
      out.appendChild(sec);
    }
    // 1. real values: the micro-traces (sample trials and aggregates), visible
    const grid = h("div", { class: "traces" });
    st.traces.forEach((t) => { const el = traceBlock(t); if (el) grid.appendChild(el); });
    if (grid.children.length) {
      const sec = h("section", { class: "real", "aria-label": T("traces_title") });
      sec.appendChild(add(h("div", { class: "sec-head", translate: "no" }), tn("h3", {}, T("traces_title")), helpBtn("traces")));
      sec.appendChild(grid);
      out.appendChild(sec);
    }
    // 2. essential code and direct dependencies, in a drawer
    const cols = h("div", { class: "cols" });
    const left = add(h("div", { class: "main-code" }), withHelp(h("h3", {}, "Código esencial"), "code"), codeBlock(st.main, st.main.label));
    const right = h("div", { class: "deps" });
    right.appendChild(withHelp(h("h3", {}, "Dependencias directas"), "deps"));
    for (const kind of ["caller", "delegate", "config", "input", "output"]) st.deps.filter((d) => d.kind === kind).forEach((d) => right.appendChild(depBlock(d)));
    add(cols, left, right);
    const codeKids = [cols];
    for (const x of st.extras) {
      if (x.type === "tomls") {
        codeKids.push(more(x.title, x.items.map((it, i) => more(`${i ? `${i}. ` : ""}${esc(it.label)} <span class="dloc">${esc(it.relpath)}</span>`, [codeBlock(it.item)], false, "more toml")), false, "more extra-tomls"));
      } else if (x.type === "chain") {
        const ol = h("ol", { class: "chainlist" });
        x.items.forEach((it) => ol.appendChild(add(h("li"), more(md(it.label), [itemBlock(it.item)], false, "more chainitem"))));
        const kids = [ol];
        if (x.next) kids.push(btn(`Seguir hasta: ${esc(D.steps[x.next].title)} →`, () => selectStep(x.next, { from: "dep" }), "btn btn-small btn-accent", { "data-goto": x.next }));
        codeKids.push(more(x.title, kids, false, "more extra-chain"));
      } else if (x.type === "table") {
        codeKids.push(more(x.title, [x.legend ? h("p", { class: "legend" }, esc(x.legend)) : null, table(x.head, x.rows.map((r) => r.map((c) => "`" + c + "`")))].filter(Boolean)));
      }
    }
    out.appendChild(drawer("code-drawer", T("code_title"), T("code_hint"), "code", codeKids, '<span class="dr-icon" aria-hidden="true">{ }</span>'));
    // 3. audit and verification, in a drawer: what is audited, recomputed checks, hashes, evidence from the run
    const auditKids = [];
    if (st.audit) auditKids.push(h("div", { class: "audit-goal" }, `<svg aria-hidden="true" width="16" height="18" viewBox="0 0 14 16"><path d="M7 0 L14 3 L14 8 C14 12 11 15 7 16 C3 15 0 12 0 8 L0 3 Z" class="shield"/></svg><span><b>Qué se audita:</b> <span class="audit-text">${md(st.audit)}</span></span>`));
    if (st.checks.length) auditKids.push(withHelp(add(h("div", { class: "checks-wrap" }), checksBlock(st.checks)), "checks"));
    const shaRow = (META.pipeline_files || []).find((f) => f.file === st.main.file);
    if (shaRow) auditKids.push(withHelp(add(h("dl", { class: "kv sha-row", translate: "no" }), tn("dt", {}, "SHA-256"), add(h("dd"), tn("code", {}, shaRow.sha256), tn("span", { class: "muted" }, ` ${shaRow.ok ? "✓" : "✗"} ${st.main.file}`))), "sha"));
    if (st.evidence.length) {
      auditKids.push(withHelp(h("h3", {}, "Evidencia del run"), "evidence"));
      auditKids.push(itemBlock(st.evidence[0]));
      if (st.evidence.length > 1) auditKids.push(more(`Más evidencia (${st.evidence.length - 1})`, st.evidence.slice(1).map(itemBlock)));
    }
    if (auditKids.length) out.appendChild(auditDrawer(auditKids));
    // 4. bibliographic support, in a drawer at the foot of the step (CHG-0026: also outside the folded RUN-0004 version)
    const rd = refsDrawer(st.references, st.id);
    // CHG-0027: two columns: the visual canvas (visuals and media) and an inspector with tabs (summary, real values,
    // code, bibliography, audit); battery steps keep their panel on the left and RUN-0004's version in a tab
    const media0 = mediaFor(st.id).map(mediaBlock);
    let canvasKids, panes;
    if (folded) {
      // only direct children are moved: a visual may contain elements with the same class names (e.g. an "example" run)
      const p = batPanel(st.id), lead = $(":scope > .bat-lead", box);
      canvasKids = [p, ...media0];
      panes = { sum: [lead].filter(Boolean), r4: [r4Ref([summary, out])], refs: rd ? [rd] : [] };
    } else {
      const repr = $(":scope > .repr", out);
      if (repr && media0.length) add($(":scope > .visuals", repr), media0);
      canvasKids = repr ? [repr] : media0.length ? [add(h("div", { class: "visuals" }), media0)] : [];
      panes = { sum: [summary, $(":scope > .bat-tag", box), $(":scope > .io-wrap", out), ...$$(":scope > .example", out)].filter(Boolean), data: [$(":scope > .real", out)].filter(Boolean),
        code: [$(":scope > .code-drawer", out)].filter(Boolean), refs: rd ? [rd] : [], audit: [$(":scope > .audit-drawer", out)].filter(Boolean) };
    }
    const cn = ["t4", "r2", "r5"].includes(st.id) ? campaignNote(st.id) : null; // CHG-0030
    if (cn) panes.sum.splice(1, 0, cn);
    const canvas = add(h("div", { class: "canvas" }), canvasKids.filter(Boolean));
    VKEY = `${st.id}#insp`;
    const insp = inspector(st.id, panes);
    VKEY = null;
    insp.prepend(tourBar(true)); // CHG-0028: the walk-through also in the inspector's head
    box.appendChild(add(h("div", { class: "step-grid" + (canvas.children.length ? "" : " single") }), canvas.children.length ? canvas : null, insp));
    box.appendChild(tourBar());
  }

  // ------------------------------------------------------------------ home page: scientific context (content.toml + Master Plan §5–§6)
  function renderHome() {
    const sec = $("#home");
    sec.hidden = !!(state.block || state.debug || state.view || state.elem);
    $("#frontis").hidden = sec.hidden;
    sec.innerHTML = "";
    if (sec.hidden) { if ($("#hs-modal")) closeHs(true); state.hs = null; return; }
    // CHG-0027: the context of the study opens from four hotspots on the engraving, so the flow diagram fits on the
    // first screen; one discreet line under the engraving says the pins open (the row of pills went in CHG-0029)
    hsPins();
    // CHG-0043: the plate's label sits right under its right corner (over the engraving it would cover a hotspot),
    // then the visual key, shown with the symbol itself (a sample, not a control)
    if (D.plate && D.plate.hotspots) { const tag = affTag("aff_plate"); tag.classList.add("aff-plate"); sec.appendChild(tag); }
    sec.appendChild(tn("p", { class: "hs-hint" }, T("hs_hint")));
    sec.appendChild(add(tn("p", { class: "aff-legend" }), tn("span", { class: "aff-key", "aria-hidden": "true" }, T("aff_key")), tn("span", {}, ` ${T("aff_legend")}`)));
    if (PR) sec.appendChild(prHomeCard()); // CHG-0047
    if (state.hs && $("#hs-modal")) openHs(state.hs, hsReturn); // a language change redraws the open card
  }

  // ------------------------------------------------------------------ representations (CHG-0030: the 144 block runs of RUN-0019)
  const statusTxt = (it) => (it.status === "approved" ? T("st_approved") : T("st_provisional"));
  function prelimNote() { // CHG-0030: the complete campaign, descriptive (was: the preliminary one-block check)
    const Cp = REP.campaign || {};
    return add(h("div", { class: "prelim", role: "note", translate: "no" }), add(h("div", { class: "prelim-head" }), tn("b", {}, T("prelim")), helpBtn("prelim")),
      tn("p", {}, T("prelim_body", intL(Cp.n_runs), REP.order.length, (REP.planned.blocks || []).length, (REP.planned.seeds || []).join(" · "), commitNote(Cp.commit), Cp.evaluation, Cp.sessions, intL(Cp.draws))));
  }
  // the campaign's commit, only where it is shown (the anonymous bundle replaces commit hashes by a token: then nothing)
  const commitNote = (c) => (!c || /^</.test(String(c)) ? "" : /^(ja|zh)/.test(LANG) ? `（${c}）` : ` (${c})`);
  // CHG-0030: what F5.17 §5 reads from RUN-0019's tables; every figure is recomputed by the generator from the evaluation
  const CAMP = () => (REP && REP.campaign && REP.campaign.findings ? REP.campaign : null);
  const sgnL = (v, d = 2) => (v == null ? "—" : `${v > 0 ? "+" : v < 0 ? "−" : ""}${numL(Math.abs(v), d)}`);
  const ciL = (ci, d = 2) => (ci ? `[${sgnL(ci[0], d)}; ${sgnL(ci[1], d)}]` : "—");
  const vsP01 = (r) => { const M = REP.items[r].metrics; return `${r} ${sgnL(M.vs_p01.pp)} pp ${ciL(M.vs_p01.ci)}`; };
  function campItems(sid, id) {
    const Cp = CAMP(), F = Cp.findings, L = [];
    const acc = () => {
      L.push(T("camp_acc", numL(F.acc_min, 2), numL(F.acc_max, 2)));
      if (F.above.length) L.push(T("camp_above", F.above.map(vsP01).join(" · ")));
      if (F.below_excl.length) L.push(T("camp_below", F.below_excl.map(vsP01).join(" · ")));
    };
    const rep = () => { const M = REP.items[id].metrics; L.push(T("camp_rep", id, numL(M.accept_all.mean, 3), sgnL(M.vs_p01.pp), sgnL(M.vs_p01.ci[0]), sgnL(M.vs_p01.ci[1]))); };
    const sel = () => { L.push(T("camp_sel", F.ci_excl, F.ci_total)); L.push(T("camp_auroc", numL(F.auroc_min, 2), numL(F.auroc_max, 2))); };
    const conv = () => {
      const nc = REP.order.filter((r) => F.not_converged[r]);
      const parts = nc.map((r) => { const U = REP.items[r].convergence; return T("camp_conv_item", r, F.not_converged[r], U.length, U.filter((u) => u.converged === false).map((u) => `b${u.block} s${u.seed}`).join(", ")); });
      const again = nc.filter((r) => REP.items[r].convergence.some((u) => u.block === 1 && u.seed === 72 && u.converged === false)).map((r) => T("camp_conv_repeat", r));
      L.push(T("camp_conv", F.max_iter.join(", "), [...parts, ...again, nc.length < REP.order.length ? T("camp_conv_rest") : null].filter(Boolean).join("; ")));
    };
    const ci = () => L.push(T("camp_ci", intL(Cp.draws), Cp.sessions));
    if (sid === "cmp") { acc(); conv(); sel(); ci(); }
    else if (sid === "p10" || sid === "r2") { rep(); acc(); ci(); }
    else if (sid === "t4") conv();
    else if (sid === "r5") { sel(); ci(); }
    return L;
  }
  function campaignNote(sid) {
    if (!CAMP()) return null;
    const items = campItems(sid, state.rep);
    return items.length ? add(h("div", { class: "camp-note", role: "note", translate: "no", "data-camp": sid }),
      add(h("div", { class: "camp-head" }), tn("b", {}, T("camp_title")), helpBtn("prelim")), add(h("ul", { class: "camp-list" }), items.map((x) => tn("li", {}, x)))) : null;
  }
  // ------------------------------------------------------------------ elements of the study (CHG-0026)
  // Five thematic tabs below the flow diagram: each element explained on its own terms, outside the order of execution.
  // Every number shown comes from data.js (the run's configuration and artefacts, the representation runs) or from a
  // visual of a pipeline step reused as it is; the texts are curated in content.toml ([ui.el_*], four languages).
  const ELEMS = ["datos", "preprocesado", "representaciones", "modelos-ih", "metricas"];
  const ELEM_PAGE = { datos: "carga", preprocesado: "pre", representaciones: "train", "modelos-ih": "train", metricas: "eval" }; // CHG-0033
  const ekey = (id) => id.replace(/-/g, "_");
  function openElem(id, scroll = true, back = null, y) {
    state.elem = id; state.block = null; state.step = null; state.debug = false; state.view = null; state.route = null; state.back = back;
    render();
    if (window.__selftest) return;
    if (y !== undefined) window.scrollTo(0, y); // back from a step: where the reader left the sheet
    else if (scroll) { const p = $("#elems"); if (p && p.scrollIntoView) p.scrollIntoView({ block: "start" }); }
  }
  // a step opened from a sheet remembers it, so the step offers the way back (CHG-0028)
  const fromElem = (sid) => selectStep(sid, { from: "elem", back: { elem: state.elem, y: window.scrollY } });
  const elSec = (title, kids, help) => add(h("section", { class: "elem-sec" }), add(h("div", { class: "sec-head" }), tn("h3", {}, title), help ? helpBtn(help) : null), kids);
  const elP = (text, cls = "") => tn("p", cls ? { class: cls } : {}, text);
  // the label is a catalogue entry with the step title as an atom ("Ver en el pipeline: {0} →"), like the step navigation
  const elGo = (sid) => btn(`Ver en el pipeline: ${esc(D.steps[sid].title)} →`, () => fromElem(sid), "btn btn-small", { "data-elem-go": sid });
  const elFacts = (rows) => add(h("div", { class: "facts" }), rows.map(([v, k]) => add(h("div", { class: "fact" }), tn("b", {}, v), tn("span", {}, k))));
  function elVisual(sid, pickV) { // a visual of a pipeline step, rendered exactly as in the step, with a link to it
    const st = D.steps[sid], v = stepVisuals(st).find(pickV);
    if (!v) return null;
    VKEY = `elem#${sid}#${v.kind}#${v.title}`;
    const el = visualBlock(v, st);
    VKEY = null;
    return el ? add(h("div", { class: "elem-vis", "data-from-step": sid }), el, add(h("div", { class: "elem-go" }), elGo(sid))) : null;
  }
  function elemPanel() {
    const cur = state.elem || ELEMS[0];
    const sec = h("section", { class: "elems", id: "elems", "data-elem": cur });
    // CHG-0028: the tabs live in the navigation bar (mode 2); the sheet keeps its title and, when the reader came from a
    // step, the way back to it
    sec.appendChild(add(h("div", { class: "sec-head" }), tn("h2", {}, `${ELEMS.indexOf(cur) + 1} · ${T(`el_tab_${ekey(cur)}`)}`), helpBtn("elems"), xlinks(null)));
    const panel = h("div", { class: "elem-panel", id: "elem-panel", role: "tabpanel", "aria-labelledby": `elem-tab-${cur}`, "data-elem": cur });
    panel.appendChild(tn("p", { class: "legend small el-legend" }, T("el_legend"))); // inside the panel: the tabs stay on the first screen
    add(panel, ELEM_BUILD[cur]());
    if ({ datos: 1, preprocesado: 1, representaciones: 1 }[cur]) add(panel, stSection("ds006890", { datos: 0, preprocesado: 1, representaciones: 5 }[cur], `ds006890_${cur}`)); // CHG-0041
    const md0 = mediaFor(`elem:${cur}`);
    if (md0.length) panel.appendChild(add(h("div", { class: "visuals elem-media" }), md0.map(mediaBlock)));
    const rd = refsDrawer(XREFS[`elem:${cur}`], `elem:${cur}`);
    if (rd) panel.appendChild(rd);
    sec.appendChild(panel);
    return sec;
  }
  // ---- tab 3: the six representations, side by side
  function elReps() {
    if (!REP) return [elP(T("el_rep_none"))];
    const grid = h("div", { class: "elem-grid rep-cat" });
    for (const id of REP.order) {
      const it = REP.items[id];
      const card = h("article", { class: "elem-card" + (id === state.rep ? " current" : ""), "data-rep-id": id });
      const host = h("div", { class: "rv-heat-host", "data-trial": it.sample ? it.sample.trials[0] : "" });
      add(card,
        add(h("h4", { class: "rep-card-h" }), tn("span", { class: "rep-chip", style: `--c:${repColor(id)}` }, id), tn("span", {}, repName(id))),
        tn("p", {}, repBody(id)),
        shapeChain(it),
        tn("div", { class: "ec-k" }, T("el_rep_steps")),
        tn("p", {}, it.steps.map((x) => x.step).join(" → ") + (it.standardise !== "none" ? ` → ${it.standardise}` : "")),
        tn("div", { class: "ec-k" }, T("el_rep_meaning")),
        tn("p", { class: "muted" }, it.meaning),
        it.sample ? tn("div", { class: "ec-k" }, T("el_rep_sample", it.sample.trials[0])) : null,
        it.sample ? host : null,
        add(h("div", { class: "elem-go" }),
          btn(esc(T("el_rep_open", id)), () => openRep(id), "btn btn-small", { "data-elem-rep": id }),
          btn(esc(T("res_cmp")), openCmp, "btn btn-small btn-accent", { "data-open-cmp": "1" })));
      if (it.sample) mount(host, (W) => heatmap(it.sample, 0, Math.max(240, W)));
      grid.appendChild(card);
    }
    const wa = windowAnim(), ig = repInfographic("tab");
    return [elP(T("el_rep_lead", REP.order.length), "elem-lead"), ig ? elSec(T("ig_title"), [ig], "rep_ig") : null, wa ? elSec(T("win_title"), [wa], "win_anim") : null, grid];
  }
  // ---- tab 4, part B: every model of the panel, with its architecture, dimensions and hyperparameters
  function elModels() {
    const S0 = SH.schemas && SH.schemas.model;
    if (!S0) return [];
    const it = REP ? REP.items[state.rep] : null, bat = !!(REP && isBattery());
    const S = bat ? SH.schemas[batSchema(it)] : S0;
    const d = bat ? it.dims_out : null;
    const sub = (id) => (S.nodes.find((n) => n.id === id) || {}).sub || "";
    const grid = h("div", { class: "elem-grid model-cards" });
    for (const V of S.variants) {
      const role = bat ? V.role : "panel";
      const card = h("article", { class: `elem-card model-card role-${role}`, "data-model": V.id, "data-role": role });
      add(card, add(h("h4"), tn("code", {}, V.id), tn("span", { class: "muted" }, V.estimator || V.label || "")));
      if (bat) card.appendChild(tn("div", { class: `tag ${role === "test" ? "ok" : role === "reference" ? "warn" : "off"}` }, T(`bat_role_${role}`)));
      card.appendChild(kvTable([[T("el_m_in"), codeTxt(bat ? `(${it.fitted_on.n}, ${d}) / (${it.n_test}, ${d})` : `${sub("xtr")} / ${sub("xte")}`)],
        [T("el_m_out"), codeTxt(role === "notrun" ? "—" : bat && role === "reference" ? T("el_m_out_ref") : T("el_m_out_proba"))]]));
      if (V.arch) {
        const ui = { part: null };
        card.appendChild(archVisual(V.arch, V.id, ui, () => {}));
      } else card.appendChild(tn("p", { class: "muted" }, T("bat_badge_notrun")));
      const rows = (V.params && V.params.build) || [];
      if (rows.length) {
        const tb = h("table", { class: "hp-table" });
        add(tb, add(h("thead"), add(h("tr"), tn("th", {}, T("el_hp_k")), tn("th", {}, T("el_hp_v")), tn("th", {}, T("el_hp_src")))));
        add(tb, add(h("tbody"), rows.map(([k, v, src]) => add(h("tr", { class: /defecto/.test(src || "") ? "def" : "" }), tn("td", {}, k), tn("td", {}, v),
          tn("td", {}, /defecto/.test(src || "") ? T("el_hp_default") : /semilla/.test(src || "") ? T("el_hp_seed") : /config\.json/.test(src || "") ? src : src === "panel" ? T("el_hp_panel") : String(src || ""))))));
        card.appendChild(more(T("el_hp_title", rows.length), [add(h("div", { class: "table-wrap" }), tb), tn("p", { class: "legend small" }, bat ? T("el_hp_bat_note") : T("el_hp_note"))]));
      }
      grid.appendChild(card);
    }
    return [tn("p", { class: "legend" }, bat ? T("el_m_lead_bat", state.rep, intL(d)) : T("el_m_lead_r4", REP ? state.rep : "P01")), grid];
  }
  const EL = D.elements || null;
  const elTable = (head, rows) => add(h("div", { class: "table-wrap" }), add(h("table", {}), add(h("thead"), add(h("tr"), head.map((x) => tn("th", {}, x)))),
    add(h("tbody"), rows.map((r) => add(h("tr"), r.map((c) => (c instanceof Node ? add(h("td"), c) : tn("td", {}, String(c)))))))));
  const elSrc = (s) => tn("p", { class: "legend small" }, T("el_src", s));
  // ---- tab 1: the data
  function elData() {
    const E = EL.dataset, [L, R] = Object.keys(E.labels);
    const groups = E.car_groups.map(([g, n]) => `${g} ${n}`).join(" · ");
    return [
      tn("p", { class: "elem-lead" }, T("el_data_lead", E.id, E.subject, E.task)),
      elFacts([[intL(E.fs), T("el_f_fs")], [intL(E.n_sessions), T("el_f_days", `${E.first[0]} ${E.first[1]}`, `${E.last[0]} ${E.last[1]}`)],
        [intL(E.recordings_with_trials), T("el_f_recs", intL(E.recordings_found))], [intL(E.n_trials), T("el_f_trials", intL(E.labels[L]), intL(E.labels[R]))],
        [`${E.n_used} / ${E.n_electrodes}`, T("el_f_chan")], [intL(E.n_tested), T("el_f_tested", intL(E.n_never_tested))]]),
      elSec(T("el_data_task_t"), [tn("p", {}, T("el_data_task", E.event_kind, Object.keys(E.labels).join(", "))), elVisual("b3", (v) => v.kind === "waveform")]),
      elSec(T("el_data_chan_t"), [tn("p", {}, T("el_data_chan", E.n_used, E.n_electrodes, groups)),
        elTable([T("el_th_chan"), T("el_th_group"), T("el_th_status"), T("el_th_reason")],
          E.excluded.map((x) => [x.name, x.group, x.status, x.status === "bad" ? T("el_reason_bad", x.status_description) : /_Ref$/.test(x.group) ? T("el_reason_ref") : "—"])),
        tn("p", { class: "muted" }, T("el_data_chan_dec", E.n_used)),
        elVisual("b4", (v) => v.kind === "figure")]),
      elSec(T("el_data_long_t"), [tn("p", {}, T("el_data_runs", E.runs_per_session.map(([k, n]) => T("el_runs_item", k, n)).join(" · "))),
        elVisual("b1", (v) => v.kind === "hierarchy")]),
      elSec(T("el_data_tensor_t"), [tn("p", {}, T("el_data_tensor", ...E.shape_read, ...E.shape_crop)), elVisual("b4", (v) => v.kind === "tensor")]),
      elSrc(E.sources)];
  }
  // ---- tab 2: the preprocessing
  function elPre() {
    const P = EL.pre, E = EL.dataset, S = P.split;
    const st = (sid, key, detail, leak) => add(h("button", { type: "button", class: "prep-st" + (leak ? " leak" : ""), "data-elem-go": sid, on: { click: () => fromElem(sid) } }),
      tn("b", {}, T(key)), tn("small", {}, detail));
    const arrow = () => tn("span", { class: "prep-arrow", "aria-hidden": "true" }, "→");
    const bp = REP ? REP.order.filter((id) => REP.items[id].steps.some((x) => x.step === "BandPass")).map((id) => {
      const x = REP.items[id].steps.find((y) => y.step === "BandPass");
      return `${id} (${((x.params || {}).band || []).join("–")} Hz)`;
    }).join(", ") : "—";
    return [
      tn("p", { class: "elem-lead" }, T("el_pre_lead")),
      add(h("div", { class: "prep-flow", translate: "no" }),
        st("b4", "el_ps_window", T("el_pd_window", P.window_ms[0], P.window_ms[1], P.window_samples)), arrow(),
        st("p1", "el_ps_car", T("el_pd_car", P.car.groups.map(([g, n]) => `${g} ${n}`).join(" · "))), arrow(),
        st("p2", "el_ps_base", T("el_pd_base", P.baseline_ms[0], P.baseline_ms[1], P.baseline_samples)), arrow(),
        st("p3", "el_ps_crop", T("el_pd_crop", P.crop_ms[0], P.crop_ms[1], P.crop_samples)), arrow(),
        st("p5", "el_ps_split", T("el_pd_split", S.initial_train, S.test, S.n_blocks), true), arrow(),
        st("p8", "el_ps_z", T("el_pd_z", P.zscore.n_fits), true)),
      tn("p", { class: "muted" }, T("el_pre_nofilter", E.hw_filter[0], E.hw_filter[1], E.software_filters, bp)),
      BL ? add(h("div", { class: "elem-go" }), btn(esc(T("x_baseline")), () => openView("baseline"), "btn btn-small btn-accent", { "data-open-view": "baseline" })) : null,
      elSec(T("el_pre_wave_t"), [elVisual("p1", (v) => v.kind === "waveform")]),
      elSec(T("el_pre_split_t"), [
        add(h("ul", { class: "rules", translate: "no" }), tn("li", {}, T("el_pre_r1")), tn("li", {}, T("el_pre_r2", ...S.block1)),
          tn("li", {}, T("el_pre_r3", intL(P.zscore.block1_values_per_channel), intL(P.zscore.block1_test_not_used))), tn("li", {}, T("el_pre_r4"))),
        tn("p", { class: "legend small" }, T("el_pre_checks")),
        add(h("ul", { class: "rules", translate: "no" }), S.checks.map((c) => tn("li", {}, c))),
        elVisual("p5", (v) => v.kind === "hierarchy")]),
      elSrc(P.sources)];
  }
  // ---- tab 4: hardness (IH) and the models
  function elIH() {
    const P = EL.pre, S0 = SH.schemas && SH.schemas.model, n4 = S0 ? S0.variants.length : 0;
    const it = REP ? REP.items[state.rep] : null, Rf = it && it.reference;
    const fam = Rf ? Object.entries(Rf.families).map(([f, ms]) => `${f} (${ms.join(", ")})`).join(" · ") : "";
    const row = (ids, key, where, ...a) => [codeTxt(ids), T(key, ...a), T(where)];
    const cal = P.calibration || {};
    return [
      tn("p", { class: "elem-lead" }, T("el_ih_lead")),
      h("div", { class: "formula", translate: "no" }, "IH<sub><i>i</i></sub> = 1 − p̂(<i>y</i><sub><i>i</i></sub> | <i>x</i><sub><i>i</i></sub>)"),
      tn("p", {}, T("el_ih_scale")),
      add(h("div", { class: "elem-grid" }),
        add(h("article", { class: "elem-card", "data-ih": "run4" }), tn("h4", {}, T("el_ih_r4_t", n4)), tn("p", {}, T("el_ih_r4", P.seeds.length)), tn("p", { class: "muted" }, T("el_ih_r4_rc")),
          add(h("div", { class: "elem-go" }), elGo("r4"))),
        Rf ? add(h("article", { class: "elem-card", "data-ih": "battery" }), tn("h4", {}, T("el_ih_bat_t", state.rep)),
          tn("p", {}, T("el_ih_bat", it.inner.length, Rf.models.length, intL(Rf.n_scored), fam, intL(Rf.n_predictor_fit), intL(Rf.n_development))),
          add(h("div", { class: "elem-go" }), elGo("r4"))) : null),
      elSec(T("el_ih_fam_t"), [elTable([T("el_th_model"), T("el_th_proba"), T("el_th_where")], [
        row("logistic_regression", "el_pf_lr", "el_where_both"), row("lda_shrinkage", "el_pf_lda", "el_where_both"), row("gaussian_nb", "el_pf_gnb", "el_where_both"),
        row("knn_k20", "el_pf_knn", "el_where_both"), row("random_forest", "el_pf_rf", "el_where_both"), row("hist_gradient_boosting", "el_pf_hgb", "el_where_both"),
        row("mlp", "el_pf_mlp", "el_where_both"), row("linear_svm_platt · svm_rbf_platt", "el_pf_svm", "el_where_r4", cal.folds)])]),
      tn("p", { class: "muted" }, T("el_ih_lit")),
      elSec(T("el_models_t"), elModels())];
  }
  // ---- tab 5: the metrics
  function elMetrics() {
    const P = EL.pre, E = EL.dataset, [L, R] = Object.keys(E.labels);
    const it = REP ? REP.items[REP.order[0]] : null, cuts = it && it.metrics && it.metrics.curve ? it.metrics.curve.length : 0;
    const tag = (cls, key) => tn("span", { class: `tag ${cls}` }, T(key));
    const card = (id, nameKey, formula, range, textKey, args, tags, go) => add(h("article", { class: "elem-card metric-card", "data-metric": id }),
      tn("h4", {}, T(nameKey)), formula ? h("div", { class: "formula", translate: "no" }, formula) : null,
      range ? add(h("p", { class: "mc-range" }), tn("b", {}, `${T("el_k_range")}: `), tn("span", {}, range)) : null,
      tn("div", { class: "ec-k" }, T("el_k_what")), tn("p", {}, T(textKey, ...args)),
      tn("div", { class: "ec-k" }, T("el_k_where")), add(h("div", { class: "computed" }), tags),
      go ? add(h("div", { class: "elem-go" }), go) : null);
    const r4 = () => tn("span", { class: "tag ok" }, "RUN-0004"), bat = () => tag("warn", "el_c_bat");
    const I = (x) => `<i>${x}</i>`;
    return [
      tn("p", { class: "elem-lead" }, T("el_met_lead")),
      add(h("div", { class: "elem-grid" }),
        card("accuracy", "el_mc_acc_n", `Acc = (1/${I("N")}) Σ<sub>${I("i")}</sub> 1[${I("ŷ")}<sub>${I("i")}</sub> = ${I("y")}<sub>${I("i")}</sub>]`, "[0, 1]", "el_mc_acc", [], [r4(), bat()], elGo("v3")),
        card("balanced_accuracy", "el_mc_bacc_n", "BA = ½ (TP<sub>L</sub>/P<sub>L</sub> + TP<sub>R</sub>/P<sub>R</sub>)", "[0, 1]", "el_mc_bacc", [intL(E.labels[L]), intL(E.labels[R])], [r4()], elGo("v3")),
        card("others", "el_mc_other_n", null, null, "el_mc_other", [], [r4()], elGo("r2")),
        card("accuracy_coverage", "el_mc_ac_n", `cov(${I("c")}) = |${I("A")}<sub>${I("c")}</sub>| / ${I("N")}<br>Acc(${I("c")}) = (1/|${I("A")}<sub>${I("c")}</sub>|) Σ<sub>${I("i")} ∈ ${I("A")}<sub>${I("c")}</sub></sub> 1[${I("ŷ")}<sub>${I("i")}</sub> = ${I("y")}<sub>${I("i")}</sub>]`,
          "[0, 1] × [0, 1]", "el_mc_ac", [cuts], [bat()], REP ? btn(esc(T("res_cmp")), openCmp, "btn btn-small btn-accent", { "data-open-cmp": "1" }) : null),
        card("risk_coverage", "el_mc_rc_n", `risk(${I("c")}) = 1 − Acc(${I("c")}) · AURC = ∫ risk d(cov)`, "[0, 1]", "el_mc_rc", [P.reporting_coverages.join(", ")], [r4()], elGo("r4")),
        card("error_auroc", "el_mc_ea_n", `AUROC = P(${I("ĥ")}<sub>${I("i")}</sub> &gt; ${I("ĥ")}<sub>${I("j")}</sub> | ${I("i")} ∈ E, ${I("j")} ∈ C)`, "[0, 1]", "el_mc_ea", [], [tag("warn", "el_c_batev")], null),
        card("platt", "el_mc_platt_n", `p̂ = σ(−(${I("a")}·${I("f")}(${I("x")}) + ${I("b")}))`, null, "el_mc_platt", [(P.calibration || {}).folds], [tag("off", "el_c_notmetric"), tag("ok", "el_c_svm")], elGo("t6")),
        card("aggregation", "el_mc_agg_n", `μ ± σ, σ = √(Σ<sub>${I("s")}</sub>(${I("m")}<sub>${I("s")}</sub> − μ)² / (${I("n")} − 1))`, null, "el_mc_agg", [P.split.n_blocks, P.seeds.length], [r4(), bat()], elGo("r2")))];
  }
  const ELEM_BUILD = { datos: elData, preprocesado: elPre, representaciones: elReps, "modelos-ih": elIH, metricas: elMetrics };
  // ================================================================== CHG-0027: hotspots, animations, media, inspector
  const REDUCED = (() => { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; } })();
  // ---- the four hotspots of the frontispiece: a pin on the engraving opens its card
  const HS = ["what", "prove", "how", "why"];
  const HS_TAB = { what: "datos", prove: "modelos-ih", how: "preprocesado", why: "metricas" };
  function hsPins() {
    const fr = $("#frontis"), P = D.plate;
    $$(".hs-pin", fr).forEach((x) => x.remove());
    if (!P || !P.hotspots) return;
    for (const k of HS) {
      const [x, y] = P.hotspots[k];
      const b = h("button", { type: "button", class: "hs-pin", "data-hs": k, style: `left:${x}%;top:${y}%`, "aria-haspopup": "dialog", "aria-label": pick(C.intro[`${k}_t`]), translate: "no" });
      add(b, h("span", { class: "hs-dot", "aria-hidden": "true" }), tn("span", { class: "hs-label" }, T(`hs_${k}`)));
      b.addEventListener("click", () => openHs(k, b));
      fr.appendChild(b);
    }
  }
  let hsReturn = null;
  function hsCard(k) {
    const I = C.intro, kids = [tn("h2", { id: "hs-title" }, pick(I[`${k}_t`])), tn("p", { class: "hs-body" }, pick(I[k]))];
    if (k === "why") kids.push(add(h("ul", { class: "why-list" }), (pick(I.why_list) || []).map((t) => tn("li", {}, t))));
    if (k === "prove") {
      for (const [key, title] of [["rq", "rq_title"], ["h", "h_title"]]) {
        const ol = h("ol", { class: "mp-items" });
        for (const it of C.mp[key]) {
          const li = add(h("li", { "data-id": it.id }), tn("b", { class: "mp-id" }, `${it.id} — ${pick(it.title)}`));
          for (const b of pick(it.blocks) || []) {
            if (b.p) li.appendChild(tn("p", {}, b.p));
            else if (b.q) li.appendChild(tn("blockquote", {}, b.q));
            else if (b.ul) li.appendChild(add(h("ul"), b.ul.map((x) => tn("li", {}, x))));
          }
          ol.appendChild(li);
        }
        const d = drawer("mp-list", T(title), String(C.mp[key].length), "mp", [tn("p", { class: "legend small" }, T("mp_note")), ol]);
        d.dataset.mp = key;
        kids.push(d);
      }
    }
    if (D.elements) kids.push(add(h("div", { class: "elem-go" }), btn(esc(T("hs_tab", T(`el_tab_${ekey(HS_TAB[k])}`))), () => { closeHs(); openElem(HS_TAB[k]); }, "btn btn-small btn-accent", { "data-hs-tab": HS_TAB[k] })));
    const rd = refsDrawer(XREFS[`hs:${k}`], `hs:${k}`);
    if (rd) kids.push(rd);
    return kids;
  }
  function openHs(k, from) {
    closeHs(true);
    state.hs = k;
    hsReturn = from || null;
    const bd = h("div", { class: "hs-backdrop", id: "hs-modal" });
    const card = h("div", { class: "hs-card", role: "dialog", "aria-modal": "true", "aria-labelledby": "hs-title", "data-hs": k, translate: "no" });
    const close = h("button", { type: "button", class: "btn btn-icon hs-close", "aria-label": T("hs_close"), on: { click: () => closeHs() } }, "✕");
    add(card, close, hsCard(k));
    bd.appendChild(card);
    bd.addEventListener("click", (e) => { if (e.target === bd) closeHs(); });
    bd.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeHs(); } // not the page's Escape (it redraws the home page)
      if (e.key === "Tab") { // keep the focus inside the card
        const f = $$("button, summary, a[href]", card).filter((x) => x.offsetParent !== null);
        if (!f.length) return;
        if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f[f.length - 1].focus(); }
        else if (!e.shiftKey && document.activeElement === f[f.length - 1]) { e.preventDefault(); f[0].focus(); }
      }
    });
    document.body.appendChild(bd);
    $$(`.hs-pin[data-hs="${k}"]`).forEach((x) => x.setAttribute("aria-expanded", "true"));
    close.focus();
    writeHash();
  }
  function closeHs(silent) {
    const m = $("#hs-modal");
    if (m) m.remove();
    $$(".hs-pin").forEach((x) => x.setAttribute("aria-expanded", "false"));
    if (state.hs && !silent) { state.hs = null; writeHash(); if (hsReturn && hsReturn.isConnected) hsReturn.focus(); }
    if (!silent) hsReturn = null;
  }

  // ---- sliding windows: P17's 50 ms window every 25 ms against P12's single window and P06's bands, on a real trial
  function windowAnim() {
    if (!REP) return null;
    const P01 = REP.items[REP.order[0]], S = P01 && P01.sample;
    const find = (id, step) => REP.items[id] && (REP.items[id].steps.find((x) => x.step === step) || {}).params;
    const w17 = find("P17", "DynamicModeFeatures"), w12 = find("P12", "DynamicModeFeatures"), b06 = find("P06", "BandPower");
    if (!S || S.kind !== "timeseries" || !w17 || !w12 || !b06) return null;
    const n = P01.dims_in[1], win = w17.window_samples, step = w17.step_samples, nWin = Math.floor((n - win) / step) + 1;
    const sig = S.values[0][0], t0 = S.cols[0], dt = S.cols[1] - S.cols[0];
    const box = h("div", { class: "win-anim", translate: "no", "data-n-windows": String(nWin), "data-window": "0" });
    const ui = keepUi({ k: 0, playing: !REDUCED && !window.__selftest });
    const info = tn("div", { class: "win-info" }, "");
    const host = h("div", { class: "chart-host" });
    const play = h("button", { type: "button", class: "btn btn-small", "data-win": "play" });
    const next = h("button", { type: "button", class: "btn btn-small", "data-win": "next" }, "→");
    next.setAttribute("aria-label", T("win_next"));
    let timer = null, rect = null, lab = null, Wd = 600;
    const lx = 92, rx = 12, x = (ms) => lx + ((ms - t0) / (n)) * (Wd - lx - rx); // ms on [t0, t0 + n)
    const paint = () => {
      const a = t0 + ui.k * step;
      box.dataset.window = String(ui.k);
      info.textContent = T("win_info", ui.k + 1, nWin, a, a + win, win, step);
      if (rect) { rect.setAttribute("x", x(a)); rect.setAttribute("width", Math.max(2, x(a + win) - x(a))); }
      if (lab) { lab.setAttribute("x", x(a) + 2); }
      play.textContent = ui.playing ? T("win_pause") : T("win_play");
    };
    const tick = () => { if (!box.isConnected) { clearInterval(timer); timer = null; return; } ui.k = (ui.k + 1) % nWin; paint(); };
    const run = () => { clearInterval(timer); timer = ui.playing ? setInterval(tick, 450) : null; paint(); };
    play.addEventListener("click", () => { ui.playing = !ui.playing; run(); });
    next.addEventListener("click", () => { ui.playing = false; ui.k = (ui.k + 1) % nWin; run(); });
    const draw = (W) => {
      Wd = Math.max(300, W);
      const rowH = 46, H = rowH * 3 + 26;
      const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart win-svg", role: "img", "aria-label": T("win_title") });
      const mx = Math.max(...sig.map(Math.abs)) || 1;
      const line = (y0) => s("polyline", { points: sig.map((v, i) => `${x(t0 + i * dt).toFixed(1)},${(y0 + rowH / 2 - (v / mx) * (rowH / 2 - 6)).toFixed(1)}`).join(" "), class: "win-sig" });
      [["P17", 0], ["P12", 1], ["P06", 2]].forEach(([id, r]) => {
        const y0 = 6 + r * rowH;
        svg.appendChild(s("rect", { x: lx, y: y0, width: Wd - lx - rx, height: rowH - 6, class: "win-plot" }));
        svg.appendChild(s("text", { x: 0, y: y0 + rowH / 2 + 4, class: "win-row" }, `${id}`));
        if (id === "P17") {
          rect = s("rect", { x: x(t0), y: y0, width: 10, height: rowH - 6, class: "win-box moving", style: `--c:${repColor(id)}` });
          svg.appendChild(rect);
          lab = s("text", { x: x(t0) + 2, y: y0 + 11, class: "win-lab" }, `${win} ms`);
        } else if (id === "P12") {
          svg.appendChild(s("rect", { x: x(t0), y: y0, width: x(t0 + w12.window_samples) - x(t0), height: rowH - 6, class: "win-box", style: `--c:${repColor(id)}` }));
          svg.appendChild(s("text", { x: x(t0) + 4, y: y0 + 11, class: "win-lab" }, `${w12.window_samples} ms · 1 DMD`));
        } else {
          const hann = sig.map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (sig.length - 1)));
          svg.appendChild(s("rect", { x: x(t0), y: y0, width: x(t0 + n) - x(t0), height: rowH - 6, class: "win-box", style: `--c:${repColor(id)}` }));
          svg.appendChild(s("polyline", { points: hann.map((v, i) => `${x(t0 + i * dt).toFixed(1)},${(y0 + rowH - 8 - v * (rowH - 16)).toFixed(1)}`).join(" "), class: "win-hann" }));
          svg.appendChild(s("text", { x: x(t0) + 4, y: y0 + 11, class: "win-lab" }, `Hann · ${b06.bands.map((b) => b.join("–")).join(" · ")} Hz`));
        }
        svg.appendChild(line(y0 - 3));
        if (id === "P17") svg.appendChild(lab);
      });
      for (const ms of [t0, t0 + n / 2, t0 + n]) svg.appendChild(s("text", { x: x(ms), y: H - 6, class: "tick", "text-anchor": "middle" }, `${ms} ms`));
      paint();
      return svg;
    };
    mount(host, draw);
    add(box, add(h("div", { class: "win-ctl" }), play, next, info), host,
      tn("p", { class: "chart-caption" }, T("win_caption", S.rows[0], S.trials[0], dt, nWin, w12.window_samples, b06.bands.length)));
    if (!window.__selftest) requestAnimationFrame(run); else paint();
    box.__step = () => { ui.k = (ui.k + 1) % nWin; paint(); };
    return box;
  }

  // ---- CHG-0044: the six representations as one interactive plate (tab «Representaciones» and step p10).
  // Parameters, dimensions and results come from VIEWER_DATA (RUN-0019's definitions, RUN-0025's hits); the waves are
  // the first sample trial of P01; the bars, links and filtered wave are computed here from that trial as the code does.
  const IG_KIND = (it) => {
    const names = it.steps.map((x) => x.step), dmd = (it.steps.find((x) => x.step === "DynamicModeFeatures") || {}).params;
    return names.includes("BandPass") && dmd ? "bp_dmd" : dmd ? (dmd.aggregate === "concat" ? "dmd_win" : "dmd_whole")
      : names.includes("TangentSpaceCovariance") ? "cov" : names.includes("BandPower") ? "spec" : names.includes("TimeSeriesVector") ? "flat" : null;
  };
  const IG_ORDER = () => [...REP.order].sort(); // the teaching order P01, P06, P11, P12, P17, P19 (colours stay the campaign's)
  const bandTxt = (bs) =>bs.map((b) => b.join("–")).join(" · ");
  function igModel(it, fs) { // what the code computes, built from the run's own step parameters: formula lines and dimensions
    const ch = it.dims_in[0], n = it.dims_in[1], lines = [];
    let dims = null;
    for (const st of it.steps) {
      const p = st.params || {};
      if (st.step === "TimeSeriesVector") { lines.push(`x = vec(Z),  Z ∈ ℝ^(${ch} × ${n})`); dims = [`${ch} × ${n}`, ch * n]; }
      else if (st.step === "BandPower") {
        lines.push(`P_c(f) = 2·|FFT(w_Hann · (z_c − z̄_c))|² / (fs · Σw²)`, `x_c,b = ${p.scale === "log" ? "ln " : ""}Σ_{f ∈ [lo, hi)} P_c(f) · Δf`, `b ∈ { ${bandTxt(p.bands)} } Hz`);
        dims = [`${ch} × ${p.bands.length}`, ch * p.bands.length];
      } else if (st.step === "TangentSpaceCovariance") {
        const a = p.shrinkage;
        lines.push(`Σ = (1/T) · Z̃ Z̃ᵀ,   C = (1 − ${a}) · Σ + ${a} · tr(Σ)/${ch} · I`, `R = exp( (1/N) · Σ_i log C_i ),  i ∈ ${T("ig_train")}`,
          `x = triu( log( R^−½ · C · R^−½ ) ),  ${T("ig_offdiag")} × √2`);
        dims = [`${ch} × (${ch} + 1) / 2`, (ch * (ch + 1)) / 2];
      } else if (st.step === "BandPass") {
        const [lo, hi] = p.band;
        lines.push(p.method === "fft_ideal_zero_padded" ? `z ← IFFT( 1_[${lo}, ${hi}) Hz · FFT( [0_${n} | z | 0_${n}] ) )[${n} : ${2 * n}]` : `z ← IFFT( 1_[${lo}, ${hi}) Hz · FFT(z) )`);
      } else if (st.step === "DynamicModeFeatures") {
        const nw = Math.floor((n - p.window_samples) / p.step_samples) + 1, ms = (k) => Math.round((k * 1000) / fs);
        lines.push(nw > 1 ? T("ig_wins", nw, ms(p.window_samples), ms(p.step_samples)) : T("ig_win1", ms(p.window_samples)),
          `H = Hankel(z, d = ${p.delays}),   H₂ ≈ A · H₁,   rank r = ${p.rank}`,
          `x_c,b${nw > 1 ? ",w" : ""} = Σ_{k : f_k ∈ b} |φ_ck · b_k|²,   f_k = |arg λ_k| · fs / 2π`, `b ∈ { ${bandTxt(p.bands)} } Hz`);
        dims = p.aggregate === "concat" ? [`${ch} × ${p.bands.length} × ${nw}`, ch * p.bands.length * nw] : [`${ch} × ${p.bands.length}`, ch * p.bands.length];
      } else if (st.step !== "Vectorise") lines.push(st.step);
    }
    if (it.standardise !== "none") lines.push(`x ← (x − μ_train) / σ_train   (${it.standardise})`);
    return { lines, dims };
  }
  const igCall = (st) => `${st.step}(${Object.entries(st.params || {}).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(", ")})`;
  let IG_SIG = null;
  function igSignals() { // the first sample trial: P01's z-scored waves and what each representation's code computed for it (cached)
    if (IG_SIG) return IG_SIG;
    const P01 = REP && REP.items[REP.order[0]], S = P01 && P01.sample;
    if (!S || S.kind !== "timeseries" || !S.stride) return null;
    const trial = S.trials[0], fs = (1000 * S.stride) / (S.cols[1] - S.cols[0]), n = P01.dims_in[1];
    const own = (kind) => { // the same trial's features of the first representation of that kind: [names, rows]
      for (const id of REP.order) { const x = REP.items[id], q = x.sample; if (IG_KIND(x) === kind && q && q.trials[0] === trial) return { cols: q.cols, M: q.values[0] }; }
      return null;
    };
    const spec = own("spec"), cov = own("cov"), win = own("dmd_win");
    const K = cov ? Math.min(7, cov.M.length) : 0, links = [];
    if (cov) for (let i = 0; i < K; i++) for (let j = i + 1; j < K; j++) links.push([i, j, cov.M[i][j]]);
    const wp = win ? win.M[0].reduce((acc, v, k) => { const w = +String(win.cols[k]).split("@w")[1]; acc[w] = (acc[w] || 0) + v; return acc; }, []) : null;
    const bpass = (() => { for (const id of REP.order) { const p = (REP.items[id].steps.find((x) => x.step === "BandPass") || {}).params; if (p) return p.band; } return null; })();
    IG_SIG = { X: S.values[0], fs, n, trial, ch: S.rows[0], bars: spec && spec.M[0], bands: spec && spec.cols, cov: cov && cov.M, K, links, winPower: wp, bpass };
    return IG_SIG;
  }
  function igWave(g, v, x, y, w, amp, cls = "ig-wave") { // a polyline of v over [x, x + w], centred on y
    const mx = Math.max(...v.map(Math.abs)) || 1, k = Math.max(1, Math.floor(v.length / Math.max(30, w / 1.5)));
    const pts = [];
    for (let i = 0; i < v.length; i += k) pts.push(`${(x + (i / (v.length - 1)) * w).toFixed(1)},${(y - (v[i] / mx) * amp).toFixed(1)}`);
    g.appendChild(s("polyline", { points: pts.join(" "), class: cls }));
  }
  function igDiagram(g, it, Z, x, y, w, hh) { // the mini-diagram of one representation in the box (x, y, w, hh)
    const kind = IG_KIND(it), mid = y + hh / 2, arrow = (x1, x2, yy) => g.appendChild(s("path", { d: `M${x1},${yy} L${x2},${yy} M${x2 - 4},${yy - 3} L${x2},${yy} L${x2 - 4},${yy + 3}`, class: "ig-arrow" }));
    const dmd = (it.steps.find((q) => q.step === "DynamicModeFeatures") || {}).params;
    g.dataset.kind = kind || "";
    if (kind === "flat") {
      const lw = w * 0.28, rows = 3, rh = hh / (rows + 0.6);
      for (let r = 0; r < rows; r++) igWave(g, Z.X[r], x, y + rh * (r + 0.8), lw, rh * 0.38);
      arrow(x + lw + 4, x + lw + 20, mid);
      const sx = x + lw + 26, sw = w - lw - 26, seg = sw / 4;
      for (let r = 0; r < 3; r++) igWave(g, Z.X[r], sx + r * seg, mid, seg - 2, hh * 0.22, "ig-wave on");
      g.appendChild(s("text", { x: sx + 3 * seg + seg / 2, y: mid + 4, class: "ig-tiny", "text-anchor": "middle" }, "… c29"));
      for (let r = 0; r <= 3; r++) g.appendChild(s("line", { x1: sx + r * seg, x2: sx + r * seg, y1: mid - hh * 0.32, y2: mid + hh * 0.32, class: "ig-sep" }));
      g.appendChild(s("text", { x: sx, y: y + hh - 1, class: "ig-tiny" }, `c1 t1 … c1 t${Z.n} · c2 t1 …`));
    } else if (kind === "spec") {
      const lw = w * 0.3;
      igWave(g, Z.X[0], x, mid, lw, hh * 0.3);
      g.appendChild(s("path", { d: `M${x},${mid + hh * 0.38} Q${x + lw / 2},${y - hh * 0.2} ${x + lw},${mid + hh * 0.38}`, class: "ig-hann" }));
      arrow(x + lw + 4, x + lw + 20, mid);
      const bx = x + lw + 28, bw = w - lw - 28, nb = Z.bars ? Z.bars.length : 6, gap = 3, cw = (bw - gap * (nb - 1)) / nb;
      const lo = Math.min(...(Z.bars || [0])), hi = Math.max(...(Z.bars || [1])), base = y + hh - 11;
      (Z.bars || new Array(nb).fill(1)).forEach((v, i) => {
        const hgt = 6 + ((v - lo) / (hi - lo || 1)) * (hh - 24);
        g.appendChild(s("rect", { x: bx + i * (cw + gap), y: base - hgt, width: cw, height: hgt, rx: 1.5, class: "ig-bar" }));
        if (Z.bands) g.appendChild(s("text", { x: bx + i * (cw + gap) + cw / 2, y: y + hh, class: "ig-tiny", "text-anchor": "middle" }, String(Z.bands[i]).split("-")[0]));
      });
    } else if (kind === "cov" && Z.cov) {
      const r0 = Math.min(hh / 2 - 3, w * 0.15), cx = x + r0 + 2, nodes = [], K = Z.K;
      for (let i = 0; i < K; i++) { const a = (2 * Math.PI * i) / K - Math.PI / 2; nodes.push([cx + r0 * Math.cos(a), mid + r0 * Math.sin(a)]); }
      const big = Math.max(...Z.links.map((q) => Math.abs(q[2]))) || 1, strong = [...Z.links].sort((a, b) => Math.abs(b[2]) - Math.abs(a[2])).slice(0, K + 2);
      for (const [i, j, v] of strong) g.appendChild(s("line", { x1: nodes[i][0], y1: nodes[i][1], x2: nodes[j][0], y2: nodes[j][1], class: "ig-edge", style: `stroke-width:${(0.6 + 2.4 * Math.abs(v) / big).toFixed(2)}` }));
      for (const [px, py] of nodes) g.appendChild(s("circle", { cx: px, cy: py, r: 3, class: "ig-node" }));
      const mx = cx + r0 + 14, ms = Math.min(hh - 8, w * 0.24), c = ms / K, top = Math.max(...Z.cov.slice(0, K).flatMap((r) => r.slice(0, K).map(Math.abs))) || 1;
      arrow(cx + r0 + 2, mx - 2, mid);
      for (let i = 0; i < K; i++) for (let j = 0; j < K; j++) // the first channels' block of log(R^-½ C R^-½): the upper triangle is what the model receives
        g.appendChild(s("rect", { x: mx + j * c, y: mid - ms / 2 + i * c, width: c - 0.5, height: c - 0.5, class: j >= i ? "ig-cell on" : "ig-cell", style: `opacity:${(0.15 + 0.85 * Math.abs(Z.cov[i][j]) / top).toFixed(2)}` }));
      const px = mx + ms + 8, pw = x + w - px;
      if (pw > 30) {
        arrow(mx + ms + 1, px + 4, mid);
        g.appendChild(s("path", { d: `M${px + 6},${mid + hh * 0.3} L${px + pw * 0.35},${mid - hh * 0.32} L${px + pw},${mid - hh * 0.32} L${px + pw * 0.7},${mid + hh * 0.3} Z`, class: "ig-plane" }));
        g.appendChild(s("circle", { cx: px + pw * 0.52, cy: mid, r: 2.6, class: "ig-node" }));
        g.appendChild(s("text", { x: px + pw * 0.52 + 5, y: mid + 4, class: "ig-tiny" }, "R"));
      }
    } else if (kind === "dmd_whole" || kind === "bp_dmd") {
      let wx = x, ww = w, v = Z.X[0];
      if (kind === "bp_dmd") {
        const lw = w * 0.3, fw = Math.min(34, w * 0.14);
        igWave(g, Z.X[0], x, mid, lw, hh * 0.3);
        g.appendChild(s("path", { d: `M${x + lw + 6},${mid - hh * 0.36} L${x + lw + 6 + fw},${mid - hh * 0.14} L${x + lw + 6 + fw},${mid + hh * 0.14} L${x + lw + 6},${mid + hh * 0.36} Z`, class: "ig-filter" }));
        if (Z.bpass) g.appendChild(s("text", { x: x + lw + 6 + fw / 2, y: y + hh, class: "ig-tiny", "text-anchor": "middle" }, `${Z.bpass.join("–")} Hz`));
        wx = x + lw + fw + 14; ww = x + w - wx; // a drawing of a fast oscillation (the band-passed signal itself is not kept by the build)
        v = Array.from({ length: 160 }, (_, i) => Math.sin(i * 1.15) * (0.45 + 0.55 * Math.sin((Math.PI * i) / 159)));
      }
      igWave(g, v, wx, mid + 5, ww, hh * 0.26, "ig-wave on");
      const by = y + 4;
      g.appendChild(s("path", { d: `M${wx},${by + 8} Q${wx},${by} ${wx + 8},${by} L${wx + ww / 2 - 6},${by} L${wx + ww / 2},${by - 4} L${wx + ww / 2 + 6},${by} L${wx + ww - 8},${by} Q${wx + ww},${by} ${wx + ww},${by + 8}`, class: "ig-brace" }));
      if (dmd) g.appendChild(s("text", { x: wx + ww / 2, y: y + hh, class: "ig-tiny", "text-anchor": "middle" }, ww < 130 ? "DMD · λ" : `${Math.round((dmd.window_samples * 1000) / Z.fs)} ms · 1 DMD · λ`));
      for (let k = 1; k <= 3; k++) { const ax = wx + (ww * k) / 4; arrow(ax - 7, ax + 7, by + 7); }
    } else if (kind === "dmd_win") {
      igWave(g, Z.X[0], x, mid + 6, w, hh * 0.24, "ig-wave on");
      const nw = Math.floor((Z.n - dmd.window_samples) / dmd.step_samples) + 1, ww = (dmd.window_samples / Z.n) * w, st = (dmd.step_samples / Z.n) * w;
      const wp = Z.winPower && Z.winPower.length === nw ? Z.winPower : null, top = wp ? Math.max(...wp) || 1 : 1;
      for (let k = 0; k < nw; k++) g.appendChild(s("rect", { x: x + k * st, y: y + 2 + (k % 2) * 7, width: ww, height: 9, rx: 1.5, class: "ig-win", style: wp ? `fill-opacity:${(0.08 + 0.7 * wp[k] / top).toFixed(2)}` : null }));
      g.appendChild(s("text", { x: x + w / 2, y: y + hh, class: "ig-tiny", "text-anchor": "middle" },
        `${nw} × ${Math.round((dmd.window_samples * 1000) / Z.fs)} ms / ${Math.round((dmd.step_samples * 1000) / Z.fs)} ms`));
    }
  }
  const wrapRaw = (text, max, lines) => (HARVEST ? [String(text)] : wrapLines(String(text), max, lines));
  function repInfographic(where) {
    if (!REP) return null;
    const Z = igSignals(), ids = IG_ORDER().filter((id) => IG_KIND(REP.items[id]));
    if (!Z || ids.length !== REP.order.length) return null;
    const ui = keepUi({ sel: REP.order.includes(state.rep) ? state.rep : ids[0] });
    const box = h("div", { class: "rep-ig", translate: "no", "data-where": where, "data-sel": ui.sel });
    const host = h("div", { class: "chart-host" }), panel = h("div", { class: "ig-panel", "aria-live": "polite" });
    let svgRef = null;
    const mark = () => { // the chosen branch: its card and its route lit, the others dimmed
      if (!svgRef) return;
      svgRef.classList.add("has-sel");
      for (const el of svgRef.querySelectorAll("[data-rep]")) { const on = el.dataset.rep === ui.sel; el.classList.toggle("ig-on", on); if (el.matches(".ig-card")) el.setAttribute("aria-pressed", String(on)); }
      const link = svgRef.querySelector(`.ig-link[data-rep="${ui.sel}"]`);
      if (link) link.parentNode.appendChild(link); // the chosen route on top of the others
    };
    const choose = (id) => {
      ui.sel = id; box.dataset.sel = id;
      mark();
      panel.replaceChildren(...igPanel(id));
      panel.dataset.rep = id; panel.style.setProperty("--c", repColor(id));
    };
    const draw = (W) => {
      W = Math.max(300, W);
      const wide = W >= 720, pad = 2, srcW = wide ? Math.min(250, W * 0.25) : W - 2 * pad;
      const cardH = wide ? 92 : 132, gap = wide ? 12 : 12, spine = wide ? 0 : 14;
      const ms = Math.round((Z.n * 1000) / Z.fs);
      const qLines = wrapRaw(T("ig_q", Z.X.length), Math.floor((srcW - 24) / 6.6), 5), tLines = wrapRaw(T("ig_src_t"), Math.floor((srcW - 24) / 7.6), 2);
      const dLines = wrapRaw(T("ig_src_dims", Z.X.length, ms, intL(Z.X.length * Z.n)), Math.floor((srcW - 24) / 6.4), 2);
      const waveN = wide ? 9 : 6, waveH = wide ? 15 : 12;
      const srcH = 14 + tLines.length * 17 + 6 + waveN * waveH + 18 + dLines.length * 15 + 8 + qLines.length * 15 + 10;
      const cardsH = ids.length * cardH + (ids.length - 1) * gap;
      const H = wide ? Math.max(srcH, cardsH) + 2 * pad : srcH + 22 + cardsH + 2 * pad;
      const svg = s("svg", { width: W, height: H, viewBox: `0 0 ${W} ${H}`, class: "svg-chart ig-svg", role: "group", "aria-label": T("ig_title") });
      const sx = pad, sy = wide ? pad + (H - 2 * pad - srcH) / 2 : pad;
      // 1. the common origin: the clean trial, its real waves and the guiding question
      const src = s("g", { class: "ig-src" });
      src.appendChild(s("rect", { x: sx, y: sy, width: srcW, height: srcH, rx: 8, class: "ig-src-box" }));
      let yy = sy + 14;
      tLines.forEach((t) => { yy += 15; src.appendChild(s("text", { x: sx + 12, y: yy, class: "ig-src-t" }, t)); });
      yy += 8;
      for (let r = 0; r < waveN; r++) igWave(src, Z.X[Math.round((r * (Z.X.length - 1)) / (waveN - 1))], sx + 12, yy + waveH * (r + 0.5), srcW - 24, waveH * 0.42);
      yy += waveN * waveH + 14;
      { const t0 = REP.items[REP.order[0]].sample.cols[0]; src.appendChild(s("text", { x: sx + 12, y: yy - 2, class: "ig-tiny" }, `${Z.trial} · ${t0} → ${t0 + ms} ms`)); }
      dLines.forEach((t) => { yy += 15; src.appendChild(s("text", { x: sx + 12, y: yy, class: "ig-src-d" }, t)); });
      yy += 8;
      qLines.forEach((t) => { yy += 15; src.appendChild(s("text", { x: sx + 12, y: yy, class: "ig-q" }, t)); });
      svg.appendChild(src);
      // 2. the six branches: a route from the origin to each card
      const cx0 = wide ? sx + srcW + 64 : pad + spine + 12, cw = W - cx0 - pad, cy0 = wide ? pad + (H - 2 * pad - cardsH) / 2 : sy + srcH + 22;
      const links = s("g", { class: "ig-links" }), cards = s("g", { class: "ig-cards" });
      ids.forEach((id, i) => {
        const it = REP.items[id], y = cy0 + i * (cardH + gap), cyM = y + cardH / 2, c = repColor(id);
        const d = wide ? `M${sx + srcW},${sy + srcH / 2} C${sx + srcW + 40},${sy + srcH / 2} ${cx0 - 40},${cyM} ${cx0},${cyM}`
          : `M${pad + spine},${sy + srcH} L${pad + spine},${cyM - 8} Q${pad + spine},${cyM} ${pad + spine + 8},${cyM} L${cx0},${cyM}`;
        links.appendChild(s("path", { d, class: "ig-link", "data-rep": id, style: `--c:${c}` }));
        const g = s("g", { class: "ig-card", "data-rep": id, tabindex: "0", role: "button", "aria-pressed": "false", style: `--c:${c}`,
          "aria-label": `${id} · ${T(`ig_${id}_t`)} · ${intL(it.dims_out)} · ${T(`ig_${id}_cap`)}` });
        g.appendChild(s("rect", { x: cx0, y, width: cw, height: cardH, rx: 8, class: "ig-card-box" }));
        g.appendChild(s("rect", { x: cx0, y, width: 5, height: cardH, rx: 2, class: "ig-card-edge" }));
        const chipW = 34, tx = cx0 + 14;
        g.appendChild(s("rect", { x: tx, y: y + 10, width: chipW, height: 18, rx: 2, class: "ig-chip" }));
        g.appendChild(s("text", { x: tx + chipW / 2, y: y + 23, class: "ig-chip-t", "text-anchor": "middle" }, id));
        if (wide) {
          const colA = Math.min(230, cw * 0.3), dw = Math.min(250, cw * 0.34), capX = tx + colA + dw + 22, capW = cx0 + cw - capX - 22;
          wrapRaw(T(`ig_${id}_t`), Math.floor((colA - chipW - 10) / 7.2), 2).forEach((t, j) => g.appendChild(s("text", { x: tx + chipW + 8, y: y + 23 + j * 16, class: "ig-title" }, t)));
          g.appendChild(s("text", { x: tx, y: y + cardH - 14, class: "ig-dims" }, intL(it.dims_out)));
          g.appendChild(s("text", { x: tx + 8 + String(intL(it.dims_out)).length * 10.5, y: y + cardH - 14, class: "ig-tiny" }, T("ig_values")));
          const dg = s("g", { class: "ig-diag" });
          igDiagram(dg, it, Z, tx + colA + 6, y + 12, dw, cardH - 24);
          g.appendChild(dg);
          const cl = wrapRaw(T(`ig_${id}_cap`), Math.max(12, Math.floor(capW / 6.4)), 4);
          cl.forEach((t, j) => g.appendChild(s("text", { x: capX, y: y + cardH / 2 - ((cl.length - 1) * 15) / 2 + 4 + j * 15, class: "ig-cap" }, t)));
        } else {
          const dimTxt = intL(it.dims_out), dimW = dimTxt.length * 9.5 + 22;
          wrapRaw(T(`ig_${id}_t`), Math.floor((cw - chipW - 30 - dimW) / 7.2), 1).forEach((t) => g.appendChild(s("text", { x: tx + chipW + 8, y: y + 23, class: "ig-title" }, t)));
          g.appendChild(s("text", { x: cx0 + cw - 22, y: y + 23, class: "ig-dims small", "text-anchor": "end" }, dimTxt));
          const dw = Math.min(190, cw * 0.48), capX = tx + dw + 12, capW = cx0 + cw - capX - 10;
          const dg = s("g", { class: "ig-diag" });
          igDiagram(dg, it, Z, tx, y + 38, dw, cardH - 50);
          g.appendChild(dg);
          const cl = wrapRaw(T(`ig_${id}_cap`), Math.max(10, Math.floor(capW / 6.4)), 5);
          cl.forEach((t, j) => g.appendChild(s("text", { x: capX, y: y + 50 + j * 14, class: "ig-cap" }, t)));
        }
        const pick1 = () => choose(id);
        g.addEventListener("click", pick1);
        g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick1(); } });
        cards.appendChild(g);
      });
      svg.appendChild(links); svg.appendChild(cards);
      svgRef = svg;
      mark();
      return svg;
    };
    mount(host, draw);
    choose(ui.sel);
    add(box, tn("p", { class: "ig-hint" }, T("ig_hint")), host,
      add(h("div", { class: "ig-panel-wrap" }), add(h("div", { class: "sec-head ig-ph" }), tn("h4", {}, T("ig_panel_t")), helpBtn("rep_ig_panel")), panel),
      tn("p", { class: "chart-caption" }, T("ig_caption", Z.trial, REP.items[REP.order[0]].sample.stride, Z.ch)));
    return box;
  }
  function igPanel(id) {
    const it = REP.items[id], M = igModel(it, (igSignals() || { fs: 1000 }).fs), A = it.metrics.accept_all, vs = it.metrics.vs_p01;
    const bb = BB && BB.reps.includes(id) ? BB : null;
    const hits = bb ? bb.seeds.map((sd) => bb.own[id][String(sd)].hits) : null, bf = bb ? bb.own[id][String(bb.seeds[0])].features : null;
    const col = (cls, head, body) => add(h("div", { class: `ig-col ${cls}` }), tn("h5", {}, head), tn("p", {}, body));
    const rows = [
      [T("ig_res_pr"), T("ig_res_pr_how", it.blocks.length, it.seeds.length), statTxt(A), id === REP.order[0] ? T("ig_ref") : T("ig_vs", sgnL(vs.pp), sgnL(vs.ci[0]), sgnL(vs.ci[1]))],
      [T("ig_res_bci"), T("ig_res_bci_how", hits ? hits.length : 0), hits ? `${hits.join(" · ")} / 100 (${pct(hits.reduce((a, b) => a + b, 0) / (100 * hits.length))})` : "—", bf ? T("ig_bci_dims", intL(bf)) : "—"],
    ];
    const tbl = add(h("table", { class: "ig-res-t" }), add(h("tbody"), rows.map((r) => add(h("tr"), r.map((c, j) => tn(j ? "td" : "th", j ? {} : { scope: "row" }, c))))));
    return [
      add(h("div", { class: "ig-head" }), tn("span", { class: "rep-chip big", style: `--c:${repColor(id)}` }, id), tn("b", {}, repName(id)),
        tn("span", { class: "ig-dimline" }, `${M.dims ? M.dims[0] : "?"} = ${intL(it.dims_out)}`)),
      add(h("p", { class: "ig-one" }), tn("b", {}, `${T("ig_one_h")} `), tn("span", {}, T(`ig_${id}_one`))),
      add(h("div", { class: "ig-gl" }), col("gain", `＋ ${T("ig_gain_h")}`, T(`ig_${id}_gain`)), col("loss", `− ${T("ig_loss_h")}`, T(`ig_${id}_loss`))),
      add(h("div", { class: "ig-f" }), tn("h5", {}, T("ig_formula_h")),
        add(h("ul", { class: "ig-math" }), M.lines.map((l) => tn("li", {}, l))),
        add(h("div", { class: "ig-calls" }), it.steps.map((st) => tn("code", {}, igCall(st)))),
        tn("p", { class: "legend small" }, T("ig_src_code", REP.campaign.commit, REP.campaign.record))),
      add(h("div", { class: "ig-res" }), add(h("div", { class: "sec-head" }), tn("h5", {}, T("ig_res_h")), helpBtn("rep_ig_res")), tbl,
        tn("p", { class: "legend small" }, T("ig_res_note"))),
      add(h("div", { class: "elem-go" }),
        btn(esc(T("ig_go_cmp")), openCmp, "btn btn-small btn-accent", { "data-ig-cmp": "1" }),
        btn(esc(T("ig_go_rep", id)), () => openRep(id), "btn btn-small", { "data-ig-rep": id })),
    ];
  }

  // ---- media of a step or a tab (content.toml [[media]])
  const mediaFor =(target) => (D.media || []).filter((m) => m.targets.includes(target));
  function mediaBlock(m) {
    const fig = h("figure", { class: "media", "data-kind": "media", "data-media": m.id, translate: "no" });
    if (m.kind === "video") fig.appendChild(h("video", { src: m.src, autoplay: "", loop: "", muted: "", playsinline: "", preload: "metadata", "aria-label": pick(m.caption) }));
    else fig.appendChild(h("img", { src: m.src_dark && isDark() ? m.src_dark : m.src, "data-light": m.src, "data-dark": m.src_dark || null, alt: pick(m.caption), loading: "lazy", decoding: "async" }));
    const v = $("video", fig);
    if (v) { v.muted = true; if (REDUCED) { v.removeAttribute("autoplay"); v.controls = true; } }
    fig.appendChild(tn("figcaption", { class: "chart-caption" }, pick(m.caption)));
    return fig;
  }

  // ---- "simulate one trial" in a model's architecture: the stored prediction of the first sample test trial travels
  // through the parts of the drawing, ending in its class probabilities and, as an illustration, 1 − p̂(true class)
  function simButton(A, box) {
    const ex = ((A.parts.find((p) => p.id === "out") || {}).data || {}).example;
    const S = REP && REP.items[REP.order[0]] && REP.items[REP.order[0]].sample;
    if (!ex || !ex.p) return null;
    // the true class of that trial: same trial number and, when the example names it, the same session (day295)
    const ti = S ? S.trials.findIndex((t, i) => t.endsWith(ex.trial) && (!ex.recording || ex.recording.includes(`ses-${S.sessions[i]}_`))) : -1;
    const truth = ti >= 0 ? S.labels[ti] : null;
    const parts = A.parts.filter((p) => p.id !== "hp");
    const cap = tn("div", { class: "sim-cap", "aria-live": "polite" }, "");
    const b = h("button", { type: "button", class: "btn btn-small btn-accent sim-btn" }, `▶ ${esc(T("sim_btn"))}`);
    let timer = null;
    const show = (i) => {
      $$(".apart", box).forEach((g) => g.classList.toggle("sim", i < parts.length && g.dataset.part === parts[i].id));
      if (i < parts.length) { cap.textContent = T("sim_step", i + 1, parts.length, parts[i].label || parts[i].id, parts[i].sub || ""); box.dataset.sim = String(i); return; }
      const fmt3 = (v) => Number(v).toFixed(3);
      const k = truth ? ex.classes.indexOf(truth) : -1;
      cap.textContent = T("sim_final", ex.trial, ex.classes.map((c, j) => `p̂(${c}) = ${fmt3(ex.p[j])}`).join(" · "), ex.predicted) +
        (k >= 0 ? ` ${T("sim_ih", truth, fmt3(1 - ex.p[k]))}` : "");
      box.dataset.sim = "done";
    };
    b.addEventListener("click", () => {
      clearInterval(timer);
      if (window.__selftest || REDUCED) { show(parts.length); return; }
      let i = 0; show(0);
      timer = setInterval(() => { i += 1; show(i); if (i >= parts.length) clearInterval(timer); }, 850);
    });
    return add(h("div", { class: "sim", translate: "no" }), b, cap);
  }

  // ---- a step in two columns: the visual canvas on the left, a compact inspector with tabs on the right
  const INSP = ["sum", "data", "code", "refs", "audit", "r4"];
  function inspector(sid, panes) {
    const ui = keepUi({ tab: "sum" });
    if (inspRestore && inspRestore.sid === sid) ui.tab = inspRestore.tab;
    inspRestore = null;
    const tabs = INSP.filter((k) => panes[k] && panes[k].length);
    if (!tabs.includes(ui.tab)) ui.tab = tabs[0];
    const bar = h("div", { class: "insp-tabs", role: "tablist", "aria-label": T("insp_label"), translate: "no" });
    const box = add(h("div", { class: "inspector", "data-tab": ui.tab }), bar);
    const pans = {};
    const sel = (k) => {
      ui.tab = k; box.dataset.tab = k;
      tabs.forEach((x) => { const t = $(`#insp-${sid}-${x}`, box); t.setAttribute("aria-selected", String(x === k)); t.tabIndex = x === k ? 0 : -1; pans[x].hidden = x !== k; });
    };
    tabs.forEach((k, i) => {
      const n = k === "refs" ? $$(".ref-card", panes[k][0]).length : null;
      const t = h("button", { type: "button", role: "tab", class: "insp-tab", id: `insp-${sid}-${k}`, "data-tab": k, "aria-controls": `insp-${sid}-${k}-p` });
      t.textContent = n ? T(`insp_${k}_n`, n) : T(`insp_${k}`);
      t.addEventListener("click", () => sel(k));
      t.addEventListener("keydown", (e) => { const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return; e.preventDefault(); const nx = tabs[(i + d + tabs.length) % tabs.length]; sel(nx); $(`#insp-${sid}-${nx}`, box).focus(); });
      bar.appendChild(t);
      const p = add(h("div", { class: "insp-panel", role: "tabpanel", id: `insp-${sid}-${k}-p`, "aria-labelledby": `insp-${sid}-${k}`, "data-tab": k }), panes[k]);
      pans[k] = p;
      box.appendChild(p);
    });
    // the drawers live open inside their tab (their summary becomes the tab)
    $$("details.drawer", box).forEach((d) => { if (d.parentElement && d.parentElement.classList.contains("insp-panel")) { d.open = true; d.classList.add("in-tab"); } });
    sel(ui.tab);
    return box;
  }
  // CHG-0031: the views of the synthesis mode besides the elements: the comparison, the baseline length and the 21 runs
  const BL = D.baseline || null, CP = D.campaigns || null;
  const PR = D.pressing_results || null, PR_VIEW = "pressing-results"; // CHG-0047
  const VIEWS = [...(REP ? ["cmp"] : []), ...(PR ? [PR_VIEW] : []), ...(BL ? ["baseline"] : []), ...(CP ? ["campaigns"] : [])];
  const viewTitle = (v) => (v === "cmp" ? T("cmp_title") : v === PR_VIEW ? T("pr_title") : v === "baseline" ? T("lb_title") : T("cp_title", CP ? CP.n_runs : ""));
  // ------------------------------------------------------------------ CHG-0028: one navigation bar, a linear walk-through, cross-links
  // Two modes in one bar: 1. the walk-through of the pipeline (home and the five blocks) and 2. the synthesis (the five
  // elements of the study and the comparison). Each level's active tab merges with the level below it: the mode with
  // its row of tabs, the tab with the sheet that holds the page.
  const synthMode = () => !!state.elem || VIEWS.includes(state.view);
  function renderNav() {
    const nav = $("#nav"), synth = synthMode(), home = !synth && !state.block && !state.debug;
    nav.innerHTML = "";
    nav.dataset.mode = synth ? "synth" : home ? "home" : "tour";
    nav.setAttribute("aria-label", T("nav_label"));
    const tabBtn = (attrs, kids, on, go) => add(h("button", { type: "button", role: "tab", "aria-selected": String(on), tabindex: on ? "0" : "-1", ...attrs, on: { click: go } }), kids);
    // CHG-0028: Home is a root tab of its own, beside the two modes, with no row of tabs under it
    const modes = add(h("div", { class: "nav-modes", role: "tablist", "aria-label": T("nav_label") }),
      tabBtn({ class: "nav-mode nav-home", "data-mode": "home" }, [tn("span", {}, T("nav_home"))], home, overview),
      tabBtn({ class: "nav-mode", "data-mode": "tour" }, [tn("span", {}, T("nav_mode_tour"))], !synth && !home, () => {
        if (!synth && !home) return;
        const l = state.lastTour; // back to where the reader left the walk-through; from Home, the first block
        if (l && l.step) selectStep(l.step); else if (l && l.block) openBlock(l.block); else openBlock(D.blocks[0].id);
      }),
      D.elements || VIEWS.length ? tabBtn({ class: "nav-mode", "data-mode": "synth" }, [tn("span", {}, T("nav_mode_synth"))], synth, () => {
        if (synth) return;
        if (D.elements) openElem(state.lastElem || ELEMS[0], false); else openView(VIEWS[0]);
      }) : null);
    const tabs = h("div", { class: "nav-tabs", role: "tablist", "aria-label": T(synth ? "nav_elems" : "nav_blocks") });
    const num = (i) => tn("span", { class: "bn" }, String(i));
    if (altDs()) { // CHG-0032 / CHG-0033: the dataset's own pages (Synth-E2E, BCI III); the five blocks keep their names and order
      const shome = state.sb === "home";
      nav.dataset.mode = shome ? "home" : "tour";
      const sm = add(h("div", { class: "nav-modes", role: "tablist", "aria-label": T("nav_label") }),
        tabBtn({ class: "nav-mode nav-home", "data-mode": "home" }, [tn("span", {}, T(dsK("page_home")))], shome, () => syGo("home")),
        tabBtn({ class: "nav-mode", "data-mode": "tour" }, [tn("span", {}, T(dsK("nav_mode")))], !shome, () => { if (shome) syGo(SY_BLOCKS[0]); }));
      const st = h("div", { class: "nav-tabs", role: "tablist", "aria-label": T("nav_blocks") });
      SY_BLOCKS.forEach((b, i) => st.appendChild(tabBtn({ class: "nav-tab", "data-tab": `sy-${b}`, "data-sb": b }, [num(i + 1), tn("span", {}, trString(blockOf[b].title))], state.sb === b, () => syGo(b))));
      st.appendChild(tabBtn({ class: "nav-tab", "data-tab": "sy-cmp", "data-sb": "cmp" }, [tn("span", {}, T(dsK("nav_cmp")))], state.sb === "cmp", () => syGo("cmp")));
      nav.appendChild(add(h("div", { class: "nav-in" }), sm, shome ? null : st));
      return;
    }
    if (!synth) {
      D.blocks.forEach((b, i) => tabs.appendChild(tabBtn({ class: "nav-tab", "data-tab": b.id, "data-block": b.id }, [num(i + 1), tn("span", {}, trString(b.title))], state.block === b.id, () => openBlock(b.id))));
    } else {
      if (D.elements) ELEMS.forEach((id, i) => tabs.appendChild(tabBtn({ class: "nav-tab elem-tab", "data-tab": id, "data-elem": id, id: `elem-tab-${id}`, "aria-controls": "elem-panel" },
        [num(i + 1), tn("span", {}, T(`el_tab_${ekey(id)}`))], state.elem === id, () => openElem(id, false))));
      if (REP && filterOn()) tabs.appendChild(tabBtn({ class: "nav-tab", "data-tab": "cmp" }, [tn("span", {}, T("nav_cmp"))], state.view === "cmp", openCmp));
      if (PR) tabs.appendChild(tabBtn({ class: "nav-tab", "data-tab": PR_VIEW }, [tn("span", {}, T("nav_pr"))], state.view === PR_VIEW, () => openPr())); // CHG-0047
      if (BL) tabs.appendChild(tabBtn({ class: "nav-tab", "data-tab": "baseline" }, [tn("span", {}, T("nav_baseline"))], state.view === "baseline", () => openView("baseline")));
      if (CP) tabs.appendChild(tabBtn({ class: "nav-tab", "data-tab": "campaigns" }, [tn("span", {}, T("nav_campaigns", CP.n_runs))], state.view === "campaigns", () => openView("campaigns")));
    }
    // arrow keys move between the tabs of a row (WAI-ARIA tabs pattern); Alt + arrows belong to the walk-through
    for (const list of [modes, tabs]) list.addEventListener("keydown", (e) => {
      const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!d || e.altKey) return;
      const bs = $$("[role=tab]", list), i = bs.indexOf(document.activeElement);
      if (i < 0) return;
      e.preventDefault();
      const nx = bs[(i + d + bs.length) % bs.length], sel = nx.dataset.tab ? `[data-tab="${nx.dataset.tab}"]` : `[data-mode="${nx.dataset.mode}"]`;
      nx.click();
      const again = $(`#nav ${sel}`); if (again) again.focus();
    });
    nav.appendChild(add(h("div", { class: "nav-in" }), modes, home ? null : tabs));
  }

  // the canonical order: home, every step of blocks 1 to 5 in the order of execution, then the views of the synthesis
  const TOUR = ["home", ...ORDER, ...VIEWS];
  const PATH_OF = {}; // step → [block index, path index]
  D.blocks.forEach((b, bi) => b.paths.forEach((p, pi) => p.steps.forEach((sid) => { PATH_OF[sid] = [bi, pi]; })));
  function tourIndex() { // the position in TOUR; a block opened without a step sits just before the block's first step
    if (state.debug || state.elem || altDs()) return null;
    if (VIEWS.includes(state.view)) return TOUR.indexOf(state.view);
    if (state.step) return TOUR.indexOf(state.step);
    if (state.block) return TOUR.indexOf(blockOf[state.block].paths[0].steps[0]) - 0.5;
    return 0;
  }
  function tourGo(k) {
    const id = TOUR[k];
    if (id === "home") overview(); else if (VIEWS.includes(id)) openView(id); else if (id) selectStep(id, { from: "tour" });
  }
  const stTitle = (sid) => trString(D.steps[sid].title);
  function tourPos(pos) {
    if (pos === null) return "";
    if (pos === 0) return T("tour_pos_home", ORDER.length, D.blocks.length);
    if (VIEWS.includes(TOUR[pos])) return pos === TOUR.length - 1 ? T("tour_pos_end") : T("tour_pos_synth", VIEWS.indexOf(TOUR[pos]) + 1, VIEWS.length);
    if (!Number.isInteger(pos)) {
      const b = blockOf[state.block], first = ORDER.indexOf(b.paths[0].steps[0]) + 1, n = b.paths.reduce((a, p) => a + p.steps.length, 0);
      return T("tour_pos_block", D.blocks.indexOf(b) + 1, D.blocks.length, first, first + n - 1, ORDER.length);
    }
    const [bi] = PATH_OF[TOUR[pos]];
    return T("tour_pos", pos, ORDER.length, `${bi + 1} · ${trString(D.blocks[bi].title)}`);
  }
  function nextLabel(pos, k) { // says when the next step opens a new path or the next block
    const id = TOUR[k];
    if (VIEWS.includes(id)) return T("tour_next", viewTitle(id));
    if (pos === 0) return T("tour_start", stTitle(id));
    const [bi, pi] = PATH_OF[id], b = D.blocks[bi];
    if (Number.isInteger(pos) && b.paths[0].steps[0] === id) return T("tour_next_block", bi + 1, trString(b.title), stTitle(id));
    if (pi > 0 && b.paths[pi].steps[0] === id) return T("tour_next_path", pi + 1, trString(b.paths[pi].title), stTitle(id));
    return T("tour_next", stTitle(id));
  }
  function tourBar(compact = false) { // ← previous · position · next → (amber); the last page leads back home: no dead end
    const pos = tourIndex();
    if (pos === null) return null;
    const pk = Number.isInteger(pos) ? pos - 1 : Math.floor(pos), nk = Number.isInteger(pos) ? pos + 1 : Math.ceil(pos);
    const bar = h("nav", { class: "tour " + (compact ? "compact" : "foot"), "aria-label": T("tour_label"), title: T("tour_keys"), translate: "no" });
    let prev = h("span");
    if (pk >= 0) { prev = btn("", () => tourGo(pk), "btn btn-small tour-prev", { "data-tour": "prev" }); prev.textContent = T("tour_prev", TOUR[pk] === "home" ? T("nav_home") : VIEWS.includes(TOUR[pk]) ? viewTitle(TOUR[pk]) : stTitle(TOUR[pk])); }
    const next = nk < TOUR.length ? btn("", () => tourGo(nk), "btn tour-next", { "data-tour": "next" }) : btn("", overview, "btn tour-next", { "data-tour": "restart" });
    next.textContent = nk < TOUR.length ? nextLabel(pos, nk) : T("tour_restart");
    return add(bar, prev, compact ? null : tn("span", { class: "tour-pos", "data-tour": "pos" }, tourPos(pos)), next);
  }

  // cross-links between a step and its sheet of the elements of the study, both ways, back to the same place
  const ELEM_OF = (sid) => (sid === BAT_STEP ? "representaciones" : sid === "r4" ? "modelos-ih" : { carga: "datos", pre: "preprocesado", train: "modelos-ih", eval: "metricas", res: "metricas" }[D.steps[sid].block] || null);
  let inspRestore = null; // the inspector tab to show again when the reader comes back to a step
  function xlinks(sid) {
    const box = h("div", { class: "xlinks", translate: "no" }), bk = state.back;
    if (sid) {
      if (bk && bk.elem) { const b = btn("", () => openElem(bk.elem, false, null, bk.y), "btn btn-small", { "data-xlink": "back" }); b.textContent = T("x_back_elem", T(`el_tab_${ekey(bk.elem)}`)); box.appendChild(b); }
      const e = D.elements ? ELEM_OF(sid) : null;
      if (e) {
        const b = btn("", () => {
          const insp = $("#detail .inspector");
          openElem(e, false, { step: sid, y: window.scrollY, tab: insp ? insp.dataset.tab : null });
          if (!window.__selftest) window.scrollTo(0, 0);
        }, "btn btn-small btn-accent", { "data-xlink": "elem", "data-elem": e });
        b.textContent = T("x_elem", T(`el_tab_${ekey(e)}`));
        box.appendChild(b);
      }
      if (sid === "p2" && BL) { const b = btn("", () => openView("baseline"), "btn btn-small btn-accent", { "data-xlink": "baseline" }); b.textContent = T("x_baseline"); box.appendChild(b); }
    } else if (bk && bk.step) {
      const b = btn("", () => { inspRestore = bk.tab ? { sid: bk.step, tab: bk.tab } : null; selectStep(bk.step, { from: "back", y: bk.y }); }, "btn btn-small btn-accent", { "data-xlink": "back", "data-step": bk.step });
      b.textContent = T("x_back_step", stTitle(bk.step));
      box.appendChild(b);
    }
    return box.children.length ? box : null;
  }

  function rvSection(title, helpKey, kids) { // inside the pipeline the sections are not numbered (the numbers belonged to the old separate view)
    return add(h("section", { class: "rv-sec" }), add(h("div", { class: "sec-head" }), tn("h3", {}, String(title).replace(/^\s*\d+\s*·\s*/, "")), helpBtn(helpKey)), kids);
  }
  const kvTable = (rows) => add(h("table", { class: "kv-table" }), add(h("tbody"), rows.map(([k, v]) => add(h("tr"), tn("th", {}, k), add(h("td"), v instanceof Node ? v : tn("span", {}, String(v)))))));
  const codeTxt = (v) => tn("code", {}, typeof v === "string" ? v : JSON.stringify(v));
  function heatScale(S, values) {
    // the colour encodes, per matrix, either the signed value (z and tangent matrices) or each column normalised across channels
    const all = S.values.flat(2).filter(Number.isFinite);
    if (S.kind !== "features") { const m = Math.max(1e-12, ...all.map(Math.abs)); return () => (v) => v / m; }
    const tf = S.unit.startsWith("|") ? (v) => Math.log10(Math.max(v, 1e-30)) : (v) => v;
    return (j) => {
      const col = values.map((r) => tf(r[j]));
      const mu = col.reduce((a, b) => a + b, 0) / col.length, sd = Math.sqrt(col.reduce((a, b) => a + (b - mu) ** 2, 0) / col.length) || 1;
      return (v) => (tf(v) - mu) / (2.5 * sd);
    };
  }
  function heatmap(S, k, W) {
    const M = S.values[k], rows = S.rows, cols = S.cols, nr = rows.length, nc = cols.length;
    const left = 46, top = 8, cw = Math.max(3, Math.min(26, (W - left - 8) / nc)), ch = Math.max(8, Math.min(14, cw * 1.2));
    const bottom = nc <= 12 ? 70 : 34, Wd = left + cw * nc + 8, H = top + ch * nr + bottom;
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "rv-heat", role: "img", "aria-label": `${S.trials[k]}` });
    const color = diverging(), scaleOf = heatScale(S, M);
    for (let j = 0; j < nc; j++) {
      const f = scaleOf(j);
      for (let i = 0; i < nr; i++) {
        const v = M[i][j], [r, g, b] = color(f(v));
        const cell = s("rect", { x: left + j * cw, y: top + i * ch, width: Math.max(1, cw - 0.4), height: ch - 0.4, fill: `rgb(${r},${g},${b})`, class: "cell" });
        cell.addEventListener("pointermove", (ev) => showTip(ev, `${rows[i]} · ${cols[j]}`, [[S.unit, String(v)]]));
        cell.addEventListener("pointerleave", hideTip);
        svg.appendChild(cell);
      }
    }
    rows.forEach((r, i) => { if (nr <= 30 && (i % (ch < 10 ? 2 : 1) === 0)) svg.appendChild(s("text", { x: left - 4, y: top + i * ch + ch * 0.8, class: "hm-lab", "text-anchor": "end" }, r)); });
    const every = Math.max(1, Math.ceil(nc / Math.max(1, Math.floor((cw * nc) / 46))));
    cols.forEach((c, j) => {
      if (j % every) return;
      const x = left + j * cw + cw / 2, y = top + nr * ch + 10;
      svg.appendChild(s("text", nc <= 12 ? { x, y, class: "hm-lab", transform: `rotate(40 ${x} ${y})` } : { x, y: y + 2, class: "hm-lab", "text-anchor": "middle" }, String(c)));
    });
    return svg;
  }
  function sampleBlock(it) {
    const S = it.sample, box = h("div", { class: "rv-sample", translate: "no" });
    if (!S) return box;
    const ui = keepUi({ k: 0 });
    const chips = h("div", { class: "chips", role: "radiogroup" });
    const host = h("div", { class: "rv-heat-host" });
    const info = h("div", { class: "rv-trial" });
    const paint = () => {
      $$(".chip", chips).forEach((c, i) => c.setAttribute("aria-checked", String(i === ui.k)));
      info.textContent = `${T("trial")} ${S.trials[ui.k]} · ${T("session")} ${S.sessions[ui.k]} · ${T("class")} ${S.labels[ui.k]}`;
      host.dataset.trial = S.trials[ui.k];
      host.innerHTML = "";
      host.appendChild(heatmap(S, ui.k, Math.max(280, host.clientWidth || 640)));
    };
    S.trials.forEach((t, i) => chips.appendChild(h("button", { type: "button", class: "chip", role: "radio", "data-trial": t, "aria-checked": "false", on: { click: () => { ui.k = i; paint(); } } }, esc(t))));
    add(box, add(h("div", { class: "rv-sample-head" }), tn("span", { class: "muted" }, `${T("trial")}:`), chips), info, host);
    mounted.push({ host, draw: () => { paint(); return host.firstChild || document.createTextNode(""); } });
    requestAnimationFrame(paint);
    const note = S.kind === "timeseries" ? T("sample_note_ts") : S.kind === "matrix" ? T("sample_note_mat", intL(S.vector_len)) : T("sample_note_feat", intL(S.vector_len));
    add(box, tn("p", { class: "chart-caption" }, note), tn("p", { class: "chart-caption muted" }, T("sample_source")));
    add(box, add(h("div", { class: "hm-legend" }), tn("span", {}, T(S.kind === "features" ? "heat_feat" : "heat_signed")), h("span", { class: "hm-bar" })));
    return box;
  }
  function curveChart(ids, focus, W) {
    // accuracy on accepted trials against coverage; one line per representation (mean over runs, ± SD bars when n ≥ 2)
    const pad = { l: 46, r: 12, t: 10, b: 38 }, H = 260, Wd = Math.max(280, W);
    const pts = ids.map((id) => REP.items[id].metrics.curve.filter((c) => c.coverage.n && c.accuracy.n).map((c) => ({ x: c.coverage.mean, y: c.accuracy.mean, sd: c.accuracy.sd, n: c.accuracy.n })));
    const ys = pts.flat().flatMap((p) => [p.y - (p.sd || 0), p.y + (p.sd || 0)]).concat([0.5]);
    const y0 = Math.max(0, Math.floor((Math.min(...ys) - 0.02) * 20) / 20), y1 = Math.min(1, Math.ceil((Math.max(...ys) + 0.02) * 20) / 20);
    const X = scale(0, 100, pad.l, Wd - pad.r), Y = scale(y0, y1, H - pad.b, pad.t);
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart cmp-curve", role: "img", "aria-label": T("curve_title") });
    ticks(y0, y1, 5).forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: Wd - pad.r, y1: Y(v), y2: Y(v), class: "grid" })); svg.appendChild(s("text", { x: pad.l - 6, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, `${Math.round(v * 100)}`)); });
    [0, 25, 50, 75, 100].forEach((v) => svg.appendChild(s("text", { x: X(v), y: H - pad.b + 16, class: "tick", "text-anchor": "middle" }, `${v}`)));
    svg.appendChild(s("line", { x1: pad.l, x2: Wd - pad.r, y1: Y(0.5), y2: Y(0.5), class: "chance" }));
    svg.appendChild(s("text", { x: Wd - pad.r, y: Y(0.5) - 4, class: "tick", "text-anchor": "end" }, T("chance")));
    svg.appendChild(s("text", { x: (pad.l + Wd - pad.r) / 2, y: H - 4, class: "axis-title", "text-anchor": "middle" }, T("curve_x")));
    svg.appendChild(s("text", { x: 12, y: (pad.t + H - pad.b) / 2, class: "axis-title", "text-anchor": "middle", transform: `rotate(-90 12 ${(pad.t + H - pad.b) / 2})` }, `${T("curve_y")} (%)`));
    ids.forEach((id, k) => {
      const P = pts[k].slice().sort((a, b) => a.x - b.x), dim = focus && focus !== id;
      const g = s("g", { class: "cgroup" + (dim ? " dim" : ""), "data-rep": id, style: `--c:${repColor(id)}` });
      g.appendChild(s("path", { d: P.map((p, i) => `${i ? "L" : "M"}${X(p.x)},${Y(p.y)}`).join(" "), class: "cline" }));
      P.forEach((p) => {
        if (p.n >= 2 && p.sd != null) g.appendChild(s("line", { x1: X(p.x), x2: X(p.x), y1: Y(p.y - p.sd), y2: Y(p.y + p.sd), class: "cerr" }));
        const dot = s("circle", { cx: X(p.x), cy: Y(p.y), r: dim ? 2.5 : 3.5, class: "cdot" });
        dot.addEventListener("pointermove", (ev) => showTip(ev, `${id} · ${repName(id)}`, [[T("curve_x"), `${numL(p.x, 1)} %`], [T("curve_y"), p.n >= 2 ? `${pct(p.y)} ± ${pct(p.sd)}` : pct(p.y)], ["n", String(p.n)]], ));
        dot.addEventListener("pointerleave", hideTip);
        g.appendChild(dot);
      });
      svg.appendChild(g);
    });
    return svg;
  }
  function barsChart(ids, W) {
    const pad = { l: 46, r: 10, t: 10, b: 28 }, H = 220, Wd = Math.max(280, W);
    const st = ids.map((id) => REP.items[id].metrics.accept_all);
    const ys = st.flatMap((m) => m.values.concat([m.mean + (m.sd || 0), m.mean - (m.sd || 0)])).concat([0.5]);
    const y0 = Math.max(0, Math.floor((Math.min(...ys) - 0.02) * 20) / 20), y1 = Math.min(1, Math.ceil((Math.max(...ys) + 0.02) * 20) / 20);
    const Y = scale(y0, y1, H - pad.b, pad.t), bw = (Wd - pad.l - pad.r) / ids.length;
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart cmp-bars", role: "img", "aria-label": T("bars_title") });
    ticks(y0, y1, 4).forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: Wd - pad.r, y1: Y(v), y2: Y(v), class: "grid" })); svg.appendChild(s("text", { x: pad.l - 6, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, `${Math.round(v * 100)}`)); });
    ids.forEach((id, k) => {
      const m = st[k], x = pad.l + k * bw + bw * 0.2, w = bw * 0.6;
      const g = s("g", { "data-rep": id, style: `--c:${repColor(id)}`, class: "bgroup" });
      g.appendChild(s("rect", { x, y: Y(m.mean), width: w, height: Math.max(0, Y(y0) - Y(m.mean)), class: "bar", rx: 3 }));
      if (m.n >= 2 && m.sd != null) g.appendChild(s("line", { x1: x + w / 2, x2: x + w / 2, y1: Y(m.mean - m.sd), y2: Y(m.mean + m.sd), class: "berr" }));
      m.values.forEach((v, i) => g.appendChild(s("circle", { cx: x + w / 2 + (i - (m.values.length - 1) / 2) * 6, cy: Y(v), r: 2.6, class: "bdot" })));
      g.appendChild(s("text", { x: x + w / 2, y: H - pad.b + 16, class: "tick", "text-anchor": "middle" }, id));
      g.addEventListener("pointermove", (ev) => showTip(ev, `${id} · ${repName(id)}`, [[T("m_accept_all"), statTxt(m)], [T("m_n"), String(m.n)]]));
      g.addEventListener("pointerleave", hideTip);
      svg.appendChild(g);
    });
    svg.appendChild(s("line", { x1: pad.l, x2: Wd - pad.r, y1: Y(0.5), y2: Y(0.5), class: "chance" }));
    return svg;
  }
  function costBars(ids) {
    const box = h("div", { class: "cost", translate: "no" });
    const dmax = Math.log10(Math.max(...ids.map((id) => REP.items[id].dims_out || 1)) * 1.2), mmax = Math.max(...ids.map((id) => REP.items[id].metrics.minutes.mean || 0)) || 1;
    ids.forEach((id) => {
      const it = REP.items[id], m = it.metrics.minutes;
      box.appendChild(add(h("div", { class: "cost-row", "data-rep": id, style: `--c:${repColor(id)}` }), tn("span", { class: "rep-chip", style: `--c:${repColor(id)}` }, id),
        add(h("div", { class: "cost-bars" }),
          add(h("div", { class: "cb" }), h("span", { class: "cb-bar", style: `width:${Math.max(2, (100 * Math.log10(Math.max(1, it.dims_out))) / dmax)}%` }), tn("span", { class: "cb-v" }, `${intL(it.dims_out)} ${T("features")}`)),
          add(h("div", { class: "cb" }), h("span", { class: "cb-bar alt", style: `width:${Math.max(2, (100 * (m.mean || 0)) / mmax)}%` }), tn("span", { class: "cb-v" }, `${statTxt(m, (v) => numL(v, 1))} min`)))));
    });
    return box;
  }
  function chartFigure(title, helpKey, draw, extra) {
    const fig = h("figure", { class: "chart", translate: "no" });
    fig.appendChild(add(h("figcaption", { class: "chart-title" }), tn("span", {}, title), helpBtn(helpKey)));
    const host = h("div", { class: "chart-host" });
    fig.appendChild(host);
    if (extra) add(fig, extra);
    mount(host, draw);
    return fig;
  }
  const repLegend = (ids) => add(h("div", { class: "legend-row" }), ids.map((id) => add(h("span", { class: "lg" }), h("span", { class: "lg-key line", style: `--c:${repColor(id)}` }), tn("span", {}, `${id} · ${repName(id)}`))));
  function runsTable(it) {
    const head = [T("h_run"), T("h_record"), T("h_block"), T("h_seed"), T("h_config"), T("m_minutes"), T("m_accept_all")];
    return add(h("div", { class: "table-wrap rv-runs" }), add(h("table"),
      add(h("thead"), add(h("tr"), head.map((x) => tn("th", {}, x)))),
      add(h("tbody"), it.runs.map((r) => add(h("tr"), tn("td", {}, r.run_id), tn("td", {}, r.record || "—"), tn("td", {}, String(r.block)), tn("td", {}, String(r.seed)), tn("td", {}, r.config), tn("td", {}, numL(r.minutes, 1)), tn("td", {}, pct(r.accept_all)))))));
  }
  function repChecks(it) {
    const ok = it.checks.filter((c) => c.ok).length;
    const ul = h("ul", { class: "checklist rv-checks" });
    it.checks.forEach((c) => ul.appendChild(add(h("li", { class: c.ok ? "ok" : "bad" }), tn("span", { class: "ck" }, c.ok ? "✓" : "✗"),
      add(h("div"), tn("div", { class: "ck-text" }, T(c.key, ...c.args)), add(h("div", { class: "ck-vals" }), tn("span", {}, T("expected")), document.createTextNode(" "), tn("code", {}, c.expected), document.createTextNode(" "), tn("span", {}, T("observed")), document.createTextNode(" "), tn("code", {}, c.observed))))));
    return withHelp(add(h("div", { class: "checks" }), add(h("div", { class: "checks-head" }), tn("span", { class: `badge ${ok === it.checks.length ? "ok" : "bad"}` }, `${ok === it.checks.length ? "✓" : "✗"} ${ok}/${it.checks.length}`), document.createTextNode(" "), tn("span", {}, T("checks_head", ok, it.checks.length))), ul), "checks");
  }
  function codeTable(it) {
    return withHelp(add(h("div", { class: "table-wrap rv-code" }), add(h("table"),
      add(h("thead"), add(h("tr"), [T("h_module"), T("h_sha"), T("h_status")].map((x) => tn("th", {}, x)))),
      add(h("tbody"), it.code.map((r) => add(h("tr", { "data-status": r.status }), tn("td", {}, r.module), add(h("td"), tn("code", {}, r.sha256.slice(0, 16) + "…")),
        add(h("td"), tn("span", { class: `tag ${r.status === "verified" ? "ok" : "exp"}` }, r.status === "verified" ? `✓ ${T("verified")}` : T("experimental")))))))), "rep_code");
  }
  function renderRepView() { // only the comparison across representations; one representation lives inside the pipeline (p10)
    const sec = $("#rep-view");
    sec.hidden = !VIEWS.includes(state.view);
    sec.innerHTML = "";
    if (sec.hidden) return;
    sec.dataset.view = state.view;
    if (state.view === "cmp") renderCmp(sec); else if (state.view === PR_VIEW) renderPr(sec); else if (state.view === "baseline") renderBaseline(sec); else renderCampaigns(sec);
    add(sec, tourBar()); // the last page of the walk-through
  }
  function renderCmp(sec) {
    const ids = REP.order;
    sec.appendChild(add(h("div", { class: "sec-head" }), tn("h2", {}, T("cmp_title")), helpBtn("cmp")));
    sec.appendChild(tn("p", { class: "summary" }, T("cmp_lead")));
    sec.appendChild(prelimNote());
    if (DS && BC) { // CHG-0033 / CHG-0035: every representation without filter, Pressing next to BCI III, the filter with real accuracy
      sec.appendChild(rvSection(T("acc_glob_t"), "acc_glob", accGlobal()));
      sec.appendChild(rvSection(T("ds_cmp_t"), "ds_cmp", [tn("p", {}, T("ds_cmp_lead")), ...dsSideBySide()]));
      sec.appendChild(rvSection(T("acc_flt_t"), "acc_flt", [...accFilter(), bcCard("cmp")]));
      if (FD) sec.appendChild(rvSection(T("fd_cmp_t"), "fd_cmp", [fdCmpCard()])); // CHG-0041
    }
    const head = [T("h_rep"), T("m_status"), T("m_runs"), T("m_dims"), T("m_accept_all"), T("m_vs_p01"), T("m_half"), T("m_dev"), T("m_nconv"), T("m_auroc"), T("m_minutes")];
    const F = CAMP() ? REP.campaign.findings : null;
    const rows = ids.map((id) => {
      const it = REP.items[id], M = it.metrics, V = it.variants || {};
      const au = (inp) => (V[inp] ? numL(V[inp].auroc.mean, 3) : "—");
      const tr = add(h("tr", { "data-rep": id, tabindex: "0", class: "cmp-row" }),
        add(h("td"), tn("span", { class: "rep-chip", style: `--c:${repColor(id)}` }, id), tn("span", { class: "cmp-name" }, ` ${repName(id)}`)),
        tn("td", {}, statusTxt(it)), tn("td", {}, String(it.runs.length)), tn("td", {}, intL(it.dims_out)), tn("td", {}, statTxt(M.accept_all)),
        tn("td", { class: M.vs_p01 && (M.vs_p01.ci[0] > 0 || M.vs_p01.ci[1] < 0) ? "excl" : null }, M.vs_p01 ? `${sgnL(M.vs_p01.pp)} ${ciL(M.vs_p01.ci)}` : "—"),
        tn("td", {}, statTxt(M.half_coverage)), tn("td", {}, statTxt(M.dev_spearman, (v) => numL(v, 3))),
        tn("td", { class: F && F.not_converged[id] ? "warn" : null }, F ? `${F.not_converged[id]} / ${it.runs.length}` : "—"),
        tn("td", {}, `${au("representation")} · ${au("summaries")}`), tn("td", {}, statTxt(M.minutes, (v) => numL(v, 1))));
      tr.addEventListener("click", () => openRep(id));
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter") openRep(id); });
      return tr;
    });
    sec.appendChild(add(h("section", { class: "rv-sec" }), add(h("div", { class: "sec-head" }), tn("h3", {}, T("cmp_table")), helpBtn("cmp_table")),
      add(h("div", { class: "table-wrap cmp-table" }), add(h("table"), add(h("thead"), add(h("tr"), head.map((x) => tn("th", {}, x)))), add(h("tbody"), rows))),
      tn("p", { class: "legend small" }, T("mean_sd_note"))));
    { const cn = campaignNote("cmp"); if (cn) sec.appendChild(add(h("section", { class: "rv-sec camp-find" }), add(h("div", { class: "sec-head" }), tn("h3", {}, T("cmp_find_title")), helpBtn("prelim")), cn)); }
    sec.appendChild(add(h("div", { class: "cmp-charts" }),
      chartFigure(T("curve_title"), "cmp_curve", (w) => curveChart(ids, null, w), [repLegend(ids)]),
      chartFigure(T("bars_title"), "m_accept_all", (w) => barsChart(ids, w)),
      add(h("figure", { class: "chart", translate: "no" }), add(h("figcaption", { class: "chart-title" }), tn("span", {}, T("cost_title")), helpBtn("cmp_cost")), costBars(ids))));
    if (CAMP()) sec.appendChild(deltaTables(ids));
    { const c = dsCard("cmp"); if (c) sec.appendChild(c); } // CHG-0032: the same route on data with a known answer
    const rd = refsDrawer(XREFS.cmp, "cmp");
    if (rd) sec.appendChild(rd);
  }
  function deltaTables(ids) { // CHG-0030: ΔAcc per cut, both filter inputs × own network and P01's network (F5.17 §5.3)
    const kids = [];
    for (const inp of ["representation", "summaries"]) for (const net of ["own", "fixed"]) {
      const cuts = REP.items[ids[0]].variants[inp].cuts.filter((c) => c.cut < 9);
      const rows = ids.map((id) => ({ attrs: { "data-rep": id }, cells: [tn("span", { class: "rep-chip", style: `--c:${repColor(id)}` }, id),
        ...REP.items[id].variants[inp].cuts.filter((c) => c.cut < 9).map((c) => {
          const v = net === "own" ? c.delta : c.fixed, ci = net === "own" ? c.ci : c.fixed_ci, ex = ci[0] > 0 || ci[1] < 0;
          return tn("span", { class: `dcell${ex ? " excl" : ""}`, title: ciL(ci), "data-excl": ex ? "1" : null }, `${sgnL(v)}${ex ? " ‡" : ""} (${numL(c.rejected_pct, 0)} %)`);
        })] }));
      kids.push(tn("h4", { class: "delta-h" }, `${T(`cmp_delta_in_${inp}`)} · ${T(`cmp_delta_${net}`)}`),
        tTable([T("h_rep"), ...cuts.map((c) => `${T("h_cut")} ${c.cut}`)], rows, `delta-table delta-${inp}-${net}`));
    }
    kids.push(tn("p", { class: "legend small" }, T("cmp_delta_legend")));
    return drawer("delta-drawer", T("cmp_delta_title"), T("cmp_delta_hint"), "cmp_curve", kids);
  }
  // ------------------------------------------------------------------ CHG-0031: baseline length, 200 ms against 500 ms (RUN-0020 / RUN-0021)
  // Everything comes from D.baseline, which the generator reads from the pinned comparison and checks against the block
  // runs and against F5.20 §13 (baseline.py). Descriptive: no label is assigned (DEC-0086); each change has its interval.
  const ARM = { A: "200 ms", B: "500 ms" };
  const ppL = (v, d = 2) => (Math.abs(v) < 0.5 * 10 ** -d ? numL(0, d) : sgnL(v, d));
  const seedsL = (o) => BL.population.seeds.map((s) => intL(o[String(s)])).join(" · ");
  function lbWindows(W) { // the extraction window, the two baselines and the classification crop, on one time axis
    const Wd = Math.max(300, Math.min(W, 760)), pad = { l: 14, r: 14, t: 12, b: 34 }, H = 150;
    const X = scale(-1000, 0, pad.l, Wd - pad.r);
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart lb-win", role: "img", "aria-label": T("lb_win_t") });
    const band = (a, b, y, cls, label) => {
      svg.appendChild(s("rect", { x: X(a), y, width: X(b) - X(a), height: 22, rx: 4, class: cls }));
      svg.appendChild(s("text", { x: (X(a) + X(b)) / 2, y: y + 15, class: "lb-lab", "text-anchor": "middle" }, label));
    };
    band(-1000, 0, pad.t, "lb-ext", T("lb_win_ext"));
    band(-700, -500, pad.t + 30, "lb-a", ARM.A);
    band(-1000, -500, pad.t + 60, "lb-b", ARM.B);
    band(-500, 0, pad.t + 30, "lb-crop", T("lb_win_crop"));
    [-1000, -700, -500, 0].forEach((v) => {
      svg.appendChild(s("line", { x1: X(v), x2: X(v), y1: pad.t, y2: H - pad.b + 4, class: "grid" }));
      svg.appendChild(s("text", { x: X(v), y: H - pad.b + 18, class: "tick", "text-anchor": "middle" }, `${v === 0 ? 0 : `−${-v}`}`));
    });
    svg.appendChild(s("text", { x: Wd - pad.r, y: H - 2, class: "axis-title", "text-anchor": "end" }, T("lb_win_x")));
    return svg;
  }
  function lbForest(W) { // the change of the accept-all accuracy, with its interval over the test sessions
    const ids = BL.order, pad = { l: 46, r: 16, t: 8, b: 34 }, row = 30, H = pad.t + pad.b + row * ids.length, Wd = Math.max(280, Math.min(W, 720));
    const lim = Math.max(1, ...ids.flatMap((id) => BL.reps[id].accept_all.ci.map(Math.abs)));
    const x1 = Math.ceil(lim), X = scale(-x1, x1, pad.l, Wd - pad.r);
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart lb-forest", role: "img", "aria-label": T("lb_forest_t") });
    ticks(-x1, x1, 6).forEach((v) => { svg.appendChild(s("line", { x1: X(v), x2: X(v), y1: pad.t, y2: H - pad.b, class: v === 0 ? "chance" : "grid" })); svg.appendChild(s("text", { x: X(v), y: H - pad.b + 16, class: "tick", "text-anchor": "middle" }, sgnL(v, 0))); });
    svg.appendChild(s("text", { x: (pad.l + Wd - pad.r) / 2, y: H - 2, class: "axis-title", "text-anchor": "middle" }, T("lb_forest_x")));
    ids.forEach((id, k) => {
      const A = BL.reps[id].accept_all, y = pad.t + row * k + row / 2;
      const g = s("g", { "data-rep": id, style: `--c:${repColor(id)}`, class: "fgroup" });
      g.appendChild(s("text", { x: pad.l - 8, y: y + 4, class: "tick", "text-anchor": "end" }, id));
      g.appendChild(s("line", { x1: X(A.ci[0]), x2: X(A.ci[1]), y1: y, y2: y, class: "ferr" }));
      g.appendChild(s("circle", { cx: X(A.change.mean), cy: y, r: 4.5, class: "fdot" }));
      g.addEventListener("pointermove", (ev) => showTip(ev, `${id} · ${repName(id)}`, [[ARM.A, pct(A.A.mean)], [ARM.B, pct(A.B.mean)], [T("lb_h_change"), `${ppL(A.change.mean)} ± ${numL(A.change.sd, 2)} pp`], [T("lb_h_ci"), ciL(A.ci)]]));
      g.addEventListener("pointerleave", hideTip);
      svg.appendChild(g);
    });
    return svg;
  }
  function lbPareto(id, inp, W, Y0, Y1) { // ΔAcc against the real rejected share: every observed cut of both arms, nothing interpolated
    const pad = { l: 40, r: 10, t: 10, b: 34 }, H = 200, Wd = Math.max(220, W);
    const X = scale(0, 100, pad.l, Wd - pad.r), Y = scale(Y0, Y1, H - pad.b, pad.t);
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart lb-pareto", role: "img", "aria-label": `${id} · ${T("lb_pareto_t")}` });
    ticks(Y0, Y1, 4).forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: Wd - pad.r, y1: Y(v), y2: Y(v), class: v === 0 ? "chance" : "grid" })); svg.appendChild(s("text", { x: pad.l - 5, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, sgnL(v, 0))); });
    [0, 50, 100].forEach((v) => svg.appendChild(s("text", { x: X(v), y: H - pad.b + 15, class: "tick", "text-anchor": "middle" }, `${v}`)));
    svg.appendChild(s("text", { x: (pad.l + Wd - pad.r) / 2, y: H - 3, class: "axis-title", "text-anchor": "middle" }, T("lb_pareto_x")));
    const cuts = BL.reps[id].cuts[inp];
    for (const arm of ["b", "a"]) { // F5.19 §10's figure: 500 ms filled, 200 ms open and drawn over it; every cut × seed point
      const g = s("g", { class: `pgroup arm-${arm}`, "data-arm": arm, style: `--c:${repColor(id)}` });
      const M = cuts.filter((c) => c[`d_${arm}`].mean != null).map((c) => ({ x: c[`rej_${arm}`].mean, y: c[`d_${arm}`].mean })).sort((p, q) => p.x - q.x);
      g.appendChild(s("path", { d: M.map((p, i) => `${i ? "L" : "M"}${X(p.x)},${Y(p.y)}`).join(" "), class: "pline" }));
      cuts.forEach((c) => c[`pts_${arm}`].forEach(([x, y, seed]) => {
        const m = s("circle", { cx: X(x), cy: Y(Math.max(Y0, Math.min(Y1, y))), r: 3.4, class: "pdot", "data-cut": c.cut, "data-seed": seed });
        m.addEventListener("pointermove", (ev) => showTip(ev, `${id} · ${arm === "a" ? ARM.A : ARM.B}`, [[T("h_cut"), String(c.cut)], [T("h_seed"), String(seed)], [T("lb_pareto_x"), `${numL(x, 1)} %`], [T("lb_h_delta"), `${ppL(y)} pp`]]));
        m.addEventListener("pointerleave", hideTip);
        g.appendChild(m);
      }));
      svg.appendChild(g);
    }
    return svg;
  }
  const lbArmLegend = () => add(h("div", { class: "legend-row lb-arms" }),
    add(h("span", { class: "lg" }), h("span", { class: "lg-key line arm-a" }), tn("span", {}, `${ARM.A} · ${T("lb_arm_a")}`)),
    add(h("span", { class: "lg" }), h("span", { class: "lg-key line arm-b" }), tn("span", {}, `${ARM.B} · ${T("lb_arm_b")}`)));
  function lbParetoGrid(inp) {
    const vals = BL.order.flatMap((id) => BL.reps[id].cuts[inp].flatMap((c) => [...c.pts_a, ...c.pts_b].map((p) => p[1])));
    const Y0 = Math.floor(Math.min(-1, ...vals)), Y1 = Math.ceil(Math.max(1, ...vals));
    return add(h("div", { class: "lb-grid", "data-input": inp }), BL.order.map((id) => {
      const host = h("div", { class: "chart-host" });
      const fig = add(h("figure", { class: "chart lb-cell", "data-rep": id, translate: "no" }),
        add(h("figcaption", { class: "chart-title" }), tn("span", { class: "rep-chip", style: `--c:${repColor(id)}` }, id), tn("span", {}, ` ${repName(id)}`)), host);
      mount(host, (w) => lbPareto(id, inp, w, Y0, Y1));
      return fig;
    }));
  }
  function lbCutsTable(id, inp) {
    const rows = BL.reps[id].cuts[inp].filter((c) => c.cut < 9).map((c) => {
      const ex = c.ci[0] > 0 || c.ci[1] < 0;
      return { attrs: { "data-cut": c.cut }, cells: [String(c.cut), c.bins, `${numL(c.rej_a.mean, 1)} · ${numL(c.rej_b.mean, 1)}`, `${ppL(c.d_a.mean)} · ${ppL(c.d_b.mean)}`,
        tn("span", { class: ex ? "dcell excl" : "dcell" }, `${ppL(c.change.mean)} ± ${numL(c.change.sd, 2)}`), ciL(c.ci)] };
    });
    return tTable([T("h_cut"), T("lb_h_bins"), T("lb_h_rej"), T("lb_h_delta2"), T("lb_h_dchange"), T("lb_h_ci")], rows, `lb-cuts lb-cuts-${inp}`);
  }
  function lbEqualTable(id, inp) {
    const rows = BL.reps[id].equal_rejection[inp].map((e) => [`${numL(e.rej, 0)} %`, `${e.sessions} · ${e.pairs}`, `${ppL(e.a)} · ${ppL(e.b)}`, `${ppL(e.change)} ± ${numL(e.sd, 2)}`, ciL(e.ci)]);
    return tTable([T("lb_h_share"), T("lb_h_support"), T("lb_h_delta2"), T("lb_h_dchange"), T("lb_h_ci")], rows, `lb-equal lb-equal-${inp}`);
  }
  function lbFilterSection() {
    const ui = { inp: "representation" };
    const box = h("div", { class: "lb-filter", "data-input": ui.inp });
    const seg = add(h("div", { class: "chips lb-inp", role: "radiogroup", "aria-label": T("lb_inp_label") }), BL.inputs.map((inp) =>
      btn(esc(T(`cmp_delta_in_${inp}`)), () => { ui.inp = inp; draw(); }, "chip", { role: "radio", "data-input": inp })));
    const body = h("div");
    function draw() {
      box.dataset.input = ui.inp;
      $$("[data-input]", seg).forEach((b) => b.setAttribute("aria-checked", String(b.dataset.input === ui.inp)));
      body.innerHTML = "";
      add(body, lbParetoGrid(ui.inp), lbArmLegend(), tn("p", { class: "legend small" }, T("lb_pareto_legend")),
        drawer("lb-cuts-drawer", T("lb_cuts_t"), T("lb_cuts_hint"), "lb_cuts", [...BL.order.flatMap((id) => [tn("h4", { class: "delta-h", "data-rep": id }, `${id} · ${repName(id)}`), lbCutsTable(id, ui.inp)]),
          tn("p", { class: "legend small" }, T("lb_cuts_legend"))]),
        drawer("lb-equal-drawer", T("lb_equal_t"), T("lb_equal_hint"), "lb_equal", [...BL.order.flatMap((id) => [tn("h4", { class: "delta-h", "data-rep": id }, `${id} · ${repName(id)}`), lbEqualTable(id, ui.inp)]),
          tn("p", { class: "legend small" }, T("lb_equal_legend", BL.population.sessions, BL.population.sessions * BL.population.seeds.length))]));
      mounted.forEach((m) => { if (body.contains(m.host)) redraw(m); });
    }
    draw();
    return add(box, seg, body);
  }
  function lbStageTable(rows, cls) {
    return tTable([T("lb_h_stage"), T("lb_h_items"), T("lb_h_items_diff"), T("lb_h_values_diff"), T("lb_h_maxdiff")],
      rows.map((r) => ({ attrs: { "data-stage": r.stage, class: r.values_different ? "diff" : "same" }, cells: [T(`lb_stage_${r.stage}`), intL(r.items), intL(r.items_different), intL(r.values_different), r.max_abs ? numL(r.max_abs, 1) : "0"] })), cls);
  }
  function lbFindings() {
    const F = BL.findings, n = BL.population.trials;
    const card = (key, cls, kids) => add(h("article", { class: `lb-find ${cls}`, "data-find": key }), kids);
    const chips = (ids) => add(h("span", { class: "lb-chips" }), ids.map((id) => tn("span", { class: "rep-chip", style: `--c:${repColor(id)}` }, id)));
    return add(h("div", { class: "lb-finds" }),
      card("invariant", "ok", [add(h("h4"), chips(F.invariant), tn("span", {}, T("lb_f_inv_t"))), tn("p", {}, T("lb_f_inv", F.invariant.join(", ")))]),
      card("minimal", "minor", [add(h("h4"), chips(["P11"]), tn("span", {}, T("lb_f_p11_t"))),
        tn("p", {}, T("lb_f_p11", ppL(F.p11_pp), ciL(F.p11_ci), intL(F.p11_classes[0]), intL(F.p11_classes[1]), intL(n), numL(100 * F.p11_frob, 2)))]),
      card("sensitive", "warn", [add(h("h4"), chips(F.sensitive), tn("span", {}, T("lb_f_sens_t"))),
        tn("p", {}, T("lb_f_sens", F.sensitive.join(", "), intL(F.sens_classes[0]), intL(F.sens_classes[1]), intL(F.sens_accept_max), ppL(F.sens_min, 1), ppL(F.sens_max, 1), F.sensitive.length))]));
  }
  function renderBaseline(sec) {
    const P = BL.population, F = BL.findings;
    sec.appendChild(add(h("div", { class: "sec-head" }), tn("h2", {}, T("lb_title")), helpBtn("lb")));
    sec.appendChild(tn("p", { class: "summary" }, T("lb_lead", intL(P.trials), P.sessions, P.blocks, P.seeds.join(" · "))));
    sec.appendChild(add(h("div", { class: "prelim lb-note", role: "note", translate: "no" }), tn("strong", {}, T("lb_note_t")),
      tn("p", {}, T("lb_note", BL.report, T(`cp_st_${BL.records["RUN-0020"]}`), T(`cp_st_${BL.records["RUN-0021"]}`), intL(BL.bootstrap.draws), BL.bootstrap.seed, P.sessions))));
    sec.appendChild(rvSection(T("lb_win_t"), "lb_win", [add(h("div", { class: "chart-host lb-win-host" }), null), tn("p", { class: "legend small" }, T("lb_win_legend"))]));
    mount($(".lb-win-host", sec), (w) => lbWindows(w));
    sec.appendChild(rvSection(T("lb_e1_t"), "lb_e1", [
      add(h("div", { class: "lb-pass", "data-e1": "pass" }), tn("span", { class: "tag ok" }, `✓ ${T("lb_e1_pass")}`), tn("span", {}, T("lb_e1_lead"))),
      lbStageTable(BL.e1.rows, "lb-e1"),
      tn("p", {}, T("lb_b0_lead", T(`lb_stage_${BL.b0.first.stage}`), numL(F.b0_max, 1), numL(F.sd_min, 3), numL(F.sd_max, 3))),
      lbStageTable(BL.b0.rows, "lb-b0")]));
    sec.appendChild(rvSection(T("lb_find_t"), "lb_find", [lbFindings(), tn("p", { class: "legend small" }, T("lb_find_legend"))]));
    const rows = BL.order.map((id) => {
      const R = BL.reps[id], A = R.accept_all, ex = A.ci[0] > 0 || A.ci[1] < 0;
      return { attrs: { "data-rep": id }, cells: [add(h("span"), tn("span", { class: "rep-chip", style: `--c:${repColor(id)}` }, id), tn("span", { class: "cmp-name" }, ` ${repName(id)}`)),
        `${pct(A.A.mean)} → ${pct(A.B.mean)}`, tn("span", { class: ex ? "dcell excl" : "dcell" }, `${ppL(A.change.mean)} ± ${numL(A.change.sd, 2)}`), ciL(A.ci), seedsL(R.classes_changed),
        R.features.equal_all ? "0" : R.features.max_frob < 1e-9 ? T("lb_rounding", R.features.max_frob.toExponential(1)) : numL(R.features.max_frob, 3),
        `${R.iterations.nc_a} · ${R.iterations.nc_b}`] };
    });
    sec.appendChild(rvSection(T("lb_table_t"), "lb_table", [
      tTable([T("h_rep"), T("lb_h_acc"), T("lb_h_change"), T("lb_h_ci"), T("lb_h_classes", intL(P.trials)), T("lb_h_frob"), T("lb_h_nc")], rows, "lb-table"),
      tn("p", { class: "legend small" }, T("lb_table_legend", intL(BL.checks.runs))),
      chartFigure(T("lb_forest_t"), "lb_forest", (w) => lbForest(w))]));
    sec.appendChild(rvSection(T("lb_filter_t"), "lb_filter", [tn("p", {}, T("lb_filter_lead")), lbFilterSection()]));
    const devRows = BL.order.flatMap((id) => BL.inputs.map((inp) => {
      const d = BL.reps[id].dev[inp];
      return { attrs: { "data-rep": id, "data-input": inp }, cells: [id, T(`cmp_delta_in_${inp}`), `${numL(d.A.mean, 3)} · ${numL(d.B.mean, 3)}`, `${sgnL(d.change.mean, 3)} ± ${numL(d.change.sd, 3)}`,
        `${sgnL(d.change.range_over_block_seed_pairs[0], 3)} … ${sgnL(d.change.range_over_block_seed_pairs[1], 3)}`] };
    }));
    const decRows = BL.order.flatMap((id) => BL.inputs.map((inp) => {
      const R = BL.reps[id], seq = R.accept_changed[inp], per = Object.values(seq), ncut = per[0].length;
      const means = Array.from({ length: ncut }, (_, k) => per.reduce((a, v) => a + v[k], 0) / per.length);
      return { attrs: { "data-rep": id, "data-input": inp }, cells: [id, T(`cmp_delta_in_${inp}`), seedsL(R.bins_changed[inp]), means.map((v) => intL(Math.round(v))).join(" · ")] };
    }));
    sec.appendChild(rvSection(T("lb_dev_t"), "lb_dev", [
      tn("p", {}, T("lb_dev_lead", sgnL(F.dev_min, 3), sgnL(F.dev_max, 3))),
      tTable([T("h_rep"), T("lb_h_input"), T("lb_h_dev"), T("lb_h_dchange"), T("lb_h_range", BL.reps[BL.order[0]].dev.representation.change.block_seed_pairs)], devRows, "lb-dev"),
      drawer("lb-dec-drawer", T("lb_dec_t"), T("lb_dec_hint"), "lb_dec", [tTable([T("h_rep"), T("lb_h_input"), T("lb_h_bins_changed", intL(P.trials)), T("lb_h_dec_changed")], decRows, "lb-dec"),
        tn("p", { class: "legend small" }, T("lb_dec_legend"))])]));
    const rd = refsDrawer(XREFS.baseline, "baseline");
    if (rd) sec.appendChild(rd);
  }
  // ------------------------------------------------------------------ CHG-0031: the overview of the 21 runs (F5.20 §1–§14, §16)
  // Every figure comes from D.campaigns.claims: recomputed by the generator from its pinned artefact (campaigns.py), never
  // copied from the report's text. RUN-0019's and RUN-0020/0021's figures come from REP and BL, checked the same way.
  const CPc = (id) => CP.claims[id];
  function cpF(id) { // a claim, formatted for the current language
    const c = CPc(id);
    if (!c) return "—";
    if (c.kind === "count") return intL(c.v);
    if (c.kind === "pp" || c.kind === "ci_low" || c.kind === "ci_high") return sgnL(c.v, c.d);
    return numL(c.v, c.d);
  }
  const cpDisc = (id) => CP.discrepancies.some((x) => x.id === id);
  const cpV = (id) => `${cpF(id)}${cpDisc(id) ? " †" : ""}`;
  const cpCi = (lo, hi) => `[${cpF(lo)}; ${cpF(hi)}]`;
  function cpCards() {
    const F = REP && REP.campaign ? REP.campaign.findings : null, BF = BL ? BL.findings : null;
    const go = (label, fn, attrs) => add(h("div", { class: "elem-go" }), btn(esc(label), fn, "btn btn-small btn-accent", attrs));
    const card = (id, runs, items, extra) => add(h("article", { class: "elem-card cp-card", "data-block": id }),
      add(h("h4"), tn("span", { class: "cp-runs" }, runs), tn("span", {}, T(`cp_b_${id}`))),
      add(h("ul", { class: "cp-list" }), items.map(([k, ...a]) => tn("li", { "data-item": k }, T(k, ...a)))), extra || null);
    const cards = [
      card("events", "RUN-0001", [["cp_ev_1", cpF("ev_coincide"), cpF("ev_total")], ["cp_ev_2", cpF("ev_left"), cpF("ev_right"), cpF("ev_all")], ["cp_ev_3", cpF("ev_sessions"), cpF("ev_all")]],
        D.elements ? go(T("x_elem", T("el_tab_datos")), () => openElem("datos", false), { "data-cp-go": "datos" }) : null),
      card("ih", "EXP-0001 · EXP-0002", [["cp_ih_1", cpF("ih_bal_min"), cpF("ih_bal_max")], ["cp_ih_2", cpF("ih_agree"), cpF("ih_lin"), cpF("ih_all9"), cpF("ih_all9_pct")], ["cp_ih_3", cpF("r4_units")]],
        D.elements ? go(T("x_elem", T("el_tab_modelos_ih")), () => openElem("modelos-ih", false), { "data-cp-go": "modelos-ih" }) : null),
      card("pilot", "RUN-0005 – 0007", [["cp_pi_1", cpF("pilot_dev")], ["cp_pi_2", cpF("pilot_dmin"), cpF("pilot_dmax"), cpF("pilot_n")],
        ["cp_pi_3", cpF("contrast_amin"), cpF("contrast_amax"), cpF("doubt_bmin"), cpF("doubt_bmax")]]),
      card("carbase", "RUN-0008 / 0009 · F5.9", [["cp_cb_1", cpF("cb_p01"), cpF("cb_nocar"), cpF("cb_nobase"), cpF("cb_neither")],
        ["cp_cb_2", cpF("cb_both"), cpCi("cb_both_lo", "cb_both_hi"), cpF("cb_both_units"), cpF("cb_both_blocks")], ["cp_cb_3", cpF("cb_doubt_min"), cpF("cb_doubt_max")]]),
      card("mixing", "RUN-0010 / 0011 · F5.10", [["cp_sm_1", cpF("sm_p01_diff"), cpCi("sm_p01_lo", "sm_p01_hi"), cpF("cb_p01"), cpV("sm_p01_rand")],
        ["cp_sm_2", cpF("sm_b1"), cpCi("sm_b1_lo", "sm_b1_hi"), cpF("sm_share"), cpCi("sm_share_lo", "sm_share_hi")]]),
      card("random", "RUN-0012 – 0015 · F5.11 – F5.13", [["cp_rf_1", cpF("rf_accept_all"), cpF("rf_d_min"), cpF("rf_rej_min"), cpF("rf_d_max"), cpF("rf_rej_max"), cpF("rf_cuts_excl")],
        ["cp_rf_2", cpF("var_min"), cpF("var_max")], ["cp_rf_3", cpF("inp_min"), cpF("inp_max"), cpF("inp_incl")]]),
      card("pilots", "RUN-0016 – 0018 · F5.14 – F5.16", [["cp_pl_1", cpF("pil_p01p17")], ["cp_pl_2", cpF("pil_p06")], ["cp_pl_3", cpF("pil_leak")]],
        REP ? go(T("bat_go_rep"), () => selectStep(BAT_STEP), { "data-cp-go": BAT_STEP }) : null),
    ];
    if (F) cards.push(card("campaign", "RUN-0019 · F5.17", [["cp_19_1", intL(REP.campaign.n_runs), numL(F.acc_min, 2), numL(F.acc_max, 2), F.above.join(", ")],
      ["cp_19_2", F.ci_excl, F.ci_total, numL(F.auroc_min, 2), numL(F.auroc_max, 2)]], go(T("res_cmp"), openCmp, { "data-cp-go": "cmp" })));
    if (BF) cards.push(card("baseline", "RUN-0020 / 0021 · F5.19 §10", [["cp_bl_1", BF.invariant.join(", "), ppL(BF.p11_pp)], ["cp_bl_2", BF.sensitive.join(", "), ppL(BF.sens_min, 1), ppL(BF.sens_max, 1)]],
      go(T("x_baseline"), () => openView("baseline"), { "data-cp-go": "baseline" })));
    return add(h("div", { class: "elem-grid cp-cards" }), cards);
  }
  function cpContrast() { // the contrast F5.20 draws between the two splits (§5–§8)
    return add(h("div", { class: "prelim cp-contrast", role: "note", translate: "no" }), tn("strong", {}, T("cp_contrast_t")),
      tn("p", {}, T("cp_contrast", cpF("contrast_amin"), cpF("doubt_bmax"), cpF("rf_d_min"), cpF("rf_d_max"), cpF("cb_p01"), cpF("cb_neither"), cpF("cb_both"), cpF("sm_b1"))));
  }
  function cpTables() {
    const rep = (id) => (REP && REP.items[id] ? numL(REP.items[id].metrics.accept_all.mean, 3) : "—");
    const rep500 = (id) => (BL ? numL(BL.reps[id].accept_all.B.mean, 3) : "—");
    const others = REP ? REP.order.filter((id) => id !== REP.order[0]) : [];
    const acc = [[T("cp_t_p01"), "", cpF("cb_p01"), "RES-0001 · F5.9 · F5.17"], [T("cp_t_nocar"), "", cpF("cb_nocar"), "F5.9"], [T("cp_t_nobase"), "", cpF("cb_nobase"), "F5.9"],
      [T("cp_t_neither"), "", cpF("cb_neither"), "F5.9"], [T("cp_t_rand"), "", cpV("sm_p01_rand"), "F5.10"], [T("cp_t_rand_nei"), "", cpF("sm_nei_rand"), "F5.10"],
      ...(REP ? [[T("cp_t_reps", others.join(" / ")), "", others.map(rep).join(" / "), "F5.17"]] : []),
      ...(BL ? [[T("cp_t_reps500", others.join(" / ")), "", `${others.map(rep500).join(" / ")} (P01 ${rep500("P01")})`, "F5.19 §10"]] : [])];
    const n = intL(REP ? REP.campaign.trials : 3461);
    acc.forEach((r) => { r[1] = n; });
    const F = REP && REP.campaign ? REP.campaign.findings : null;
    const filt = [[T("cp_t_f_pilot"), T("cp_t_f_pilot_v", cpF("pilot_dmin"), cpF("pilot_dmax")), "RUN-0005"],
      ...(F ? [[T("cp_t_f_temporal"), T("cp_t_f_temporal_v", F.ci_excl, F.ci_total), "F5.17"]] : []),
      [T("cp_t_f_random"), T("cp_t_f_random_v", cpF("rf_d_min"), cpF("rf_rej_min"), cpF("rf_d_max"), cpF("rf_rej_max")), "F5.11"],
      [T("cp_t_f_variants"), T("cp_t_f_variants_v", cpF("var_min"), cpF("var_max")), "F5.12 · F5.13"]];
    const au = [...(F ? [[T("cp_t_a_filter"), `${numL(F.auroc_min, 3)} – ${numL(F.auroc_max, 3)}`, "F5.17"]] : []),
      [T("cp_t_a_doubt"), `${cpF("cb_doubt_min")} – ${cpF("cb_doubt_max")}`, "RUN-0007 · F5.9"]];
    return [
      tn("h4", { class: "delta-h" }, T("cp_t_acc")), tTable([T("cp_h_setting"), T("cp_h_pop"), T("cp_h_acc"), T("cp_h_src")], acc, "cp-acc"),
      tn("h4", { class: "delta-h" }, T("cp_t_filter")), tTable([T("cp_h_setting"), T("cp_h_delta"), T("cp_h_src")], filt, "cp-filter"),
      tn("h4", { class: "delta-h" }, T("cp_t_auroc")), tTable([T("cp_h_score"), T("cp_h_auroc"), T("cp_h_src")], au, "cp-auroc")];
  }
  function renderCampaigns(sec) {
    sec.appendChild(add(h("div", { class: "sec-head" }), tn("h2", {}, T("cp_title", CP.n_runs)), helpBtn("cp")));
    sec.appendChild(tn("p", { class: "summary" }, T("cp_lead", CP.n_runs)));
    sec.appendChild(add(h("div", { class: "prelim cp-note", role: "note", translate: "no" }), tn("strong", {}, T("cp_note_t")), tn("p", {}, T("cp_note", CP.n_claims, CP.n_files))));
    const rows = CP.rows.map((r) => ({ attrs: { "data-run": r.runs[0] }, cells: [r.label, r.date, T(`cp_q_${r.runs[0].slice(4)}`), r.record, T(`cp_st_${r.status}`)] }));
    sec.appendChild(rvSection(T("cp_chrono_t"), "cp_chrono", [tTable([T("cp_h_run"), T("cp_h_date"), T("cp_h_question"), T("cp_h_record"), T("cp_h_status")], rows, "cp-chrono"),
      tn("p", { class: "legend small" }, T("cp_chrono_legend", CP.n_runs))]));
    sec.appendChild(rvSection(T("cp_find_t"), "cp_find", [cpContrast(), cpCards()]));
    sec.appendChild(rvSection(T("cp_cross_t"), "cp_cross", cpTables()));
    sec.appendChild(rvSection(T("cp_open_t"), "cp_open", [add(h("ul", { class: "cp-open" }), Array.from({ length: CP.open_items }, (_, k) => tn("li", { "data-open": k + 1 }, T(`cp_open_${k + 1}`))))]));
    if (CP.discrepancies.length) sec.appendChild(add(h("div", { class: "legend small cp-disc", translate: "no" }),
      CP.discrepancies.map((x) => tn("p", { "data-disc": x.id }, T("cp_disc", numL(Number(x.report), CPc(x.id).d), numL(Number(x.value), CPc(x.id).d))))));
    const rd = refsDrawer(XREFS.campaigns, "campaigns");
    if (rd) sec.appendChild(rd);
  }
  // ------------------------------------------------------------------ CHG-0032: the Dataset / Benchmark selector and Synth-E2E (RUN-0023, F5.22)
  // The interface reads a dataset's profile (D.datasets: sessions, blocks, rate, channels, window, filter campaign,
  // representations), never a constant of ds006890. Synth-E2E's figures come from D.synth, which the generator recomputes
  // from the check's pinned artefacts (synth.py) and checks against the independent audit and F5.22's text.
  const DS = D.datasets && D.datasets.order && D.datasets.order.length > 1 ? D.datasets : null;
  const SY = D.synth || null;
  const SY_BLOCKS = ["carga", "pre", "train", "eval", "res"].filter((b) => blockOf[b]);
  const SY_PAGES = ["home", ...SY_BLOCKS, "cmp"];
  const synthDs = () => !!DS && !!SY && state.ds === "synth";
  const dsProfile = (id = state.ds) => (DS && DS.items[id] ? DS.items[id].profile : null);
  const filterOn = (id = state.ds) => { const p = dsProfile(id); return p ? !!p.has_filter_campaign : !!REP; };
  const syCase = () => SY.cases[state.sc];
  const syIns = { inp: "representation", trial: 1 };
  const SUP = { "-": "⁻", 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹" };
  const expL = (v, d = 1) => { if (!v) return "0"; const e = Math.floor(Math.log10(Math.abs(v))); return `${numL(v / 10 ** e, d)}·10${String(e).split("").map((c) => SUP[c]).join("")}`; };
  const msL = (v) => (v < 0 ? `−${-v}` : String(v));
  const chRange = (L) => `${L[0]}–${L[L.length - 1]}`;
  function setDs(id) {
    if (!DS || !DS.items[id]) return;
    state.ds = id; state.sb = "home";
    state.block = null; state.step = null; state.view = null; state.elem = null; state.debug = false; state.route = null; state.back = null;
    render(); window.scrollTo(0, 0);
  }
  function syGo(b) { state.sb = SY_PAGES.includes(b) ? b : "home"; render(); if (!window.__selftest) window.scrollTo(0, 0); }
  // ------------------------------------------------------------------ CHG-0047 / DEC-0118: Pressing · results before the button release
  // A view of its own on ds006890 (#v=pressing-results). Reviewed aggregates only (D.pressing_results, checked by the
  // generator against pinned tables and verbatim quotes of the reports); no record, report or commit identifier is shown
  // here (DEC-0118 D3). Every block carries explicit epistemic labels (icon + word + border, never colour alone):
  // evidence, pending hypothesis, limitation. The global representation and seed do not apply: the view dims them.
  const PR_ICON = { ev: "■", hy: "◇", lim: "▲" };
  const PR_KW = { // language-neutral search terms; the words of each language come from content.toml (pr_kw_sN)
    1: "72,84 72.84 91,53 91.53 85,23 85.23 11760 11.760 11,760 2117",
    2: "11760 4773 4.773 4,773 3461 3.461 3,461 45 macaca fuscata",
    3: "car 54,35 54.35 56,52 56.52 54,96 54.96 65,08 65.08 67,67 67.67 psd",
    4: "d250 d = l − r l−r l-r −5,11 -5.11 µv 7250 7.250 7,250 70,04 70.04 69,77 69.77 0,7714 0.7714 60,8 60.8 ch11 ch26 ch27 0,771 0.771 61,97 61.97 2424 1037",
    5: "d14 ga bde rs 67,93 67.93 66,88 66.88 66,01 66.01 64,88 64.88 70,93 70.93 69,29 69.29 33,98 33.98 17,92 17.92 −2,37 -2.37",
    6: "78,94 78.94 36,1 36.1 79 81 q1 q2 q3 q4 95,4 95.4 92,6 92.6 433 338 1677 1784",
    7: "ch17 0,61 0.61 0,44 0.44 m1 m2 m3 m4 29",
    8: "7678 7.678 7,678 2905 2.905 2,905 1109 1.109 1,109 276 4164 4.164 4,164 tr01 tr02",
    9: "yang doi",
  };

  const prTag = (k, key) => add(tn("span", { class: `pr-tag pr-${k}`, "data-k": key || `pr_tag_${k}` }), tn("span", { class: "pr-ico", "aria-hidden": "true" }, PR_ICON[k]), tn("span", {}, T(key || `pr_tag_${k}`)));
  const prBox = (k, kids, cls = "", tagKey) => add(h("div", { class: `pr-box pr-${k} ${cls}`.trim(), role: "note", translate: "no", "data-pr-kind": k }), prTag(k, tagKey), kids);
  const prP = (text, cls) => tn("p", cls ? { class: cls } : {}, text);
  const prPct = (v, d = 2) => `${numL(v, d)} %`;
  const prTech = (kids) => add(h("details", { class: "pr-tech", translate: "no" }), tn("summary", {}, T("pr_tech")), add(h("div", { class: "pr-tech-in" }), kids));
  const prFig = (draw, cls = "") => { const f = h("div", { class: `pr-fig ${cls}`.trim() }); mount(f, draw); return f; };
  function prText(x, y, lines, attrs = {}, lh = 13) { // a text of one or more lines (already wrapped)
    const t = s("text", { x, y, ...attrs });
    lines.forEach((ln, i) => t.appendChild(s("tspan", { x, dy: i ? lh : 0 }, ln)));
    return t;
  }
  const prWrap = (text, px, lines = 3) => wrapLines(String(text), Math.max(6, Math.floor(px / 6.4)), lines);
  const prSvg = (w, hh, label, cls = "") => s("svg", { width: w, height: hh, viewBox: `0 0 ${w} ${hh}`, class: `svg-chart pr-svg ${cls}`.trim(), role: "img", "aria-label": label });
  const prTipOn = (g, title, rows) => { const f = (ev) => showTip(ev, title, rows); g.addEventListener("pointermove", f); g.addEventListener("focus", f); g.addEventListener("pointerleave", hideTip); g.addEventListener("blur", hideTip); };

  function prEnter() { // the way back; the report starts at section 1, block 5's denominators with every trial
    state.prFrom = writeHash.last || null;
    state.prPop = "all"; state.prBtn = "left"; state.prCur = 1;
  }
  function openPr(section) {
    openView(PR_VIEW);
    if (section) prGo(section);
  }
  function prGo(n) { // CHG-0051: one section at a time in the presentation mode; a scroll in the technical one
    state.prCur = Math.max(1, Math.min(PR_N, n));
    const view = $("#rep-view"), el = $(`#pr-b${state.prCur}`);
    if (!view || !el) return;
    praStop();
    prApply(view);
    writeHash();
    if (!window.__selftest) { if ((state.prMode || "present") === "tech" && el.scrollIntoView) el.scrollIntoView({ block: "start" }); else { const nav = $(".pr-nav", view); if (nav && nav.getBoundingClientRect().top < 0) nav.scrollIntoView({ block: "start" }); } }
    try { el.focus({ preventScroll: true }); } catch (e) { /* old browsers */ }
  }
  const prStep = (d) => prGo(prCur() + d);
  function prBack() { // to the exact page the reader came from, in the current language
    const f = state.prFrom;
    state.prFrom = null;
    praStop();
    if (document.fullscreenElement) try { document.exitFullscreen(); } catch (e) { /* ignore */ }
    if (!f) { overview(); return; }
    const p = new URLSearchParams(f);
    p.set("lang", LANG);
    readHash(p.toString());
    render();
    window.scrollTo(0, 0);
  }
  // printing: every section and every technical detail open, then back to the chosen mode
  window.addEventListener("beforeprint", () => { if (state.view === PR_VIEW) { const v = $("#rep-view"); v.classList.add("pr-printing"); $$("#rep-view details").forEach((d) => { d.open = true; }); } });
  window.addEventListener("afterprint", () => { if (state.view === PR_VIEW) { const v = $("#rep-view"); v.classList.remove("pr-printing"); prApply(v); } });

  function renderPr(sec) {
    PR_GEN += 1; praStop();
    const back = btn("", prBack, "btn btn-small pr-back", { "data-pr": "back" });
    back.textContent = T(state.prFrom ? "pr_back" : "pr_back_home");
    const modeBtn = (m) => { const b = btn("", () => { state.prMode = m; prApply(sec); }, "btn btn-small pr-mode", { "data-pr-mode": m, "aria-pressed": "false" }); b.textContent = T(`pr_mode_${m}`); return b; };
    const print = btn("", () => window.print(), "btn btn-small", { "data-pr": "print" });
    print.textContent = T("pr_print");
    const fs = prFS() ? btn("", () => prToggleFS(sec), "btn btn-small", { "data-pr": "fullscreen" }) : null;
    if (fs) fs.textContent = `⛶ ${T("pr_fs")}`;
    sec.appendChild(add(h("div", { class: "sec-head pr-head" }), tn("h2", {}, T("pr_title")), helpBtn("pr"), back));
    sec.appendChild(prP(T("pr_lead9"), "summary"));
    sec.appendChild(add(h("div", { class: "pr-tools", translate: "no" }),
      add(h("div", { class: "pr-modes", role: "group", "aria-label": T("pr_mode_label") }), tn("span", { class: "pr-tl" }, T("pr_mode_label")), modeBtn("present"), modeBtn("tech")), fs, print, helpBtn("pr_modes")));
    sec.appendChild(prBox("lim", prP(T("pr_banner9", PR.design.sessions)), "pr-banner"));
    const go = (n) => { const b = btn("", () => prGo(n), "pr-go", { "data-pr-go": String(n), title: T(`pr_s${n}_t`), "aria-label": `${n} · ${T(`pr_s${n}_t`)}` }); b.textContent = String(n); return b; };
    const prev = btn("", () => prStep(-1), "btn btn-small pr-pn", { "data-pr": "prev", "aria-label": T("pr_prev") }); prev.textContent = `← ${T("pr_prev")}`;
    const next = btn("", () => prStep(1), "btn btn-small pr-pn", { "data-pr": "next", "aria-label": T("pr_next") }); next.textContent = `${T("pr_next")} →`;
    sec.appendChild(add(h("nav", { class: "pr-nav", "aria-label": T("pr_toc"), translate: "no" }),
      add(h("div", { class: "pr-nav-row" }), prev, add(h("div", { class: "pr-gos" }), h("div", { class: "pr-prog", "aria-hidden": "true" }, '<span class="pr-prog-fill"></span>'),
        add(h("div", { class: "pr-gos-n" }), Array.from({ length: PR_N }, (_, i) => go(i + 1)))), next),
      add(h("div", { class: "pr-nav-row pr-nav-sub" }), tn("div", { class: "pr-pos", "aria-live": "polite" }, ""), tn("div", { class: "pr-keys legend small" }, T("pr_keys")))));
    const body = add(h("div", { class: "pr-body" }), [prS1, prS2, prS3, prS4, prS5, prS6, prS7, prS8, prS9].map((f, i) => prSec(i + 1, f())));
    sec.appendChild(body);
    prApply(sec);
  }
  function prSec(n, kids) {
    return add(h("section", { class: "pr-sec", id: `pr-b${n}`, tabindex: "-1", "data-pr-sec": String(n), translate: "no" }),
      n === 1 ? prOverview() : null,
      add(h("div", { class: "sec-head" }), tn("h3", {}, `${n} · ${T(`pr_s${n}_t`)}`), helpBtn(`pr_s${n}`)), kids);
  }
  // the quick overview at the top of section 1: what was tested, why it was set aside, and a link to each section
  const PR_OV = [[1, 2], [3], [4], [5], [7], [6, 8, 9]];
  function prOvGo(n) { // the same as the numbered bar, then a smooth scroll to the section's heading
    prGo(n);
    const hd = $(`#pr-b${n} > .sec-head`);
    if (hd && hd.scrollIntoView && !window.__selftest) hd.scrollIntoView({ block: "start", behavior: prRM() ? "auto" : "smooth" });
  }
  function prOverview() {
    const Hh = PR.historical, Dd = PR.design, Pp = PR.prep, P = PR.pooled, Sl = PR.selection, Cv = PR.coverage, A = PR.audit, Ct = PR.contacts, Dt = PR.detect;
    if (!Hh || !Pp || !Sl || !Cv || !A || !Ct || !Dt) return null;
    const sAcc = Sl.acc.slice(1), i0 = Cv.headline;
    const txt = [
      [T("pr_ov_1_what", prPct(Hh.acc[0]), prPct(Hh.acc[Hh.acc.length - 1])), [T("pr_ov_1_why", intL(Hh.trials), intL(Dd.trials))]],
      [T("pr_ov_2_what", prPct(Pp.acc[0])), [T("pr_ov_2_why", prPct(Pp.acc[3]), prPct(Pp.mixing))]],
      [T("pr_ov_3_what", prPct(P.P22, 1), prPct(P.S), prPct(P.D)), [T("pr_ov_3_why", intL(P.D_hits), intL(Dd.test_trials))]],
      [T("pr_ov_4_what", prPct(Math.min(...sAcc)), prPct(Math.max(...sAcc))), [T("pr_ov_4_why", prPct(Sl.retro_ba_acc), Sl.retro_ba_pairs)]],
      [T("pr_ov_5_what", Ct.order.length, Ct.consistent, Ct.tests), [T("pr_ov_5_why", numL(Dt.budget_per_min, 1)), tn("span", { class: "pr-tech-only pr-ov-p" }, ` ${T("pr_ov_5_p", numL(Ct.holm_min, 2))}`)]],
      [T("pr_ov_6_what"), [T("pr_ov_6_why", prPct(Cv.acc[i0]), prPct(Cv.coverage[i0], 1), intL(A.annotated), intL(A.physical))]],
    ];
    const go = (n) => { const b = btn("", () => prOvGo(n), "btn btn-small pr-ov-go", { "data-pr-ov-go": String(n), title: T(`pr_s${n}_t`), "aria-label": T("pr_ov_go_aria", n, T(`pr_s${n}_t`)) }); b.textContent = T("pr_ov_go", n); return b; };
    return add(h("aside", { class: "pr-ov", "aria-labelledby": "pr-ov-t", translate: "no" }),
      tn("h3", { class: "pr-ov-t", id: "pr-ov-t" }, T("pr_ov_t")),
      add(h("ol", { class: "pr-ov-list" }), txt.map(([what, why], i) => add(h("li", { class: "pr-ov-r", "data-pr-ov": String(i + 1) }),
        add(h("div", { class: "pr-ov-tx" }), tn("b", { class: "pr-ov-what" }, what), add(h("p", { class: "pr-ov-why" }), why.map((x) => (typeof x === "string" ? document.createTextNode(x) : x)))),
        add(h("div", { class: "pr-ov-gos" }), PR_OV[i].map(go))))));
  }

  // ---- CHG-0047's charts, reused by the nine sections (CHG-0051)
  function prTimeline(W) {
    const w = Math.min(W, 760), H = 118, X = scale(-500, 90, 12, w - 12), y0 = 30, y1 = 62;
    const svg = prSvg(w, H, T("pr_tl_aria"), "pr-tl");
    svg.appendChild(s("rect", { x: X(-500), y: y0, width: X(-250) - X(-500), height: y1 - y0, class: "pr-tl-e" }));
    svg.appendChild(s("rect", { x: X(-250), y: y0, width: X(0) - X(-250), height: y1 - y0, class: "pr-tl-t" }));
    const ax = X(0), aw = X(90) - X(0);
    const clip = s("clipPath", { id: "pr-after-clip" }); clip.appendChild(s("rect", { x: ax, y: y0, width: aw, height: y1 - y0 })); svg.appendChild(clip);
    svg.appendChild(s("rect", { x: ax, y: y0, width: aw, height: y1 - y0, class: "pr-tl-after" }));
    const hatch = s("g", { "clip-path": "url(#pr-after-clip)" });
    for (let k = 0, hh = y1 - y0; k < aw + hh; k += 7) { const xa = Math.min(ax + k, ax + aw), xb = Math.max(ax + k - hh, ax); hatch.appendChild(s("line", { x1: xa, y1: y0 + (ax + k - xa), x2: xb, y2: y1 - (xb - (ax + k - hh)), class: "pr-hatch" })); }
    svg.appendChild(hatch);
    svg.appendChild(s("line", { x1: X(-500), x2: X(90), y1: y1, y2: y1, class: "pr-axis" }));
    [-500, -250, 0].forEach((v) => { svg.appendChild(s("line", { x1: X(v), x2: X(v), y1: y1, y2: y1 + 5, class: "pr-axis" })); svg.appendChild(s("text", { x: X(v), y: y1 + 17, class: "tick", "text-anchor": v === -500 ? "start" : "middle" }, v === 0 ? "0" : `−${-v}`)); });
    svg.appendChild(prText((X(-500) + X(-250)) / 2, y0 - 8, prWrap(T("pr_tl_early"), X(-250) - X(-500), 1), { class: "pr-lbl", "text-anchor": "middle" }));
    const late = prWrap(T("pr_tl_late"), X(0) - X(-250), 2);
    svg.appendChild(prText((X(-250) + X(0)) / 2, y0 - 8 - (late.length - 1) * 12, late, { class: "pr-lbl pr-lbl-b", "text-anchor": "middle" }, 12));
    svg.appendChild(s("circle", { cx: ax, cy: y1, r: 6, class: "pr-zero" }));
    svg.appendChild(prText(w - 12, y1 + 36, prWrap(T("pr_tl_zero"), w * 0.9, 2), { class: "pr-lbl", "text-anchor": "end" }));
    return svg;
  }
  function prChrono(W) {
    const Dd = PR.design, w = Math.min(W, 760), H = 104, X = scale(0, Dd.sessions, 0, w), y0 = 30, y1 = 58;
    const svg = prSvg(w, H, T("pr_ch_aria", Dd.initial_sessions, Dd.blocks, Dd.sessions_per_block, intL(Dd.test_trials)), "pr-ch");
    const iw = X(Dd.initial_sessions);
    svg.appendChild(s("rect", { x: 0, y: y0, width: iw - 2, height: y1 - y0, rx: 3, class: "pr-ch-init" }));
    const il = prWrap(T("pr_ch_init", Dd.initial_sessions), iw, 2);
    svg.appendChild(prText(iw / 2, y0 - 8 - (il.length - 1) * 12, il, { class: "pr-lbl", "text-anchor": "middle" }, 12));
    Dd.block_test_trials.forEach((n, i) => {
      const x = X(Dd.initial_sessions + i * Dd.sessions_per_block), bw = X(Dd.sessions_per_block) - 2;
      const g = s("g", { class: "pr-ch-b", tabindex: "0", "data-block": String(i + 1) });
      g.appendChild(s("rect", { x, y: y0, width: bw, height: y1 - y0, rx: 3, class: i >= 5 && i <= 6 ? "pr-ch-blk pr-het" : "pr-ch-blk" }));
      g.appendChild(s("text", { x: x + bw / 2, y: y0 + 18, class: "pr-lbl pr-on", "text-anchor": "middle" }, `B${i + 1}`));
      g.appendChild(s("text", { x: x + bw / 2, y: y1 + 14, class: "tick", "text-anchor": "middle" }, intL(n)));
      prTipOn(g, `B${i + 1}`, [["", T("pr_ch_tip", i + 1, Dd.sessions_per_block, intL(n))]]);
      svg.appendChild(g);
    });
    const tx = X(Dd.initial_sessions), tl = prWrap(T("pr_ch_test", Dd.blocks, Dd.sessions_per_block, Dd.test_sessions), w - tx, 2);
    svg.appendChild(prText((tx + w) / 2, y0 - 8 - (tl.length - 1) * 12, tl, { class: "pr-lbl", "text-anchor": "middle" }, 12));
    svg.appendChild(prText(w, y1 + 34, prWrap(T("pr_ch_n"), w, 1), { class: "tick", "text-anchor": "end" }));
    return svg;
  }

  // ---- 2. from 29 channels to one number
  function prBoxSvg(svg, x, y, w, hh, lines, cls) {
    svg.appendChild(s("rect", { x, y, width: w, height: hh, rx: 4, class: `pr-node ${cls || ""}`.trim() }));
    const n = lines.length, y0 = y + hh / 2 - ((n - 1) * 13) / 2 + 4;
    svg.appendChild(prText(x + w / 2, y0, lines, { class: "pr-lbl", "text-anchor": "middle" }));
  }
  const prArrow = (svg, x1, y1, x2, y2) => {
    svg.appendChild(s("line", { x1, y1, x2, y2, class: "pr-arrow" }));
    const a = Math.atan2(y2 - y1, x2 - x1), k = 6;
    svg.appendChild(s("path", { d: `M${x2},${y2} L${x2 - k * Math.cos(a - 0.45)},${y2 - k * Math.sin(a - 0.45)} L${x2 - k * Math.cos(a + 0.45)},${y2 - k * Math.sin(a + 0.45)} Z`, class: "pr-arrowhead" }));
  };
  function prSchema(W) {
    const Dd = PR.design, w = Math.min(W, 760), wide = w >= 600;
    const tL = [T("pr_sc_left", Dd.left_contacts), T("pr_sc_mean", Dd.late_samples)], tR = [T("pr_sc_right", Dd.right_contacts), T("pr_sc_mean", Dd.late_samples)];
    const tD = [T("pr_sc_d")], tC = [T("pr_sc_cut"), T("pr_sc_rule")];
    const lines = (arr, px) => arr.flatMap((x) => prWrap(x, px, 2));
    if (wide) {
      const bw = w * 0.31, H = 150, svg = prSvg(w, H, T("pr_sc_aria"), "pr-sc");
      prBoxSvg(svg, 1, 6, bw, 62, lines(tL, bw - 12), "pr-l");
      prBoxSvg(svg, 1, 82, bw, 62, lines(tR, bw - 12), "pr-r");
      const dx = w * 0.4, dw = w * 0.2;
      prBoxSvg(svg, dx, 52, dw, 46, lines(tD, dw - 10), "pr-d");
      prArrow(svg, bw + 1, 37, dx - 2, 66); prArrow(svg, bw + 1, 113, dx - 2, 84);
      const cx = w * 0.68, cw = w - cx - 1;
      prBoxSvg(svg, cx, 38, cw, 74, lines(tC, cw - 12), "pr-c");
      prArrow(svg, dx + dw, 75, cx - 2, 75);
      return svg;
    }
    const bw = (w - 14) / 2, H = 262, svg = prSvg(w, H, T("pr_sc_aria"), "pr-sc");
    prBoxSvg(svg, 1, 4, bw, 78, lines(tL, bw - 10), "pr-l");
    prBoxSvg(svg, bw + 13, 4, bw, 78, lines(tR, bw - 10), "pr-r");
    const dw = Math.min(w - 2, 220), dx = (w - dw) / 2;
    prBoxSvg(svg, dx, 108, dw, 40, lines(tD, dw - 10), "pr-d");
    prArrow(svg, bw / 2, 82, dx + 20, 106); prArrow(svg, bw * 1.5 + 12, 82, dx + dw - 20, 106);
    prBoxSvg(svg, 1, 176, w - 2, 80, lines(tC, w - 18), "pr-c");
    prArrow(svg, w / 2, 148, w / 2, 174);
    return svg;
  }
  function prShift(W) { // a drawing: a shift common to both arrays cancels in L − R
    const w = Math.min(W, 560), H = 168, pw = w / 2, svg = prSvg(w, H, T("pr_js_aria"), "pr-js");
    const panel = (x0, up, cap) => {
      const lL = up ? 34 : 66, lR = up ? 74 : 106, x1 = x0 + 18, x2 = x0 + pw - 44;
      if (up) [66, 106].forEach((y) => svg.appendChild(s("line", { x1, x2, y1: y, y2: y, class: "pr-ghost" })));
      svg.appendChild(s("line", { x1, x2, y1: lL, y2: lL, class: "pr-lvl pr-lv-l" }));
      svg.appendChild(s("line", { x1, x2, y1: lR, y2: lR, class: "pr-lvl pr-lv-r" }));
      svg.appendChild(s("text", { x: x1 - 4, y: lL + 4, class: "pr-lbl", "text-anchor": "end" }, "L"));
      svg.appendChild(s("text", { x: x1 - 4, y: lR + 4, class: "pr-lbl", "text-anchor": "end" }, "R"));
      const bx = x2 + 12;
      svg.appendChild(s("line", { x1: bx, x2: bx, y1: lL + 3, y2: lR - 3, class: "pr-dim" }));
      svg.appendChild(s("text", { x: bx + 5, y: (lL + lR) / 2 + 4, class: "pr-lbl" }, "D"));
      if (up) [x1 + 16, x2 - 16].forEach((x) => prArrow(svg, x, 100, x, 80));
      svg.appendChild(prText(x0 + (pw - 20) / 2, 132, prWrap(cap, pw - 24, 2), { class: "pr-lbl pr-cap", "text-anchor": "middle" }, 12));
    };
    panel(10, false, T("pr_js_before"));
    panel(pw + 10, true, T("pr_js_after"));
    return svg;
  }

  // ---- 3. what changed when representing the signal (balanced accuracy per session; pairwise ranking apart)
  function prB3() {
    const B = PR.ba, Dd = PR.design, R = PR.rank;
    const rows = B.blocks_L.map((l, i) => [`B${i + 1}`, prPct(l), prPct(B.blocks_D[i]), sgnL(B.blocks_diff[i], 2)]);
    return [
      prBox("ev", prP(T("pr_b3_lead", prPct(B.L), prPct(B.D), sgnL(B.diff_pp, 2), ciL(B.boot), B.positive_sessions, Dd.test_sessions))),
      tn("h4", { class: "pr-h4" }, T("pr_ba_chart_t")),
      legend([[T("pr_ba_l"), "var(--series-1)", "dash"], [T("pr_ba_d"), "var(--series-2)", "line"]]),
      prFig(prBaChart),
      add(h("div", { class: "pr-cards" }),
        add(h("div", { class: "pr-card", "data-pr-card": "diff" }), tn("div", { class: "pr-card-t" }, T("pr_card_diff_t")), tn("b", { class: "pr-big" }, `${sgnL(B.diff_pp, 2)} pp`),
          tn("p", {}, T("pr_card_diff_sub", ciL(B.boot), B.positive_sessions, Dd.test_sessions))),
        add(h("div", { class: "pr-card", "data-pr-card": "rank" }), tn("div", { class: "pr-card-t" }, T("pr_rank_t")),
          tn("b", { class: "pr-big" }, `D ${numL(R.D, 3)} · L ${numL(R.L, 3)}`), tn("p", {}, T("pr_rank_body", numL(R.D, 3), numL(R.L, 3))),
          tn("p", { class: "legend small" }, T("pr_rank_sub", sgnL(R.gain_pp, 1), R.positive_sessions, Dd.test_sessions)))),
      prTech([prP(T("pr_b3_tech", ciL(B.t))), tTable([T("pr_th_block"), T("pr_ba_l"), T("pr_ba_d"), T("pr_th_diff")], rows, "pr-table")]),
    ];
  }
  function prBaChart(W) {
    const B = PR.ba, w = Math.min(W, 760), H = 236, pad = { l: 38, r: 28, t: 26, b: 30 };
    const X = (i) => pad.l + ((w - pad.l - pad.r) * (i + 0.5)) / 8, Y = scale(50, 80, H - pad.b, pad.t);
    const svg = prSvg(w, H, T("pr_ba_aria"), "pr-ba");
    const step = (w - pad.l - pad.r) / 8;
    svg.appendChild(s("rect", { x: X(5) - step / 2, y: pad.t, width: step * 2, height: H - pad.b - pad.t, class: "pr-het-band" }));
    svg.appendChild(prText(X(5) + step / 2, pad.t - 6, prWrap(T("pr_ba_het"), Math.min(w - 20, step * 4), 1), { class: "pr-lbl pr-lbl-b", "text-anchor": "middle" }));
    [50, 60, 70, 80].forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: w - pad.r, y1: Y(v), y2: Y(v), class: v === 50 ? "chance" : "grid" })); svg.appendChild(s("text", { x: pad.l - 5, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, `${v}`)); });
    svg.appendChild(s("text", { x: 2, y: 12, class: "axis-title" }, T("pr_ba_axis")));
    for (let i = 0; i < 8; i++) svg.appendChild(s("text", { x: X(i), y: H - pad.b + 16, class: "tick", "text-anchor": "middle" }, `B${i + 1}`));
    const path = (v) => v.map((y, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(y).toFixed(1)}`).join(" ");
    svg.appendChild(s("path", { d: path(B.blocks_L), class: "pr-line pr-ln-l" }));
    svg.appendChild(s("path", { d: path(B.blocks_D), class: "pr-line pr-ln-d" }));
    B.blocks_L.forEach((v, i) => svg.appendChild(s("circle", { cx: X(i), cy: Y(v), r: 4, class: "pr-pt pr-ln-l" })));
    B.blocks_D.forEach((v, i) => svg.appendChild(s("rect", { x: X(i) - 4, y: Y(v) - 4, width: 8, height: 8, class: "pr-pt pr-ln-d" })));
    svg.appendChild(s("text", { x: X(7) + 9, y: Y(B.blocks_L[7]) + 4, class: "pr-lbl" }, "L"));
    svg.appendChild(s("text", { x: X(7) + 9, y: Y(B.blocks_D[7]) + 4, class: "pr-lbl" }, "D"));
    for (let i = 0; i < 8; i++) {
      const g = s("g", { class: "pr-hit", tabindex: "0", "data-block": String(i + 1) });
      g.appendChild(s("rect", { x: X(i) - step / 2, y: pad.t, width: step, height: H - pad.b - pad.t, class: "pr-hit-r" }));
      prTipOn(g, T("pr_ba_tip", i + 1), [[T("pr_ba_l"), prPct(B.blocks_L[i]), "var(--series-1)"], [T("pr_ba_d"), prPct(B.blocks_D[i]), "var(--series-2)"], [T("pr_th_diff"), `${sgnL(B.blocks_diff[i], 2)} pp`]]);
      svg.appendChild(g);
    }
    return svg;
  }

  // ---- 4. pooled accuracy over the test trials
  // ---- 4b. CHG-0050 (DEC-0121): does choosing sensors and windows improve the prediction?
  // Chronological evaluation of five strategies (dot chart, accuracy over the same 3,461 test trials), and, apart and
  // always visible, the retrospective exploration of mirror pairs: its 70.93 % never enters the chronological chart.
  const PR_SEL_KEY = { D250: "d250", D14: "d14", GA: "ga", BDE: "bde", RS: "rs" };
  function prSelection() {
    const S = PR.selection, Dd = PR.design;
    if (!S) return [];
    const i0 = S.order.indexOf("D250");
    const how = add(h("details", { class: "pr-tech pr-sel-how", translate: "no" }), tn("summary", {}, T("pr_sel_how")),
      add(h("div", { class: "pr-tech-in" }), add(h("ol", { class: "pr-list" }),
        tn("li", {}, T("pr_sel_how1", S.pairs, intL(S.subsets), S.windows_pairs, intL(S.configurations), intL(S.configurations_controls), S.retro_auroc_pairs, prPct(S.retro_auroc_acc), S.retro_ba_pairs, prPct(S.retro_ba_acc))),
        tn("li", {}, T("pr_sel_how2", S.searches, S.seeds.length, S.blocks, intL(S.hito), intL(S.candidates_total), S.contacts, S.windows_searchable)),
        tn("li", {}, T("pr_sel_how3", S.same_window[0], S.same_window[1], S.same_window[2], S.searches, S.same_group_two_windows))),
        tTable([T("pr_sel_th_m"), T("pr_sel_th_acc"), T("pr_sel_th_ba"), T("pr_sel_th_err"), T("pr_sel_th_range")],
          S.order.map((m, i) => ({ attrs: { "data-sel": m }, cells: [T(`pr_sel_${PR_SEL_KEY[m]}`), prPct(S.acc[i]), prPct(S.ba[i]),
            T("pr_sel_err", intL(S.errors[i]), S.seeds_per_row[i] > 1 ? `${S.seeds_per_row[i]} × ${intL(Dd.test_trials)}` : intL(Dd.test_trials)),
            S.seeds_per_row[i] > 1 ? `${numL(S.seed_acc_range[i][0], 2)}–${numL(S.seed_acc_range[i][1], 2)} %` : "—"] })), "pr-table pr-sel-table")));
    const retro = prBox("lim", [
      tn("p", { class: "pr-retro-big" }, T("pr_retro_1", prPct(S.retro_ba_acc), S.retro_ba_pairs, intL(S.subsets), S.windows_pairs)),
      prP(T("pr_retro_2", prPct(S.retro_ba_ba), S.random_corr_max_ba.map((v) => prPct(v)).join(" / "))),
      prP(T("pr_retro_3", prPct(S.retro_second_ba), prPct(S.retro_second_acc))),
      prP(T("pr_retro_4")),
    ], "pr-retro", "pr_tag_retro");
    return [
      tn("h4", { class: "pr-h4 pr-sel-h", id: "pr-sel" }, T("pr_sel_t")),
      prBox("ev", [tn("b", { class: "pr-box-t" }, T("pr_sel_head", prPct(S.acc[i0]))),
        prP(T("pr_sel_primary", sgnL(S.primary_contrast_pp, 2), ciL(S.primary_ci), S.primary_blocks_positive, S.blocks))]),
      prBox("lim", prP(T("pr_sel_badge", intL(Dd.test_trials), Dd.test_sessions))),
      prFig(prSelSchema),
      prFig(prSelChart, "pr-sel-fig"),
      prP(T("pr_sel_notes", intL(Dd.test_trials)), "legend small pr-sel-notes"),
      retro,
      how,
    ];
  }
  function prSelSchema(W) { // fixed references against free two-group searches (a drawing, not data)
    const S = PR.selection, w = Math.min(W, 760), wide = w >= 600, colW = wide ? (w - 24) / 2 : w - 2;
    const g = s("g");
    const panel = (x, y, title, rows, foot, cls) => {
      const box = s("rect", { x, y, width: colW, height: 10, rx: 4, class: `pr-node ${cls}` });
      g.appendChild(box);
      const tl = prWrap(title, colW - 20, 2);
      g.appendChild(prText(x + 10, y + 18, tl, { class: "pr-lbl pr-lbl-b" }, 13));
      let yy = y + 24 + tl.length * 13 + 8;
      rows.forEach(([head, body]) => {
        g.appendChild(prText(x + 10, yy, prWrap(head, colW - 20, 1), { class: "pr-lbl pr-lbl-b" }));
        const bl = prWrap(body, colW - 20, 3);
        g.appendChild(prText(x + 10, yy + 14, bl, { class: "pr-lbl pr-cap" }, 12));
        yy += 24 + bl.length * 12;
      });
      if (foot) { const fl = prWrap(foot, colW - 20, 2); g.appendChild(prText(x + 10, yy + 4, fl, { class: "pr-lbl pr-val" }, 13)); yy += 18 + (fl.length - 1) * 13; }
      box.setAttribute("height", yy - y);
      return yy - y;
    };
    const h1 = panel(1, 4, T("pr_sel_sc_fixed"), [[T("pr_sel_d250"), T("pr_sel_d250_d")], [T("pr_sel_d14"), T("pr_sel_d14_d")]], null, "pr-c");
    const h2 = panel(wide ? colW + 23 : 1, wide ? 4 : h1 + 16, T("pr_sel_sc_free"), [[T("pr_sel_sc_x"), T("pr_sel_sc_free_d")], [T("pr_sel_sc_fit"), T("pr_sel_sc_fit_d")]],
      T("pr_sel_sc_foot", S.searches, intL(S.hito), S.seeds.length), "pr-d");
    if (wide) { const hm = Math.max(h1, h2); $$("rect", g).forEach((r) => r.setAttribute("height", hm)); }
    const H = (wide ? Math.max(h1, h2) : h1 + 16 + h2) + 8, svg = prSvg(w, H, T("pr_sel_sc_aria"), "pr-sel-sc");
    svg.appendChild(g);
    return svg;
  }
  function prSelChart(W) { // accuracy of the five strategies over the 3,461 test trials; reference line at D250
    const S = PR.selection, w = Math.min(W, 760), lw = w >= 600 ? Math.min(300, w * 0.42) : 0, rh = lw ? 52 : 66, top = 30, H = top + S.order.length * rh + 40;
    const X = scale(60, 72, lw + 10, w - 60);
    const svg = prSvg(w, H, T("pr_sel_aria", S.order.map((m, i) => `${T(`pr_sel_${PR_SEL_KEY[m]}`)} ${prPct(S.acc[i])}`).join("; ")), "pr-sel");
    [60, 62, 64, 66, 68, 70, 72].forEach((v) => { svg.appendChild(s("line", { x1: X(v), x2: X(v), y1: top - 6, y2: H - 36, class: "grid" })); svg.appendChild(s("text", { x: X(v), y: H - 22, class: "tick", "text-anchor": "middle" }, `${v}`)); });
    const ref = S.acc[S.order.indexOf("D250")];
    svg.appendChild(s("line", { x1: X(ref), x2: X(ref), y1: top - 10, y2: H - 36, class: "pr-ref-line" }));
    svg.appendChild(s("text", { x: X(ref), y: top - 14, class: "pr-lbl pr-lbl-b", "text-anchor": "middle" }, `D250 · ${prPct(ref)}`));
    S.order.forEach((m, i) => {
      const y = top + i * rh, k = PR_SEL_KEY[m], g = s("g", { class: `pr-sel-row pr-sel-${k}`, tabindex: "0", "data-sel": m });
      const name = T(`pr_sel_${k}`), desc = T(`pr_sel_${k}_d`);
      if (lw) { g.appendChild(prText(4, y + 14, prWrap(name, lw - 8, 1), { class: "pr-lbl pr-lbl-b" })); g.appendChild(prText(4, y + 28, prWrap(desc, lw - 8, 2), { class: "pr-lbl pr-cap" }, 12)); }
      else { g.appendChild(prText(4, y + 2, prWrap(name, w - 8, 1), { class: "pr-lbl pr-lbl-b" })); g.appendChild(prText(4, y + 16, prWrap(desc, w - 8, 1), { class: "pr-lbl pr-cap" })); }
      const cy = lw ? y + 20 : y + 34, rg = S.seed_acc_range[i];
      if (S.seeds_per_row[i] > 1) svg.appendChild(s("line", { x1: X(rg[0]), x2: X(rg[1]), y1: cy, y2: cy, class: "pr-sel-range" }));
      g.appendChild(s("circle", { cx: X(S.acc[i]), cy, r: 6, class: `pr-sel-dot${m === "D250" ? " pr-sel-ref" : ""}` }));
      g.appendChild(s("text", { x: X(Math.max(S.acc[i], rg[1])) + 10, y: cy + 4, class: "pr-lbl pr-val" }, prPct(S.acc[i])));
      prTipOn(g, name, [[T("pr_sel_th_acc"), prPct(S.acc[i])], [T("pr_sel_th_ba"), prPct(S.ba[i])], [T("pr_sel_th_range"), S.seeds_per_row[i] > 1 ? `${numL(rg[0], 2)}–${numL(rg[1], 2)} %` : "—"]]);
      svg.appendChild(g);
    });
    svg.appendChild(s("text", { x: w - 4, y: H - 4, class: "tick", "text-anchor": "end" }, T("pr_sel_axis")));
    return svg;
  }

  function prPoolChart(W) {
    const P = PR.pooled, w = Math.min(W, 760), rows = [["D", P.D, T("pr_bar_D"), 2], ["S", P.S, T("pr_bar_S"), 2], ["P01N", P.P01N, T("pr_bar_P01"), 1], ["P22", P.P22, T("pr_bar_P22"), 1]];
    const rh = 46, H = rows.length * rh + 34, X = scale(50, 75, 8, w - 64);
    const svg = prSvg(w, H, T("pr_pool_aria", intL(PR.design.test_trials)), "pr-pool");
    [50, 55, 60, 65, 70, 75].forEach((v) => { svg.appendChild(s("line", { x1: X(v), x2: X(v), y1: 4, y2: H - 26, class: v === 50 ? "chance" : "grid" })); svg.appendChild(s("text", { x: X(v), y: H - 12, class: "tick", "text-anchor": "middle" }, `${v}`)); });
    rows.forEach(([k, v, label, d], i) => {
      const y = 6 + i * rh, g = s("g", { class: `pr-bar pr-bar-${k}`, tabindex: "0", "data-bar": k });
      g.appendChild(s("text", { x: 8, y: y + 12, class: "pr-lbl" }, prWrap(label, w - 80, 1)[0]));
      g.appendChild(s("rect", { x: X(50), y: y + 18, width: Math.max(2, X(v) - X(50)), height: 16, rx: 3, class: `pr-bar-r pr-b-${k}` }));
      g.appendChild(s("text", { x: X(v) + 6, y: y + 31, class: "pr-lbl pr-val" }, prPct(v, d)));
      const extra = k === "D" ? [[T("pr_tip_hits"), `${intL(P.D_hits)} / ${intL(PR.design.test_trials)}`]] : k === "S" ? [[T("pr_tip_seeds"), T("pr_tip_post")]] : [];
      prTipOn(g, label, [[T("pr_pool_m"), prPct(v, d)], ...extra]);
      svg.appendChild(g);
    });
    svg.appendChild(s("text", { x: w - 4, y: H - 12, class: "tick", "text-anchor": "end" }, "%"));
    return svg;
  }
  function prSBlocks(W) {
    const P = PR.pooled, Dd = PR.design, w = Math.min(W, 760), H = 190, pad = { l: 34, r: 8, t: 22, b: 26 };
    const step = (w - pad.l - pad.r) / 8, Y = scale(50, 85, H - pad.b, pad.t);
    const svg = prSvg(w, H, T("pr_sb_aria"), "pr-sb");
    [50, 60, 70, 80].forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: w - pad.r, y1: Y(v), y2: Y(v), class: v === 50 ? "chance" : "grid" })); svg.appendChild(s("text", { x: pad.l - 5, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, `${v}`)); });
    P.S_blocks.forEach((v, i) => {
      const x = pad.l + i * step + step * 0.18, bw = step * 0.64, g = s("g", { class: "pr-sbar", tabindex: "0", "data-block": String(i + 1) });
      g.appendChild(s("rect", { x, y: Y(v), width: bw, height: Y(50) - Y(v), rx: 3, class: "pr-b-S" }));
      g.appendChild(s("text", { x: x + bw / 2, y: Y(v) - 5, class: "tick pr-val", "text-anchor": "middle" }, numL(v, 1)));
      g.appendChild(s("text", { x: x + bw / 2, y: H - pad.b + 16, class: "tick", "text-anchor": "middle" }, `B${i + 1}`));
      prTipOn(g, `B${i + 1}`, [[T("pr_pool_m"), prPct(v, 1)], [T("pr_th_test"), intL(Dd.block_test_trials[i])]]);
      svg.appendChild(g);
    });
    svg.appendChild(s("text", { x: 2, y: 12, class: "axis-title" }, T("pr_sb_axis")));
    return svg;
  }

  // ---- 5. errors and denominators (interactive; always starts with every trial)
  function prQData(side, pop) {
    const q = PR.quartiles[side];
    return [0, 1, 2, 3].map((i) => {
      const k = q.hits[i], m = q.errors[i];
      const n = pop === "miss" ? m : pop === "hit" ? k : k + m;
      const w = pop === "miss" ? q.w_errors[i] : pop === "hit" ? q.w_hits[i] : q.w_errors[i] + q.w_hits[i];
      const u = pop === "miss" ? q.n3_errors[i] : pop === "hit" ? q.n3_hits[i] : q.n3_errors[i] + q.n3_hits[i];
      return { q: `Q${i + 1}`, k, m, n, w, u, y: w / (3 * n) };
    });
  }
  function prB5() {
    const Q = PR.quartiles, P = PR.pooled, box = h("div", { class: "pr-q", translate: "no" });
    const sumOf = (a) => a.reduce((x, y) => x + y, 0), tot = (side) => sumOf(Q[side].hits) + sumOf(Q[side].errors);
    const draw = (focusKey) => {
      const pop = state.prPop || "all", side = state.prBtn || "left", data = prQData(side, pop);
      box.innerHTML = "";
      const counts = { all: tot(side), miss: sumOf(Q[side].errors), hit: sumOf(Q[side].hits) };
      const grp = (label, key, cur, opts) => add(h("div", { class: "pr-seg", role: "group", "aria-label": label }), tn("span", { class: "pr-tl" }, label),
        opts.map(([v, text]) => { const b = btn("", () => { state[key] = v; draw(`${key}:${v}`); }, "btn btn-small pr-opt", { "data-pr-opt": `${key}:${v}`, "aria-pressed": String(cur === v) }); b.textContent = text; return b; }));
      box.appendChild(add(h("div", { class: "pr-q-ctl" }),
        grp(T("pr_pop_label"), "prPop", pop, [["all", T("pr_pop_all", intL(counts.all))], ["miss", T("pr_pop_miss", intL(counts.miss))], ["hit", T("pr_pop_hit", intL(counts.hit))]]),
        grp(T("pr_btn_label"), "prBtn", side, [["left", T("pr_btn_left", intL(tot("left")))], ["right", T("pr_btn_right", intL(tot("right")))]])));
      const popName = T(`pr_pop_${pop}_s`), sideName = T(`pr_btn_${side}_s`);
      box.appendChild(tn("p", { class: "pr-q-live", "aria-live": "polite", "data-pr-live": `${pop}:${side}` },
        T("pr_q_live", popName, sideName, prPct(100 * data[0].y, 1), intL(3 * data[0].n), prPct(100 * data[3].y, 1), intL(3 * data[3].n))));
      box.appendChild(prFig((W) => prQChart(W, data, side, pop)));
      const sum = data.reduce((a, r) => ({ k: a.k + r.k, m: a.m + r.m, n: a.n + r.n, w: a.w + r.w, u: a.u + r.u }), { k: 0, m: 0, n: 0, w: 0, u: 0 });
      const cellW = (r) => T("pr_c_frac", prPct((100 * r.w) / (3 * r.n), 1), intL(r.w), intL(3 * r.n), intL(r.n));
      const cellU = (r) => T("pr_c_unan", intL(r.u), intL(r.n), prPct((100 * r.u) / r.n, 1));
      const rows = data.map((r) => ({ attrs: { "data-q": r.q }, cells: [r.q, intL(r.k), intL(r.m), intL(r.n), cellW(r), cellU(r)] }));
      rows.push({ attrs: { "data-q": "all", class: "pr-tot" }, cells: [T("pr_th_total"), intL(sum.k), intL(sum.m), intL(sum.n), cellW(sum), cellU(sum)] });
      box.appendChild(tTable([T("pr_th_q"), T("pr_th_dhit"), T("pr_th_dmiss"), T("pr_th_n", popName), T("pr_th_serr"), T("pr_th_unan")], rows, "pr-table pr-q-table"));
      box.appendChild(prP(T("pr_q_method"), "legend small pr-q-method"));
      if (focusKey && !window.__selftest) { const f = $(`[data-pr-opt="${focusKey}"]`, box); if (f) f.focus(); }
    };
    draw();
    const L = Q.left, ex = 3; // the guided reading: left button, Q4
    const n4 = L.hits[ex] + L.errors[ex];
    return [
      prP(T("pr_b5_lead", prPct(100 * L.y_errors[ex], 1), prPct(P.D))),
      prP(T("pr_q_def"), "pr-q-def"),
      prBox("lim", prP(T("pr_q_lim")), "pr-q-lim"),
      box,
      add(h("div", { class: "pr-card pr-guide", "data-pr-card": "guide" }), tn("div", { class: "pr-card-t" }, T("pr_q_ex_t")),
        tn("p", {}, T("pr_q_ex", intL(n4), intL(L.hits[ex]), prPct((100 * L.hits[ex]) / n4, 1), intL(L.errors[ex]), prPct(100 * L.y_errors[ex], 1), prPct((100 * L.n3_errors[ex]) / L.errors[ex], 1)))),
      prBox("lim", prP(T("pr_q_notes"))),
    ];
  }
  function prQChart(W, data, side, pop) {
    const w = Math.min(W, 640), H = 214, pad = { l: 36, r: 8, t: 22, b: 44 }, step = (w - pad.l - pad.r) / 4, Y = scale(0, 100, H - pad.b, pad.t);
    const svg = prSvg(w, H, T("pr_q_aria", T(`pr_pop_${pop}_s`), T(`pr_btn_${side}_s`)), "pr-qc");
    [0, 25, 50, 75, 100].forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: w - pad.r, y1: Y(v), y2: Y(v), class: "grid" })); svg.appendChild(s("text", { x: pad.l - 5, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, `${v}`)); });
    data.forEach((r, i) => {
      const x = pad.l + i * step + step * 0.2, bw = step * 0.6, v = 100 * r.y, g = s("g", { class: "pr-qbar", tabindex: "0", "data-q": r.q });
      g.appendChild(s("rect", { x, y: Y(v), width: bw, height: Y(0) - Y(v), rx: 3, class: `pr-q-${side}` }));
      g.appendChild(s("text", { x: x + bw / 2, y: Y(v) - 5, class: "tick pr-val", "text-anchor": "middle" }, prPct(v, 1)));
      g.appendChild(s("text", { x: x + bw / 2, y: H - pad.b + 15, class: "pr-lbl", "text-anchor": "middle" }, i === 0 ? `Q1 · ${T("pr_q_near")}` : i === 3 ? `Q4 · ${T("pr_q_far")}` : r.q));
      g.appendChild(s("text", { x: x + bw / 2, y: H - pad.b + 30, class: "tick", "text-anchor": "middle" }, T("pr_q_n", intL(r.n))));
      prTipOn(g, r.q, [[T("pr_th_serr"), T("pr_c_frac", prPct(v, 1), intL(r.w), intL(3 * r.n), intL(r.n))], [T("pr_th_unan"), T("pr_c_unan", intL(r.u), intL(r.n), prPct((100 * r.u) / r.n, 1))]]);
      svg.appendChild(g);
    });
    svg.appendChild(s("text", { x: 2, y: 11, class: "axis-title" }, T("pr_q_axis")));
    return svg;
  }

  // ---- 6. complementarity and its limits
  function prBalance(W) { // bars proportional to their counts: 1,037 errors of D against 2,424 hits
    const C = PR.comp, P = PR.pooled, w = Math.min(W, 760), H = 150, full = w - 16, X = (n) => (full * n) / P.D_hits;
    const svg = prSvg(w, H, T("pr_bal_aria"), "pr-bal");
    const defs = s("defs"), pat = s("pattern", { id: "pr-stripe", width: 6, height: 6, patternUnits: "userSpaceOnUse", patternTransform: "rotate(45)" });
    pat.appendChild(s("rect", { width: 6, height: 6, class: "pr-stripe-bg" })); pat.appendChild(s("line", { x1: 0, y1: 0, x2: 0, y2: 6, class: "pr-stripe-ln" }));
    defs.appendChild(pat); svg.appendChild(defs);
    const row = (y, n, part, cls, title, lab) => {
      svg.appendChild(prText(8, y, prWrap(title, w - 16, 1), { class: "pr-lbl" }));
      svg.appendChild(s("rect", { x: 8, y: y + 6, width: X(n), height: 18, rx: 3, class: "pr-bal-all" }));
      svg.appendChild(s("rect", { x: 8, y: y + 6, width: X(part), height: 18, rx: 3, class: cls }));
      svg.appendChild(prText(8, y + 40, prWrap(lab, w - 16, 1), { class: "pr-lbl pr-val" }));
    };
    row(14, P.D_errors, C.recover_n, "pr-bal-rec", T("pr_bal_err", intL(P.D_errors)), T("pr_bal_rec", numL(C.recover_n, 2), prPct(C.recover_pct)));
    row(84, P.D_hits, C.lose_n, "pr-bal-lose", T("pr_bal_hit", intL(P.D_hits)), T("pr_bal_lose", numL(C.lose_n, 2), prPct(C.lose_pct)));
    return add(h("div", { class: "pr-bal-wrap" }), svg, tn("p", { class: "pr-net" }, T("pr_bal_net", sgnL(C.net_pp, 2), ciL(C.net_ci))));
  }

  // ---- 7. signal quality and open physiological questions
  // ------------------------------------------------------------------ CHG-0051 / DEC-0124: the nine-section report
  // Presentation (one section at a time, for a video call) and Technical detail (every section, every table open).
  // Navigation 1–9, ← / →, full screen and print. Every figure comes from D.pressing_results (checked by the generator);
  // every wave, distribution, threshold and detector drawn here is synthetic and says so (DEC-0124 D5).
  const PR_N = 9;
  const prCur = () => Math.max(1, Math.min(PR_N, state.prCur || 1));
  const prRM = () => { try { return !!window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; } };
  let PR_GEN = 0; // bumped at every render: running animations of an older render stop themselves
  const prFS = () => !!(document.fullscreenEnabled && document.documentElement.requestFullscreen);
  function prToggleFS(el) {
    try { if (document.fullscreenElement) document.exitFullscreen(); else if (el && el.requestFullscreen) el.requestFullscreen(); } catch (e) { /* not allowed here */ }
  }
  const prSynTag = () => tn("span", { class: "pr-syn", "data-pr-syn": "1" }, T("pr_syn"));
  function prRng(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  }
  const prGauss = (r) => { let u = 0; while (!u) u = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r()); };
  const prMean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  const prClamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));
  const prLerp = (a, b, k) => a + (b - a) * k;
  const prEase = (k) => (k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2);
  // ---- the synthetic example: 15 + 14 waves over [−500, 0) ms at 1,000 Hz. A drift common to all 29 contacts (it cancels
  // in L − R), oscillations and noise per contact, and a shift of each array in the last 250 ms whose sign depends on
  // the example. Nothing here is recorded data; L, R and D250 are computed from these very numbers.
  const PR_SYN = {}, PR_THETA = -1; // the illustrative decision threshold (µV), not a learned cut
  function prSynth(ex) {
    if (PR_SYN[ex]) return PR_SYN[ex];
    const r = prRng(ex === "left" ? 20261221 : 20261222), n = 500, t0 = -500;
    const drift = Array.from({ length: n }, (_, k) => 5 * Math.sin((2 * Math.PI * 1.3 * (t0 + k)) / 1000 + 0.7));
    const eff = ex === "left" ? { L: 4, R: -3 } : { L: -5, R: 3 };
    const chan = (side) => {
      const f = [6 + 4 * r(), 11 + 6 * r(), 20 + 10 * r()], a = [4 + 4 * r(), 3 + 3 * r(), 2 + 2 * r()], ph = [r(), r(), r()].map((x) => 2 * Math.PI * x);
      let ar = 0;
      return Array.from({ length: n }, (_, k) => {
        const tm = t0 + k, on = tm >= -250 ? Math.min(1, (tm + 250) / 60) : 0;
        ar = 0.85 * ar + 1.6 * prGauss(r);
        return drift[k] + f.reduce((acc, fi, j) => acc + a[j] * Math.sin((2 * Math.PI * fi * tm) / 1000 + ph[j]), 0) + ar + on * eff[side];
      });
    };
    const L = Array.from({ length: 15 }, () => chan("L")), R = Array.from({ length: 14 }, () => chan("R"));
    const win = (arr) => arr.reduce((acc, c) => acc + c.slice(250).reduce((x, y) => x + y, 0), 0) / (arr.length * 250);
    const wave = (arr) => Array.from({ length: n }, (_, k) => arr.reduce((acc, c) => acc + c[k], 0) / arr.length);
    const mL = win(L), mR = win(R);
    return (PR_SYN[ex] = { L, R, mL, mR, d: mL - mR, wL: wave(L), wR: wave(R), n });
  }
  // ---- the two arrays (DEC-0124 D4): positions within each array from electrodes.tsv; their placement on the drawn
  // brain is illustrative (no MRI / CT, relative position of the arrays undocumented). CH11, CH26, CH27 are discarded.
  const prGeo = () => (PR.geometry && PR.geometry.elec ? PR.geometry.elec : []);
  const prUsed = (side) => prGeo().filter((e) => e[3] === side && e[4] === "used");
  function prBrain(g, box) {
    const { x: bx, y: by, w: bw, h: bh } = box, BW = Math.min(bw * 0.94, (bh * 0.94) / 1.2), BH = BW * 1.2, cx = bx + bw / 2, top = by + (bh - BH) / 2;
    const P = (fx, fy) => `${(cx + fx * BW).toFixed(1)},${(top + fy * BH).toFixed(1)}`;
    [-1, 1].forEach((sg) => {
      g.appendChild(s("path", { d: `M${P(sg * 0.012, 0.03)} C${P(sg * 0.3, -0.03)} ${P(sg * 0.53, 0.22)} ${P(sg * 0.5, 0.47)} C${P(sg * 0.49, 0.78)} ${P(sg * 0.3, 1.0)} ${P(sg * 0.012, 0.97)} Z`, class: "pr-brain" }));
      [[0.05, 0.56, 0.16, 0.5, 0.3, 0.44, 0.42, 0.36], [0.2, 0.17, 0.3, 0.25, 0.35, 0.3, 0.46, 0.28], [0.12, 0.72, 0.22, 0.68, 0.32, 0.64, 0.4, 0.68]]
        .forEach((c) => g.appendChild(s("path", { d: `M${P(sg * c[0], c[1])} C${P(sg * c[2], c[3])} ${P(sg * c[4], c[5])} ${P(sg * c[6], c[7])}`, class: "pr-sulcus" })));
    });
    g.appendChild(s("text", { x: cx, y: top - 4, class: "pr-lbl pr-cap", "text-anchor": "middle" }, T("pr_br_ros")));
    const k = (BW * 0.4) / 30.5, oy = top + BH * 0.64, ca = Math.cos(0.38), sa = Math.sin(0.38);
    const pos = (e) => { const sg = e[3] === "L" ? -1 : 1, ax = Math.abs(e[1]) * k, ay = e[2] * k; return [cx + sg * BW * 0.045 + sg * ay * ca, oy - ax - ay * sa]; };
    return { pos, BW, BH, top, cx, k };
  }
  function prElecTip(e) {
    const why = e[4] === "used" ? T("pr_el_used") : e[4] === "ref" ? T("pr_el_ref") : T("pr_el_bad");
    return [[T("pr_el_arr"), T(e[3] === "L" ? "pr_el_left" : "pr_el_right")], [T("pr_el_xy"), `${numL(e[1], 1)}, ${numL(e[2], 1)} mm`], [T("pr_el_st"), why]];
  }
  function prElec(g, e, p, r, opts = {}) {
    const el = s("g", { class: `pr-el pr-el-${e[4] === "used" ? (e[3] === "L" ? "l" : "r") : "x"}${opts.dim ? " pr-el-dim" : ""}${opts.hi ? " pr-el-hi" : ""}`, "data-el": e[0], ...(opts.focus ? { tabindex: "0" } : {}) });
    if (e[4] === "used") el.appendChild(s("circle", { cx: p[0], cy: p[1], r, class: "pr-el-dot" }));
    else {
      el.appendChild(s("circle", { cx: p[0], cy: p[1], r, class: "pr-el-ring" }));
      const q = r * 0.62;
      el.appendChild(s("path", { d: `M${p[0] - q},${p[1] - q} L${p[0] + q},${p[1] + q} M${p[0] + q},${p[1] - q} L${p[0] - q},${p[1] + q}`, class: "pr-el-cross" }));
    }
    if (opts.label) el.appendChild(s("text", { x: p[0] + (e[3] === "L" ? -r - 2 : r + 2), y: p[1] + 3, class: "pr-el-name", "text-anchor": e[3] === "L" ? "end" : "start" }, e[0]));
    if (opts.focus) prTipOn(el, e[0], prElecTip(e));
    g.appendChild(el);
    return el;
  }

  // ================================================================== section 4: the D250 animation (seven scenes)
  const PRA = { scene: 0, t: 1, playing: false, speed: 1, fx: true, ex: "left", raf: 0, timer: 0, gen: 0 };
  const PRA_SCENES = 7, PRA_DUR = [6000, 7000, 6000, 8000, 6500, 7000, 6000];
  function praStop() { PRA.playing = false; cancelAnimationFrame(PRA.raf); clearTimeout(PRA.timer); }
  function praRender() {
    const host = $("#pr-anim");
    if (!host) return;
    const stage = $(".pr-stage", host), cap = $(".pr-anim-cap", host), fx = $(".pr-anim-fx", host);
    stage.innerHTML = "";
    const W = Math.max(280, Math.min(1040, stage.clientWidth || host.clientWidth || 760));
    stage.appendChild(PRA.scene === 6 ? praScene7(W, PRA.t) : PRA_DRAW[PRA.scene](W, PRA.t, prSynth(PRA.ex)));
    const k = PRA.scene + 1;
    cap.innerHTML = "";
    add(cap, tn("div", { class: "pr-anim-k" }, T("pr_sc_k", k, PRA_SCENES)), tn("h4", { class: "pr-anim-t" }, T(`pr_sc${k}_t`)), tn("p", { class: "pr-anim-b" }, T(`pr_sc${k}_b`)));
    fx.hidden = !PRA.fx;
    fx.innerHTML = "";
    if (PRA.fx) add(fx, praFormulas(k));
    $$("[data-pra-scene]", host).forEach((b) => b.setAttribute("aria-current", String(+b.dataset.praScene === k)));
    // the stages of the calculation: done, current, to come; each shows its intermediate result once reached
    $$(".pr-steps li", host).forEach((li, i) => {
      const st = i < PRA.scene || (i === PRA.scene && PRA.t >= 1) ? "done" : i === PRA.scene ? "cur" : "todo";
      li.dataset.state = st;
      const r = $(".pr-step-r", li);
      if (r) r.textContent = st === "done" ? praStepResult(i) : "";
    });
    const fill = $(".pr-scrub-fill", host);
    if (fill) fill.style.width = `${(100 * Math.min(1, (PRA.scene + (PRA.scene < PRA_SCENES - 1 ? PRA.t : 0)) / (PRA_SCENES - 1))).toFixed(1)}%`;
    $$("[data-pra-ex]", host).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.praEx === PRA.ex)));
    const pb = $('[data-pra="play"]', host);
    if (pb) { pb.textContent = PRA.playing ? `⏸ ${T("pr_an_pause")}` : `▶ ${T("pr_an_play")}`; pb.setAttribute("aria-pressed", String(PRA.playing)); }
    const fb = $('[data-pra="fx"]', host);
    if (fb) fb.setAttribute("aria-pressed", String(PRA.fx));
    host.dataset.scene = String(k);
    // scenes 2–6 draw synthetic waves; scene 1 is the dataset's geometry and scene 7 the real result
    $$(".pr-an-top .pr-syn, .pr-an-top .pr-seg", host).forEach((e) => { e.hidden = k === 1 || k === 7; });
  }
  function praStepResult(i) { // the intermediate result of each stage, from the same numbers as the stage
    const S = prSynth(PRA.ex), Dd = PR.design, P = PR.pooled, uv = (v) => `${sgnL(v, 2)} µV`;
    return [T("pr_fx_contacts", Dd.left_contacts, Dd.right_contacts, Dd.contacts), T("pr_st_r2", Dd.contacts, S.n), T("pr_sc3_win", Dd.late_samples),
      `L = ${uv(S.mL)} · R = ${uv(S.mR)}`, `D250 = ${uv(S.d)}`, T(S.d >= PR_THETA ? "pr_st_r6l" : "pr_st_r6r"), `${prPct(P.D)} · ${intL(P.D_hits)} / ${intL(Dd.test_trials)}`][i];
  }
  function praGo(scene, t = 0) {
    PRA.scene = Math.max(0, Math.min(PRA_SCENES - 1, scene));
    PRA.t = prRM() ? 1 : t;
    praRender();
    if (state.view === PR_VIEW) writeHash();
  }
  function praPlay() {
    const gen = PR_GEN;
    if (PRA.playing) { praStop(); praRender(); return; }
    PRA.playing = true;
    if (PRA.t >= 1 && PRA.scene === PRA_SCENES - 1) { PRA.scene = 0; PRA.t = 0; }
    if (prRM()) { // no movement: each scene appears whole, one after another
      const step = () => {
        if (!PRA.playing || gen !== PR_GEN || !$("#pr-anim")) return;
        PRA.t = 1; praRender();
        if (PRA.scene >= PRA_SCENES - 1) { PRA.playing = false; praRender(); return; }
        PRA.timer = setTimeout(() => { PRA.scene += 1; step(); }, 4500 / PRA.speed);
      };
      step();
      return;
    }
    let last = performance.now();
    const tick = (now) => {
      if (!PRA.playing || gen !== PR_GEN || !$("#pr-anim")) { PRA.playing = false; return; }
      PRA.t = Math.min(1, PRA.t + ((now - last) * PRA.speed) / PRA_DUR[PRA.scene]);
      last = now;
      praRender();
      if (PRA.t >= 1) {
        if (PRA.scene >= PRA_SCENES - 1) { PRA.playing = false; praRender(); return; }
        PRA.timer = setTimeout(() => { if (!PRA.playing) return; PRA.scene += 1; PRA.t = 0; last = performance.now(); PRA.raf = requestAnimationFrame(tick); }, 700 / PRA.speed);
        return;
      }
      PRA.raf = requestAnimationFrame(tick);
    };
    PRA.raf = requestAnimationFrame(tick);
    praRender();
  }
  function praFormulas(k) {
    const S = prSynth(PRA.ex), Dd = PR.design, P = PR.pooled, uv = (v) => `${sgnL(v, 2)} µV`;
    const line = (f, v, cls = "") => add(h("div", { class: `pr-fx ${cls}`.trim() }), tn("span", { class: "pr-fx-f" }, f), v ? tn("span", { class: "pr-fx-v" }, v) : null);
    const L = `L = 1/(${Dd.left_contacts}·${Dd.late_samples}) · Σᵢ Σₜ Vᵢ,ₜ`, R = `R = 1/(${Dd.right_contacts}·${Dd.late_samples}) · Σⱼ Σₜ Vⱼ,ₜ`;
    if (k <= 2) return [line(T("pr_fx_contacts", Dd.left_contacts, Dd.right_contacts, Dd.contacts))];
    if (k === 3) return [line(T("pr_fx_window", Dd.late_samples, intL(Dd.fs_hz)))];
    if (k === 4) return [line(L, `= ${uv(S.mL)}`, "pr-fx-l"), line(R, `= ${uv(S.mR)}`, "pr-fx-r"), tn("p", { class: "pr-fx-note" }, T("pr_fx_live"))];
    if (k === 5) return [line("D250 = L − R", `= ${uv(S.mL)} − (${uv(S.mR)}) = ${uv(S.d)}`, "pr-fx-d"), tn("p", { class: "pr-fx-note" }, T("pr_fx_chain", Dd.contacts, intL(Dd.contacts * Dd.late_samples)))];
    if (k === 6) return [line(T("pr_fx_rule"), ""), tn("p", { class: "pr-fx-note" }, T("pr_fx_conf"))];
    return [line(`${prPct(P.D)} = ${intL(P.D_hits)} / ${intL(Dd.test_trials)}`, "")];
  }
  // shared layout of scenes 2–4: the small brain on the left (or on top on a phone), 29 rows of waves on the right
  function praLayout(W) {
    const wide = W >= 680, H = wide ? 440 : 600;
    const brain = wide ? { x: 4, y: 26, w: W * 0.3, h: H - 70 } : { x: W * 0.15, y: 22, w: W * 0.7, h: 190 };
    const panel = wide ? { x: W * 0.36, y: 30, w: W * 0.64 - 10, h: H - 76 } : { x: 34, y: 232, w: W - 44, h: H - 280 };
    return { wide, H, brain, panel };
  }
  const praRowY = (i, p) => { const gap = 10, rh = (p.h - gap) / 29; return p.y + (i + 0.5) * rh + (i >= 15 ? gap : 0); };
  function praTraces(svg, W, t, S, mode) {
    const Ly = praLayout(W), p = Ly.panel, rh = (p.h - 10) / 29, X = scale(-500, 0, p.x, p.x + p.w), a = (rh * 0.85) / 14;
    const g = s("g", { class: "pr-tr" });
    const geoL = prUsed("L"), geoR = prUsed("R"), b = prBrain(g, Ly.brain);
    const rows = [...S.L.map((v, i) => [v, geoL[i], "l"]), ...S.R.map((v, i) => [v, geoR[i], "r"])];
    const reveal = mode === "reveal" ? prEase(prClamp(t)) : 1;
    if (mode === "window") {
      const k = prEase(prClamp(t / 0.6)), x0 = prLerp(X(0), X(-250), k);
      g.appendChild(s("rect", { x: x0, y: p.y - 6, width: X(0) - x0, height: p.h + 12, class: "pr-win" }));
      g.appendChild(s("rect", { x: X(-500), y: p.y - 6, width: X(-250) - X(-500), height: p.h + 12, class: "pr-win-early", opacity: prClamp((t - 0.5) * 2) }));
    }
    rows.forEach(([v, e, side], i) => {
      const y = praRowY(i, p), pe = e ? b.pos(e) : null;
      if (pe && Ly.wide) g.appendChild(s("path", { d: `M${pe[0].toFixed(1)},${pe[1].toFixed(1)} C${(p.x - 30).toFixed(1)},${pe[1].toFixed(1)} ${(p.x - 40).toFixed(1)},${y.toFixed(1)} ${(p.x - 4).toFixed(1)},${y.toFixed(1)}`, class: `pr-conn pr-conn-${side}`, opacity: 0.25 + 0.5 * reveal }));
      const nk = Math.max(2, Math.round(100 * reveal));
      const d = Array.from({ length: nk }, (_, j) => { const k = j * 5; return `${j ? "L" : "M"}${X(-500 + k).toFixed(1)},${(y - v[k] * a).toFixed(1)}`; }).join(" ");
      g.appendChild(s("path", { d, class: `pr-wave pr-wave-${side}` }));
      if (!Ly.wide) g.appendChild(s("text", { x: p.x - 3, y: y + 3, class: "pr-el-name", "text-anchor": "end" }, e ? e[0] : ""));
    });
    prGeo().forEach((e) => prElec(g, e, b.pos(e), Ly.wide ? 4 : 4.5, {}));
    const ax = p.y + p.h + 10;
    g.appendChild(s("line", { x1: X(-500), x2: X(0), y1: ax, y2: ax, class: "pr-axis" }));
    [-500, -250, 0].forEach((v) => { g.appendChild(s("line", { x1: X(v), x2: X(v), y1: ax, y2: ax + 4, class: "pr-axis" })); g.appendChild(s("text", { x: X(v), y: ax + 16, class: "tick", "text-anchor": v === -500 ? "start" : v === 0 ? "end" : "middle" }, v === 0 ? "0 ms" : `−${-v}`)); });
    g.appendChild(s("circle", { cx: X(0), cy: ax, r: 4.5, class: "pr-zero" }));
    // scale bar: 20 µV
    const sb = 20 * a, sx = p.x + p.w - 2;
    g.appendChild(s("line", { x1: sx, x2: sx, y1: p.y - 4, y2: p.y - 4 + sb, class: "pr-scalebar" }));
    g.appendChild(s("text", { x: sx - 4, y: p.y - 4 + sb / 2 + 3, class: "pr-lbl pr-cap", "text-anchor": "end" }, "20 µV"));
    g.appendChild(s("text", { x: p.x, y: p.y - 10, class: "pr-lbl pr-lbl-b pr-c-l" }, T("pr_an_left_n", PR.design.left_contacts)));
    g.appendChild(s("text", { x: p.x, y: praRowY(15, p) - rh / 2 - 2, class: "pr-lbl pr-lbl-b pr-c-r" }, T("pr_an_right_n", PR.design.right_contacts)));
    svg.appendChild(g);
    return { X, p, a, ax, Ly };
  }
  const praSvg = (W, H, k) => prSvg(W, H, T(`pr_sc${k}_aria`), `pr-anim-svg pr-sc-${k}`);
  function praScene1(W, t) { // brain and sensors
    const wide = W >= 680, H = wide ? 600 : 600, svg = praSvg(W, H, 1);
    const box = wide ? { x: 8, y: 22, w: W * 0.6, h: H - 34 } : { x: 4, y: 22, w: W - 8, h: 360 };
    const g = s("g"), b = prBrain(g, box), geo = prGeo();
    const n = geo.length, shown = Math.ceil(prClamp(t / 0.8) * n);
    geo.forEach((e, i) => { if (i < shown || prRM()) prElec(g, e, b.pos(e), wide ? 6 : 5, { label: wide, focus: true }); });
    svg.appendChild(g);
    const lx = wide ? W * 0.63 : 12, ly = wide ? 80 : box.y + box.h + 22, lw = wide ? W * 0.35 : W - 24;
    const leg = s("g", { class: "pr-legend-g" });
    const row = (y, cls, text, x = false) => {
      const e = ["", 0, 0, cls === "l" ? "L" : "R", x ? "bad" : "used"];
      prElec(leg, e, [lx + 8, y - 4], 6, {});
      leg.appendChild(prText(lx + 22, y, prWrap(text, lw - 26, 2), { class: "pr-lbl" }));
    };
    row(ly, "l", T("pr_sc1_lg_l", PR.design.left_contacts));
    row(ly + 34, "r", T("pr_sc1_lg_r", PR.design.right_contacts));
    row(ly + 68, "l", T("pr_sc1_lg_x", PR.design.excluded.join(", ")), true);
    leg.appendChild(prText(lx, ly + 112, prWrap(T("pr_sc1_place"), lw, 4), { class: "pr-lbl pr-cap" }, 13));
    svg.appendChild(leg);
    return svg;
  }
  function praScene2(W, t, S) { const L = praLayout(W), svg = praSvg(W, L.H, 2); praTraces(svg, W, t, S, "reveal"); return svg; }
  function praScene3(W, t, S) {
    const L = praLayout(W), svg = praSvg(W, L.H, 3), o = praTraces(svg, W, t, S, "window");
    const x0 = o.X(-250), x1 = o.X(0), op = prClamp((t - 0.4) * 2);
    svg.appendChild(prText((x0 + x1) / 2, o.p.y - 12, prWrap(T("pr_sc3_win", PR.design.late_samples), x1 - x0 + 40, 1), { class: "pr-lbl pr-lbl-b", "text-anchor": "middle", opacity: op }));
    svg.appendChild(prText(o.X(0), o.ax + 30, prWrap(T("pr_sc3_zero"), Math.min(W - 20, 320), 2), { class: "pr-lbl pr-cap", "text-anchor": "end", opacity: op }));
    return svg;
  }
  function praScene4(W, t, S) { // the 15 and 14 waves converge on their means, then each mean collapses in time to L and R
    const wide = W >= 680, H = wide ? 440 : 560, svg = praSvg(W, H, 4);
    const px = wide ? 80 : 40, pw = W - px - (wide ? 150 : 16), X = scale(-250, 0, px, px + pw), gap = 30, ph = (H - 80 - gap) / 2;
    const a1 = prEase(prClamp(t / 0.5)), a2 = prEase(prClamp((t - 0.55) / 0.4));
    const grp = (arr, wave, m, top, side, nm) => {
      const yc = top + ph / 2, aS = (ph * 0.42) / 18, ya = (row, n) => top + ((row + 0.5) * ph) / n;
      svg.appendChild(s("line", { x1: px, x2: px + pw, y1: yc, y2: yc, class: "pr-zero-line" }));
      svg.appendChild(s("text", { x: px - 4, y: yc + 3, class: "tick", "text-anchor": "end" }, "0 µV"));
      arr.forEach((v, i) => {
        const base = prLerp(ya(i, arr.length), yc, a1), d = Array.from({ length: 50 }, (_, j) => { const k = 250 + j * 5; return `${j ? "L" : "M"}${X(-250 + j * 5).toFixed(1)},${(base - v[k] * aS * prLerp(0.35, 1, a1)).toFixed(1)}`; }).join(" ");
        svg.appendChild(s("path", { d, class: `pr-wave pr-wave-${side}`, opacity: prLerp(0.9, 0.3, a1) }));
      });
      const dm = Array.from({ length: 50 }, (_, j) => { const k = 250 + j * 5, v = prLerp(wave[k], m, a2); return `${j ? "L" : "M"}${X(-250 + j * 5).toFixed(1)},${(yc - v * aS).toFixed(1)}`; }).join(" ");
      svg.appendChild(s("path", { d: dm, class: `pr-mean pr-mean-${side}`, opacity: a1 }));
      svg.appendChild(s("text", { x: px, y: top - 4, class: `pr-lbl pr-lbl-b pr-c-${side}` }, T(side === "l" ? "pr_an_left_n" : "pr_an_right_n", arr.length)));
      if (a2 > 0) svg.appendChild(s("text", { x: wide ? px + pw + 8 : px + pw, y: yc - m * aS + (wide ? 4 : m >= 0 ? -8 : 18), "text-anchor": wide ? "start" : "end", class: `pr-lbl pr-lbl-b pr-big-v pr-c-${side}`, opacity: a2 }, `${nm} = ${sgnL(m, 2)} µV`));
    };
    grp(S.L, S.wL, S.mL, 34, "l", "L");
    grp(S.R, S.wR, S.mR, 34 + ph + gap, "r", "R");
    const ax = H - 34;
    svg.appendChild(s("line", { x1: px, x2: px + pw, y1: ax, y2: ax, class: "pr-axis" }));
    [-250, -125, 0].forEach((v) => svg.appendChild(s("text", { x: X(v), y: ax + 14, class: "tick", "text-anchor": v === 0 ? "end" : "middle" }, v === 0 ? "0 ms" : `−${-v}`)));
    svg.appendChild(s("circle", { cx: X(0), cy: ax, r: 4.5, class: "pr-zero" }));
    return svg;
  }
  function praScene5(W, t, S) { // the subtraction and the chain 29 → 7,250 → 2 → 1
    const wide = W >= 680, H = wide ? 440 : 560, svg = praSvg(W, H, 5), Dd = PR.design;
    const lim = Math.max(3, Math.abs(S.mL), Math.abs(S.mR)) * 1.35, top = 40, hh = wide ? 220 : 240, Y = scale(-lim, lim, top + hh, top);
    const cx = W / 2, k = prEase(prClamp(t / 0.45)), xl = prLerp(W * 0.2, cx - 60, k), xr = prLerp(W * 0.8, cx + 60, k);
    svg.appendChild(s("line", { x1: W * 0.1, x2: W * 0.9, y1: Y(0), y2: Y(0), class: "pr-zero-line" }));
    svg.appendChild(s("text", { x: W * 0.1 - 4, y: Y(0) + 4, class: "tick", "text-anchor": "end" }, "0"));
    const lvl = (x, m, side, nm) => {
      svg.appendChild(s("rect", { x: x - 34, y: Math.min(Y(m), Y(0)), width: 68, height: Math.max(2, Math.abs(Y(m) - Y(0))), rx: 3, class: `pr-lvl-bar pr-lvl-${side}` }));
      svg.appendChild(s("text", { x, y: m >= 0 ? Y(m) - 6 : Y(m) + 16, class: `pr-lbl pr-lbl-b pr-c-${side}`, "text-anchor": "middle" }, `${nm} = ${sgnL(m, 2)} µV`));
    };
    lvl(xl, S.mL, "l", "L"); lvl(xr, S.mR, "r", "R");
    const k2 = prEase(prClamp((t - 0.45) / 0.3));
    if (k2 > 0) {
      const xa = cx, y1 = Y(S.mR), y2 = prLerp(Y(S.mR), Y(S.mL), k2);
      svg.appendChild(s("line", { x1: xa, x2: xa, y1, y2, class: "pr-d-arrow" }));
      svg.appendChild(s("text", { x: cx, y: top - 14, class: "pr-lbl pr-lbl-b pr-big-v pr-c-d", "text-anchor": "middle", opacity: k2 }, `D250 = L − R = ${sgnL(S.d, 2)} µV`));
    }
    const k3 = prClamp((t - 0.6) / 0.35), items = [T("pr_ch_29", Dd.contacts), T("pr_ch_7250", intL(Dd.contacts * Dd.late_samples)), T("pr_ch_2"), T("pr_ch_1")];
    const cy = top + hh + (wide ? 60 : 50), bw = wide ? (W - 60) / 4 - 14 : (W - 30) / 2 - 8;
    items.forEach((txt, i) => {
      const col = wide ? i : i % 2, row = wide ? 0 : Math.floor(i / 2), x = 14 + col * (bw + (wide ? 22 : 16)), y = cy + row * 74;
      const on = k3 * 4 > i;
      svg.appendChild(s("rect", { x, y, width: bw, height: 56, rx: 5, class: `pr-node pr-chain${on ? " pr-chain-on" : ""}` }));
      svg.appendChild(prText(x + bw / 2, y + 24, prWrap(txt, bw - 12, 2), { class: "pr-lbl pr-lbl-b", "text-anchor": "middle" }, 14));
      if (wide && i < 3) svg.appendChild(s("text", { x: x + bw + 11, y: y + 33, class: "pr-lbl pr-lbl-b", "text-anchor": "middle" }, "→"));
    });
    return svg;
  }
  function praScene6(W, t, S) { // conceptual distributions, the illustrative threshold, the example's D250 falling into place
    const wide = W >= 680, H = wide ? 440 : 520, svg = praSvg(W, H, 6), pad = 30, X = scale(-24, 18, pad, W - pad), base = H - 90, hgt = H - 190;
    const pdf = (x, m, sd) => Math.exp(-0.5 * ((x - m) / sd) ** 2);
    const curve = (m, sd, cls) => { const pts = []; for (let x = -24; x <= 18; x += 0.5) pts.push(`${pts.length ? "L" : "M"}${X(x).toFixed(1)},${(base - pdf(x, m, sd) * hgt).toFixed(1)}`); svg.appendChild(s("path", { d: `${pts.join(" ")} L${X(18)},${base} L${X(-24)},${base} Z`, class: cls })); };
    curve(-7, 6.5, "pr-dist pr-dist-r"); curve(4, 6.5, "pr-dist pr-dist-l");
    svg.appendChild(s("text", { x: X(-12), y: base - hgt * 0.75, class: "pr-lbl pr-lbl-b pr-c-r", "text-anchor": "middle" }, T("pr_sc6_rcls")));
    svg.appendChild(s("text", { x: X(9), y: base - hgt * 0.75, class: "pr-lbl pr-lbl-b pr-c-l", "text-anchor": "middle" }, T("pr_sc6_lcls")));
    svg.appendChild(s("line", { x1: pad, x2: W - pad, y1: base, y2: base, class: "pr-axis" }));
    [-20, -10, 0, 10].forEach((v) => svg.appendChild(s("text", { x: X(v), y: base + 15, class: "tick", "text-anchor": "middle" }, v === 0 ? "0" : `${v < 0 ? "−" : "+"}${Math.abs(v)}`)));
    svg.appendChild(s("text", { x: W - pad, y: base + 30, class: "tick", "text-anchor": "end" }, T("pr_sc6_axis")));
    svg.appendChild(s("line", { x1: X(PR_THETA), x2: X(PR_THETA), y1: base - hgt - 20, y2: base + 4, class: "pr-theta" }));
    svg.appendChild(prText(X(PR_THETA) + 6, base - hgt - 22, prWrap(T("pr_sc6_theta"), Math.min(260, W - X(PR_THETA) - 12), 2), { class: "pr-lbl pr-cap" }, 12));
    svg.appendChild(prText(pad, 18, prWrap(T("pr_sc6_dir"), W - 2 * pad, 2), { class: "pr-lbl pr-cap" }, 12));
    const k = prEase(prClamp(t / 0.55)), xd = X(Math.max(-24, Math.min(18, S.d))), yd = prLerp(46, base - 6, k);
    svg.appendChild(s("circle", { cx: xd, cy: yd, r: 7, class: "pr-d-dot" }));
    svg.appendChild(s("text", { x: xd, y: yd - 12, class: "pr-lbl pr-lbl-b pr-c-d", "text-anchor": "middle" }, `D250 = ${sgnL(S.d, 2)} µV`));
    const k2 = prEase(prClamp((t - 0.6) / 0.3));
    if (k2 > 0) {
      const xt = X(PR_THETA), yy = base + 44;
      svg.appendChild(s("line", { x1: xt, x2: prLerp(xt, xd, k2), y1: yy, y2: yy, class: "pr-dist-arrow" }));
      svg.appendChild(s("text", { x: (xt + xd) / 2, y: yy + 16, class: "pr-lbl pr-cap", "text-anchor": "middle" }, T("pr_sc6_dist", numL(Math.abs(S.d - PR_THETA), 2))));
      svg.appendChild(s("text", { x: W / 2, y: H - 8, class: "pr-lbl pr-lbl-b", "text-anchor": "middle", opacity: k2 }, T(S.d >= PR_THETA ? "pr_sc6_say_l" : "pr_sc6_say_r")));
    }
    return svg;
  }
  function praScene7(W, t) { // the result (HTML, so every figure stays readable and selectable)
    const P = PR.pooled, Dd = PR.design, B = PR.ba, d = PR.d250, sc = PR.scene || {}, prep = PR.prep || {};
    const k = prEase(prClamp(t / 0.7));
    const bars = [[T("pr_bar_P22"), P.P22, 1], [T("pr_bar_P01n"), prep.acc ? prep.acc[3] : P.P01N, 2], [T("pr_bar_S7"), P.S, 2], [T("pr_bar_D7"), P.D, 2]];
    const X = (v) => `${(100 * (v - 50)) / 25}%`;
    const wrap = h("div", { class: "pr-s7", role: "group", "aria-label": T("pr_sc7_aria") });
    add(wrap,
      add(h("div", { class: "pr-kpi" }), tn("b", { class: "pr-kpi-v" }, prPct(P.D)), tn("span", { class: "pr-kpi-k" }, T("pr_kpi_acc")), tn("span", { class: "pr-kpi-s" }, T("pr_kpi_sub", intL(P.D_hits), intL(Dd.test_trials)))),
      add(h("div", { class: "pr-s7-bars" }), bars.map(([lab, v, dd], i) => add(h("div", { class: `pr-s7-row${i === 3 ? " pr-s7-d" : ""}`, tabindex: "0", "data-s7": String(i) }),
        tn("span", { class: "pr-s7-l" }, lab), add(h("span", { class: "pr-s7-track" }), h("span", { class: "pr-s7-fill", style: `width:calc(${X(v)} * ${k.toFixed(3)})` })), tn("span", { class: "pr-s7-v" }, prPct(v, dd)))),
        tn("p", { class: "legend small" }, T("pr_s7_axis", intL(Dd.test_trials)))),
      add(h("div", { class: "pr-chips" }),
        [[prPct(B.D), T("pr_chip_ba")], [numL(sc.auroc_within, 4), T("pr_chip_auroc")], [`${sgnL(d.contrast_uv, 2)} µV`, T("pr_chip_uv")], [`${d.negative_sessions}/${Dd.test_sessions}`, T("pr_chip_sess")], [intL(P.D_errors), T("pr_chip_err")]]
          .map(([v, l]) => add(h("div", { class: "pr-chip" }), tn("b", {}, v), tn("span", {}, l)))),
      add(h("div", { class: "pr-openq", role: "note" }), tn("b", {}, T("pr_openq_t")), tn("p", { lang: "en", class: "pr-openq-en" }, C.ui.pr_openq ? C.ui.pr_openq.en : ""),
        LANG !== "en" ? tn("p", { class: "pr-openq-tr" }, T("pr_openq")) : null));
    wrap.querySelectorAll(".pr-s7-row").forEach((r, i) => prTipOn(r, bars[i][0], [[T("pr_pool_m"), prPct(bars[i][1], bars[i][2])], [T("pr_th_test"), intL(Dd.test_trials)]]));
    return wrap;
  }
  const PRA_DRAW = [praScene1, praScene2, praScene3, praScene4, praScene5, praScene6];
  function prAnim() {
    PRA.gen = PR_GEN; PRA.playing = false; PRA.t = 1;
    if (state.prAn) { PRA.scene = state.prAn - 1; state.prAn = 0; } // a link to a scene (#…&pr=4&an=K)
    const host = h("div", { class: "pr-anim", id: "pr-anim", translate: "no" });
    const b = (k, label, fn, attrs = {}) => { const x = btn("", fn, "btn btn-small pr-an-btn", { "data-pra": k, ...attrs }); x.textContent = label; return x; };
    const speed = h("select", { class: "pr-an-speed", "aria-label": T("pr_an_speed"), on: { change: (e) => { PRA.speed = +e.target.value; } } });
    [0.5, 1, 1.5, 2].forEach((v) => speed.appendChild(tn("option", { value: String(v) }, `${numL(v, v % 1 ? 1 : 0)}×`)));
    speed.value = String(PRA.speed);
    const go = (i) => () => { praStop(); praGo(i, 0); };
    const label = (i) => `${T("pr_sc_k", i + 1, PRA_SCENES)} · ${T(`pr_sc${i + 1}_t`)}`;
    // desktop: the seven stages as a vertical list beside the stage (an inner index and the running calculation)
    const steps = add(h("ol", { class: "pr-steps", "aria-label": T("pr_an_scenes") }), Array.from({ length: PRA_SCENES }, (_, i) => {
      const x = btn("", go(i), "pr-step", { "data-pra-scene": String(i + 1), "aria-label": label(i) });
      add(x, tn("span", { class: "pr-step-n", "aria-hidden": "true" }, String(i + 1)), add(h("span", { class: "pr-step-tx" }, ""), tn("span", { class: "pr-step-t" }, T(`pr_sc${i + 1}_t`)), tn("span", { class: "pr-step-r" }, "")));
      return add(h("li", { "data-step": String(i + 1) }), x);
    }));
    // every width: a scrubber of seven nodes joined by a progress bar, in the player's foot
    const scrub = add(h("div", { class: "pr-scrub", role: "group", "aria-label": T("pr_an_scenes") }), h("div", { class: "pr-scrub-bar", "aria-hidden": "true" }, '<span class="pr-scrub-fill"></span>'),
      add(h("div", { class: "pr-scrub-nodes" }), Array.from({ length: PRA_SCENES }, (_, i) => { const x = btn("", go(i), "pr-scrub-node", { "data-pra-scene": String(i + 1), "aria-label": label(i), title: T(`pr_sc${i + 1}_t`) }); x.textContent = String(i + 1); return x; })));
    const ex = add(h("div", { class: "pr-seg", role: "group", "aria-label": T("pr_an_ex") }), tn("span", { class: "pr-tl" }, T("pr_an_ex")),
      ["left", "right"].map((v) => { const x = btn("", () => { PRA.ex = v; praRender(); }, "btn btn-small pr-opt", { "data-pra-ex": v, "aria-pressed": "false" }); x.textContent = T(`pr_an_ex_${v}`); return x; }));
    const ctl = add(h("div", { class: "pr-an-ctl" }),
      b("prev", `⏮ ${T("pr_an_prev")}`, () => { praStop(); praGo(PRA.scene - 1, 0); }),
      b("play", `▶ ${T("pr_an_play")}`, praPlay, { "aria-pressed": "false" }),
      b("next", `${T("pr_an_next")} ⏭`, () => { praStop(); praGo(PRA.scene + 1, 0); }),
      b("replay", `↺ ${T("pr_an_replay")}`, () => { praStop(); PRA.t = 0; praPlay(); }),
      add(tn("label", { class: "pr-an-sp" }), tn("span", { class: "pr-tl" }, T("pr_an_speed")), speed),
      b("fx", T("pr_an_fx"), () => { PRA.fx = !PRA.fx; praRender(); }, { "aria-pressed": "true" }),
      prFS() ? b("fs", `⛶ ${T("pr_fs")}`, () => prToggleFS(host)) : null);
    add(host,
      add(h("div", { class: "pr-an-body" }),
        add(h("div", { class: "pr-an-main" }), add(h("div", { class: "pr-an-top" }), ex, prSynTag()), h("div", { class: "pr-stage", "aria-live": "off" }),
          h("div", { class: "pr-anim-cap", "aria-live": "polite" }), h("div", { class: "pr-anim-fx" })),
        add(h("aside", { class: "pr-an-side" }), tn("div", { class: "pr-steps-h" }, T("pr_st_h")), steps)),
      add(h("div", { class: "pr-an-foot" }), scrub, ctl));
    requestAnimationFrame(() => { if (host.isConnected) praRender(); });
    return host;
  }
  window.addEventListener("resize", () => { if ($("#pr-anim")) praRender(); });

  // ================================================================== the sections
  const prHistBox = (kids) => prBox("lim", kids, "pr-hist", "pr_tag_hist");
  function prS1() { // the historical operating points (DEC-0124 D2)
    const Hh = PR.historical;
    if (!Hh) return [];
    const box = h("div", { class: "pr-s1", translate: "no" });
    const draw = (i) => {
      box.innerHTML = "";
      const cov = Hh.coverage[i], acc = Hh.acc[i];
      const rng = h("input", { type: "range", min: "0", max: String(Hh.coverage.length - 1), step: "1", value: String(i), class: "pr-range", id: "pr-s1-range", "aria-label": T("pr_s1_slider"),
        "aria-valuetext": T("pr_s1_read", prPct(cov), prPct(acc)), on: { input: (e) => { state.prHist = +e.target.value; draw(state.prHist); const r = $("#pr-s1-range"); if (r && !window.__selftest) r.focus(); } } });
      add(box,
        add(h("label", { class: "pr-s1-ctl" }), tn("span", { class: "pr-tl" }, T("pr_s1_slider")), rng),
        tn("p", { class: "pr-s1-read", "aria-live": "polite", "data-pr-hist": String(i) }, T("pr_s1_read", prPct(cov), prPct(acc))),
        add(h("div", { class: "pr-s1-grid" }), prFig((W) => prHistChart(W, i)), prGrid100(Math.round(cov))));
    };
    draw(state.prHist ?? 0);
    return [
      prHistBox([tn("b", { class: "pr-box-t" }, T("pr_s1_hist_t")), prP(T("pr_s1_hist", intL(Hh.trials), Hh.folds, intL(Hh.fold_test)))]),
      prP(T("pr_s1_lead", prPct(Hh.acc[0]), prPct(Hh.coverage[Hh.coverage.length - 1]), prPct(Hh.acc[Hh.acc.length - 1]))),
      box,
      prBox("lim", prP(T("pr_s1_lim"))),
    ];
  }
  function prGrid100(nAcc) { // 100 squares: accepted (filled) and set aside (outlined)
    const n = 10, c = 13, svg = prSvg(n * c + 2, n * c + 2, T("pr_s1_grid_aria", nAcc), "pr-g100");
    for (let i = 0; i < 100; i++) svg.appendChild(s("rect", { x: 1 + (i % n) * c, y: 1 + Math.floor(i / n) * c, width: c - 3, height: c - 3, rx: 2, class: i < nAcc ? "pr-g-acc" : "pr-g-rej" }));
    return add(h("div", { class: "pr-g100-wrap" }), svg, tn("p", { class: "legend small pr-g100-cap" }, T("pr_s1_grid", nAcc, 100 - nAcc)));
  }
  function prCovChart(W, o) { // accuracy against the share of trials kept; x from 100 % (left) to 0 % (right)
    const w = Math.min(W, o.max || 640), H = o.h || 250, pad = { l: 38, r: 14, t: 24, b: 40 }, X = scale(100, 0, pad.l, w - pad.r), Y = scale(o.y0, o.y1, H - pad.b, pad.t);
    const svg = prSvg(w, H, o.aria, `pr-cov ${o.cls || ""}`.trim());
    for (let v = o.y0; v <= o.y1; v += 5) { svg.appendChild(s("line", { x1: pad.l, x2: w - pad.r, y1: Y(v), y2: Y(v), class: "grid" })); svg.appendChild(s("text", { x: pad.l - 5, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, `${v}`)); }
    [100, 75, 50, 25, 0].forEach((v) => svg.appendChild(s("text", { x: X(v), y: H - pad.b + 15, class: "tick", "text-anchor": "middle" }, `${v}`)));
    svg.appendChild(s("text", { x: w - pad.r, y: H - 6, class: "tick", "text-anchor": "end" }, T("pr_cov_x")));
    svg.appendChild(s("text", { x: 2, y: 12, class: "axis-title" }, o.title));
    if (o.band) svg.appendChild(s("rect", { x: X(o.band[0]), y: pad.t, width: X(o.band[1]) - X(o.band[0]), height: H - pad.b - pad.t, class: "pr-plateau" }));
    if (o.rnd) {
      const up = o.cov.map((c, i) => `${i ? "L" : "M"}${X(c).toFixed(1)},${Y(o.rnd.hi[i]).toFixed(1)}`).join(" "), lo = o.cov.map((c, i) => `L${X(c).toFixed(1)},${Y(o.rnd.lo[i]).toFixed(1)}`).reverse().join(" ");
      svg.appendChild(s("path", { d: `${up} ${lo} Z`, class: "pr-rnd-band" }));
      svg.appendChild(s("path", { d: o.cov.map((c, i) => `${i ? "L" : "M"}${X(c).toFixed(1)},${Y(o.rnd.mid[i]).toFixed(1)}`).join(" "), class: "pr-rnd-line" }));
    }
    svg.appendChild(s("path", { d: o.cov.map((c, i) => `${i ? "L" : "M"}${X(c).toFixed(1)},${Y(o.acc[i]).toFixed(1)}`).join(" "), class: `pr-line ${o.lineCls}` }));
    o.cov.forEach((c, i) => {
      const g = s("g", { class: `pr-cov-pt${i === o.sel ? " pr-cov-sel" : ""}`, tabindex: "0", "data-cov": String(i) });
      g.appendChild(s("circle", { cx: X(c), cy: Y(o.acc[i]), r: i === o.sel ? 7 : 4.5, class: `pr-pt ${o.lineCls}` }));
      if (i === o.sel || (o.labels && o.labels.includes(i))) g.appendChild(s("text", { x: X(c) + (c < 20 ? -8 : 8), y: Y(o.acc[i]) - 9, class: "pr-lbl pr-val", "text-anchor": c < 20 ? "end" : "start" }, `${prPct(o.acc[i])}`));
      prTipOn(g, o.title, [[T("pr_cov_tip_c"), prPct(c)], [T("pr_cov_tip_a"), prPct(o.acc[i])], ...(o.rnd ? [[T("pr_cov_tip_r"), prPct(o.rnd.mid[i])]] : [])]);
      svg.appendChild(g);
    });
    return svg;
  }
  const prHistChart = (W, sel) => prCovChart(W, { cov: PR.historical.coverage, acc: PR.historical.acc, y0: 70, y1: 95, sel, lineCls: "pr-ln-h", title: T("pr_hist_axis"), aria: T("pr_hist_aria"), cls: "pr-hist-c" });

  function prS2() { // reproducibility: two protocols side by side, and the drift hypothesis
    const Hh = PR.historical, Dd = PR.design;
    const rows = [["pr_s2_r_data", T("pr_s2_j_data"), T("pr_s2_d_data")], ["pr_s2_r_trials", intL(Hh.trials), T("pr_s2_d_trials", intL(Dd.trials), Dd.sessions)],
      ["pr_s2_r_split", T("pr_s2_j_split", Hh.folds, intL(Hh.fold_test)), T("pr_s2_d_split", Dd.initial_sessions, Dd.blocks, Dd.sessions_per_block, intL(Dd.test_trials))],
      ["pr_s2_r_pre", T("pr_s2_j_pre"), T("pr_s2_d_pre", Dd.band_hz[0], Dd.band_hz[1])], ["pr_s2_r_model", T("pr_s2_j_model", Hh.seeds), T("pr_s2_d_model")],
      ["pr_s2_r_sel", T("pr_s2_j_sel"), T("pr_s2_d_sel")]].map(([k, a, b]) => ({ attrs: { "data-s2": k }, cells: [T(k), a, b] }));
    return [
      prP(T("pr_s2_lead")),
      tTable([T("pr_s2_h_what"), T("pr_s2_h_j"), T("pr_s2_h_d")], rows, "pr-table pr-s2-table"),
      tn("h4", { class: "pr-h4" }, T("pr_drift_t")),
      prDrift(),
      prBox("hy", prP(T("pr_s2_hy"))),
      prTech([prBox("ev", prP(T("pr_b1_lead", Dd.species, Dd.contacts, Dd.sessions, intL(Dd.trials), Dd.initial_sessions, Dd.blocks, Dd.sessions_per_block, intL(Dd.test_trials), intL(Dd.test_left), intL(Dd.test_right)))),
        elFacts([[intL(Dd.sessions), T("pr_f_sessions")], [intL(Dd.trials), T("pr_f_trials")], [intL(Dd.test_trials), T("pr_f_eval", intL(Dd.test_left), intL(Dd.test_right))], [String(Dd.contacts), T("pr_f_contacts")]]),
        prFig(prTimeline), prFig(prChrono), prP(T("pr_ch_note"), "legend small"), prBox("lim", prP(T("pr_b1_lim")))]),
    ];
  }
  function prDrift() { // historical contiguous blocks (training on both sides) against the expanding chronological split
    const box = h("div", { class: "pr-drift", translate: "no" }), gen = PR_GEN;
    let timer = 0;
    const draw = () => {
      box.innerHTML = "";
      const mode = state.prDrift || "hist", k = state.prFold || 0, nF = mode === "hist" ? 5 : 8;
      const seg = add(h("div", { class: "pr-seg", role: "group", "aria-label": T("pr_drift_mode") }), tn("span", { class: "pr-tl" }, T("pr_drift_mode")),
        ["hist", "chrono"].map((m) => { const b = btn("", () => { state.prDrift = m; state.prFold = 0; draw(); }, "btn btn-small pr-opt", { "data-pr-drift": m, "aria-pressed": String(mode === m) }); b.textContent = T(`pr_drift_${m}`); return b; }));
      const step = btn("", () => { state.prFold = (k + 1) % nF; draw(); }, "btn btn-small", { "data-pr-drift": "step" });
      step.textContent = `${T("pr_drift_step")} ⏭`;
      const play = btn("", () => {
        clearInterval(timer);
        if (prRM()) { state.prFold = (k + 1) % nF; draw(); return; }
        timer = setInterval(() => { if (gen !== PR_GEN || !box.isConnected) { clearInterval(timer); return; } state.prFold = ((state.prFold || 0) + 1) % nF; draw(); if (state.prFold === nF - 1) clearInterval(timer); }, 1300);
      }, "btn btn-small", { "data-pr-drift": "play" });
      play.textContent = `▶ ${T("pr_an_play")}`;
      add(box, add(h("div", { class: "pr-q-ctl" }), seg, step, play, prSynTag()), prFig((W) => prDriftChart(W, mode, k)),
        tn("p", { class: "pr-q-live", "aria-live": "polite", "data-pr-drift-live": `${mode}:${k + 1}` }, T(mode === "hist" ? "pr_drift_live_h" : "pr_drift_live_c", k + 1, nF)));
    };
    draw();
    return box;
  }
  function prDriftChart(W, mode, k) {
    const w = Math.min(W, 760), H = 156, l = 8, r = w - 8, top = 22, X = scale(0, 1, l, r), svg = prSvg(w, H, T("pr_drift_aria"), "pr-dr");
    // an illustrative slow drift of some property of the signal across the recording days (synthetic)
    const pts = Array.from({ length: 61 }, (_, i) => { const u = i / 60; return [X(u), top + 44 - 30 * Math.sin(u * 3.1) * (0.4 + u) * 0.8]; });
    svg.appendChild(s("path", { d: pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" "), class: "pr-drift-line" }));
    svg.appendChild(s("text", { x: l, y: 12, class: "pr-lbl pr-cap" }, T("pr_drift_curve")));
    const y0 = 100, bh = 30;
    const blocks = mode === "hist" ? Array.from({ length: 5 }, (_, i) => [0.9 * i / 5, 0.9 * (i + 1) / 5]) : Array.from({ length: 8 }, (_, i) => [0.27 + (0.73 * i) / 8, 0.27 + (0.73 * (i + 1)) / 8]);
    if (mode === "chrono") svg.appendChild(s("rect", { x: X(0), y: y0, width: X(0.27) - X(0) - 2, height: bh, rx: 3, class: "pr-dr-train" }));
    else svg.appendChild(s("rect", { x: X(0.9) + 2, y: y0, width: X(1) - X(0.9) - 2, height: bh, rx: 3, class: "pr-dr-unused" }));
    blocks.forEach(([a, b], i) => {
      const role = i === k ? "test" : mode === "hist" ? (i > k ? "future" : "train") : i < k ? "train" : "unused";
      svg.appendChild(s("rect", { x: X(a) + 1, y: y0, width: X(b) - X(a) - 2, height: bh, rx: 3, class: `pr-dr-${role}`, "data-role": role }));
      svg.appendChild(s("text", { x: (X(a) + X(b)) / 2, y: y0 + 19, class: "pr-lbl pr-on", "text-anchor": "middle" }, i === k ? T("pr_drift_test") : role === "future" ? "↺" : ""));
    });
    svg.appendChild(s("text", { x: r, y: H - 4, class: "tick", "text-anchor": "end" }, T("pr_drift_x")));
    return add(h("div", {}), svg, legend([[T("pr_drift_lg_train"), "var(--series-1)", "dot"], [T("pr_drift_lg_future"), "var(--series-2)", "dot"], [T("pr_drift_lg_test"), "var(--accent)", "dot"], [T("pr_drift_lg_unused"), "var(--line)", "dash"]]));
  }

  function prS3() { // representation: P01 variants (chronological) and, apart, the session-mixing figure
    const Pp = PR.prep;
    const out = [prP(T("pr_s3_lead"))];
    if (Pp) out.push(prFig(prPrepChart), prBox("lim", [tn("b", { class: "pr-box-t" }, T("pr_s3_mix_t", prPct(Pp.mixing))), prP(T("pr_s3_mix", prPct(Pp.acc[3]), prPct(Pp.mixing), prPct(PR.pooled.S)))], "pr-mix"),
      prBox("ev", prP(T("pr_s3_ev", prPct(Pp.acc[0]), prPct(Pp.acc[3]), intL(Pp.n)))));
    out.push(tn("h4", { class: "pr-h4" }, T("pr_tx_t")), prTx());
    return out;
  }
  function prPrepChart(W) {
    const Pp = PR.prep, w = Math.min(W, 760), rows = Pp.order.map((k, i) => [k, Pp.acc[i], T(`pr_prep_${k}`)]), rh = 44, H = rows.length * rh + 34, X = scale(50, 70, 8, w - 70);
    const svg = prSvg(w, H, T("pr_prep_aria", intL(Pp.n)), "pr-prep");
    [50, 55, 60, 65, 70].forEach((v) => { svg.appendChild(s("line", { x1: X(v), x2: X(v), y1: 4, y2: H - 26, class: v === 50 ? "chance" : "grid" })); svg.appendChild(s("text", { x: X(v), y: H - 12, class: "tick", "text-anchor": "middle" }, `${v}`)); });
    rows.forEach(([k, v, label], i) => {
      const y = 6 + i * rh, g = s("g", { class: "pr-bar", tabindex: "0", "data-prep": k });
      g.appendChild(s("text", { x: 8, y: y + 12, class: "pr-lbl" }, prWrap(label, w - 90, 1)[0]));
      g.appendChild(s("rect", { x: X(50), y: y + 18, width: Math.max(2, X(v) - X(50)), height: 15, rx: 3, class: `pr-bar-r ${k === "neither" ? "pr-b-D" : "pr-b-P01N"}` }));
      g.appendChild(s("text", { x: X(v) + 6, y: y + 30, class: "pr-lbl pr-val" }, prPct(v)));
      prTipOn(g, label, [[T("pr_pool_m"), prPct(v)], [T("pr_th_test"), intL(Pp.n)]]);
      svg.appendChild(g);
    });
    svg.appendChild(s("text", { x: w - 4, y: H - 12, class: "tick", "text-anchor": "end" }, "%"));
    return svg;
  }
  // ---- the transformation explorer: one synthetic signal through seven views (illustrative)
  const PR_TX = ["time", "car", "base", "psd", "amph", "env", "st"];
  function prDft(x) { const n = x.length, re = new Float64Array(n), im = new Float64Array(n); for (let k = 0; k < n; k++) { let a = 0, b = 0; for (let j = 0; j < n; j++) { const w = (-2 * Math.PI * k * j) / n; a += x[j] * Math.cos(w); b += x[j] * Math.sin(w); } re[k] = a; im[k] = b; } return [re, im]; }
  function prAnalytic(x, f0, f1, fs = 1000) { // band-limited analytic signal through the DFT (illustration only)
    const n = x.length, [re, im] = prDft(x), zr = new Float64Array(n), zi = new Float64Array(n);
    for (let k = 1; k < n / 2; k++) { const f = (k * fs) / n; if (f >= f0 && f <= f1) { re[k] *= 2; im[k] *= 2; } else { re[k] = 0; im[k] = 0; } }
    for (let k = Math.ceil(n / 2); k < n; k++) { re[k] = 0; im[k] = 0; }
    re[0] = 0; im[0] = 0;
    for (let j = 0; j < n; j++) { let a = 0, b = 0; for (let k = 0; k < n; k++) { const w = (2 * Math.PI * k * j) / n; a += re[k] * Math.cos(w) - im[k] * Math.sin(w); b += re[k] * Math.sin(w) + im[k] * Math.cos(w); } zr[j] = a / n; zi[j] = b / n; }
    return [zr, zi];
  }
  function prTx() {
    const box = h("div", { class: "pr-tx", translate: "no" });
    const draw = () => {
      box.innerHTML = "";
      const cur = state.prTx || "time";
      const seg = add(h("div", { class: "pr-seg pr-tx-seg", role: "group", "aria-label": T("pr_tx_t") }),
        PR_TX.map((k) => { const b = btn("", () => { state.prTx = k; draw(); }, "btn btn-small pr-opt", { "data-pr-tx": k, "aria-pressed": String(cur === k) }); b.textContent = T(`pr_tx_${k}`); return b; }));
      add(box, add(h("div", { class: "pr-q-ctl" }), seg, prSynTag()), prFig((W) => prTxChart(W, cur)), tn("p", { class: "pr-q-live", "aria-live": "polite", "data-pr-tx-live": cur }, T(`pr_tx_${cur}_d`)));
    };
    draw();
    return box;
  }
  function prTxChart(W, k) {
    const S = prSynth("left"), w = Math.min(W, 760), H = 230, pad = { l: 44, r: 10, t: 14, b: 30 }, svg = prSvg(w, H, T("pr_tx_aria", T(`pr_tx_${k}`)), "pr-txc");
    const sel = [[S.L[0], "l"], [S.L[5], "l"], [S.L[10], "l"], [S.R[0], "r"], [S.R[5], "r"], [S.R[10], "r"]];
    const X = scale(-500, 0, pad.l, w - pad.r);
    const lines = (series, lo, hi, unit, xs) => {
      const Y = scale(lo, hi, H - pad.b, pad.t), XX = xs || X;
      ticks(lo, hi, 4).forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: w - pad.r, y1: Y(v), y2: Y(v), class: "grid" })); svg.appendChild(s("text", { x: pad.l - 4, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, fmt(v, 3))); });
      series.forEach(([v, side, extra]) => svg.appendChild(s("path", { d: v.map((y, i) => `${i ? "L" : "M"}${XX(i).toFixed(1)},${Y(Math.max(lo, Math.min(hi, y))).toFixed(1)}`).join(" "), class: `pr-wave pr-wave-${side} ${extra || ""}`.trim() })));
      svg.appendChild(s("text", { x: 4, y: 10, class: "axis-title" }, unit));
    };
    const tAxis = () => [-500, -250, 0].forEach((v) => svg.appendChild(s("text", { x: X(v), y: H - pad.b + 14, class: "tick", "text-anchor": v === -500 ? "start" : v === 0 ? "end" : "middle" }, v === 0 ? "0 ms" : `−${-v}`)));
    const idx = (n) => (i) => X(-500 + (i * 500) / n);
    const ds = (v) => v.filter((_, i) => i % 5 === 0);
    if (k === "time" || k === "car" || k === "base") {
      let ser = sel.map(([v, sd]) => [ds(v), sd]);
      if (k === "car") {
        const mean = (arr) => Array.from({ length: 500 }, (_, i) => prMean(arr.map((c) => c[i])));
        const mL = mean(S.L), mR = mean(S.R);
        ser = [...sel.map(([v, sd]) => [ds(v), sd, "pr-ghost-w"]), ...sel.map(([v, sd]) => [ds(v.map((x, i) => x - (sd === "l" ? mL : mR)[i])), sd])];
      }
      if (k === "base") ser = [...sel.map(([v, sd]) => [ds(v), sd, "pr-ghost-w"]), ...sel.map(([v, sd]) => { const b = prMean(v.slice(0, 100)); return [ds(v.map((x) => x - b)), sd]; })];
      lines(ser, -40, 40, "µV", idx(100)); tAxis();
      if (k === "base") svg.appendChild(s("rect", { x: X(-500), y: pad.t, width: X(-400) - X(-500), height: H - pad.b - pad.t, class: "pr-win-early" }));
      return svg;
    }
    if (k === "psd") {
      const fs = 1000, n = 500, fmax = 80, kmax = Math.floor((fmax * n) / fs), Xf = scale(0, fmax, pad.l, w - pad.r);
      const ser = sel.map(([v, sd]) => { const [re, im] = prDft(v.map((x) => x - prMean(v))); return [Array.from({ length: kmax }, (_, q) => 10 * Math.log10((re[q + 1] ** 2 + im[q + 1] ** 2) / n + 1e-9)), sd]; });
      lines(ser, -10, 50, "dB", (i) => Xf(((i + 1) * fs) / n));
      [0, 20, 40, 60, 80].forEach((v) => svg.appendChild(s("text", { x: Xf(v), y: H - pad.b + 14, class: "tick", "text-anchor": "middle" }, v ? `${v}` : "0 Hz")));
      return svg;
    }
    if (k === "amph" || k === "env") {
      const band = k === "amph" ? [8, 12] : [13, 30];
      const zs = (k === "amph" ? sel.slice(0, 1) : sel).map(([v, sd]) => [prAnalytic(v, band[0], band[1]), sd, v]);
      if (k === "amph") {
        const [[zr, zi], sd] = zs[0], amp = Array.from(zr, (x, i) => Math.hypot(x, zi[i])), ph = Array.from(zr, (x, i) => Math.atan2(zi[i], x));
        lines([[ds(Array.from(zr)), sd, "pr-ghost-w"], [ds(amp), sd], [ds(ph.map((p) => p * 4)), "d", "pr-phase"]], -16, 16, T("pr_tx_amph_u"), idx(100));
      } else lines(zs.map(([[zr, zi], sd]) => [ds(Array.from(zr, (x, i) => Math.hypot(x, zi[i]))), sd]), 0, 16, T("pr_tx_env_u"), idx(100));
      tAxis();
      return svg;
    }
    // spatio-temporal: 29 contacts × ten 50-ms means (the input layout of the S network, here on synthetic data)
    const all = [...S.L, ...S.R], bins = 10, cw = (w - pad.l - pad.r) / bins, chh = (H - pad.t - pad.b) / 29;
    const vals = all.map((c) => Array.from({ length: bins }, (_, b) => prMean(c.slice(b * 50, b * 50 + 50))));
    const lim = Math.max(...vals.flat().map(Math.abs));
    vals.forEach((row, i) => row.forEach((v, b) => svg.appendChild(s("rect", { x: pad.l + b * cw, y: pad.t + i * chh + (i >= 15 ? 2 : 0), width: cw - 1, height: Math.max(1, chh - 0.6), class: v >= 0 ? "pr-hm-pos" : "pr-hm-neg", opacity: (0.15 + 0.85 * Math.abs(v) / lim).toFixed(2) }))));
    svg.appendChild(s("text", { x: pad.l - 4, y: pad.t + 7.5 * chh, class: "tick", "text-anchor": "end" }, "L"));
    svg.appendChild(s("text", { x: pad.l - 4, y: pad.t + 22 * chh, class: "tick", "text-anchor": "end" }, "R"));
    tAxis();
    return svg;
  }

  function prS4() { // the D250 animation, then the technical detail of CHG-0047's blocks 2–4 and 7
    const Dd = PR.design, d = PR.d250, B = PR.ba, R = PR.rank, Ql = PR.quality;
    return [
      prP(T("pr_s4_lead")),
      prAnim(),
      prBox("lim", prP(T("pr_s4_lim"))),
      prTech([
        prFig(prSchema), prP(T("pr_sc_note"), "legend small"), prFig(prShift), prP(T("pr_js_note"), "legend small"),
        prBox("ev", prP(T("pr_b2_ev", sgnL(d.contrast_uv, 2), d.negative_sessions, Dd.test_sessions))), prBox("hy", prP(T("pr_b2_hy"))),
        ...prB3(),
        tn("h4", { class: "pr-h4" }, T("pr_b4_t")),
        prBox("ev", prP(T("pr_b4_lead", intL(Dd.test_trials), prPct(PR.pooled.D), intL(PR.pooled.D_hits), intL(PR.pooled.D_errors), intL(PR.pooled.D_errors_left), intL(PR.pooled.D_errors_right), prPct(PR.pooled.S), prPct(PR.pooled.P01N, 1), prPct(PR.pooled.P22, 1)))),
        prFig(prPoolChart),
        prBox("lim", [prP(T("pr_b4_s", Dd.s_bins * 2, Dd.s_bins, Dd.s_bin_ms, prPct(PR.pooled.S_with_pca, 1))), prP(T("pr_b4_lim"))]),
        tn("h4", { class: "pr-h4" }, T("pr_sb_t")), prFig(prSBlocks),
        prP(T("pr_sb_note", Dd.blocks, intL(Dd.block_test_trials[Dd.blocks - 1]), intL(Dd.last_block_training_trials)), "legend small"),
        prBox("ev", [tn("b", { class: "pr-box-t" }, T("pr_b7_ev_t")), add(h("ul", { class: "pr-list" }),
          tn("li", {}, T("pr_b7_ext", Ql.extremes, intL(Dd.test_trials), Ql.extreme_sessions, numL(R.gain_pp, 1), numL(R.gain_without_extremes_pp, 1))),
          tn("li", {}, T("pr_b7_int", intL(Ql.interp_trials), intL(Dd.test_trials), prPct(Ql.interp_samples_pct))))]),
      ]),
    ];
  }
  function prS5() { // does choosing sensors and windows improve D250? (CHG-0050) and the mirror pairs on the arrays
    const C = PR.comp, P = PR.pooled;
    return [
      ...prSelection(),
      tn("h4", { class: "pr-h4" }, T("pr_pairs_t")),
      prFig(prPairsMap), prP(T("pr_pairs_note", PR.geometry && PR.geometry.pairs ? PR.geometry.pairs.length : 14), "legend small"),
      prTech([tn("h4", { class: "pr-h4" }, T("pr_b6_t")),
        prBox("ev", prP(T("pr_b6_lead", prPct(C.recover_pct), numL(C.recover_n, 2), intL(P.D_errors), prPct(C.lose_pct), numL(C.lose_n, 2), intL(P.D_hits), sgnL(C.net_pp, 2), ciL(C.net_ci)))),
        prFig(prBalance),
        prBox("lim", [tn("b", { class: "pr-box-t" }, T("pr_oracle_t", prPct(C.oracle))), prP(T("pr_oracle", C.oracle_seeds.map((v) => prPct(v)).join(" · ")))]),
        prBox("ev", [tn("b", { class: "pr-box-t" }, T("pr_agree_t")), prP(T("pr_agree_ex", sgnL(C.excess_pp, 3), ciL(C.excess_ci, 3), C.strata_total)),
          prP(T("pr_agree_rho", C.strata, C.strata_total, sgnL(C.rho_errors, 3), ciL(C.rho_errors_ci, 3), sgnL(C.rho_hits, 3), ciL(C.rho_hits_ci, 3)))]),
        prBox("hy", prP(T("pr_b6_hy")))]),
    ];
  }
  // the two arrays in their own coordinates (mm), side by side: never placed relative to each other (DEC-0124 D4)
  function prSheets(W, opts = {}) {
    const w = Math.min(W, opts.max || 640), geo = prGeo(), gap = 40, colW = (w - gap - 20) / 2, k = Math.min(colW / 12, 7.2), top = 34, H = top + 32 * k + (opts.foot || 46);
    const svg = prSvg(w, H, opts.aria, `pr-sheets ${opts.cls || ""}`.trim());
    const pos = (e) => { const left = e[3] === "L", x0 = left ? 10 + colW / 2 - 5 * k : 10 + colW + gap + colW / 2 - 5 * k; return [x0 + Math.abs(e[1]) * k, top + 8 + (31 - e[2]) * k]; };
    svg.appendChild(s("text", { x: 10 + colW / 2, y: 16, class: "pr-lbl pr-lbl-b pr-c-l", "text-anchor": "middle" }, T("pr_el_left")));
    svg.appendChild(s("text", { x: 10 + colW + gap + colW / 2, y: 16, class: "pr-lbl pr-lbl-b pr-c-r", "text-anchor": "middle" }, T("pr_el_right")));
    svg.appendChild(s("line", { x1: 10 + colW + gap / 2, x2: 10 + colW + gap / 2, y1: 24, y2: top + 32 * k, class: "pr-sep" }));
    if (opts.under) opts.under(svg, pos);
    geo.forEach((e) => { const o = opts.style ? opts.style(e) : {}; prElec(svg, e, pos(e), Math.max(4, k * 0.75), { label: true, focus: true, ...o }); });
    if (opts.over) opts.over(svg, pos, H);
    return svg;
  }
  const prPairsMap = (W) => prSheets(W, {
    aria: T("pr_pairs_aria"), cls: "pr-pairs",
    under: (svg, pos) => {
      const byName = Object.fromEntries(prGeo().map((e) => [e[0], e]));
      (PR.geometry.pairs || []).forEach(([a, b], i) => { const p = pos(byName[a]), q = pos(byName[b]); svg.appendChild(s("path", { d: `M${p[0]},${p[1]} Q${(p[0] + q[0]) / 2},${(p[1] + q[1]) / 2 - 14} ${q[0]},${q[1]}`, class: "pr-pair-line", "data-pair": String(i + 1) })); });
    },
    over: (svg, pos, H) => svg.appendChild(prText(10, H - 26, prWrap(T("pr_pairs_cap"), Math.min(W, 640) - 20, 2), { class: "pr-lbl pr-cap" }, 12)),
  });

  function prS6() { // filtering by difficulty: ds006890 against the historical points, in separate panels
    const Cv = PR.coverage, Hh = PR.historical;
    if (!Cv) return [];
    const i0 = Cv.headline;
    const two = add(h("div", { class: "pr-two" }),
      add(h("div", { class: "pr-two-c" }), prFig((W) => prCovChart(W, { cov: Cv.coverage, acc: Cv.acc, y0: 65, y1: 95, sel: i0, labels: [0, Cv.plateau[1]], lineCls: "pr-ln-d", title: T("pr_cov_d_axis"), aria: T("pr_cov_d_aria"),
        band: [Cv.coverage[Cv.plateau[0]], Cv.coverage[Cv.plateau[1]]], rnd: { mid: Cv.random, lo: Cv.random_lo, hi: Cv.random_hi }, max: 520 }))),
      add(h("div", { class: "pr-two-c pr-two-h" }), prFig((W) => prCovChart(W, { cov: Hh.coverage, acc: Hh.acc, y0: 65, y1: 95, sel: -1, labels: [0, Hh.coverage.length - 1], lineCls: "pr-ln-h", title: T("pr_hist_axis"), aria: T("pr_hist_aria"), max: 520 })),
        prHistBox(prP(T("pr_s6_hist_note")))));
    return [
      prBox("ev", [tn("b", { class: "pr-box-t" }, T("pr_s6_head", prPct(Cv.acc[0]), prPct(Cv.coverage[i0], 1), prPct(Cv.acc[i0]))),
        prP(T("pr_s6_ev", prPct(Cv.coverage[Cv.plateau[1]], 0), prPct(Cv.coverage[Cv.plateau[0]], 0), prPct(Cv.random[i0])))]),
      two,
      legend([[T("pr_cov_lg_d"), "var(--series-2)", "line"], [T("pr_cov_lg_r"), "var(--muted)", "dash"], [T("pr_cov_lg_h"), "var(--rep-5)", "line"]]),
      prBox("lim", prP(T("pr_s6_lim"))),
      prTech([tn("h4", { class: "pr-h4" }, T("pr_b5_t")), ...prB5(),
        tTable([T("pr_cov_tip_c"), T("pr_cov_tip_a"), T("pr_cov_th_n"), T("pr_cov_tip_r")], Cv.coverage.map((c, i) => [prPct(c), prPct(Cv.acc[i]), intL(Cv.accepted[i]), `${prPct(Cv.random[i])} (${numL(Cv.random_lo[i], 2)}–${numL(Cv.random_hi[i], 2)})`]), "pr-table pr-cov-table")]),
    ];
  }

  function prS7() { // continuous detection, contact by contact: illustration, result, map, CH17, table
    const Dt = PR.detect, Ct = PR.contacts;
    if (!Dt) return [];
    const rows = Dt.variants.map((v, i) => ({ attrs: { "data-det": v }, cells: [T(`pr_det_${v}`), prPct(100 * Dt.sens[i]), Dt.sens[i] > 0 ? `${sgnL(100 * Dt.excess[i], 2)} [${sgnL(100 * Dt.excess_lo[i], 2)}; ${sgnL(100 * Dt.excess_hi[i], 2)}]` : "—", `${Dt.blocks_positive[i]}/${Dt.blocks}`, T("pr_det_inc")] }));
    const ch17 = [tn("h4", { class: "pr-h4" }, T("pr_s7_ch17_t")),
      prBox("ev", [tn("b", { class: "pr-box-t" }, T("pr_s7_head")), prP(T("pr_s7_ev", numL(Dt.budget_per_min, 1), Dt.rearm_ms, Dt.tolerance_ms, Dt.eval_sessions, intL(Dt.left_contacts_eval))),
        prP(T("pr_s7_sel", numL(Dt.S_abs_max, 3)))]),
      tTable([T("pr_det_h_m"), T("pr_det_h_sens"), T("pr_det_h_ex"), T("pr_det_h_blk"), T("pr_det_h_read")], rows, "pr-table pr-det-table")];
    if (!Ct) return [prP(T("pr_s7_lead")), prDetector(), ...ch17];
    return [
      prP(T("pr_s7_lead")),
      prDetector(),
      prBox("ev", [tn("b", { class: "pr-box-t" }, T("pr_s7_head29")),
        prP(T("pr_s7_ev29", numL(Dt.budget_per_min, 1), Ct.nominal_excess_n, Ct.blocks_required, Ct.blocks_total, Ct.consistent, Ct.tests, Ct.blocks_best, numL(Ct.p05_expected, 1))),
        prP(T("pr_s7_not", prPct(PR.pooled.D)), "pr-s7-not")], "pr-s7-head"),
      ...prMap29(),
      ...ch17,
      prTech([tn("h4", { class: "pr-h4" }, T("pr_m29_tech_t")), prM29Table()]),
      prBox("lim", prP(T("pr_s7_lim", Dt.sessions, numL(Dt.minutes, 1)))),
    ];
  }
  // ---- the 29-contact map: positions as in section 5; value as text and colour on a fixed ±0.40 scale
  const m29Fill = (v, sc) => `color-mix(in oklab, var(${v >= 0 ? "--div-pos" : "--div-neg"}) ${Math.round(100 * Math.min(1, Math.abs(v) / sc))}%, var(--div-mid))`;
  const m29Val = (Ct, i, j) => `${sgnL(100 * Ct.excess[i][j], 2)}${Ct.nominal_excess[i][j] ? "ⁿ" : ""}`;
  function prMap29() {
    const Ct = PR.contacts, st = { det: 0, sel: null };
    const panel = add(h("div", { class: "pr-m29-panel", "aria-live": "polite", translate: "no" }), prP(T("pr_m29_hint"), "pr-m29-hint"));
    const seg = add(h("div", { class: "pr-seg pr-m29-seg", role: "group", "aria-label": T("pr_m29_det") }), tn("span", { class: "pr-seg-l" }, T("pr_m29_det")),
      Ct.detectors.map((m, j) => { const b = btn("", () => { st.det = j; sync(); redraw(entry); }, "btn btn-small pr-opt", { "data-m29-det": m, "aria-pressed": String(j === 0) }); b.textContent = `${m} · ${T(`pr_det_${m}`)}`; return b; }));
    const fig = h("div", { class: "pr-fig pr-m29-fig" });
    const pick = (c) => { st.sel = c; $$(".pr-m29 [data-el]", fig).forEach((g) => { if (g.getAttribute("role") === "button") g.setAttribute("aria-pressed", String(g.dataset.el === c)); }); prM29Panel(panel, c); };
    const entry = mount(fig, (W) => prM29Svg(W, st, pick));
    function sync() { $$("[data-m29-det]", seg).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.m29Det === Ct.detectors[st.det]))); }
    const sc = Ct.scale_pp, ticks = [-sc, -sc / 2, 0, sc / 2, sc];
    const scale = add(h("div", { class: "pr-m29-scale", translate: "no" }), tn("div", { class: "pr-m29-scale-t" }, T("pr_m29_scale", numL(sc, 2))),
      add(h("div", { class: "pr-m29-bar", "aria-hidden": "true" }), Array.from({ length: 17 }, (_, i) => h("span", { style: `background:${m29Fill(-sc + (i * sc) / 8, sc)}` }))),
      add(h("div", { class: "pr-m29-ticks" }), ticks.map((v) => tn("span", {}, v ? sgnL(v, 2) : numL(0, 2)))));
    return [tn("h4", { class: "pr-h4" }, T("pr_m29_t")), seg, fig, scale,
      legend([[T("pr_m29_nom"), "var(--text)", "none"], [T("pr_m29_first_lg"), "var(--accent)", "ring"], [T("pr_map29_x"), "var(--muted)", "xring"]]),
      prP(T("pr_m29_cap"), "small pr-m29-cap"), panel];
  }
  function prM29Svg(W, st, pick) {
    const Ct = PR.contacts, j = st.det, m = Ct.detectors[j], geo = prGeo();
    const w = Math.min(W, 620), mg = 12, gap = 30, panelW = (w - 2 * mg - gap) / 2, k = Math.min(11, panelW / 14.8), r = 2.3 * k, top = 30;
    const foot = 42, H = top + r + 30.5 * k + r + foot;
    const svg = prSvg(w, H, T("pr_m29_aria", `${m} · ${T(`pr_det_${m}`)}`), "pr-m29");
    svg.setAttribute("role", "group"); // the contacts inside are buttons
    const cx0 = (left) => mg + (left ? 0 : panelW + gap) + panelW / 2 - 5 * k;
    const pos = (e) => [cx0(e[3] === "L") + Math.abs(e[1]) * k, top + r + (30.5 - e[2]) * k];
    svg.appendChild(s("text", { x: mg + panelW / 2, y: 16, class: "pr-lbl pr-lbl-b pr-c-l", "text-anchor": "middle" }, T("pr_el_left")));
    svg.appendChild(s("text", { x: mg + panelW + gap + panelW / 2, y: 16, class: "pr-lbl pr-lbl-b pr-c-r", "text-anchor": "middle" }, T("pr_el_right")));
    svg.appendChild(s("line", { x1: mg + panelW + gap / 2, x2: mg + panelW + gap / 2, y1: 24, y2: H - foot, class: "pr-sep" }));
    const fsN = Math.max(7.5, Math.min(10, 0.85 * k)), fsV = Math.max(9, Math.min(12, 1.08 * k));
    geo.forEach((e) => {
      const p = pos(e);
      if (e[4] !== "used") { const rx = Math.max(5, 1.3 * k); prElec(svg, e, p, rx, { focus: true }); svg.appendChild(s("text", { x: p[0], y: p[1] - rx - 3, class: "pr-el-name pr-m29-xn", "text-anchor": "middle" }, e[0])); return; }
      const i = Ct.order.indexOf(e[0]);
      if (i < 0) return;
      const v = Ct.excess[i][j], nom = !!Ct.nominal_excess[i][j], first = e[0] === Ct.first;
      const g = s("g", { class: `pr-m29-c${nom ? " pr-m29-nom" : ""}${first ? " pr-m29-first" : ""}`, "data-el": e[0], "data-v": String(v), tabindex: "0", role: "button",
        "aria-pressed": String(st.sel === e[0]), "aria-label": T("pr_m29_c_aria", e[0], `${sgnL(100 * v, 2)}`, nom ? T("pr_m29_c_nom") : "") });
      if (first) g.appendChild(s("circle", { cx: p[0], cy: p[1], r: r + 3.5, class: "pr-m29-ring" }));
      g.appendChild(s("circle", { cx: p[0], cy: p[1], r, class: "pr-m29-dot", style: `fill:${m29Fill(100 * v, Ct.scale_pp)}` }));
      g.appendChild(s("text", { x: p[0], y: p[1] - 0.18 * r, class: "pr-m29-n", "text-anchor": "middle", style: `font-size:${fsN.toFixed(1)}px` }, e[0]));
      g.appendChild(s("text", { x: p[0], y: p[1] + 0.48 * r, class: "pr-m29-v", "text-anchor": "middle", style: `font-size:${fsV.toFixed(1)}px` }, m29Val(Ct, i, j)));
      const go = (ev) => { if (ev.type === "keydown") { if (ev.key !== "Enter" && ev.key !== " ") return; ev.preventDefault(); ev.stopPropagation(); } pick(e[0]); };
      g.addEventListener("click", go);
      g.addEventListener("keydown", go);
      svg.appendChild(g);
      if (first) svg.appendChild(prText(p[0] - r, p[1] + r + 15, prWrap(T("pr_m29_first"), Math.max(90, mg + 2 * panelW + gap - (p[0] - r)), 2), { class: "pr-lbl pr-cap pr-m29-first-t" }, 12));
    });
    return svg;
  }
  function prM29Panel(panel, c) {
    const Ct = PR.contacts, i = Ct.order.indexOf(c);
    panel.innerHTML = "";
    if (i < 0) { add(panel, prP(T("pr_m29_hint"), "pr-m29-hint")); return; }
    const sideT = T(Ct.sheet[i] === "L" ? "pr_el_left" : "pr_el_right");
    const cls = (j) => [Ct.nominal_excess[i][j] ? T("pr_m29_c_nomex") : "", Ct.nominal_S[i][j] ? T("pr_m29_c_noms") : ""].filter(Boolean).join(" · ") || T("pr_m29_c_none");
    add(panel, tn("h5", { class: "pr-m29-p-t" }, `${c} · ${sideT}${c === Ct.first ? ` · ${T("pr_m29_first_lg")}` : ""}`),
      tTable([T("pr_det_h_m"), T("pr_m29_h_ex"), T("pr_det_h_blk"), T("pr_m29_h_S"), T("pr_m29_h_cls")],
        Ct.detectors.map((m, j) => ({ attrs: { "data-det": m }, cells: [`${m} · ${T(`pr_det_${m}`)}`, m29Val(Ct, i, j), `${Ct.blocks[i][j]}/${Ct.blocks_total}`, `${sgnL(100 * Ct.S[i][j], 2)}${Ct.nominal_S[i][j] ? "ⁿ" : ""}`, cls(j)] })), "pr-table pr-m29-p-table"),
      prP(T("pr_m29_p", Ct.p_min_det[i], numL(Ct.p_min[i], 4), numL(Ct.p_min_holm[i], 2)), "pr-tech-only pr-m29-p"));
  }
  function prM29Table() { // technical detail and print only: the 29 rows with the smallest p and its Holm value
    const Ct = PR.contacts, D4 = Ct.detectors;
    const head = [T("pr_m29_th_c"), T("pr_m29_th_a"), ...D4.map((m) => T("pr_m29_th_ex", m)), T("pr_m29_th_blk"), T("pr_m29_th_p"), T("pr_m29_th_S"), T("pr_m29_h_cls")];
    const rows = Ct.order.map((c, i) => {
      const jS = D4.findIndex((_, j) => Ct.nominal_S[i][j]), js = jS >= 0 ? jS : D4.reduce((a, _, j) => (Math.abs(Ct.S[i][j]) > Math.abs(Ct.S[i][a]) ? j : a), 0);
      const nom = [...D4.filter((_, j) => Ct.nominal_excess[i][j]).map((m) => `${T("pr_m29_c_nomex")} ${m}`), ...D4.filter((_, j) => Ct.nominal_S[i][j]).map((m) => `${T("pr_m29_c_noms")} ${m}`)];
      return { attrs: { "data-el": c }, cells: [c, T(Ct.sheet[i] === "L" ? "pr_el_left" : "pr_el_right"), ...D4.map((_, j) => m29Val(Ct, i, j)), `${Math.max(...Ct.blocks[i])}/${Ct.blocks_total}`,
        `${numL(Ct.p_min[i], 4)} (${Ct.p_min_det[i]}; ${numL(Ct.p_min_holm[i], 2)})`, `${sgnL(100 * Ct.S[i][js], 2)}${Ct.nominal_S[i][js] ? "ⁿ" : ""} (${D4[js]})`, nom.join(" · ") || T("pr_m29_c_none")] };
    });
    return add(h("div", { class: "pr-s2-table" }), tTable(head, rows, "pr-table pr-m29-table"));
  }
  function prDetector() { // a sliding detector over a synthetic continuous trace: events, alarms, false alarms, misses
    const box = h("div", { class: "pr-det", translate: "no" }), gen = PR_GEN, st = { t: 1, playing: false, raf: 0 };
    const r = prRng(7), N = 1200, sig = [], score = [];
    const events = [180, 430, 640, 905, 1080];   // synthetic event times (samples of 10 ms)
    let ar = 0;
    for (let i = 0; i < N; i++) { ar = 0.9 * ar + prGauss(r); const bump = events.reduce((a, e) => a + (i >= e && i < e + 20 ? Math.sin(((i - e) / 20) * Math.PI) * 2.2 : 0), 0); sig.push(ar * 0.6 + bump); }
    for (let i = 0; i < N; i++) score.push(prMean(sig.slice(Math.max(0, i - 6), i + 1)));
    const thr = 1.15, alarms = [];
    for (let i = 1, last = -99; i < N; i++) if (score[i] >= thr && score[i - 1] < thr && i - last > 20) { alarms.push(i); last = i; }
    const hitOf = (a) => events.find((e) => a >= e - 15 && a <= e + 15);
    const o = { sig, score, thr, events, alarms, hitOf, N };
    const play = btn("", () => {
      if (st.playing) { st.playing = false; cancelAnimationFrame(st.raf); sync(); return; } // pause: the partial state stays
      if (st.t >= 1) st.t = 0; // from rest (the whole chart) or from the end: start again at 0
      st.playing = true;
      apply();
      let last = performance.now(); // an explicit click plays even under prefers-reduced-motion
      const tick = (now) => {
        if (!st.playing || gen !== PR_GEN || !box.isConnected) { st.playing = false; return; }
        st.t = Math.min(1, st.t + (now - last) / 9000); last = now;
        apply();
        if (st.t >= 1) { st.playing = false; sync(); return; }
        st.raf = requestAnimationFrame(tick);
      };
      st.raf = requestAnimationFrame(tick);
      sync();
    }, "btn btn-small", { "data-pr-det": "play", "aria-pressed": "false" });
    const live = tn("p", { class: "pr-q-live", "aria-live": "polite" }, "");
    const host = prFig((W) => prDetChart(W, o, Math.round(st.t * (N - 1))));
    function sync() { play.textContent = st.playing ? `⏸ ${T("pr_an_pause")}` : `▶ ${T("pr_an_play")}`; play.setAttribute("aria-pressed", String(st.playing)); box.dataset.prDetT = st.t.toFixed(3); }
    function apply() { // the DOM of the drawn chart, updated in place
      const svg = $(".pr-detc", box), upto = Math.round(st.t * (N - 1));
      if (svg) {
        const X = (i) => +svg.dataset.x0 + (i * (+svg.dataset.x1 - +svg.dataset.x0)) / (N - 1);
        const clip = $("#pr-det-clip rect", svg);
        if (clip) clip.setAttribute("width", Math.max(0, X(upto) - +svg.dataset.x0 + 1).toFixed(1));
        const now = $(".pr-det-now", svg);
        if (now) { now.setAttribute("x1", X(upto).toFixed(1)); now.setAttribute("x2", X(upto).toFixed(1)); }
        $$("[data-at]", svg).forEach((m) => m.setAttribute("visibility", +m.dataset.at <= upto ? "visible" : "hidden"));
      }
      const shown = alarms.filter((a) => a <= upto), hits = shown.filter(hitOf).length, fa = shown.length - hits;
      const miss = events.filter((e) => e + 15 <= upto && !alarms.some((a) => a >= e - 15 && a <= e + 15)).length;
      const key = `${hits}:${fa}:${miss}`;
      if (live.dataset.prDetLive !== key) { live.dataset.prDetLive = key; live.textContent = T("pr_det_live", hits, fa, miss); }
      box.dataset.prDetT = st.t.toFixed(3);
    }
    sync(); apply();
    add(box, add(h("div", { class: "pr-q-ctl" }), play, prSynTag()), host, live);
    return box;
  }
  function prDetChart(W, o, upto) { // every mark is drawn once with the sample where it appears (data-at); apply() shows it then
    const w = Math.min(W, 760), H = 220, N = o.sig.length, x0 = 8, x1 = w - 8, X = scale(0, N - 1, x0, x1), Ys = scale(-3, 4, 100, 18), Yc = scale(-1.5, 2.5, 186, 122);
    const svg = prSvg(w, H, T("pr_det_aria"), "pr-detc");
    svg.dataset.x0 = String(x0); svg.dataset.x1 = String(x1);
    const path = (arr, Y) => arr.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Math.max(16, Math.min(192, Y(v))).toFixed(1)}`).join(" ");
    const defs = s("defs"), cp = s("clipPath", { id: "pr-det-clip" });
    cp.appendChild(s("rect", { x: x0, y: 0, width: Math.max(0, X(upto) - x0 + 1), height: H }));
    defs.appendChild(cp); svg.appendChild(defs);
    svg.appendChild(s("text", { x: 8, y: 11, class: "pr-lbl pr-cap" }, T("pr_det_sig")));
    svg.appendChild(s("text", { x: 8, y: 112, class: "pr-lbl pr-cap" }, T("pr_det_score")));
    o.events.forEach((e) => svg.appendChild(s("rect", { x: X(e - 15), y: 14, width: X(e + 15) - X(e - 15), height: 180, class: "pr-det-win", "data-at": String(e - 15) })));
    o.events.forEach((e) => svg.appendChild(s("path", { d: `M${X(e)},${H - 22} l-5,9 h10 z`, class: "pr-det-ev", "data-at": String(e) })));
    const g = s("g", { "clip-path": "url(#pr-det-clip)" });
    g.appendChild(s("path", { d: path(o.sig, Ys), class: "pr-wave pr-wave-r" }));
    g.appendChild(s("path", { d: path(o.score, Yc), class: "pr-line pr-ln-d" }));
    svg.appendChild(g);
    svg.appendChild(s("line", { x1: x0, x2: x1, y1: Yc(o.thr), y2: Yc(o.thr), class: "pr-theta" }));
    o.alarms.forEach((a) => {
      const x = X(a), y = Yc(o.thr) - 10;
      if (o.hitOf(a)) svg.appendChild(s("circle", { cx: x, cy: y, r: 5.5, class: "pr-det-hit", "data-at": String(a) }));
      else svg.appendChild(s("path", { d: `M${x - 5},${y - 5} L${x + 5},${y + 5} M${x + 5},${y - 5} L${x - 5},${y + 5}`, class: "pr-det-fa", "data-at": String(a) }));
    });
    o.events.forEach((e) => { if (!o.alarms.some((a) => a >= e - 15 && a <= e + 15)) svg.appendChild(s("circle", { cx: X(e), cy: Yc(o.thr) - 10, r: 5.5, class: "pr-det-miss", "data-at": String(e + 15) })); });
    svg.appendChild(s("line", { x1: X(upto), x2: X(upto), y1: 14, y2: 196, class: "pr-det-now" }));
    $$("[data-at]", svg).forEach((m) => m.setAttribute("visibility", +m.dataset.at <= upto ? "visible" : "hidden"));
    return add(h("div", {}), svg, legend([[T("pr_det_lg_ev"), "var(--text)", "dot"], [T("pr_det_lg_hit"), "var(--series-3)", "dot"], [T("pr_det_lg_fa"), "var(--series-2)", "dash"], [T("pr_det_lg_miss"), "var(--muted)", "dash"]]));
  }
  function prS8() { // the physical audit: counts and schematic sequences of the three buttons
    const A = PR.audit;
    if (!A) return [];
    return [
      prP(T("pr_s8_lead")),
      prFig(prAuditChart),
      add(h("div", { class: "pr-chips" }),
        [[intL(A.annotated), T("pr_au_ann")], [intL(A.unannotated), T("pr_au_un", intL(A.unannotated_left), intL(A.unannotated_right))], [intL(A.flagged), T("pr_au_flag", intL(A.both))], [intL(A.aborted), T("pr_au_abort")]]
          .map(([v, l]) => add(h("div", { class: "pr-chip" }), tn("b", {}, v), tn("span", {}, l)))),
      tn("h4", { class: "pr-h4" }, T("pr_seq_t")),
      prFig(prSeqChart), prP(T("pr_seq_note"), "legend small"),
      prBox("ev", prP(T("pr_s8_ev", intL(A.annotated)))),
      prBox("hy", prP(T("pr_s8_hy"))),
    ];
  }
  function prAuditChart(W) { // 7,678 physical lateral presses = 4,773 annotated + 2,905 without annotation
    const A = PR.audit, w = Math.min(W, 760), H = 150, l = 8, full = w - 16, X = (n) => (full * n) / A.physical, svg = prSvg(w, H, T("pr_au_aria", intL(A.physical), intL(A.annotated), intL(A.unannotated)), "pr-au");
    const row = (y, parts, title) => {
      svg.appendChild(prText(l, y, prWrap(title, w - 16, 1), { class: "pr-lbl pr-lbl-b" }));
      let x = l;
      parts.forEach(([n, cls, lab]) => {
        const g = s("g", { tabindex: "0", class: "pr-au-seg" });
        g.appendChild(s("rect", { x: x + 1, y: y + 8, width: Math.max(2, X(n) - 2), height: 22, rx: 3, class: cls }));
        const t = `${intL(n)} · ${lab}`;
        if (X(n) > 6.4 * t.length + 8) g.appendChild(s("text", { x: x + 6, y: y + 23, class: cls === "pr-au-un" ? "pr-lbl" : "pr-lbl pr-on" }, t));
        prTipOn(g, title, [[lab, intL(n)]]);
        svg.appendChild(g);
        x += X(n);
      });
    };
    row(16, [[A.tr01, "pr-au-l", T("pr_au_left")], [A.tr02, "pr-au-r", T("pr_au_right")]], T("pr_au_phys", intL(A.physical)));
    row(80, [[A.annotated, "pr-au-ann", T("pr_au_ann_s")], [A.unannotated, "pr-au-un", T("pr_au_un_s")]], T("pr_au_split"));
    return svg;
  }
  function prSeqChart(W) { // schematic button sequences (home, left, right): a drawing of the cases counted above
    const w = Math.min(W, 760), cases = ["ok", "abort", "multi", "both", "free"], cw = w >= 600 ? (w - 16) / cases.length : (w - 16) / 2, rows = w >= 600 ? 1 : Math.ceil(cases.length / 2), chH = 150, H = rows * chH + 10;
    const svg = prSvg(w, H, T("pr_seq_aria"), "pr-seq");
    cases.forEach((c, i) => {
      const col = w >= 600 ? i : i % 2, row = w >= 600 ? 0 : Math.floor(i / 2), x0 = 8 + col * cw, y0 = 6 + row * chH, iw = cw - 14;
      svg.appendChild(s("rect", { x: x0, y: y0, width: iw, height: chH - 12, rx: 4, class: "pr-node" }));
      svg.appendChild(prText(x0 + 6, y0 + 14, prWrap(T(`pr_seq_${c}`), iw - 12, 3), { class: "pr-lbl pr-lbl-b" }, 12));
      const lanes = [["H", 0], ["L", 1], ["R", 2]], ly = (k) => y0 + 68 + k * 22, X = scale(0, 10, x0 + 18, x0 + iw - 6);
      lanes.forEach(([nm, k]) => { svg.appendChild(s("text", { x: x0 + 5, y: ly(k) + 4, class: "tick" }, nm)); svg.appendChild(s("line", { x1: X(0), x2: X(10), y1: ly(k), y2: ly(k), class: "grid" })); });
      const pulse = (k, a, b, cls) => svg.appendChild(s("rect", { x: X(a), y: ly(k) - 6, width: Math.max(2, X(b) - X(a)), height: 12, rx: 2, class: cls }));
      // the home button is held (high) except between its release and its return
      const home = { ok: [[0, 3], [7, 10]], abort: [[0, 4], [6, 10]], multi: [[0, 2], [8, 10]], both: [[0, 2], [8, 10]], free: [[0, 10]] }[c];
      home.forEach(([a, b]) => pulse(0, a, b, "pr-seq-h"));
      const lat = { ok: [[1, 4, 5.5]], abort: [], multi: [[1, 3, 4], [1, 5, 6]], both: [[1, 3, 4], [2, 5, 6.2]], free: [[1, 4.5, 5.5]] }[c];
      lat.forEach(([k, a, b]) => pulse(k, a, b, k === 1 ? "pr-seq-l" : "pr-seq-r"));
      if (c !== "free") svg.appendChild(s("text", { x: X(c === "ok" ? 3 : c === "abort" ? 4 : 2), y: ly(0) - 9, class: "tick", "text-anchor": "middle" }, "0"));
    });
    return svg;
  }

  // ---- 9. questions for Dr. Yang: four themes, each question with a review marker kept in this browser only
  const PR_Q = { neuro: 4, instr: 4, behav: 4, future: 3 };
  const PR_MARK = ["open", "discussed", "follow"];
  function prMarks() { try { return JSON.parse(localStorage.getItem("pr-review-marks") || "{}") || {}; } catch (e) { return {}; } }
  function prSetMark(id, v) { const m = prMarks(); m[id] = v; try { localStorage.setItem("pr-review-marks", JSON.stringify(m)); } catch (e) { /* storage blocked */ } }
  function prS9() {
    const doi = add(h("a", { href: `https://doi.org/${PR.doi}`, rel: "noopener", target: "_blank", translate: "no" }), document.createTextNode(`doi:${PR.doi}`));
    const printEnd = btn("", () => window.print(), "btn btn-small", { "data-pr": "print-end" });
    printEnd.textContent = T("pr_print");
    const marks = prMarks();
    const card = (th) => add(h("div", { class: "pr-qcard", "data-pr-theme": th }), tn("h4", { class: "pr-qcard-t" }, T(`pr_q_${th}_t`)),
      add(h("ol", { class: "pr-qlist" }), Array.from({ length: PR_Q[th] }, (_, i) => {
        const id = `${th}${i + 1}`, cur = marks[id] || "open";
        const li = add(h("li", { "data-pr-q": id, "data-mark": cur }), tn("p", {}, T(`pr_q_${id}`)));
        li.appendChild(add(h("div", { class: "pr-mark", role: "group", "aria-label": T("pr_mark_label") }), PR_MARK.map((m) => {
          const b = btn("", () => { prSetMark(id, m); li.dataset.mark = m; $$("[data-pr-mark]", li).forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.prMark === m))); }, "btn btn-small pr-opt", { "data-pr-mark": m, "aria-pressed": String(cur === m) });
          b.textContent = T(`pr_mark_${m}`);
          return b;
        })));
        return li;
      })));
    return [
      prP(T("pr_s9_lead")),
      add(h("div", { class: "pr-qcards" }), Object.keys(PR_Q).map(card)),
      prP(T("pr_mark_note"), "legend small"),
      add(h("p", { class: "pr-ref", translate: "no" }), tn("span", {}, `${T("pr_ref")} `), doi),
      add(h("div", { class: "pr-tools pr-end" }), printEnd),
    ];
  }
  // ---- the frame
  function prApply(sec) {
    const tech = (state.prMode || "present") === "tech", n = prCur();
    sec.classList.toggle("pr-tech-mode", tech);
    sec.classList.toggle("pr-present", !tech);
    $$("details.pr-tech", sec).forEach((d) => { d.open = tech; });
    $$("[data-pr-mode]", sec).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.prMode === (tech ? "tech" : "present"))));
    $$(".pr-sec", sec).forEach((x) => x.classList.toggle("pr-cur", +x.dataset.prSec === n));
    $$("[data-pr-go]", sec).forEach((b) => { b.setAttribute("aria-current", String(+b.dataset.prGo === n)); b.dataset.done = String(+b.dataset.prGo < n); });
    const pf = $(".pr-prog-fill", sec);
    if (pf) pf.style.width = `${((100 * (n - 1)) / (PR_N - 1)).toFixed(1)}%`;
    const pos = $(".pr-pos", sec);
    if (pos) pos.textContent = T("pr_pos", n, PR_N, T(`pr_s${n}_t`));
    const pv = $('[data-pr="prev"]', sec), nx = $('[data-pr="next"]', sec);
    if (pv) pv.disabled = n <= 1;
    if (nx) nx.disabled = n >= PR_N;
  }
  // entry points: the home page card, the comparison's link and the search (CHG-0047)
  function prHomeCard() {
    const b = h("button", { type: "button", class: "pr-home-card", "data-pr-link": "home", translate: "no", on: { click: () => openPr() } });
    return add(b, tn("span", { class: "pr-hc-t" }, T("pr_title")), tn("span", { class: "pr-hc-b" }, T("pr_card_body")), tn("span", { class: "pr-hc-go" }, T("pr_card_go")));
  }
  function prCmpLink() {
    if (!PR) return null;
    const b = btn("", () => openPr(), "btn btn-small btn-accent", { "data-pr-link": "cmp" });
    b.textContent = T("pr_cmp_link");
    return add(h("div", { class: "elem-go pr-cmp-go", translate: "no" }), b);
  }
  function prSearch(q) {
    if (!PR) return [];
    const toks = norm(q).split(/\s+/).filter(Boolean);
    if (!toks.length) return [];
    return Array.from({ length: PR_N }, (_, i) => i + 1).filter((n) => { const hay = norm(`${T(`pr_s${n}_t`)} ${T(`pr_kw_s${n}`)} ${PR_KW[n]} ${n === 1 ? T("pr_title") : ""}`); return toks.every((t) => hay.includes(t)); });
  }

  function renderDsSelect() {
    const wrap = $("#ds-wrap"), badge = $("#ds-badge");
    if (!DS) { wrap.hidden = true; badge.hidden = true; return; }
    wrap.hidden = false;
    $("#ds-label").textContent = T("ds_label");
    const sel = $("#ds-select");
    sel.innerHTML = "";
    DS.order.forEach((id) => sel.appendChild(h("option", { value: id }, esc(T(DS.items[id].label_key)))));
    sel.value = state.ds;
    const hb = $("#ds-wrap button.help");
    if (hb) hb.remove();
    withHelp(wrap, "ds_selector");
    badge.hidden = !altDs();
    badge.textContent = fordDs() ? T("ds_ford_badge") : bciDs() ? T("ds_bci3_badge") : synthDs() ? T("ds_synth_badge") : "";
    badge.dataset.ds = state.ds || "";
  }
  const dsSummary = (id) => { // one line of the profile: what the interface may assume about the dataset
    const p = dsProfile(id);
    return T("ds_profile", p.n_sessions, p.n_blocks, numL(p.sampling_rate_hz, 0), p.n_channels, `${msL(p.window_ms[0])}`, p.window_ms[1],
      intL(p.trials), `${p.split.initial_train}|${p.split.validation}|${p.split.test}`, p.available_representations.join(" · "), p.seeds.length ? p.seeds.join(" · ") : "—");
  };
  // ---- charts
  const SY_CLS = { left_button: "sy-left", right_button: "sy-right" };
  function syLines(series, opt, W) { // lines over the trial's time (ms); shaded windows; y in µV or SD
    const Wd = Math.max(200, Math.min(W, opt.max || 420)), pad = { l: 40, r: 8, t: 16, b: 26 }, H = opt.h || 150;
    const n = series[0].v.length, t0 = opt.t0, dt = 1000 / SY.design.fs, t1 = t0 + n * dt;
    const all = series.flatMap((x) => x.v);
    const lim = opt.lim || Math.max(1e-9, ...all.map(Math.abs));
    const Y0 = opt.lo ?? -lim, Y1 = opt.hi ?? lim;
    const X = scale(t0, t1, pad.l, Wd - pad.r), Y = scale(Y0, Y1, H - pad.b, pad.t);
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart sy-lines", role: "img", "aria-label": opt.label || "" });
    (opt.bands || []).forEach(([a, b, cls]) => { if (b > t0 && a < t1) svg.appendChild(s("rect", { x: X(Math.max(a, t0)), y: pad.t, width: X(Math.min(b, t1)) - X(Math.max(a, t0)), height: H - pad.b - pad.t, class: `sy-band ${cls}` })); });
    ticks(Y0, Y1, 4).forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: Wd - pad.r, y1: Y(v), y2: Y(v), class: v === 0 ? "chance" : "grid" })); svg.appendChild(s("text", { x: pad.l - 4, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, fmt(v, 3))); });
    [t0, Math.round((t0 + t1) / 2 / 100) * 100, t1].forEach((v) => svg.appendChild(s("text", { x: X(v), y: H - pad.b + 14, class: "tick", "text-anchor": "middle" }, v === 0 ? "0" : v < 0 ? `−${-v}` : String(v))));
    series.forEach((x) => svg.appendChild(s("path", { d: x.v.map((v, i) => `${i ? "L" : "M"}${X(t0 + i * dt).toFixed(1)},${Y(Math.max(Y0, Math.min(Y1, v))).toFixed(1)}`).join(" "), class: `sy-line ${x.cls}`, "data-series": x.key })));
    if (opt.unit) svg.appendChild(s("text", { x: 4, y: 10, class: "axis-title" }, opt.unit));
    return svg;
  }
  const STAGE_T0 = (st) => SY.design.t0_ms[st];
  const BANDS = () => [[-700, -500, "sy-b-base"], [SY.design.decoy.window_ms[0], SY.design.decoy.window_ms[1], "sy-b-decoy"], [SY.design.signal.window_ms[0], SY.design.signal.window_ms[1], "sy-b-signal"]];
  const syClassLegend = (labels) => add(h("div", { class: "legend-row sy-legend" }),
    ["left_button", "right_button"].map((cl) => add(h("span", { class: "lg" }), h("span", { class: `lg-key line ${SY_CLS[cl]}` }), tn("span", {}, labels ? labels[cl] : T(`sy_cl_${cl}`)))),
    [["sy-b-signal", "sy_band_signal"], ["sy-b-decoy", "sy_band_decoy"], ["sy-b-base", "sy_band_base"]].map(([c, k]) => add(h("span", { class: "lg" }), h("span", { class: `lg-key box ${c}` }), tn("span", {}, T(k)))));
  function syStageGrid() { // class means of CH03, CH19 and the Left_Sheet mean at the four stages, by the case's labels
    const C = SY.curves[state.sc], stages = ["trials", "reference", "baseline", "crop"], rows = ["CH03", "CH19", "left_mean"];
    const grid = h("div", { class: "sy-grid", "data-case": state.sc });
    rows.forEach((r) => {
      const lim = Math.max(1, ...stages.flatMap((st) => [...C[st][r].left_button, ...C[st][r].right_button].map(Math.abs)));
      grid.appendChild(tn("div", { class: "sy-grid-row" }, r === "left_mean" ? T("sy_left_mean") : r));
      stages.forEach((st) => {
        const host = h("div", { class: "chart-host" });
        grid.appendChild(add(h("figure", { class: "chart sy-cell", "data-row": r, "data-stage": st, translate: "no" }), tn("figcaption", { class: "chart-title" }, T(`sy_stage_${st}`)), host));
        mount(host, (w) => syLines(["left_button", "right_button"].map((cl) => ({ key: cl, v: C[st][r][cl], cls: SY_CLS[cl] })), { t0: STAGE_T0(st), lim, bands: BANDS(), unit: "µV", max: 300, h: 130, label: `${r} · ${T(`sy_stage_${st}`)}` }, w));
      });
    });
    return grid;
  }
  function syCalendar(W) { // sessions × outer blocks: the roles of each session, read from the split and the block plans
    const F = SY.folds, sess = dsProfile("synth").sessions, pad = { l: 64, r: 8, t: 22, b: 8 }, rowH = 26;
    const Wd = Math.max(300, Math.min(W, 860)), cw = (Wd - pad.l - pad.r) / sess.length, H = pad.t + pad.b + rowH * F.length;
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart sy-cal", role: "img", "aria-label": T("sy_cal_t") });
    sess.forEach((x, j) => { if (j % 2 === 0 || cw > 30) svg.appendChild(s("text", { x: pad.l + cw * (j + 0.5), y: pad.t - 8, class: "tick", "text-anchor": "middle" }, x.replace(/^day0?/, ""))); });
    F.forEach((f, i) => {
      const y = pad.t + rowH * i;
      svg.appendChild(s("text", { x: pad.l - 6, y: y + rowH / 2 + 4, class: "tick", "text-anchor": "end" }, T("sy_cal_block", f.block)));
      sess.forEach((x, j) => {
        const role = f.test.includes(x) ? "test" : f.development.includes(x) ? "dev" : f.predictor_fit.includes(x) ? "pfit" : f.train.includes(x) ? "train" : "none";
        const r = s("rect", { x: pad.l + cw * j + 1, y: y + 2, width: Math.max(2, cw - 2), height: rowH - 4, rx: 3, class: `sy-cal-${role}`, "data-session": x, "data-block": f.block, "data-role": role });
        r.addEventListener("pointermove", (ev) => showTip(ev, `${x} · ${T("sy_cal_block", f.block)}`, [[T("sy_cal_role"), T(`sy_role_${role}`)]]));
        r.addEventListener("pointerleave", hideTip);
        svg.appendChild(r);
      });
    });
    return svg;
  }
  const syCalLegend = () => add(h("div", { class: "legend-row" }), ["train", "pfit", "dev", "test", "none"].map((r) => add(h("span", { class: "lg" }), h("span", { class: `lg-key box sy-cal-${r}` }), tn("span", {}, T(`sy_role_${r}`)))));
  const syCutsChart = (W) => cutsChart(syCase().cuts[syIns.inp].filter((c) => c.cut < 9), W);
  function cutsChart(M, W) { // the seeds' mean ΔAcc (pp) against the real rejected % (CHG-0033: shared with ds006890), the evaluation's interval
    const pad = { l: 44, r: 10, t: 22, b: 34 }, H = 220, Wd = Math.max(260, Math.min(W, 640));
    const vals = M.flatMap((c) => c.ci), Y0 = Math.floor(Math.min(-1, ...vals)), Y1 = Math.ceil(Math.max(1, ...vals));
    const X = scale(0, 100, pad.l, Wd - pad.r), Y = scale(Y0, Y1, H - pad.b, pad.t);
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart sy-cuts", role: "img", "aria-label": T("sy_cuts_chart") });
    ticks(Y0, Y1, 5).forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: Wd - pad.r, y1: Y(v), y2: Y(v), class: v === 0 ? "chance" : "grid" })); svg.appendChild(s("text", { x: pad.l - 5, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, sgnL(v, 0))); });
    [0, 25, 50, 75, 100].forEach((v) => svg.appendChild(s("text", { x: X(v), y: H - pad.b + 15, class: "tick", "text-anchor": "middle" }, `${v}`)));
    svg.appendChild(s("text", { x: (pad.l + Wd - pad.r) / 2, y: H - 3, class: "axis-title", "text-anchor": "middle" }, T("lb_pareto_x")));
    svg.appendChild(s("text", { x: 4, y: 12, class: "axis-title" }, `${T("lb_h_delta")} (pp)`));
    M.forEach((c) => {
      const g = s("g", { class: `sy-cut${c.ci[0] > 0 || c.ci[1] < 0 ? " excl" : ""}`, "data-cut": c.cut });
      g.appendChild(s("line", { x1: X(c.rejected_pct), x2: X(c.rejected_pct), y1: Y(c.ci[0]), y2: Y(c.ci[1]), class: "ferr" }));
      g.appendChild(s("circle", { cx: X(c.rejected_pct), cy: Y(c.delta), r: 4.5, class: "fdot" }));
      g.addEventListener("pointermove", (ev) => showTip(ev, `${T("h_cut")} ${c.cut}`, [[T("lb_pareto_x"), `${numL(c.rejected_pct, 1)} %`], [T("lb_h_delta"), `${sgnL(c.delta)} pp`], [T("lb_h_ci"), ciL(c.ci)]]));
      g.addEventListener("pointerleave", hideTip);
      svg.appendChild(g);
    });
    return svg;
  }
  // ---- pieces
  const syHead = () => {
    const p = SY.cases, seg = add(h("div", { class: "chips sy-case", role: "radiogroup", "aria-label": T("sy_case_label") }),
      ["signal", "null"].filter((c) => p[c]).map((c) => btn(esc(T(`sy_case_${c}`)), () => { state.sc = c; render(); }, "chip", { role: "radio", "data-case": c, "aria-checked": String(state.sc === c) })));
    return add(h("div", { class: "sy-head" }),
      add(h("div", { class: "sec-head" }), tn("h2", {}, T("sy_title")), helpBtn("sy")),
      add(h("div", { class: "prelim sy-badge", role: "note" }), tn("strong", {}, T("ds_synth_badge")), tn("p", {}, T("sy_badge_body", SY.record, SY.report, SY.report_version, SY.audit.passed, SY.audit.of))),
      tn("p", { class: "legend small sy-profile" }, dsSummary("synth")),
      state.sb === "home" || state.sb === "cmp" ? null : add(h("div", { class: "sy-case-row" }), tn("span", { class: "small" }, T("sy_case_label")), seg, tn("span", { class: "small sy-case-note" }, T(`sy_case_${state.sc}_note`))));
  };
  function syFoot() { // ← previous · position · next → among the pages of the synthetic dataset (Alt + arrows too)
    const k = SY_PAGES.indexOf(state.sb), bar = h("nav", { class: "tour foot", "aria-label": T("tour_label"), translate: "no" });
    const name = (b) => (b === "home" ? T(dsK("page_home")) : b === "cmp" ? T(dsK("nav_cmp")) : trString(blockOf[b].title));
    const prev = k > 0 ? btn("", () => syGo(SY_PAGES[k - 1]), "btn btn-small tour-prev", { "data-tour": "prev" }) : h("span");
    if (k > 0) prev.textContent = T("tour_prev", name(SY_PAGES[k - 1]));
    const next = k < SY_PAGES.length - 1 ? btn("", () => syGo(SY_PAGES[k + 1]), "btn tour-next", { "data-tour": "next" }) : btn("", () => syGo("home"), "btn tour-next", { "data-tour": "restart" });
    next.textContent = k < SY_PAGES.length - 1 ? T("tour_next", name(SY_PAGES[k + 1])) : T(dsK("restart"));
    return add(bar, prev, tn("span", { class: "tour-pos", "data-tour": "pos" }, T(dsK("pos"), k + 1, SY_PAGES.length)), next);
  }
  function syWhy() {
    const d = SY.design;
    return add(h("article", { class: "elem-card sy-why", "data-sy": "why" }), tn("h3", {}, T("sy_why_t")),
      tn("p", {}, T("sy_why_1")),
      tn("p", {}, T("sy_why_2", chRange(d.signal.channels.left_button), chRange(d.signal.channels.right_button),
        msL(d.signal.window_ms[0]), msL(d.signal.window_ms[1]), numL(100 * d.weak_share, 0), numL(d.signal.peak.strong / d.signal.peak.weak, 0))),
      add(h("ul", { class: "cp-list" }), ["load", "pre", "split", "mlp", "filter"].map((k) => tn("li", { "data-why": k }, T(`sy_why_${k}`)))),
      tn("p", {}, T("sy_why_3", numL(100 * SY.preprocessing.decoy_agree, 1), expL(SY.preprocessing.decoy_after_max))),
      tn("p", { class: "legend small" }, T("sy_why_limits")));
  }
  function syExpect() { // F5.22 §0: expected (written before the first run), observed, from the data
    const S = SY.cases.signal, N = SY.cases.null, P = SY.preprocessing, c7 = S.cuts.representation[7], R = S.route_row;
    const acc = (c) => ["47", "72", "122"].map((s) => intL(c.per_seed[s].correct)).join(" · ");
    const weak = ["47", "72", "122"].map((s) => S.per_seed[s].weak[0]);
    const rows = [
      ["1a", T("sy_x_1a"), T("sy_o_1a", numL(Math.min(...P.class_diff.slice(0, 6).map((r) => Math.abs(r.z))), 2), numL(Math.max(...P.class_diff.slice(0, 6).map((r) => Math.abs(r.z))), 2), numL(Math.abs(P.class_diff[6].z), 2))],
      ["1b", T("sy_x_1b"), T("sy_o_1b", numL(100 * P.decoy_agree, 1), expL(P.decoy_after_max), numL(P.level_sd_car, 1), expL(P.level_after_max), numL(P.replica_max_diff, 1))],
      ["1c", T("sy_x_1c"), T("sy_o_1c", intL(SY.design.n_features), S.dims_out === SY.design.n_features ? "✓" : "✗")],
      ["2a", T("sy_x_2a"), T("sy_o_2a", acc(S), intL(S.per_seed["47"].n), numL(S.accept_all_mean, 3), `${S.per_seed["47"].strong[0]}/${S.per_seed["47"].strong[1]}`, Math.min(...weak), Math.max(...weak), S.per_seed["47"].weak[1], `${SY.design.ideal.weak[0]}/${SY.design.ideal.weak[1]}`)],
      ["2b", T("sy_x_2b"), T("sy_o_2b", T(`cmp_delta_in_${SY.shown.input}`), SY.shown.cut, sgnL(c7.delta), ciL(c7.ci), numL(c7.rejected_pct, 0))],
      ["2c", T("sy_x_2c"), T("sy_o_2c", acc(N), intL(N.per_seed["47"].n), numL(N.accept_all_mean, 3), numL(N.perm_min_holm, 2), SY.coverage.intervals_excluding_0.length, SY.coverage.n_intervals)],
      ["3b", T("sy_x_3b"), T("sy_o_3b", SY.shown.block, SY.shown.seed, SY.shown.cut, R.accepted, R.correct, sgnL(R.delta_pp))],
    ];
    return tTable([T("sy_h_check"), T("sy_h_expected"), T("sy_h_observed")], rows.map((r) => ({ attrs: { "data-x": r[0] }, cells: r })), "sy-expect");
  }
  function syHome(sec) {
    add(sec, syWhy(), rvSection(T("sy_expect_t"), "sy_expect", [syExpect(), tn("p", { class: "legend small" }, T("sy_expect_legend", SY.audit.passed, SY.audit.of))]));
    sec.appendChild(add(h("div", { class: "elem-go sy-go" }), SY_BLOCKS.map((b, i) => btn(esc(`${i + 1} · ${trString(blockOf[b].title)}`), () => syGo(b), "btn btn-small btn-accent", { "data-sy-go": b })),
      btn(esc(T("sy_nav_cmp")), () => syGo("cmp"), "btn btn-small btn-accent", { "data-sy-go": "cmp" })));
  }
  function sySamples() { // the sample trials: what the generator put in, the four stages, what the block run did with them
    const box = h("div", { class: "sy-samples" });
    const seg = add(h("div", { class: "chips sy-trial", role: "radiogroup", "aria-label": T("sy_trial_label") }), SY.samples.map((t, i) =>
      btn(esc(`${t.session} #${t.position}`), () => { syIns.trial = i; draw(); }, "chip", { role: "radio", "data-trial": i })));
    const body = h("div");
    function draw() {
      $$("[data-trial]", seg).forEach((b) => b.setAttribute("aria-checked", String(+b.dataset.trial === syIns.trial)));
      body.innerHTML = "";
      const t = SY.samples[syIns.trial], c = t.cases[state.sc];
      const kv = [[T("sy_t_class"), T(`sy_cl_${t.class}`)], [T("sy_t_quality"), T(`sy_q_${t.quality}`, numL(t.peak, 1))], [T("sy_t_label", T(`sy_case_${state.sc}`)), T(`sy_cl_${c.label}`)],
        [T("sy_t_role"), c.role === "test" ? T("sy_t_test", SY.shown.block, SY.shown.seed) : T("sy_t_train")]];
      if (c.role === "test") kv.push([T("sy_t_filter", SY.shown.cut), T(c.accepted ? "sy_t_acc" : "sy_t_rej", numL(c.difficulty, 3), c.bin)], [T("sy_t_mlp"), T(c.correct ? "sy_t_ok" : "sy_t_err", T(`sy_cl_${c.predicted}`))]);
      add(body, kvTable(kv));
      const grid = h("div", { class: "sy-tgrid", "data-trial": syIns.trial });
      for (const st of ["trials", "reference", "baseline", "crop"]) {
        const host = h("div", { class: "chart-host" });
        grid.appendChild(add(h("figure", { class: "chart sy-cell", "data-stage": st, translate: "no" }), tn("figcaption", { class: "chart-title" }, T(`sy_stage_${st}`)), host));
        const lim = Math.max(1, ...["trials", "reference", "baseline", "crop"].flatMap((x) => [...t.stages[x].CH03, ...t.stages[x].CH19].map(Math.abs)));
        mount(host, (w) => syLines([{ key: "CH03", v: t.stages[st].CH03, cls: "sy-left" }, { key: "CH19", v: t.stages[st].CH19, cls: "sy-right" }], { t0: STAGE_T0(st), lim, bands: BANDS(), unit: "µV", max: 300, h: 130 }, w));
      }
      add(body, grid, syClassLegend({ left_button: `CH03 · ${T("sy_arr_left")}`, right_button: `CH19 · ${T("sy_arr_right")}` }));
      mounted.forEach((m) => { if (body.contains(m.host)) redraw(m); });
    }
    draw();
    return add(box, seg, body);
  }
  function syLoad(sec) {
    const d = SY.design;
    sec.appendChild(rvSection(T("sy_design_t"), "sy_design", [kvTable([
      [T("sy_d_format"), T("sy_d_format_v")], [T("sy_d_sessions"), T("sy_d_sessions_v", d.sessions, d.per_session, intL(d.trials), d.per_session / 2)],
      [T("sy_d_signal"), T("sy_d_signal_v", d.signal.channels.left_button.join(", "), d.signal.channels.right_button.join(", "), msL(d.signal.window_ms[0]), msL(d.signal.window_ms[1]), numL(d.signal.peak.strong, 0), numL(d.signal.peak.weak, 1), numL(100 * d.weak_share, 0))],
      [T("sy_d_decoy"), T("sy_d_decoy_v", numL(d.decoy.peak, 0), msL(d.decoy.window_ms[0]), msL(d.decoy.window_ms[1]))],
      [T("sy_d_null"), T("sy_d_null_v", numL(100 * d.null_agreement, 1), d.per_session / 2)]]), tn("p", { class: "legend small" }, T("sy_design_legend"))]));
    sec.appendChild(rvSection(T("sy_samples_t", SY.samples.length), "sy_samples", [tn("p", {}, T("sy_samples_lead")), sySamples()]));
  }
  function syPre(sec) {
    const P = SY.preprocessing;
    sec.appendChild(rvSection(T("sy_decoy_t"), "sy_decoy", [
      add(h("div", { class: "sy-pass" }), tn("span", { class: "tag ok" }, `✓ ${T("sy_decoy_pass")}`),
        tn("span", {}, T("sy_decoy_lead", numL(100 * P.decoy_agree, 1), expL(P.decoy_after_max), numL(P.level_sd_car, 1), expL(P.level_after_max), numL(P.replica_max_diff, 1), intL(P.n_trials)))),
      syStageGrid(), syClassLegend(state.sc === "null" ? { left_button: T("sy_cl_null_left"), right_button: T("sy_cl_null_right") } : null),
      tn("p", { class: "legend small" }, T(`sy_grid_legend_${state.sc}`))]));
    add(sec, stSection("synth", 1)); // CHG-0041
    sec.appendChild(rvSection(T("sy_diff_t"), "sy_diff", [tTable([T("sy_h_ch"), T("sy_h_arr"), T("sy_stage_trials"), T("sy_stage_reference"), T("sy_stage_baseline"), T("sy_stage_crop"), T("sy_h_z")],
      P.class_diff.map((r, i) => ({ attrs: { "data-ch": r.channel, class: i < 6 ? "sy-sig" : null }, cells: [r.channel, r.group === "Left_Sheet" ? T("sy_arr_left") : T("sy_arr_right"), sgnL(r.raw), sgnL(r.car), sgnL(r.baseline), sgnL(r.crop), sgnL(r.z, 3)] })), "sy-diff"),
    tn("p", { class: "legend small" }, T("sy_diff_legend", numL(P.z_sd[0], 2), numL(P.z_sd[1], 2)))]));
    const host = h("div", { class: "chart-host sy-cal-host" });
    sec.appendChild(rvSection(T("sy_cal_t"), "sy_cal", [tn("p", {}, T("sy_cal_lead", dsProfile("synth").n_sessions, dsProfile("synth").n_blocks)), host, syCalLegend(),
      tTable([T("sy_h_block"), T("sy_h_train"), T("sy_h_inner"), T("sy_h_pfit"), T("sy_h_dev"), T("sy_h_test")], SY.folds.map((f) => ({ attrs: { "data-block": f.block },
        cells: [String(f.block), `${f.train[0]} – ${f.train[f.train.length - 1]} (${f.train.length})`, f.inner.map((x) => `${x.fit[x.fit.length - 1]} → ${x.scored.join(", ")}`).join(" · "),
          `${f.predictor_fit[0]} – ${f.predictor_fit[f.predictor_fit.length - 1]}`, f.development.join(", "), `${f.test[0]} – ${f.test[f.test.length - 1]}`] })), "sy-folds")]));
    mount(host, (w) => syCalendar(w));
  }
  function syTrain(sec) {
    const S = syCase(), d = SY.design, fr = d.feature_ranges;
    sec.appendChild(rvSection(T("sy_input_t"), "sy_input", [kvTable([
      [T("sy_i_dims"), T("sy_i_dims_v", intL(d.n_features), dsProfile("synth").n_channels, intL(d.n_features / dsProfile("synth").n_channels))],
      [T("sy_i_sep"), Object.entries(fr).map(([c, [a, b]]) => `${c} ${a}–${b}`).join(" · ")],
      [T("sy_i_ideal"), T("sy_i_ideal_v", pct(SY.preprocessing.sign_accuracy.strong), pct(SY.preprocessing.sign_accuracy.weak))],
      [T("sy_i_logged"), T("sy_i_logged_v", intL(S.dims_out), intL(S.predictor.summaries.n_features))]])]));
    sec.appendChild(rvSection(T("sy_mlp_t"), "sy_mlp", [kvTable([
      [T("sy_m_refit"), T("sy_m_refit_v", SY.refit.units, SY.refit.of, expL(SY.refit.max_dp))],
      [T("sy_m_order"), T("sy_m_order_v")],
      [T("sy_m_dev"), ["representation", "summaries"].map((inp) => `${T(`cmp_delta_in_${inp}`)} ${numL(S.predictor[inp].dev_range[0], 2)} – ${numL(S.predictor[inp].dev_range[1], 2)}`).join(" · ")]])]));
  }
  function syEval(sec) {
    const S = syCase();
    const rows = ["47", "72", "122"].map((sd) => { const x = S.per_seed[sd]; return { attrs: { "data-seed": sd }, cells: [sd, `${intL(x.correct)} / ${intL(x.n)}`, pct(x.correct / x.n),
      state.sc === "signal" ? `${x.strong[0]} / ${x.strong[1]}` : "—", state.sc === "signal" ? `${x.weak[0]} / ${x.weak[1]}` : "—", state.sc === "signal" ? String(x.errors_on_weak) : "—"] }; });
    sec.appendChild(rvSection(T("sy_nofilter_t"), "sy_nofilter", [tTable([T("h_seed"), T("sy_h_correct"), T("sy_h_acc"), T("sy_h_strong"), T("sy_h_weak"), T("sy_h_err_weak")], rows, "sy-nofilter"),
      tn("p", { class: "legend small" }, T(`sy_nofilter_legend_${state.sc}`, numL(S.accept_all_mean, 3), `${SY.design.ideal.weak[0]}/${SY.design.ideal.weak[1]}`))]));
    if (!filterOn("synth")) { sec.appendChild(tn("p", { class: "legend small sy-nofilter-campaign" }, T("ds_no_filter"))); return; }
    const seg = add(h("div", { class: "chips sy-inp", role: "radiogroup", "aria-label": T("lb_inp_label") }), ["representation", "summaries"].map((inp) =>
      btn(esc(T(`cmp_delta_in_${inp}`)), () => { syIns.inp = inp; render(); }, "chip", { role: "radio", "data-input": inp, "aria-checked": String(syIns.inp === inp) })));
    const M = S.cuts[syIns.inp].filter((c) => c.cut < 9);
    const crow = M.map((c) => ({ attrs: { "data-cut": c.cut, class: c.ci[0] > 0 || c.ci[1] < 0 ? "excl" : null }, cells: [String(c.cut), numL(c.accepted, 1), numL(c.rejected_pct, 1), c.accuracy == null ? "—" : numL(c.accuracy, 3),
      tn("span", { class: `dcell${c.ci[0] > 0 || c.ci[1] < 0 ? " excl" : ""}` }, sgnL(c.delta)), ciL(c.ci), c.weak_rejected ? c.weak_rejected.join(" · ") : "—", c.errors_rejected.join(" · ")] }));
    const s72 = S.cuts[syIns.inp][SY.shown.cut].seed72;
    sec.appendChild(rvSection(T("sy_filter_t"), "sy_filter", [seg, tn("p", {}, T(`sy_filter_lead_${state.sc}`)),
      chartFigure(T("sy_cuts_chart"), "sy_filter", (w) => syCutsChart(w)),
      tTable([T("h_cut"), T("sy_h_accepted"), T("sy_h_rej"), T("sy_h_acc"), T("lb_h_delta"), T("lb_h_ci"), T("sy_h_weak_rej"), T("sy_h_err_rej")], crow, "sy-cuts-table"),
      tn("p", { class: "legend small" }, T("sy_cuts_legend", dsProfile("synth").seeds.join(" · "))),
      add(h("div", { class: "prelim sy-row", role: "note" }), tn("strong", {}, T("sy_row_t", SY.shown.seed, SY.shown.cut, T(`cmp_delta_in_${syIns.inp}`))),
        tn("p", {}, T(state.sc === "signal" ? "sy_row_signal" : "sy_row_null", s72.accepted, s72.correct, sgnL(s72.delta_pp), s72.weak_rejected, s72.errors_rejected,
          S.per_seed[String(SY.shown.seed)].weak[1], S.per_seed[String(SY.shown.seed)].n - S.per_seed[String(SY.shown.seed)].correct)),
        syIns.inp === SY.shown.input ? tn("p", {}, T("sy_row_route", SY.shown.block, S.route_row.accepted, S.route_row.correct, sgnL(S.route_row.delta_pp))) : null)]));
  }
  function syRes(sec) {
    const N = SY.cases.null, S = SY.cases.signal, Cv = SY.coverage;
    sec.appendChild(rvSection(T("sy_null_t"), "sy_null", [
      tn("p", {}, T("sy_null_lead", ["47", "72", "122"].map((s) => intL(N.per_seed[s].correct)).join(" · "), intL(N.per_seed["47"].n), numL(N.accept_all_mean, 3))),
      tTable([T("h_cut"), `${T("cmp_delta_in_representation")} · ${T("lb_h_delta")}`, T("lb_h_ci"), `${T("cmp_delta_in_summaries")} · ${T("lb_h_delta")}`, T("lb_h_ci")],
        N.cuts.representation.filter((c) => c.cut < 9).map((c, k) => { const s2 = N.cuts.summaries[k], ex = (x) => x.ci[0] > 0 || x.ci[1] < 0;
          return { attrs: { "data-cut": c.cut }, cells: [String(c.cut), tn("span", { class: `dcell${ex(c) ? " excl" : ""}` }, `${sgnL(c.delta)}${ex(c) ? " ‡" : ""}`), ciL(c.ci), tn("span", { class: `dcell${ex(s2) ? " excl" : ""}` }, `${sgnL(s2.delta)}${ex(s2) ? " ‡" : ""}`), ciL(s2.ci)] }; }), "sy-null-table"),
      tn("p", { class: "legend small" }, T("sy_null_legend", Cv.intervals_excluding_0.length, Cv.n_intervals))]));
    const permRows = (C) => ["representation", "summaries"].flatMap((inp) => C.perm[inp].map((p) => ({ attrs: { "data-input": inp, "data-cut": p.cut }, cells: [T(`cmp_delta_in_${inp}`), String(p.cut), sgnL(p.observed), ciL(p.band), numL(p.p, 3), numL(p.p_holm, 3)] })));
    sec.appendChild(rvSection(T("sy_perm_t"), "sy_perm", [tn("p", {}, T("sy_perm_lead", numL(N.perm_min_p, 3), numL(N.perm_min_holm, 2), intL(SY.permutation.draws), SY.permutation.block, Cv.n_intervals)),
      tTable([T("lb_h_input"), T("h_cut"), T("sy_h_obs"), T("sy_h_band"), T("sy_h_p"), T("sy_h_holm")], permRows(N), "sy-perm sy-perm-null"),
      drawer("sy-perm-drawer", T("sy_perm_signal_t"), T("sy_perm_signal_hint", SY.shown.cut, numL(S.perm.representation[SY.shown.cut].p_holm, 3)), "sy_perm", [tTable([T("lb_h_input"), T("h_cut"), T("sy_h_obs"), T("sy_h_band"), T("sy_h_p"), T("sy_h_holm")], permRows(S), "sy-perm sy-perm-signal")])]));
    sec.appendChild(rvSection(T("sy_cov_t"), "sy_cov", [add(h("div", { class: "prelim sy-cov", role: "note" }), tn("strong", {}, T("sy_cov_note_t")),
      tn("p", {}, T("sy_cov_note", numL(Cv.normal["8"], 2), numL(Cv.normal["4"], 2), numL(Cv.measured.range[0], 2), numL(Cv.measured.range[1], 2), numL(Cv.measured.mean, 2), numL(100 * Cv.measured.all18, 1), intL(Cv.measured.label_sets), Cv.n_intervals)))]));
    const W = SY.worked, pats = ["AA", "AB", "BB"];
    sec.appendChild(rvSection(T("sy_worked_t"), "sy_worked", [tn("p", {}, T("sy_worked_lead")),
      tTable([T("h_cut"), T("sy_h_seed_d", 0), T("sy_h_seed_d", 1), T("sy_h_mean"), ...pats.map((p) => T("sy_h_pattern", p, intL(W.patterns_drawn[p]))), T("lb_h_ci")],
        [0, 1, 2].map((c) => ({ attrs: { "data-cut": c }, cells: [String(c), sgnL(W.point[`cut${c} seed0`][2]), sgnL(W.point[`cut${c} seed1`][2]), sgnL(W.means[c]),
          ...pats.map((p) => (W.patterns[p][c] == null ? T("sy_none_acc") : sgnL(W.patterns[p][c]))), ciL(W.ci[c])] })), "sy-worked"),
      tn("p", { class: "legend small" }, T("sy_worked_legend"))]));
  }
  function dsCompareTable() { // Synth-E2E (signal, null) next to ds006890 (RUN-0019, P01): the same code path, different data
    const S = SY.cases.signal, N = SY.cases.null, c7 = (C) => C.cuts.representation[SY.shown.cut];
    const real = REP && REP.items.P01 ? REP.items.P01 : null, rc = real ? real.variants.representation.cuts.find((c) => c.cut === SY.shown.cut) : null;
    const errPct = (C) => { const c = c7(C); const e = ["47", "72", "122"].map((s) => C.per_seed[s].n - C.per_seed[s].correct); return 100 * c.errors_rejected.reduce((a, x, i) => a + x / e[i], 0) / 3; };
    const pd = dsProfile("ds006890"), ps = dsProfile("synth");
    const rows = [
      ["data", T("sy_c_data"), T("sy_c_data_v", ps.n_sessions, ps.n_blocks, numL(ps.sampling_rate_hz, 0)), T("sy_c_data_v", ps.n_sessions, ps.n_blocks, numL(ps.sampling_rate_hz, 0)), T("sy_c_data_v", pd.n_sessions, pd.n_blocks, numL(pd.sampling_rate_hz, 0))],
      ["truth", T("sy_c_truth"), T("sy_c_truth_signal"), T("sy_c_truth_null"), T("sy_c_truth_real")],
      ["n", T("sy_c_n"), intL(S.per_seed["47"].n), intL(N.per_seed["47"].n), real ? intL(REP.campaign ? REP.campaign.trials : real.n_test) : "—"],
      ["acc", T("sy_c_acc"), numL(S.accept_all_mean, 3), numL(N.accept_all_mean, 3), real ? numL(real.metrics.accept_all.mean, 3) : "—"],
      ["delta", T("sy_c_delta", SY.shown.cut), `${sgnL(c7(S).delta)} ${ciL(c7(S).ci)}`, `${sgnL(c7(N).delta)} ${ciL(c7(N).ci)}`, rc ? `${sgnL(rc.delta)} ${ciL(rc.ci)}` : "—"],
      ["rej", T("sy_c_rej", SY.shown.cut), `${numL(c7(S).rejected_pct, 1)} %`, `${numL(c7(N).rejected_pct, 1)} %`, rc ? `${numL(rc.rejected_pct, 1)} %` : "—"],
      ["err", T("sy_c_err", SY.shown.cut), `${numL(errPct(S), 1)} %`, `${numL(errPct(N), 1)} %`, rc ? `${numL(rc.errors_rejected, 1)} %` : "—"],
      ["perm", T("sy_c_perm"), T("sy_c_perm_v", SY.shown.cut, numL(S.perm.representation[SY.shown.cut].p_holm, 3)), T("sy_c_perm_null", numL(N.perm_min_holm, 2)), T("sy_c_perm_none")],
    ];
    return tTable([T("sy_c_row"), T("sy_case_signal"), T("sy_case_null"), T("ds_ds006890_short")], rows.map((r) => ({ attrs: { "data-c": r[0] }, cells: r.slice(1) })), "ds-compare");
  }
  function dsCompareReading() {
    const S = SY.cases.signal, N = SY.cases.null, c7 = S.cuts.representation[SY.shown.cut].seed72;
    return add(h("ol", { class: "cp-list ds-reading" }),
      tn("li", { "data-read": "1" }, T("sy_read_1", numL(S.accept_all_mean, 3), sgnL(S.cuts.representation[SY.shown.cut].delta), ciL(S.cuts.representation[SY.shown.cut].ci), c7.weak_rejected,
        S.per_seed[String(SY.shown.seed)].weak[1], SY.shown.seed, SY.shown.cut, numL(100 * SY.design.weak_share, 0))),
      tn("li", { "data-read": "2" }, T("sy_read_2", numL(N.accept_all_mean, 3), numL(N.perm_min_holm, 2))),
      tn("li", { "data-read": "3" }, T("sy_read_3")));
  }
  function syCmp(sec) {
    sec.appendChild(rvSection(T("sy_cmp_t"), "sy_cmp", [tn("p", {}, T("sy_cmp_lead")), dsCompareTable(), tn("p", { class: "legend small" }, T("sy_cmp_legend", REP && REP.campaign ? intL(REP.campaign.trials) : "—", dsProfile("ds006890").n_blocks, dsProfile("synth").n_blocks)), dsCompareReading(),
      add(h("div", { class: "prelim sy-claim", role: "note" }), tn("strong", {}, T("sy_claim_t")), tn("p", {}, T("sy_claim")))]));
  }
  function dsCard(where) { // the highlighted card of Synth-E2E on ds006890's home page and comparison
    if (!DS || !SY) return null;
    return add(h("article", { class: "elem-card ds-card", "data-ds-card": where, translate: "no" }), add(h("h3"), tn("span", { class: "ds-tag" }, T("ds_synth")), helpBtn("sy")),
      tn("p", { class: "ds-badge-inline" }, T("ds_synth_badge")),
      tn("p", {}, T(where === "home" ? "ds_card_home" : "ds_card_cmp", numL(SY.cases.signal.accept_all_mean, 3), sgnL(SY.cases.signal.cuts.representation[SY.shown.cut].delta, 1), numL(SY.cases.null.perm_min_holm, 2), SY.shown.cut)),
      add(h("div", { class: "elem-go" }), btn(esc(T(where === "home" ? "ds_card_go" : "ds_card_go_cmp")), () => { setDs("synth"); if (where === "cmp") syGo("cmp"); }, "btn btn-small btn-accent", { "data-ds-go": where })));
  }
  function renderDsView() {
    const sec = $("#ds-view");
    sec.hidden = !altDs();
    sec.innerHTML = "";
    if (sec.hidden) return;
    sec.dataset.page = state.sb;
    sec.dataset.ds = state.ds;
    if (bciDs()) { delete sec.dataset.case; renderBcView(sec); return; } // CHG-0033
    if (fordDs()) { delete sec.dataset.case; renderFdView(sec); return; } // CHG-0041
    sec.dataset.case = state.sc;
    sec.appendChild(syHead());
    if (state.sb !== "home" && state.sb !== "cmp") sec.appendChild(add(h("div", { class: "sec-head sy-block-head" }), tn("h2", {}, `${SY_BLOCKS.indexOf(state.sb) + 1} · ${trString(blockOf[state.sb].title)}`), helpBtn(`sy_b_${state.sb}`)));
    ({ home: syHome, carga: syLoad, pre: syPre, train: syTrain, eval: syEval, res: syRes, cmp: syCmp })[state.sb](sec);
    add(sec, syFoot());
  }
  // ------------------------------------------------------------------ CHG-0033: Benchmark BCI III (BCI Competition III, Data set I; RUN-0024, F5.23, DEC-0091)
  // Aggregated results only (DEC-0092): no signal, no list of official labels and no prediction of the 100 test trials
  // beyond the two followed trials. Every figure comes from D.bci3, which bci3.py recomputes from the pinned artefacts and
  // checks against the run's log, the audit and F5.23's text.
  const BC = D.bci3 || null;
  const bciDs = () => !!DS && !!BC && state.ds === "bci3";
  const altDs = () => synthDs() || bciDs() || fordDs(); // a dataset with its own pages (not ds006890's pipeline)
  const dsK = (k) => `${bciDs() ? "bc" : fordDs() ? "fd" : "sy"}_${k}`;
  const BC_VAR = ["car", "nocar", "graz"];
  const BC_SER = { car: "bc-s1", nocar: "bc-s2", graz: "bc-s3" };
  const ci100 = (ci) => `${numL(100 * ci[0], 0)}–${numL(100 * ci[1], 0)} %`;
  const gridL = (g) => `1/${Math.round(1 / g)} µV`;
  const BANDS_L = () => BC.design.bands.map(([a, b]) => `${a}–${b}`);
  const dsSt = (k) => tn("span", { class: `tag ${k === "run" ? "ok" : k}`, "data-st": k }, T(`ds_st_${k}`));
  const bcCite = () => add(h("div", { class: "prelim bc-cite", role: "note", "data-bc": "cite" }), tn("strong", {}, T("bc_cite_t")),
    tn("p", { class: "bc-ref", translate: "no" }, T("bc_cite_ref")), tn("p", { class: "small" }, T("bc_cite_terms", BC.decision)));
  const bcHead = () => add(h("div", { class: "sy-head bc-head" }),
    add(h("div", { class: "sec-head" }), tn("h2", {}, T("bc_title")), helpBtn("bc")),
    add(h("div", { class: "prelim bc-badge", role: "note" }), tn("strong", {}, T("ds_bci3_badge")), tn("p", {}, T("bc_badge_body", BC.record, BC.report, BC.decision, BC.audit.passed, BC.audit.of))),
    tn("p", { class: "legend small sy-profile" }, dsSummary("bci3")));
  const bcLegend = (vs) => add(h("div", { class: "legend-row" }), vs.map((v) => add(h("span", { class: "lg" }), h("span", { class: `lg-key box ${BC_SER[v]}` }), tn("span", {}, T(`bc_v_${v}_short`)))));
  const bcClsLegend = () => add(h("div", { class: "legend-row" }), [["bc-m", "y_minus1"], ["bc-p", "y_plus1"]].map(([c, l]) => add(h("span", { class: "lg" }), h("span", { class: `lg-key box ${c}` }), tn("span", { translate: "no" }, l))));
  function bcShiftChart(W) { // the day-2 offset of P06 per band, in day-1 SDs (features scaled with day 1's statistics)
    const Wd = Math.max(280, Math.min(W, 620)), H = 230, pad = { l: 40, r: 10, t: 26, b: 42 };
    const vals = ["car", "nocar"].flatMap((v) => BC.shift[v].bands), Y1 = Math.ceil(Math.max(...vals) + 0.5);
    const X = scale(0, BC.design.bands.length, pad.l, Wd - pad.r), Y = scale(0, Y1, H - pad.b, pad.t), bw = Math.min(26, (X(1) - X(0)) * 0.36);
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart bc-shift", role: "img", "aria-label": T("bc_shift_chart") });
    ticks(0, Y1, 5).forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: Wd - pad.r, y1: Y(v), y2: Y(v), class: v === 0 ? "chance" : "grid" })); svg.appendChild(s("text", { x: pad.l - 5, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, numL(v, 0))); });
    BANDS_L().forEach((lab, b) => {
      svg.appendChild(s("text", { x: X(b + 0.5), y: H - pad.b + 14, class: "tick", "text-anchor": "middle" }, lab));
      ["car", "nocar"].forEach((v, k) => {
        const val = BC.shift[v].bands[b], x = X(b + 0.5) + (k ? 1 : -bw - 1);
        const r = s("rect", { x, y: Y(val), width: bw, height: Math.max(0, Y(0) - Y(val)), rx: 2, class: `bc-bar ${BC_SER[v]}`, "data-v": v, "data-band": b });
        r.addEventListener("pointermove", (ev) => showTip(ev, `${lab} Hz · ${T(`bc_v_${v}_short`)}`, [[T("bc_shift_y"), sgnL(val, 2)]]));
        r.addEventListener("pointerleave", hideTip);
        svg.appendChild(r);
      });
    });
    svg.appendChild(s("text", { x: (pad.l + Wd - pad.r) / 2, y: H - 6, class: "axis-title", "text-anchor": "middle" }, T("bc_shift_x")));
    svg.appendChild(s("text", { x: 4, y: 12, class: "axis-title" }, T("bc_shift_y")));
    return svg;
  }
  function bcSplitChart(W) { // the predicted classes of each variant against the official 50 / 50 of day 2
    const rows = [["truth", BC.design.test_counts], ...BC_VAR.map((v) => [v, BC.variants[v].predicted])];
    const Wd = Math.max(280, Math.min(W, 620)), rowH = 30, pad = { l: Math.min(150, Wd * 0.34), r: 64, t: 8, b: 36 }, H = pad.t + pad.b + rowH * rows.length;
    const X = scale(0, 100, pad.l, Wd - pad.r);
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart bc-split", role: "img", "aria-label": T("bc_split_chart") });
    [0, 50, 100].forEach((v) => { svg.appendChild(s("line", { x1: X(v), x2: X(v), y1: pad.t, y2: H - pad.b, class: v === 50 ? "chance" : "grid" })); svg.appendChild(s("text", { x: X(v), y: H - pad.b + 14, class: "tick", "text-anchor": "middle" }, String(v))); });
    rows.forEach(([v, c], i) => {
      const y = pad.t + rowH * i + 6, hh = rowH - 12, n = c[0] + c[1], name = v === "truth" ? T("bc_split_truth") : T(`bc_v_${v}_short`);
      svg.appendChild(s("text", { x: pad.l - 8, y: y + hh / 2 + 4, class: "tick", "text-anchor": "end" }, name));
      let x0 = 0;
      ["y_minus1", "y_plus1"].forEach((cl, k) => {
        const w = (100 * c[k]) / n, gap = k ? 2 : 0;
        const r = s("rect", { x: X(x0) + gap, y, width: Math.max(0, X(x0 + w) - X(x0) - gap), height: hh, rx: 2, class: `bc-seg ${k ? "bc-p" : "bc-m"}`, "data-row": v, "data-cls": cl });
        r.addEventListener("pointermove", (ev) => showTip(ev, name, [[cl, `${c[k]} / ${n}`]]));
        r.addEventListener("pointerleave", hideTip);
        svg.appendChild(r);
        x0 += w;
      });
      svg.appendChild(s("text", { x: Wd - pad.r + 6, y: y + hh / 2 + 4, class: "tick", "data-row": v }, `${c[0]} / ${c[1]}`));
    });
    svg.appendChild(s("text", { x: (pad.l + Wd - pad.r) / 2, y: H - 4, class: "axis-title", "text-anchor": "middle" }, T("bc_split_x")));
    return svg;
  }
  function bcPubChart(W) { // the 27 published accuracies (ties stacked), our three variants and the primary's exact interval
    const E = BC.published, V = BC.variants, r = 5, step = 2 * r + 2;
    const n = {}; E.forEach((e) => { n[e.acc] = (n[e.acc] || 0) + 1; });
    const Wd = Math.max(280, Math.min(W, 720)), pad = { l: 14, r: 14, t: 16, b: 36 }, H = pad.t + pad.b + Math.max(...Object.values(n)) * step + 18;
    const X = scale(20, 100, pad.l, Wd - pad.r), base = H - pad.b;
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart bc-pub", role: "img", "aria-label": T("bc_pub_chart") });
    svg.appendChild(s("rect", { x: X(100 * V.car.ci[0]), y: pad.t, width: X(100 * V.car.ci[1]) - X(100 * V.car.ci[0]), height: base - pad.t, class: "bc-ci", "data-ci": "car" }));
    [20, 30, 40, 50, 60, 70, 80, 90, 100].forEach((v) => { svg.appendChild(s("line", { x1: X(v), x2: X(v), y1: pad.t, y2: base, class: v === 50 ? "chance" : "grid" })); svg.appendChild(s("text", { x: X(v), y: base + 14, class: "tick", "text-anchor": "middle" }, String(v))); });
    BC_VAR.forEach((v) => {
      const g = s("g", { class: `bc-mark ${BC_SER[v]}`, "data-v": v }), x = X(V[v].correct);
      g.appendChild(s("line", { x1: x, x2: x, y1: pad.t, y2: base, class: "bc-mark-line" }));
      g.appendChild(s("path", { d: `M${x - 5},${pad.t - 8} L${x + 5},${pad.t - 8} L${x},${pad.t} Z`, class: "bc-mark-tri" }));
      g.addEventListener("pointermove", (ev) => showTip(ev, T(`bc_v_${v}`), [[T("bc_h_hits"), `${V[v].correct} / ${V[v].n}`], [T("bc_h_ci"), ci100(V[v].ci)]]));
      g.addEventListener("pointerleave", hideTip);
      svg.appendChild(g);
    });
    const seen = {};
    E.forEach((e) => {
      const k = (seen[e.acc] = (seen[e.acc] || 0) + 1);
      const c = s("circle", { cx: X(e.acc), cy: base - r - 1 - (k - 1) * step, r, class: `bc-dot${e.rank === 1 ? " win" : ""}`, "data-rank": e.rank });
      c.addEventListener("pointermove", (ev) => showTip(ev, `${e.rank}. ${e.who}`, [[T("bc_h_acc"), `${e.acc} %`]]));
      c.addEventListener("pointerleave", hideTip);
      svg.appendChild(c);
    });
    svg.appendChild(s("text", { x: (pad.l + Wd - pad.r) / 2, y: H - 4, class: "axis-title", "text-anchor": "middle" }, T("bc_pub_x")));
    return svg;
  }
  const bcPubLegend = () => add(h("div", { class: "legend-row" }),
    add(h("span", { class: "lg" }), h("span", { class: "lg-key dot bc-dot-key" }), tn("span", {}, T("bc_pub_dots", BC.published_summary.n))),
    add(h("span", { class: "lg" }), h("span", { class: "lg-key box bc-ci-key" }), tn("span", {}, T("bc_pub_ci"))),
    BC_VAR.map((v) => add(h("span", { class: "lg" }), h("span", { class: `lg-key box ${BC_SER[v]}` }), tn("span", {}, T(`bc_v_${v}_short`)))));
  // ---- pages
  function bcTiles() {
    const V = BC.variants, P = BC.published_summary;
    const tile = (lab, val, sub, v) => add(h("div", { class: "stat", translate: "no", "data-v": v }), tn("b", {}, val), tn("span", {}, lab), sub ? tn("span", { class: "small" }, sub) : null);
    return add(h("div", { class: "stats bc-stats" }),
      BC_VAR.map((v) => tile(T(`bc_v_${v}`), `${V[v].correct} / ${V[v].n}`, T("bc_tile_sub", numL(V[v].accuracy, 2), ci100(V[v].ci)), v)),
      tile(T("bc_tile_pub"), `${P.winner} %`, T("bc_tile_pub_sub", P.n, P.median), "pub"));
  }
  function bcFicha() {
    const d = BC.design, p = dsProfile("bci3");
    return add(h("article", { class: "elem-card bc-card", "data-bc": "card" }), add(h("div", { class: "sec-head" }), tn("h3", {}, T("bc_card_t")), helpBtn("bc_card")),
      kvTable([
        [T("bc_f_origin"), T("bc_f_origin_v")],
        [T("bc_f_rec"), T("bc_f_rec_v", p.n_channels, numL(p.sampling_rate_hz, 0))],
        [T("bc_f_task"), T("bc_f_task_v")],
        [T("bc_f_sessions"), T("bc_f_sessions_v", d.train, d.test, d.train_labels[0], d.train_labels[1])],
        [T("bc_f_window"), T("bc_f_window_v", d.window_ms[1] / 1000)],
        [T("bc_f_coding"), T("bc_f_coding_v", d.test_counts[0], d.test_counts[1])],
        [T("bc_f_split"), T("bc_f_split_v", d.train, d.test)]]));
  }
  function bcHome(sec) {
    add(sec, bcFicha(), bcCite(), rvSection(T("bc_summary_t"), "bc_summary", [bcTiles(), tn("p", { class: "legend small" }, T("bc_summary_legend", BC.winner_check))]),
      add(h("div", { class: "prelim bc-scope", role: "note" }), tn("strong", {}, T("bc_scope_t")), tn("p", {}, T("bc_scope"))));
    if (BB) sec.appendChild(rvSection(T("bb_sum_t"), "bb_sum", [tn("p", {}, T("bb_sum_lead", BB.reps.length, BB.seeds.length)), bbOwnTable(), tn("p", { class: "legend small" }, T("bb_sum_legend", BC.variants.car.correct))])); // CHG-0034
    sec.appendChild(add(h("div", { class: "elem-go sy-go" }), SY_BLOCKS.map((b, i) => btn(esc(`${i + 1} · ${trString(blockOf[b].title)}`), () => syGo(b), "btn btn-small btn-accent", { "data-sy-go": b })),
      btn(esc(T("bc_nav_cmp")), () => syGo("cmp"), "btn btn-small btn-accent", { "data-sy-go": "cmp" })));
  }
  const bcIns = { trial: 0 };
  function bcTrials() { // the two followed trials, from the source file to the count (no signal is published)
    const box = h("div", { class: "bc-trials" }), body = h("div");
    const seg = add(h("div", { class: "chips bc-trial", role: "radiogroup", "aria-label": T("bc_trial_label") }), BC.followed.map((t, i) =>
      btn(esc(`#${t.index}`), () => { bcIns.trial = i; draw(); }, "chip", { role: "radio", "data-trial": i })));
    function draw() {
      $$("[data-trial]", seg).forEach((b) => b.setAttribute("aria-checked", String(+b.dataset.trial === bcIns.trial)));
      body.innerHTML = "";
      const t = BC.followed[bcIns.trial];
      add(body, add(h("ol", { class: "bc-route", "data-trial": t.index }),
        [["src", T("bc_t_src"), T("bc_t_src_v", t.file, t.index)],
          ["bids", T("bc_t_bids"), T("bc_t_bids_v", numL(t.onset_s, 3), intL(t.onset_sample), t.label_in_bids)],
          ["pipe", T("bc_t_pipe"), T("bc_t_pipe_v")],
          ["pred", T("bc_t_pred"), T("bc_t_pred_v", t.predicted, numL(t.p, t.p > 0.9999999 ? 8 : 7))],
          ["label", T("bc_t_label"), T("bc_t_label_v", t.label)],
          ["count", T("bc_t_count"), tn("span", { class: `tag ${t.correct ? "ok" : "exp"}` }, T(t.correct ? "bc_t_ok" : "bc_t_err"))]]
          .map(([k, a, b]) => add(h("li", { "data-st": k }), tn("b", {}, a), b instanceof Node ? b : tn("span", {}, b)))));
    }
    draw();
    return add(box, seg, body);
  }
  function bcLoad(sec) {
    const d = BC.design;
    sec.appendChild(rvSection(T("bc_conv_t"), "bc_conv", [kvTable([
      [T("bc_c_files"), T("bc_c_files_v", d.train, d.test, d.channels, d.window_ms[1], d.train_labels[0], d.train_labels[1])],
      [T("bc_c_lossless"), T("bc_c_lossless_v", gridL(d.grid_uV[0]), gridL(d.grid_uV[1]))],
      [T("bc_c_events"), T("bc_c_events_v", intL(d.seconds[0]), intL(d.seconds[1]))],
      [T("bc_c_order"), T("bc_c_order_v")],
      [T("bc_c_blind"), T("bc_c_blind_v", d.test_unlabelled)]]), tn("p", { class: "legend small" }, T("bc_conv_legend"))]));
    const rows = [1, 2, 3, 4, 5, 6].map((k) => ({ attrs: { "data-step": k }, cells: [T(`bc_s${k}_p`), T(`bc_s${k}_h`), T(`bc_s${k}_w`)] }));
    sec.appendChild(rvSection(T("bc_steps_t"), "bc_steps", [tn("p", {}, T("bc_steps_lead")), tTable([T("bc_h_p01"), T("bc_h_here"), T("bc_h_why")], rows, "bc-steps")]));
    sec.appendChild(rvSection(T("bc_trials_t"), "bc_trials", [tn("p", {}, T("bc_trials_lead")), bcTrials(), tn("p", { class: "legend small" }, T("bc_trials_legend"))]));
  }
  function bcPre(sec) {
    const p = dsProfile("bci3"), S = BC.shift, R = BC.sd_ratio, V = BC.variants;
    sec.appendChild(rvSection(T("bc_pre_t"), "bc_pre", [kvTable([
      [T("bc_p_car"), T(p.preprocessing.car ? "bc_p_car_v" : "ds_x_nocar", p.n_channels)],
      [T("bc_p_base"), p.preprocessing.baseline_ms ? T("ds_x_base", msL(p.preprocessing.baseline_ms[0]), msL(p.preprocessing.baseline_ms[1])) : T("bc_p_base_v")],
      [T("bc_p_crop"), T("bc_p_crop_v", p.window_ms[0], p.window_ms[1])],
      [T("bc_p_z"), T("bc_p_z_v", BC.design.train)]])]));
    sec.appendChild(rvSection(T("bc_shift_t"), "bc_shift", [
      tn("p", {}, T("bc_shift_lead", numL(R.nocar.median, 1), numL(R.nocar.q25, 1), numL(R.nocar.q75, 1), numL(R.car.median, 1), numL(S.car.mean, 1), numL(S.nocar.mean, 1))),
      chartFigure(T("bc_shift_chart"), "bc_shift", (w) => bcShiftChart(w), [bcLegend(["car", "nocar"])]),
      chartFigure(T("bc_split_chart"), "bc_split", (w) => bcSplitChart(w), [bcClsLegend()]),
      tn("p", {}, T("bc_shift_read", V.car.predicted[0], V.car.predicted[1], V.nocar.predicted[1], V.nocar.correct, V.graz.predicted[1])),
      add(h("div", { class: "prelim", role: "note" }), tn("strong", {}, T("bc_shift_note_t")), tn("p", {}, T("bc_shift_note")))]));
    add(sec, stSection("bci3", 1)); // CHG-0041
  }
  function bcRepGrid() { // which representations ran here (P06) and which are pending (the representations of ds006890's battery)
    const ids = REP ? REP.order : dsProfile("bci3").available_representations;
    return add(h("div", { class: "bc-reps", translate: "no" }), ids.map((id) => {
      const ran = dsProfile("bci3").available_representations.includes(id);
      return add(h("span", { class: "bc-rep", "data-rep": id, "data-state": ran ? "run" : "pending" }), tn("span", { class: "rep-chip", style: `--c:${REP ? repColor(id) : "var(--accent)"}` }, id), dsSt(ran ? "run" : "pending"));
    }));
  }
  function bcTrain(sec) {
    const d = BC.design, V = BC.variants;
    sec.appendChild(rvSection(T("bc_rep_t"), "bc_rep", [kvTable([
      [T("bc_r_what"), T("bc_r_what_v", BANDS_L().join(" · "))],
      [T("bc_r_dims"), T("bc_r_dims_v", d.channels, d.bands.length, intL(d.dims))],
      [T("bc_r_fit"), T("bc_r_fit_v", d.train)]]),
    tn("p", {}, T(BB ? "bb_reps_lead" : "bc_reps_lead")), bcRepGrid()]));
    sec.appendChild(rvSection(T("bc_lda_t"), "bc_lda", [kvTable([
      [T("bc_l_model"), tn("code", {}, `${d.model} · ${d.estimator}`)],
      [T("bc_l_fit"), T("bc_l_fit_v", d.train)],
      [T("bc_l_cv"), ["car", "nocar"].map((v) => `${T(`bc_v_${v}_short`)}: ${V[v].cv.correct} / ${V[v].cv.n} (${numL(V[v].cv.correct / V[v].cv.n, 3)})`).join(" · ")]]),
    tn("p", { class: "legend small" }, T("bc_lda_legend", V.car.cv.folds))]));
    if (!BB) return; // CHG-0034: RUN-0025's block runs and panel
    sec.appendChild(rvSection(T("bb_class_t"), "bb_class", [tn("p", {}, T("bb_class_lead", BC.variants.car.correct)), bbChips("train"), bbSel(), bbOwnTable()]));
    sec.appendChild(rvSection(T("bb_panel_t"), "bb_panel", [tn("p", {}, T("bb_panel_lead")), ...bbPanel(), bbMemNote()]));
  }
  function bcConf(v) { // the 2 × 2 confusion matrix: rows the official class, columns the predicted one
    const C = BC.variants[v].confusion;
    return add(h("figure", { class: "bc-conf", "data-v": v, translate: "no" }), tn("figcaption", { class: "chart-title" }, T(`bc_v_${v}_short`)),
      add(h("table", { class: "bc-conf-t" }), add(h("thead"), add(h("tr"), tn("th", {}, T("bc_conf_corner")), tn("th", {}, "y_minus1"), tn("th", {}, "y_plus1"))),
        add(h("tbody"), [0, 1].map((i) => add(h("tr"), tn("th", {}, i ? "y_plus1" : "y_minus1"), [0, 1].map((j) => tn("td", { class: i === j ? "ok" : "err" }, String(C[i][j]))))))));
  }
  function bcEval(sec) {
    const V = BC.variants;
    const rows = BC_VAR.map((v) => { const x = V[v]; return { attrs: { "data-v": v }, cells: [T(`bc_v_${v}`), T(`bc_role_${x.role}`), `${x.correct} / ${x.n}`, numL(x.accuracy, 2), numL(x.balanced_accuracy, 2),
      `[${numL(x.ci[0], 3)}, ${numL(x.ci[1], 3)}]`, `${numL(x.recall[0], 2)} / ${numL(x.recall[1], 2)}`, x.cv ? `${x.cv.correct} / ${x.cv.n} (${numL(x.cv.correct / x.cv.n, 3)})` : "—"] }; });
    sec.appendChild(rvSection(T("bc_res_t"), "bc_res", [tn("p", {}, T("bc_res_lead", BC.design.test_counts[0], BC.design.test_counts[1])),
      tTable([T("bc_h_variant"), T("bc_h_role"), T("bc_h_hits"), T("bc_h_acc"), T("bc_h_bal"), T("bc_h_ci"), T("bc_h_recall"), T("bc_h_cv")], rows, "bc-results"),
      add(h("div", { class: "bc-conf-grid" }), BC_VAR.map((v) => bcConf(v))),
      tn("p", { class: "legend small" }, T("bc_res_legend"))]));
    if (BB) sec.appendChild(rvSection(T("bb_filter_t"), "bb_filter", [tn("p", {}, T("bb_filter_lead", BB.segments, BC.design.train, BC.design.test)), ...bbFilter()])); // CHG-0034
    else sec.appendChild(rvSection(T("bc_filter_t"), "bc_filter", [add(h("div", { class: "bc-na" }), dsSt("na"), tn("span", {}, T("bc_filter_na"))),
      tn("p", { class: "legend small sy-nofilter-campaign" }, T("ds_no_filter"))]));
  }
  function bcRes(sec) {
    const P = BC.published_summary, V = BC.variants, G = BC.graz;
    const rank = 1 + BC.published.filter((e) => e.acc > V.car.correct).length;
    const cov = BC.published.filter((e) => e.acc >= 100 * V.car.ci[0] && e.acc <= 100 * V.car.ci[1]).map((e) => e.acc); // the entries the interval covers
    sec.appendChild(rvSection(T("bc_pub_t"), "bc_pub", [tn("p", {}, T("bc_pub_lead", P.n, P.winner, BC.winner_check, P.median, V.car.correct, rank, P.above)),
      chartFigure(T("bc_pub_chart"), "bc_pub", (w) => bcPubChart(w), [bcPubLegend()]),
      tn("p", { class: "legend small" }, T("bc_pub_legend", V.car.correct, ci100(V.car.ci), Math.min(...cov), Math.max(...cov)))]));
    sec.appendChild(rvSection(T("bc_graz_t"), "bc_graz", [tn("p", {}, T("bc_graz_lead", G.bands.map(([a, b]) => `${numL(a, 0)}–${numL(b, 0)}`).join(" · "), G.n_bipolar)),
      kvTable([[T("bc_g_rec"), T("bc_g_rec_v", G.n_bipolar, numL(G.loo_best, 3), numL(G.train_accuracy, 3))], [T("bc_g_der"), tn("code", {}, G.derivations.join(" · "))], [T("bc_g_res"), T("bc_g_res_v", V.graz.correct)]]),
      tn("p", {}, T("bc_graz_diff_t")), add(h("ul", { class: "cp-list" }), [1, 2, 3, 4, 5, 6].map((k) => tn("li", { "data-diff": k }, T(`bc_gd_${k}`))))]));
    sec.appendChild(rvSection(T("bc_limits_t"), "bc_limits", [add(h("ul", { class: "cp-list" }), [1, 2, 3, 4, 5, 6].map((k) => tn("li", { "data-limit": k }, T(`bc_lim_${k}`))))]));
    if (BB) sec.appendChild(bbMap()); // CHG-0034
    sec.appendChild(bcCite());
  }
  function dsSideBySide() { // Pressing (ds006890, RUN-0019) next to Benchmark BCI III (RUN-0025, RUN-0024): the conditions of every figure, then the figure
    const pd = dsProfile("ds006890"), pb = dsProfile("bci3"), V = BC.variants;
    const rep = BB ? bbRep() : "P06", sd = bbSeed(), IT = REP && REP.items[rep] ? REP.items[rep] : null;
    const win = (p) => `${p.window_ms[1] - p.window_ms[0]} ms · [${msL(p.window_ms[0])}, ${p.window_ms[1]}) ms`;
    const pre = (p) => [T(p.preprocessing.car ? "ds_x_car" : "ds_x_nocar"), p.preprocessing.baseline_ms ? T("ds_x_base", msL(p.preprocessing.baseline_ms[0]), msL(p.preprocessing.baseline_ms[1])) : T("ds_x_nobase"), T("ds_x_z")].join(" + ");
    const testModel = IT ? Object.entries(IT.models).find(([, m]) => m.role === "test") : null;
    const cell = (k, text) => add(h("span", { class: "ds-x-cell" }), dsSt(k), tn("span", {}, text));
    const cutOf = (L) => (L ? L.find((c) => c.cut === 7) : null);
    const pc7 = IT ? cutOf(IT.variants.representation.cuts) : null, bc7 = BB ? cutOf(BB.filter[rep].representation.own) : null;
    const testSessions = pd.n_blocks * pd.split.test;
    const pAcc = IT ? IT.metrics.accept_all.values[bbSeedIdx(IT)] : null;
    const mem = BB && ["P01", "P17"].includes(rep);
    const rows = [
      ["rec", T("ds_x_rec"), T("ds_x_rec_pressing", pd.n_channels), T("ds_x_rec_bci3", pb.n_channels)],
      ["task", T("ds_x_task"), T("ds_x_task_pressing", pd.classes.join(" / ")), T("ds_x_task_bci3")],
      ["win", T("ds_x_win"), `${win(pd)} · ${T("ds_x_win_pressing")}`, `${win(pb)} · ${T("ds_x_win_bci3")}`],
      ["chan", T("ds_x_chan"), T("ds_x_chan_pressing", pd.n_channels, pd.n_sessions, testSessions, REP && REP.campaign ? intL(REP.campaign.trials) : "—"), T("ds_x_chan_bci3", pb.n_channels, BC.design.train, BC.design.test)],
      ["split", T("ds_x_split"), T("ds_x_split_pressing", `${pd.split.initial_train}|${pd.split.validation}|${pd.split.test}`, pd.n_blocks, pd.n_sessions), T(BB ? "ds_x_split_bci3_bb" : "ds_x_split_bci3", BC.design.train, BC.design.test, BB ? BB.segments : 0)],
      ["pre", T("ds_x_pre"), `${pre(pd)} · ${T("ds_x_pre_bl")}`, pre(pb)],
      ["clf", T("ds_x_clf"), T("ds_x_clf_pressing", rep, testModel ? testModel[0] : "—"), BB ? T("ds_x_clf_bci3", rep) : `P06 · ${BC.design.model}`],
      ["res", T("ds_x_res_sel", rep, sd), IT ? T("ds_x_res_pressing_sel", numL(pAcc, 3), numL(IT.metrics.accept_all.mean, 3), REP.campaign ? intL(REP.campaign.trials) : "—") : "—",
        add(h("span", { class: "ds-x-stack" }), BB ? tn("span", { "data-bb": "own" }, T("ds_x_res_bci3_sel", BB.own[rep][sd].hits, rep)) : null,
          tn("span", { "data-bb": "initial" }, T("ds_x_res_bci3_initial", V.car.correct, ci100(V.car.ci))))],
      ["filter", T("ds_x_filter_sel", rep), pc7 ? cell("run", T("ds_x_filter_cut", numL(pc7.rejected_pct, 1), sgnL(pc7.delta), ciL(pc7.ci))) : cell("na", "—"),
        bc7 ? cell("run", bc7.delta == null ? T("ds_x_filter_cut_none", numL(bc7.rejected_pct, 1)) : T("ds_x_filter_cut", numL(bc7.rejected_pct, 1), sgnL(bc7.delta), bc7.ci ? ciL(bc7.ci) : "n/e")) : cell("na", T("ds_x_filter_na"))],
      ["lda", T("ds_x_lda", rep), cell("run", T("ds_x_lda_pressing")), mem ? cell("mem", T("ds_x_lda_mem", numL(bbGb(rep).gb, 0))) : cell("run", T("ds_x_lda_bci3"))],
      ["base", T("ds_x_base_t"), cell("run", T("ds_x_base_pressing")), cell("na", T("ds_x_base_bci3"))],
      ["chrono", T("ds_x_chrono_t"), cell("run", T("ds_x_chrono_pressing", pd.n_sessions)), cell("na", T("ds_x_chrono_bci3"))],
      ["w500", T("ds_x_w500_t"), cell("pending", T("ds_x_w500")), cell("pending", T("ds_x_w500"))],
      ["reps", T("ds_x_reps"), cell("run", (REP ? REP.order : pd.available_representations).join(" · ")), cell(BB ? "run" : "pending", pb.available_representations.join(" · "))],
      ["pub", T("ds_x_pub"), T("ds_x_pub_none"), T("ds_x_pub_bci3", pb.published_reference.entries, pb.published_reference.winner, pb.published_reference.median)],
    ];
    const kids = [prCmpLink(), BB ? bbChips("cmp") : null, tTable([T("ds_x_row"), T("ds_pressing_short"), T("ds_bci3_short")], rows.map((r) => ({ attrs: { "data-x": r[0] }, cells: r.slice(1) })), "ds-side"),
      add(h("div", { class: "legend-row ds-st-legend" }), ["run", "pending", "na", "mem"].map((k) => add(h("span", { class: "lg" }), dsSt(k), tn("span", {}, T(`ds_st_${k}_d`)))))];
    kids.push(tn("p", { class: "legend small" }, T(BB ? "ds_x_note_bb" : "ds_x_note")));
    return kids.filter(Boolean);
  }
  function bcCmp(sec) {
    sec.appendChild(rvSection(T("acc_glob_t"), "acc_glob", accGlobal())); // CHG-0035
    sec.appendChild(rvSection(T("ds_cmp_t"), "ds_cmp", [tn("p", {}, T("ds_cmp_lead")), ...dsSideBySide()]));
    sec.appendChild(rvSection(T("acc_flt_t"), "acc_flt", accFilter()));
    if (FD) sec.appendChild(rvSection(T("fd_cmp_t"), "fd_cmp", [fdCmpCard()])); // CHG-0041
    { const c = dsCard("cmp"); if (c) sec.appendChild(c); }
    if (REP && filterOn("ds006890")) sec.appendChild(add(h("div", { class: "elem-go" }), btn(esc(T("ds_go_pressing_cmp")), () => { state.ds = DS.default; openCmp(); }, "btn btn-small btn-accent", { "data-ds-go": "pressing-cmp" })));
  }
  function bcCard(where) { // the highlighted card of the benchmark on ds006890's home page and comparison
    if (!DS || !BC) return null;
    const V = BC.variants, P = BC.published_summary;
    return add(h("article", { class: "elem-card ds-card bc-dcard", "data-bc-card": where, translate: "no" }), add(h("h3"), tn("span", { class: "ds-tag" }, T("ds_bci3")), helpBtn("bc")),
      tn("p", { class: "ds-badge-inline" }, T("ds_bci3_badge")),
      tn("p", {}, T("bc_card_home", V.car.correct, ci100(V.car.ci), P.winner, P.median)),
      add(h("div", { class: "elem-go" }), btn(esc(T(where === "home" ? "bc_card_go" : "bc_card_go_cmp")), () => { setDs("bci3"); if (where === "cmp") syGo("cmp"); }, "btn btn-small btn-accent", { "data-bc-go": where })));
  }
  function renderBcView(sec) {
    sec.appendChild(bcHead());
    if (state.sb !== "home" && state.sb !== "cmp") sec.appendChild(add(h("div", { class: "sec-head sy-block-head" }), tn("h2", {}, `${SY_BLOCKS.indexOf(state.sb) + 1} · ${trString(blockOf[state.sb].title)}`), helpBtn(`bc_b_${state.sb}`)));
    ({ home: bcHome, carga: bcLoad, pre: bcPre, train: bcTrain, eval: bcEval, res: bcRes, cmp: bcCmp })[state.sb](sec);
    add(sec, syFoot());
  }
  // ---- CHG-0034: the extended battery (RUN-0025, F5.24): six representations × three seeds, the panel, the filter.
  // Aggregated values of the pinned export only; the filter's cells are the export's means of the three seeds.
  const BB = BC && BC.battery ? BC.battery : null;
  const bbIns = { mask: "representation", net: "own" };
  const bbRep = () => (BB && BB.reps.includes(state.rep) ? state.rep : BB ? BB.reps[0] : null);
  const bbSeed = () => (BB && BB.seeds.includes(state.seed) ? state.seed : 47);
  const bbSeedIdx = (it) => Math.max(0, (it.seeds || []).map(Number).indexOf(bbSeed()));
  function bbChips(where, seeds = true) { // the representation (state.rep, shared with Pressing) and the seed (state.seed), both in the address
    const repSeg = add(h("div", { class: "chips bb-rep", role: "radiogroup", "aria-label": T("bb_rep_label"), translate: "no" }), BB.reps.map((id) =>
      btn(esc(id), () => { state.rep = id; render(); }, "chip", { role: "radio", "data-rep": id, "aria-checked": String(bbRep() === id), title: REP && REP.items[id] ? repName(id) : id })));
    const seedSeg = seeds ? add(h("div", { class: "chips bb-seed", role: "radiogroup", "aria-label": T("bb_seed_label"), translate: "no" }), BB.seeds.map((sd) =>
      btn(esc(String(sd)), () => { state.seed = sd; render(); }, "chip", { role: "radio", "data-seed": sd, "aria-checked": String(bbSeed() === sd) }))) : null;
    return add(h("div", { class: "bb-chips", "data-where": where }), tn("span", { class: "small" }, T("bb_rep_label")), repSeg, seeds ? tn("span", { class: "small" }, T("bb_seed_label")) : null, seedSeg);
  }
  const bbConf = (C) => add(h("table", { class: "bc-conf-t bb-conf", translate: "no" }), add(h("thead"), add(h("tr"), tn("th", {}, T("bc_conf_corner")), tn("th", {}, "y_minus1"), tn("th", {}, "y_plus1"))),
    add(h("tbody"), [0, 1].map((i) => add(h("tr"), tn("th", {}, i ? "y_plus1" : "y_minus1"), [0, 1].map((j) => tn("td", { class: i === j ? "ok" : "err" }, String(C[i][j])))))));
  function bbOwnTable() { // the own MLP of the 18 block runs: hits per representation and seed
    const rows = BB.reps.map((id) => ({ attrs: { "data-rep": id, class: id === bbRep() ? "current" : null },
      cells: [id, ...BB.seeds.map((sd) => tn("span", { class: id === bbRep() && sd === bbSeed() ? "bb-cur" : null, "data-seed": sd }, `${BB.own[id][sd].hits} / 100`)), intL(BB.own[id][BB.seeds[0]].features)] }));
    return tTable([T("h_rep"), ...BB.seeds.map((sd) => `${T("h_seed")} ${sd}`), T("bb_h_features")], rows, "bb-own");
  }
  function bbSel() { // the selected block run: its own MLP and the day-1 concordance of its filter
    const r = bbRep(), sd = bbSeed(), o = BB.own[r][sd], dv = BB.dev[r][sd];
    return add(h("div", { class: "bb-sel", "data-rep": r, "data-seed": sd }),
      kvTable([[T("bb_k_net"), T("bb_k_net_v", r, intL(o.features), o.iterations)],
        [T("bb_k_hits"), T("bb_k_hits_v", o.hits, numL(o.balanced, 2))],
        [T("bb_k_pred"), T("bb_k_pred_v", o.predicted[0], o.predicted[1])],
        [T("bb_k_dev"), ["representation", "summaries", "rf_ridge"].map((k) => `${T(`bb_mask_${k}`)} ${sgnL(dv[k], 2)}`).join(" · ")]]),
      bbConf(o.confusion));
  }
  const bbGb = (rep) => BB.omitted.find((o) => o.representation === rep);
  const bbMemNote = () => add(h("div", { class: "bc-na bb-mem" }), dsSt("mem"), tn("span", {}, T("bb_mem_note", numL(bbGb("P01").gb, 0), numL(bbGb("P17").gb, 0))));
  function bbPanel() { // the nine-classifier panel on the temporal signal (P01) and on its 20-ms bins, one seed
    const sd = String(bbSeed()), P = BB.panel;
    const cell = (k, m) => (P[k] && P[k][m] ? `${P[k][m][sd]} / 100` : null);
    const rows = Object.keys(P.P01_bin20).map((m) => ({ attrs: { "data-model": m }, cells: [tn("code", {}, m),
      cell("P01", m) || add(h("span", { class: "ds-x-cell" }), dsSt("mem"), tn("span", {}, T("bb_mem_gb", numL(bbGb("P01").gb, 0)))),
      cell("P01_bin20", m), cell("P01_nocar", m) || "—"] }));
    return [tTable([T("h_model"), T("bb_h_p01"), T("bb_h_bin20"), T("bb_h_nocar")], rows, "bb-panel"), tn("p", { class: "legend small" }, T("bb_panel_legend", sd))];
  }
  function bbFilter() { // the filter of RUN-0025: one representation, one mask, one network; ΔAcc (pp) against the real rejected %
    const r = bbRep(), M = BB.filter[r][bbIns.mask], net = M[bbIns.net] ? bbIns.net : "own", L = M[net];
    const seg = (cls, list, cur, set, key) => add(h("div", { class: `chips ${cls}`, role: "radiogroup" }), list.map((k) =>
      btn(esc(T(`${key}${k}`)), () => { set(k); render(); }, "chip", { role: "radio", "data-k": k, "aria-checked": String(cur === k) })));
    const pts = L.filter((c) => c.cut < 9 && c.delta != null).map((c) => ({ ...c, ci: c.ci || [c.delta, c.delta] }));
    const rows = L.map((c) => ({ attrs: { "data-cut": c.cut, class: c.ci && (c.ci[0] > 0 || c.ci[1] < 0) ? "excl" : null },
      cells: [String(c.cut), `${90 - 10 * c.cut} %`, numL(c.accepted, 1), numL(c.rejected_pct, 1), c.accuracy == null ? "—" : numL(c.accuracy, 3), c.delta == null ? "—" : sgnL(c.delta, 1), c.ci ? ciL(c.ci, 1) : "n/e", c.pareto ? "✓" : ""] }));
    return [add(h("div", { class: "bb-filter-ctl" }), bbChips("filter", false), seg("bb-mask", BB.masks, bbIns.mask, (k) => { bbIns.mask = k; }, "bb_mask_"),
      seg("bb-net", BB.networks.filter((n) => M[n]), net, (k) => { bbIns.net = k; }, "bb_net_")),
    tn("p", { class: "small bb-seed-note" }, T("bb_filter_seeds")),
    pts.length ? chartFigure(T("bb_filter_chart", r, T(`bb_mask_${bbIns.mask}`), T(`bb_net_${net}`)), "bb_filter", (w) => cutsChart(pts, w)) : tn("p", { class: "legend bb-none" }, T("bb_filter_none")),
    tTable([T("h_cut"), T("bb_h_nominal"), T("bb_h_accepted"), T("lb_pareto_x"), T("bc_h_acc"), `${T("lb_h_delta")} (pp)`, T("bb_h_ci"), T("bb_h_pareto")], rows, "bb-filter-table"),
    tn("p", { class: "legend small" }, T("bb_filter_legend"))];
  }
  function bbMap() { // the 35 tests of pressing's battery and their counterpart here (battery_map.csv; source text in English)
    const rows = BB.tests.map((x) => ({ attrs: { "data-test": x.id, "data-status": x.status }, cells: [x.id, dsSt(`t_${x.status}`), x.pressing, x.benchmark, x.why] }));
    const C = BB.test_counts;
    return drawer("bb-map-drawer", T("bb_map_t"), T("bb_map_hint", C.same, C.adapted, C.no_equivalent, C.pending), "bb_map",
      [tTable([T("bb_h_test"), T("bb_h_status"), T("bb_h_pressing"), T("bb_h_here"), T("bb_h_why")], rows, "bb-map")]);
  }
  // ---- CHG-0035: real accuracy next to ΔAcc in the comparison. Every value is one the build already pins and checks:
  // Pressing (RUN-0019: accept-all and the mean accuracy among accepted per cut), BCI III (RUN-0025: own-MLP hits, accuracy
  // among accepted; RUN-0024's 82 / 100), Synth-E2E (RUN-0023). ΔAcc = 100 × (accuracy among accepted − accuracy without filter).
  const accIns = { mode: "acc", inp: "representation", bench: "pressing" };
  const pctL = (f) => (f == null ? "—" : `${numL(100 * f, 1)} %`);
  const ACC_REPS = () => (BB ? BB.reps : REP ? REP.order : []);
  function accSeries(bench, rep, inp) { // {label, base, n, pts: [{cut, rej, acc, delta, ci}]} or null
    if (bench === "pressing") {
      const it = REP && REP.items[rep], v = it && it.variants[inp];
      if (!v) return null;
      return { key: bench, label: T("acc_b_pressing"), base: it.metrics.accept_all.mean, n: REP.campaign ? REP.campaign.trials : null,
        pts: v.cuts.map((c) => ({ cut: c.cut, rej: c.rejected_pct, acc: c.accuracy && c.accuracy.mean != null ? c.accuracy.mean : null, delta: c.delta, ci: c.ci })) };
    }
    if (bench === "bci3") {
      if (!BB || !BB.filter[rep] || !BB.filter[rep][inp]) return null;
      return { key: bench, label: T("acc_b_bci3"), base: BB.seeds.reduce((a, s) => a + BB.own[rep][s].hits, 0) / (100 * BB.seeds.length), n: BC.design.test,
        pts: BB.filter[rep][inp].own.map((c) => ({ cut: c.cut, rej: c.rejected_pct, acc: c.accuracy, delta: c.delta, ci: c.ci })) };
    }
    const sc = bench === "synth_null" ? "null" : "signal";
    if (!SY || rep !== "P01" || !SY.cases[sc]) return null;
    const C = SY.cases[sc];
    return { key: bench, label: T(`acc_b_${bench}`), base: C.accept_all_mean, n: C.per_seed["47"].n,
      pts: C.cuts[inp].map((c) => ({ cut: c.cut, rej: c.rejected_pct, acc: c.accuracy, delta: c.delta, ci: c.ci })) };
  }
  function accGlobal() { // every representation, every benchmark, without filter (0 % rejected); a row selects the representation
    const sd = bbSeed(), rows = ACC_REPS().map((id) => {
      const it = REP && REP.items[id], ps = it ? it.metrics.accept_all : null;
      const press = ps ? `${pctL(ps.mean)} · ${T("acc_seed", sd)} ${pctL(ps.values[bbSeedIdx(it)])}` : "—";
      const own = BB && BB.own[id] ? BB.own[id] : null;
      const bci = own ? `${pctL(BB.seeds.reduce((a, s) => a + own[s].hits, 0) / (100 * BB.seeds.length))} · ${T("acc_seed", sd)} ${pctL(own[sd].hits / 100)}` : "—";
      const ini = id === "P06" ? pctL(BC.variants.car.accuracy) : "—";
      const syn = SY && id === "P01" ? `${pctL(SY.cases.signal.accept_all_mean)} · ${pctL(SY.cases.null.accept_all_mean)}` : "—";
      const fmlp = (ds) => FD.panel[ds].find((x) => x.classifier === "mlp").accuracy, fst = (ds) => FD.panel[ds].find((x) => x.classifier === "stsf").accuracy;
      const frd = FD && id === "P01" ? `${pctL(fmlp("FordA"))} · ${pctL(fmlp("FordB"))} (STSF ${pctL(fst("FordA"))} · ${pctL(fst("FordB"))})` : "—";
      const tr = add(h("tr", { "data-rep": id, class: `acc-row${id === bbRep() ? " current" : ""}`, tabindex: "0", role: "button", "aria-pressed": String(id === bbRep()) }),
        add(h("td"), REP && REP.items[id] ? tn("span", { class: "rep-chip", style: `--c:${repColor(id)}` }, id) : tn("span", {}, id), tn("span", { class: "cmp-name" }, REP && REP.items[id] ? ` ${repName(id)}` : "")),
        tn("td", { "data-b": "pressing" }, press), tn("td", { "data-b": "bci3" }, bci), tn("td", { "data-b": "initial" }, ini), tn("td", { "data-b": "synth" }, syn), FD ? tn("td", { "data-b": "ford" }, frd) : null);
      const pick = () => { state.rep = id; render(); };
      tr.addEventListener("click", pick);
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pick(); } });
      return tr;
    });
    const head = [T("h_rep"), T("acc_g_pressing", REP && REP.campaign ? intL(REP.campaign.trials) : "—"), T("acc_g_bci3", BC.design.test), T("acc_g_initial", BC.design.test),
      SY ? T("acc_g_synth", intL(SY.cases.signal.per_seed["47"].n)) : "—", ...(FD ? [T("acc_g_ford", intL(SG ? SG.ford.FordA.set.n : 1320), intL(SG ? SG.ford.FordB.set.n : 810))] : [])];
    return [tn("p", {}, T("acc_glob_lead")), BB ? bbChips("glob") : null,
      add(h("div", { class: "table-wrap acc-glob", translate: "no" }), add(h("table"), add(h("thead"), add(h("tr"), head.map((x) => tn("th", {}, x)))), add(h("tbody"), rows))),
      tn("p", { class: "legend small" }, T("acc_glob_legend", sd))].filter(Boolean);
  }
  function accChart(series, mode, W) { // x = real rejected %; y = accuracy among accepted (%) from the 0 %-rejected origin, or ΔAcc (pp)
    const Wd = Math.max(280, Math.min(W, 760)), H = 260, pad = { l: 46, r: 12, t: 24, b: 38 };
    const P = series.map((s) => ({ ...s, pts: [{ cut: null, rej: 0, acc: s.base, delta: 0, ci: null }, ...s.pts.filter((p) => p.cut < 9 && p.acc != null && p.delta != null)].sort((a, b) => a.rej - b.rej) }));
    let Y0 = 0, Y1 = 100;
    if (mode === "delta") {
      const vals = P.flatMap((s) => s.pts.flatMap((p) => [p.delta, ...(p.ci || [])])).filter((v) => v != null);
      Y0 = Math.floor(Math.min(-1, ...vals)); Y1 = Math.ceil(Math.max(1, ...vals));
    }
    const X = scale(0, 100, pad.l, Wd - pad.r), Y = scale(Y0, Y1, H - pad.b, pad.t), yv = (p) => (mode === "acc" ? 100 * p.acc : p.delta);
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: `svg-chart acc-chart mode-${mode}`, role: "img", "aria-label": T(mode === "acc" ? "acc_chart_acc" : "acc_chart_delta") });
    (mode === "acc" ? [0, 25, 50, 75, 100] : ticks(Y0, Y1, 5)).forEach((v) => {
      svg.appendChild(s("line", { x1: pad.l, x2: Wd - pad.r, y1: Y(v), y2: Y(v), class: (mode === "acc" ? v === 50 : v === 0) ? "chance" : "grid" }));
      svg.appendChild(s("text", { x: pad.l - 5, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, mode === "acc" ? `${v}` : sgnL(v, 0)));
    });
    if (mode === "acc") svg.appendChild(s("text", { x: Wd - pad.r, y: Y(50) - 4, class: "tick", "text-anchor": "end" }, T("chance")));
    [0, 25, 50, 75, 100].forEach((v) => svg.appendChild(s("text", { x: X(v), y: H - pad.b + 15, class: "tick", "text-anchor": "middle" }, `${v}`)));
    svg.appendChild(s("text", { x: (pad.l + Wd - pad.r) / 2, y: H - 4, class: "axis-title", "text-anchor": "middle" }, T("lb_pareto_x")));
    svg.appendChild(s("text", { x: 4, y: 12, class: "axis-title" }, T(mode === "acc" ? "acc_y_acc" : "acc_y_delta")));
    P.forEach((sr) => {
      const g = s("g", { class: `acc-s acc-s-${sr.key}`, "data-series": sr.key });
      g.appendChild(s("path", { d: sr.pts.map((p, i) => `${i ? "L" : "M"}${X(p.rej).toFixed(1)},${Y(yv(p)).toFixed(1)}`).join(" "), class: "acc-line" }));
      sr.pts.forEach((p) => {
        if (mode === "delta" && p.ci) g.appendChild(s("line", { x1: X(p.rej), x2: X(p.rej), y1: Y(p.ci[0]), y2: Y(p.ci[1]), class: "acc-ci" }));
        const d = s("circle", { cx: X(p.rej), cy: Y(yv(p)), r: p.cut == null ? 5 : 4, class: `acc-dot${p.cut == null ? " base" : ""}`, "data-cut": p.cut == null ? "base" : p.cut });
        d.addEventListener("pointermove", (ev) => showTip(ev, p.cut == null ? `${sr.label} · ${T("acc_base")}` : `${sr.label} · ${T("h_cut")} ${p.cut}`, [
          [T("lb_pareto_x"), `${numL(p.rej, 1)} %`], [T("acc_h_accepted"), `${numL(100 - p.rej, 1)} %`],
          [T("acc_h_trans"), `${pctL(sr.base)} → ${pctL(p.acc)}`], [`${T("lb_h_delta")} (pp)`, sgnL(p.delta, 1)], [T("acc_h_ci"), p.ci ? ciL(p.ci, 1) : "—"]]));
        d.addEventListener("pointerleave", hideTip);
        g.appendChild(d);
      });
      svg.appendChild(g);
    });
    return svg;
  }
  const accLegend = (series) => add(h("div", { class: "legend-row acc-legend" }), series.map((sr) => add(h("span", { class: "lg" }), h("span", { class: `lg-key line acc-k-${sr.key}` }), tn("span", {}, `${sr.label} · ${T("acc_base")} ${pctL(sr.base)}`))));
  function accTransTable(sr) { // each cut read directly: rejected and accepted share, accuracy before and after, the transition, ΔAcc and its interval
    const rows = sr.pts.map((p) => ({ attrs: { "data-cut": p.cut, class: p.ci && (p.ci[0] > 0 || p.ci[1] < 0) ? "excl" : null },
      cells: [String(p.cut), `${numL(p.rej, 1)} %`, `${numL(100 - p.rej, 1)} %`, pctL(sr.base), pctL(p.acc), p.acc == null ? "—" : `${pctL(sr.base)} → ${pctL(p.acc)}`,
        p.delta == null ? "—" : `${sgnL(p.delta, 1)} pp ${p.ci ? ciL(p.ci, 1) : "n/e"}`] }));
    return tTable([T("acc_h_cut"), T("lb_pareto_x"), T("acc_h_accepted"), T("acc_h_base"), T("acc_h_after"), T("acc_h_trans"), T("acc_h_delta_ci")], rows, "acc-trans");
  }
  function accFilter() { // the filter in the comparison: Pressing and BCI III (and Synth-E2E for P01) on the same axes, then one benchmark's table
    const rep = bbRep(), inp = accIns.inp;
    const series = ["pressing", "bci3", ...(rep === "P01" ? ["synth_signal"] : [])].map((b) => accSeries(b, rep, inp)).filter(Boolean);
    const seg = (cls, list, cur, set, key) => add(h("div", { class: `chips ${cls}`, role: "radiogroup" }), list.map((k) =>
      btn(esc(T(`${key}${k}`)), () => { set(k); render(); }, "chip", { role: "radio", "data-k": k, "aria-checked": String(cur === k) })));
    const benches = ["pressing", "bci3", ...(rep === "P01" && SY ? ["synth_signal", "synth_null"] : [])];
    if (!benches.includes(accIns.bench)) accIns.bench = "pressing";
    const tbl = accSeries(accIns.bench, rep, inp);
    return [add(h("div", { class: "acc-ctl" }), BB ? bbChips("flt", false) : null, seg("acc-mode", ["acc", "delta"], accIns.mode, (k) => { accIns.mode = k; }, "acc_mode_"),
      seg("acc-inp", ["representation", "summaries"], inp, (k) => { accIns.inp = k; }, "acc_inp_")),
    chartFigure(T(accIns.mode === "acc" ? "acc_chart_acc_t" : "acc_chart_delta_t", rep, T(`acc_inp_${inp}`)), "acc_flt", (w) => accChart(series, accIns.mode, w), [accLegend(series)]),
    tn("p", { class: "legend small" }, T("acc_chart_legend")),
    add(h("div", { class: "acc-tbl-head" }), tn("strong", {}, T("acc_tbl_t", rep, T(`acc_inp_${inp}`))), seg("acc-bench", benches, accIns.bench, (k) => { accIns.bench = k; }, "acc_b_")),
    tn("p", { class: "small acc-note", "data-bench": accIns.bench }, T(`acc_note_${accIns.bench}`, tbl && tbl.n != null ? intL(tbl.n) : "—")),
    tbl ? accTransTable(tbl) : tn("p", { class: "legend" }, "—")].filter(Boolean);
  }
  // ------------------------------------------------------------------ CHG-0041: the stage-by-stage inspector (DEC-0107) and FordA / FordB (RUN-0040)
  // Every number comes from D.stages (stages.py: recomputed from the local arrays and checked stage against stage) and D.ford
  // (ford.py: RUN-0040's pinned tables checked against F5.39). Single trials only where the records allow them; Ford has statistics only.
  const SG = D.stages || null;
  const FD = D.ford || null;
  const fordDs = () => !!DS && !!FD && state.ds === "ford";
  const stIns = { ford_sub: "FordA" };
  const ST_ROWS = ["shape", "neg_pct", "zero_abs_pct", "zero_rel_pct", "mean", "median", "sd", "iqr", "min", "max", "l2"];
  const stNum = (v) => (v == null ? "—" : Math.abs(v) !== 0 && (Math.abs(v) < 1e-3 || Math.abs(v) >= 1e5) ? expL(v, 2) : numL(v, Math.abs(v) >= 100 ? 1 : Math.abs(v) >= 1 ? 3 : 4));
  const stCell = (st, k) => (k === "shape" ? `(${st.stats.shape.map((x, i) => (i === 0 ? "N" : intL(x))).join(", ")})` : k.endsWith("_pct") ? `${numL(st.stats[k], 2)} %` : stNum(st.stats[k]));
  function stChainOf(ds) { // the dataset's stages, with the chosen representation's two stages where it has them
    if (ds === "ford") { const sub = stIns.ford_sub; return { C: SG.ford[sub], stages: SG.ford[sub].stages, rep: "P01", reps: [], sub }; }
    const C = SG[ds], reps = Object.keys(C.reps || {});
    const rep = reps.length ? (reps.includes(state.rep) ? state.rep : C.rep_default) : null;
    return { C, stages: rep ? [...C.stages, ...C.reps[rep]] : C.stages.slice(), rep, reps };
  }
  const stLabel = (st, rep) => (st.id === "rep" ? T("st_rep", rep || "P01") : T(`st_${st.id}`));
  function stWave(series, opt, W) { // lines over time (ms) or over the feature index, each series with its own start and step; y from the data
    const Wd = Math.max(220, Math.min(W, 460)), H = 150, pad = { l: 46, r: 8, t: 16, b: 26 };
    const xs = (x, i) => (x.t0 || 0) + i * x.dx;
    const x0 = Math.min(...series.map((x) => xs(x, 0))), x1 = Math.max(...series.map((x) => xs(x, x.v.length - 1)));
    const all = series.flatMap((x) => [...x.v, ...(x.band ? [...x.band.q25, ...x.band.q75] : [])]).filter(Number.isFinite);
    let lo = Math.min(...all), hi = Math.max(...all);
    if (lo === hi) { lo -= 1; hi += 1; }
    const X = scale(x0, x1, pad.l, Wd - pad.r), Y = scale(lo, hi, H - pad.b, pad.t);
    const svg = s("svg", { width: Wd, height: H, viewBox: `0 0 ${Wd} ${H}`, class: "svg-chart st-wave", role: "img", "aria-label": opt.label || "" });
    (opt.shade || []).forEach((r) => { // a marked time span (the discarded samples, the baseline window)
      svg.appendChild(s("rect", { x: X(r.x0), y: pad.t, width: Math.max(1, X(r.x1) - X(r.x0)), height: H - pad.b - pad.t, class: `st-shade ${r.cls}`, "data-shade": r.cls }));
      svg.appendChild(s("text", { x: X(r.x0) + 3, y: pad.t + 10, class: "tick st-shade-t" }, r.label));
    });
    ticks(lo, hi, 4).forEach((v) => { svg.appendChild(s("line", { x1: pad.l, x2: Wd - pad.r, y1: Y(v), y2: Y(v), class: v === 0 ? "chance" : "grid" })); svg.appendChild(s("text", { x: pad.l - 4, y: Y(v) + 4, class: "tick", "text-anchor": "end" }, fmt(v, 3))); });
    [x0, x1].forEach((v, k) => svg.appendChild(s("text", { x: X(v), y: H - pad.b + 14, class: "tick", "text-anchor": k ? "end" : "start" }, opt.time ? `${Math.round(v)} ms` : `${Math.round(v)}`)));
    series.forEach((x) => { if (x.band) svg.appendChild(s("path", { d: `M${x.band.q75.map((v, i) => `${X(xs(x, i)).toFixed(1)},${Y(v).toFixed(1)}`).join(" L")} L${x.band.q25.map((v, i) => `${X(xs(x, i)).toFixed(1)},${Y(v).toFixed(1)}`).reverse().join(" L")} Z`, class: `st-band ${x.cls}` })); });
    series.forEach((x) => svg.appendChild(s("path", { d: x.v.map((v, i) => `${i ? "L" : "M"}${X(xs(x, i)).toFixed(1)},${Y(v).toFixed(1)}`).join(" "), class: `st-line ${x.cls}`, "data-series": x.key })));
    svg.appendChild(s("text", { x: 4, y: 11, class: "axis-title" }, opt.unit || ""));
    return svg;
  }
  function stHeat(st, trial, chans, W) { // drawHeat's map: rows = channels (or the feature vector), columns = time (or features)
    const H = st.samples[trial].heat, rows = H.values.length, cols = H.values[0].length, flat = H.values.flat();
    const abs = flat.map(Math.abs).sort((a, b) => a - b), lim = abs[Math.floor(0.98 * (abs.length - 1))] || 1;
    const time = st.t0_ms != null;
    return drawHeat({ rows, cols, values: flat, lim, unit: st.unit === "µV" || st.unit === "z" ? st.unit : "", row_labels: rows === chans.length ? chans : rows === 1 ? ["·"] : chans.slice(0, rows),
      x0: time ? st.t0_ms : null, dx: time ? st.dt_ms * H.stride : null, col_title: T(time ? "st_heat_time" : "st_heat_feat"), row_title: T(rows === 1 ? "st_heat_vector" : "st_heat_channels") }, W);
  }
  // Each stage's signal is named by its number in the chain and by its role: the input of the operation (grey) or its result (blue).
  const stSig = (x, chain) => (x.id === "rep" ? T("st_sig_rep", chain.rep || "P01") : T(`st_sig_${x.id}`));
  const stNsamp = (x) => x.stats.shape[x.stats.shape.length - 1];
  const stMs = (v) => String(Math.round(v)).replace("-", "−");
  function stLegOut(chain, st) { // the stage's signal as the result of its operation
    const n = chain.stages.indexOf(st) + 1, sg = stSig(st, chain);
    if (st.id === "raw") return T("st_out_raw", n, sg, st.unit);
    if (st.id === "crop") return T("st_out_crop", n, sg, stMs(st.t0_ms), stMs(st.t0_ms + stNsamp(st) * st.dt_ms), intL(stNsamp(st)));
    if (st.id === "zscore" || st.id === "std") return T(`st_out_${st.id}`, n, sg, T(`st_fit_${chain.C.fit || "train"}`));
    if (st.id === "rep") return T("st_out_rep", n, sg, intL(stNsamp(st)));
    return T(`st_out_${st.id}`, n, sg);
  }
  function stLegIn(chain, prev, st) { // the previous stage's signal as this operation's input
    const n = chain.stages.indexOf(prev) + 1, sg = stSig(prev, chain);
    if (st.id === "crop") return T("st_in_crop", n, sg, intL(stNsamp(prev)));
    if (st.id === "zscore") return T("st_in_zscore", n, sg, prev.unit);
    return T(`st_in_${st.id}`, n, sg);
  }
  function stOps(I, chain, st) { // what the operation subtracted (stages.py: checked equal to input − result)
    const C = chain.C, prof = I.view === "profile", O = C.ops ? C.ops[prof ? "set" : I.trial] : null;
    if (!O) return null;
    const scope = prof ? T("st_ops_set", intL(C.set.n)) : T("st_ops_trial", C.samples[I.trial].id);
    const uv = (v) => `${numL(v, 3)} µV`;
    if (st.id === "car") return tn("p", { class: "st-ops", "data-op": "car" }, T("st_ops_car", scope, O.car_ref.map(([g, n, v]) => `${g === "*" ? T("st_car_all", intL(n)) : g} = ${uv(v)}`).join(" · ")));
    if (st.id === "baseline" && O.base_off) {
      const vals = O.base_off.map((x) => x[1]);
      return tn("p", { class: "st-ops", "data-op": "baseline" }, T("st_ops_base", stMs(C.baseline_ms[0]), stMs(C.baseline_ms[1]), scope,
        O.base_off.filter(([c]) => C.channels.includes(c)).map(([c, v]) => `${c} = ${uv(v)}`).join(" · "), intL(vals.length), uv(Math.min(...vals)), uv(Math.max(...vals))));
    }
    return null;
  }
  function stCarDiag(chain) { // CAR per sheet (stages._car_diag, DEC-0108): before, the subtracted common signal μ_sheet(t), after; and whether μ_sheet(t) separates the classes
    const D = chain.C.car_diag;
    if (!D) return null;
    const uv = (v) => `${numL(v, Math.abs(v) >= 100 ? 1 : 2)}`, pm = (a, b) => `${uv(a)} ± ${uv(b)}`;
    const cls = D.classes.map((c) => T(`st_cd_cls_${c}`));
    const name = (x) => (x.sheet === "*" ? T("st_cd_grid", intL(x.n_ch)) : x.span && x.span[2].length ? T("st_cd_span_wo", x.sheet, x.span[0], x.span[1], x.span[2].join(", "), intL(x.n_ch))
      : x.span ? T("st_cd_span", x.sheet, x.span[0], x.span[1], intL(x.n_ch)) : `${x.sheet} (${intL(x.n_ch)})`);
    const win = [stMs(D.win_ms[0]), stMs(D.win_ms[1])];
    const head = [T("st_cd_h_sheet"), T("st_cd_h_before"), T("st_cd_h_ref"), T("st_cd_h_after"), T("st_cd_h_diff", cls[0], cls[1], ...win), T("st_cd_h_d"), T("st_cd_h_acc"), T("st_cd_h_auc", intL(D.boot))];
    const rows = D.sheets.map((x) => ({ attrs: { "data-sheet": x.sheet }, cells: [name(x), pm(x.before[0], x.before[1]), `${pm(x.ref[0], x.ref[1])} · ${T("st_cd_ptp", uv(x.ref[2]))}`,
      `${pm(x.after[0], x.after[1])} · ${T("st_cd_max", expL(x.after[2], 1))}`, uv(x.diff), numL(x.d, 3), `${numL(100 * x.acc, 1)} %`, `${numL(x.auc, 3)} [${numL(x.ci[0], 3)}, ${numL(x.ci[1], 3)}]`] }));
    const figs = D.sheets.map((x) => {
      const host = h("div", { class: "chart-host" });
      const ser = (k) => ({ key: D.classes[k], v: x.classes[k].mean, band: { q25: x.classes[k].q25, q75: x.classes[k].q75 }, t0: D.t0_ms, dx: D.dx_ms, cls: `st-c${k}` });
      const shade = D.win_ms[0] > D.t0_ms ? [{ x0: D.win_ms[0], x1: D.win_ms[1], cls: "win", label: T("st_cd_win") }] : [];
      mount(host, (w) => stWave([ser(0), ser(1)], { time: true, unit: "µV", shade, label: `${x.sheet === "*" ? T("st_cd_grid", intL(x.n_ch)) : x.sheet}: μ(t) ${cls[0]} / ${cls[1]}` }, w));
      return add(h("figure", { class: "chart st-col st-cd-fig", "data-sheet": x.sheet }), tn("figcaption", { class: "chart-title" }, T("st_cd_fig", x.sheet === "*" ? T("st_cd_grid", intL(x.n_ch)) : x.sheet)), host);
    });
    const legend = add(h("div", { class: "legend-row st-legend" }), cls.map((c, k) => add(h("span", { class: "lg" }), h("span", { class: `lg-key line st-c${k}` }), tn("span", {}, T("st_cd_lg", c, intL(D.sheets[0].classes[k].n))))),
      tn("span", { class: "small" }, T("st_cd_band")));
    const verdict = D.sheets.map((x) => { const sh = x.sheet === "*" ? T("st_cd_grid", intL(x.n_ch)) : x.sheet, ov = x.ci[0] <= 0.5 && 0.5 <= x.ci[1];
      return T(ov ? "st_cd_v_overlap" : "st_cd_v_shift", sh, numL(x.auc, 3), numL(x.ci[0], 3), numL(x.ci[1], 3), numL(x.d, 3)); });
    return add(h("section", { class: "st-cd" }), tn("h4", {}, T("st_cd_title")),
      tn("p", { class: "small" }, T("st_cd_lead", intL(D.n_test), intL(D.n_fit), T(`st_cd_fit_${chain.C.fit || "train"}`), ...win, expL(D.eps, 0))),
      tTable(head, rows, "st-cd-table"), add(h("div", { class: "st-cols" }), figs), legend,
      add(h("div", { class: "prelim st-cd-note", role: "note" }), tn("p", {}, `${verdict.join(" ")} ${T("st_cd_v_read")}`)));
  }
  function stPanel(I, chain, st, prev) { // the operation: input (grey) and result (blue) on one axis where they share it; else side by side
    const C = chain.C, prof = I.view === "profile", kids = [];
    const outL = stLegOut(chain, st), inL = prev ? stLegIn(chain, prev, st) : null;
    const fig = (title, nodes, extra) => add(h("figure", { class: "chart st-col", ...(extra || {}) }), tn("figcaption", { class: "chart-title", ...(extra && extra.translate ? { translate: "no" } : {}) }, title), ...nodes);
    const ser = (s0, k, cls, key) => { // one channel (or the feature vector) of a stage: the trial's wave or the profile's mean and IQR
      const t0 = s0.t0_ms != null ? s0.t0_ms : 0, dt = s0.t0_ms != null ? s0.dt_ms : 1;
      if (prof) { const P = s0.profile.series[k]; return { key, v: P.mean, band: { q25: P.q25, q75: P.q75 }, t0, dx: dt * s0.profile.stride, cls }; }
      const S = s0.samples[I.trial]; return { key, v: S.wave[k], t0, dx: dt * S.wave_stride, cls };
    };
    const heat = (s0) => { const hh = h("div", { class: "chart-host st-heat-host" }); mount(hh, (w) => stHeat(s0, I.trial, C.all_channels, w)); return hh; };
    const over = !!prev && st.t0_ms != null && prev.t0_ms != null && prev.unit === st.unit;
    if (over) {
      const shade = st.id === "crop" ? [{ x0: prev.t0_ms, x1: st.t0_ms, cls: "drop", label: T("st_discarded", intL(stNsamp(prev) - stNsamp(st))) }]
        : st.id === "baseline" && C.baseline_ms ? [{ x0: C.baseline_ms[0], x1: C.baseline_ms[1], cls: "win", label: T("st_win_base") }] : [];
      C.channels.forEach((ch, k) => { const host = h("div", { class: "chart-host" });
        mount(host, (w) => stWave([ser(prev, k, "st-in", "in"), ser(st, k, "st-out", "out")], { time: true, unit: st.unit, shade, label: `${ch}: ${inL} → ${outL}` }, w));
        kids.push(fig(ch, [host], { class: "chart st-col st-over", "data-ch": ch, translate: "no" })); });
      if (!prof) kids.push(fig(inL, [heat(prev)]), fig(outL, [heat(st)]));
    } else {
      const one = (s0) => { // every shown channel in its colour (or the feature vector), and the trial's map
        const host = h("div", { class: "chart-host" }), n = s0.t0_ms != null ? C.channels.length : 1;
        mount(host, (w) => stWave(Array.from({ length: n }, (_, k) => ser(s0, k, `st-c${k}`, `c${k}`)), { time: s0.t0_ms != null, unit: s0.unit, label: prof ? T("st_view_profile") : C.samples[I.trial].id }, w));
        return prof ? [host] : [host, heat(s0)];
      };
      if (prev) kids.push(fig(inL, one(prev)));
      kids.push(fig(outL, one(st)));
    }
    const lg = (cls, text) => add(h("span", { class: "lg" }), h("span", { class: `lg-key ${cls}` }), tn("span", {}, text));
    const legend = over
      ? add(h("div", { class: "legend-row st-legend" }), lg("line st-in", inL), lg("line st-out", outL), st.id === "crop" ? lg("st-shade-k drop", T("st_discarded", intL(stNsamp(prev) - stNsamp(st)))) : null,
        prof ? tn("span", { class: "small" }, T("st_band_iqr", intL(C.set.n))) : null)
      : add(h("div", { class: "legend-row st-legend" }), (st.t0_ms != null ? C.channels : [T("st_feat_vector")]).map((c, k) => add(h("span", { class: "lg" }), h("span", { class: `lg-key line st-c${k}` }), tn("span", { translate: "no" }, c))),
        prof ? tn("span", { class: "small" }, T("st_band_iqr", intL(C.set.n))) : null);
    return [add(h("div", { class: "st-cols" }), kids), stOps(I, chain, st), legend,
      st.id === "zscore" && prev ? tn("p", { class: "legend small st-zexpl" }, T("st_z_expl", T(`st_fit_${C.fit || "train"}`))) : null,
      st.id === "car" ? stCarDiag(chain) : null].filter(Boolean);
  }
  function stTable(chain, sel) { // one column per stage: the forensic statistics
    const head = [T("st_h_metric"), ...chain.stages.map((st, i) => `${i + 1}. ${stLabel(st, chain.rep)}` + (i === sel ? " ◂" : ""))]; // the chain's and the charts' numbers
    const rows = ST_ROWS.map((k) => ({ attrs: { "data-k": k }, cells: [T(`st_k_${k}`, numL(SG.eps.rel, 2)), ...chain.stages.map((st) => (st.applicable ? stCell(st, k) : add(h("span", {}), dsSt("na"))))] }));
    return tTable(head, rows, "st-table");
  }
  function stNote(chain, sel) { // the automatic reading: the first applicable stage against the chosen one (or the last)
    const ap = chain.stages.map((st, i) => [st, i]).filter(([st]) => st.applicable);
    const [a] = ap[0], [b] = sel > ap[0][1] && chain.stages[sel].applicable ? [chain.stages[sel], sel] : ap[ap.length - 1];
    const A = a.stats, B = b.stats;
    return add(h("div", { class: "prelim st-note", role: "note" }), tn("p", {}, T("st_note", stLabel(a, chain.rep), stLabel(b, chain.rep), stNum(A.mean), stNum(B.mean), numL(A.neg_pct, 1), numL(B.neg_pct, 1),
      stNum(A.sd), stNum(B.sd), numL(A.zero_rel_pct, 1), numL(B.zero_rel_pct, 1), a.unit === "µV" ? " µV" : "", b.unit === "µV" ? " µV" : "")));
  }
  function stInspector(ds, def = 0, key = ds) { // the inspector of one dataset; def: the stage it opens on; key: its place (each keeps its own stage)
    if (!SG || !SG[ds]) return null;
    const I = (stIns[key] = stIns[key] || { stage: null, view: null, trial: "A" });
    const chain = stChainOf(ds), C = chain.C;
    const hasSamples = chain.stages.some((st) => st.samples), hasProfile = chain.stages.some((st) => st.profile);
    if (I.stage == null || I.stage >= chain.stages.length) I.stage = Math.min(def, chain.stages.length - 1);
    if (!I.view) I.view = hasProfile ? "profile" : "sample";
    const st = chain.stages[I.stage];
    let prev = null;
    for (let k = I.stage - 1; k >= 0; k--) if (chain.stages[k].applicable) { prev = chain.stages[k]; break; }
    const seg = (cls, list, cur, set) => add(h("div", { class: `chips ${cls}`, role: "radiogroup" }), list.map(([k, label, extra]) =>
      btn(esc(label), () => { set(k); render(); }, "chip", { role: "radio", "data-k": k, "aria-checked": String(cur === k), ...(extra || {}) })));
    const kids = [tn("p", {}, T(`st_lead_${ds}`, intL(C.set.n)))];
    const ctl = h("div", { class: "st-ctl" });
    if (ds === "ford") ctl.appendChild(seg("st-sub", FD.datasets.map((x) => [x, x]), stIns.ford_sub, (k) => { stIns.ford_sub = k; }));
    if (chain.reps.length) ctl.appendChild(seg("st-rep", chain.reps.map((r) => [r, r]), chain.rep, (k) => { state.rep = k; }));
    if (hasSamples || hasProfile) ctl.appendChild(seg("st-view", [...(hasProfile ? [["profile", T("st_view_profile")]] : []), ...(hasSamples ? ["A", "B"].map((k) => [`s${k}`, T(`st_view_${C.samples[k].side}`, C.samples[k].id)]) : [])],
      I.view === "profile" ? "profile" : `s${I.trial}`, (k) => { if (k === "profile") I.view = "profile"; else { I.view = "sample"; I.trial = k.slice(1); } }));
    kids.push(ctl);
    kids.push(add(h("div", { class: "st-chain", role: "radiogroup", "aria-label": T("st_chain_label") }), chain.stages.map((x, i) => [
      i ? tn("span", { class: "st-arrow", "aria-hidden": "true" }, "→") : null,
      btn("", () => { I.stage = i; render(); }, `chip st-stage${x.applicable ? "" : " na"}`, { role: "radio", "data-stage": x.id, "aria-checked": String(i === I.stage) })]).flat().filter(Boolean)));
    $$(".st-stage", kids[kids.length - 1]).forEach((b, i) => { const x = chain.stages[i]; add(b, tn("span", {}, `${i + 1}. ${stLabel(x, chain.rep)}`), x.applicable ? null : dsSt("na")); });
    if (!st.applicable) kids.push(add(h("div", { class: "bc-na st-na" }), dsSt("na"), tn("span", {}, T(`st_na_${st.reason}`))));
    else if (st.samples || st.profile) kids.push(...stPanel(I, chain, st, prev && (prev.samples || prev.profile) ? prev : null));
    else kids.push(tn("p", { class: "legend st-statsonly" }, T("st_stats_only")));
    kids.push(stTable(chain, I.stage), stNote(chain, I.stage), tn("p", { class: "legend small" }, T(`st_legend_${ds}`, numL(SG.eps.rel, 2))));
    return add(h("div", { class: "st-insp", "data-ds": ds, "data-stage": st.id }), kids);
  }
  const stSection = (ds, def, key) => { const x = stInspector(ds, def, key); return x ? rvSection(T("st_t"), "st", [x]) : null; };
  // ---- FordA / FordB pages
  const fdHead = () => add(h("div", { class: "sy-head fd-head" }),
    add(h("div", { class: "sec-head" }), tn("h2", {}, T("fd_title")), helpBtn("fd")),
    add(h("div", { class: "prelim fd-badge", role: "note" }), tn("strong", {}, T("ds_ford_badge")), tn("p", {}, T("fd_badge_body", FD.record, FD.report))));
  const fdName = (c) => ({ stsf: "STSF", mlp: "MLP", svm_rbf_platt: "RBF SVM", hist_gradient_boosting: "HistGB", random_forest: "RF", knn_k20: "kNN", logistic_regression: "LR", lda_shrinkage: "LDA", linear_svm_platt: "linear SVM", gaussian_nb: "Gaussian NB" })[c] || c;
  function fdHome(sec) {
    const P = FD.panel, st = (ds) => P[ds].find((x) => x.classifier === "stsf"), best = (ds) => P[ds].find((x) => x.classifier !== "stsf");
    const tile = (lab, val, sub, k) => add(h("div", { class: "stat", translate: "no", "data-k": k }), tn("b", {}, val), tn("span", {}, lab), tn("span", { class: "small" }, sub));
    add(sec, add(h("article", { class: "elem-card fd-card", "data-fd": "card" }), add(h("div", { class: "sec-head" }), tn("h3", {}, T("bc_card_t")), helpBtn("fd_card")), kvTable([
      [T("bc_f_origin"), T("fd_f_origin")], [T("fd_f_series"), T("fd_f_series_v", 500)],
      [T("fd_f_split"), T("fd_f_split_v", intL(FD.n_train.FordA), intL(FD.n_train.FordB), intL(SG ? SG.ford.FordA.set.n : 1320), intL(SG ? SG.ford.FordB.set.n : 810))],
      [T("bc_f_coding"), T("fd_f_coding")], [T("fd_f_pre"), T("fd_f_pre_v")], [T("fd_f_licence"), T("fd_f_licence_v")]])),
    rvSection(T("fd_sum_t"), "fd_sum", [add(h("div", { class: "stats" }), ...FD.datasets.map((ds) => tile(T("fd_tile_stsf", ds), numL(st(ds).accuracy, 3), T("fd_tile_best", fdName(best(ds).classifier), numL(best(ds).accuracy, 3)), ds))),
      tn("p", { class: "legend small" }, T("fd_sum_legend"))]));
    sec.appendChild(add(h("div", { class: "elem-go sy-go" }), SY_BLOCKS.map((b, i) => btn(esc(`${i + 1} · ${trString(blockOf[b].title)}`), () => syGo(b), "btn btn-small btn-accent", { "data-sy-go": b })),
      btn(esc(T("fd_nav_cmp")), () => syGo("cmp"), "btn btn-small btn-accent", { "data-sy-go": "cmp" })));
  }
  function fdLoad(sec) { add(sec, stSection("ford", 0, "ford_load")); }
  function fdPre(sec) { add(sec, stSection("ford", 3, "ford_pre")); sec.appendChild(add(h("div", { class: "prelim", role: "note" }), tn("strong", {}, T("fd_line_t")), tn("p", {}, T("fd_line", FD.n_runs_rule, expL(FD.log_variance_sd.FordA, 1), expL(FD.log_variance_sd.FordB, 1))))); }
  function fdTrain(sec) {
    const rows = FD.panel.FordA.map((a) => { const b = FD.panel.FordB.find((x) => x.classifier === a.classifier);
      return { attrs: { "data-clf": a.classifier, class: a.classifier === "stsf" ? "current" : null }, cells: [fdName(a.classifier), numL(a.accuracy, 4), numL(a.balanced_accuracy, 4), T(`fd_v_${a.verdict}`), numL(b.accuracy, 4), numL(b.balanced_accuracy, 4), T(`fd_v_${b.verdict}`)] }; });
    sec.appendChild(rvSection(T("fd_panel_t"), "fd_panel", [tn("p", {}, T("fd_panel_lead", intL(FD.n_train.FordA), intL(FD.n_train.FordB))),
      tTable([T("h_model"), "FordA · Acc", "FordA · BAcc", T("fd_h_verdict"), "FordB · Acc", "FordB · BAcc", T("fd_h_verdict")], rows, "fd-panel")]));
    const dag = (ds, c) => FD.discrepancies.find((d) => d.dataset === ds && d.pair === `STSF~${fdName(c)}`);
    const cell = (ds, c) => { const v = FD.pairs[ds][c], d = dag(ds, c); return `${sgnL(v, 2)}${d ? " †" : ""}`; };
    sec.appendChild(rvSection(T("fd_pairs_t"), "fd_pairs", [tn("p", {}, T("fd_pairs_lead", numL(FD.pairs_summary.FordA_abs_max, 2), numL(FD.pairs_summary.FordB_range[0], 2), numL(FD.pairs_summary.FordB_range[1], 2))),
      tTable([T("fd_h_pair"), "FordA", "FordB"], Object.keys(FD.pairs.FordA).map((c) => ({ attrs: { "data-pair": c }, cells: [`STSF ~ ${fdName(c)}`, cell("FordA", c), cell("FordB", c)] })), "fd-pairs"),
      add(h("div", { class: "legend small fd-disc" }), FD.discrepancies.map((d) => tn("p", { "data-disc": `${d.dataset}-${d.pair}` }, T("fd_disc", d.dataset, d.pair, d.report, numL(d.artefact, 4)))))]));
  }
  function fdEval(sec) {
    const rows = FD.datasets.flatMap((ds) => FD.masks[ds].filter((r) => r.consensus === "current").map((r) => ({ attrs: { "data-ds": ds, "data-inp": r.input, "data-clf": r.classifier },
      cells: [ds, T(`acc_inp_${r.input}`), fdName(r.classifier), `${numL(r.before, 2)} %`, `${numL(r.after, 2)} %`, `${numL(r.before, 2)} % → ${numL(r.after, 2)} %`, `${sgnL(r.delta, 2)} pp`, `${numL(r.rejected_pct, 1)} %`, `${r.errors_rejected} / ${r.errors}`] })));
    sec.appendChild(rvSection(T("fd_masks_t"), "fd_masks", [tn("p", {}, T("fd_masks_lead")),
      tTable([T("fd_h_ds"), T("fd_h_input"), T("fd_h_final"), T("acc_h_base"), T("acc_h_after"), T("acc_h_trans"), "ΔAcc", T("lb_pareto_x"), T("fd_h_err")], rows, "fd-masks"),
      tn("p", { class: "legend small" }, T("fd_masks_legend"))]));
  }
  function fdRes(sec) {
    const cons = (c, f) => T(`fd_cons_${c}`, fdName(f));
    const rows = FD.datasets.flatMap((ds) => ["representation", "summaries"].flatMap((inp) => FD.consensus[ds][inp].map((r) => ({ attrs: { "data-ds": ds, "data-inp": inp, "data-cons": r.consensus, "data-clf": r.classifier,
      class: ds === "FordB" && inp === "summaries" && r.consensus !== "current" ? "current" : null },
      cells: [ds, T(`acc_inp_${inp}`), cons(r.consensus, r.classifier), ...r.values.map((v) => `${sgnL(v.delta, 2)} (${sgnL(v.random, 2)})`)] }))));
    const fb = FD.consensus.FordB.summaries, cur = fb.find((r) => r.consensus === "current" && r.classifier === "mlp").values[1].delta, alt = fb.find((r) => r.consensus === "stsf_tree_ensembles").values[1].delta;
    sec.appendChild(rvSection(T("fd_cons_t"), "fd_cons", [tn("p", {}, T("fd_cons_lead", sgnL(cur, 2), sgnL(alt, 2))),
      tTable([T("fd_h_ds"), T("fd_h_input"), T("fd_h_cons"), ...FD.levels.map((l) => `${l} %`)], rows, "fd-cons"), tn("p", { class: "legend small" }, T("fd_cons_legend"))]));
    sec.appendChild(add(h("div", { class: "prelim", role: "note" }), tn("strong", {}, T("fd_line_t")), tn("p", {}, T("fd_line", FD.n_runs_rule, expL(FD.log_variance_sd.FordA, 1), expL(FD.log_variance_sd.FordB, 1)))));
    sec.appendChild(add(h("div", { class: "prelim fd-open", role: "note" }), tn("strong", {}, T("fd_open_t")), tn("p", {}, T("fd_open"))));
  }
  function fdCmpCard() { // FordA / FordB in the comparison: their own metadata next to Pressing's and BCI III's
    if (!FD) return null;
    const st = (ds) => FD.panel[ds].find((x) => x.classifier === "stsf"), mlp = (ds) => FD.panel[ds].find((x) => x.classifier === "mlp");
    const rows = [["chan", T("fd_x_chan"), "1"], ["len", T("fd_x_len"), T("fd_f_series_v", 500)], ["n", T("fd_x_n"), T("fd_x_n_v", intL(FD.n_train.FordA), intL(FD.n_train.FordB), intL(SG ? SG.ford.FordA.set.n : 1320), intL(SG ? SG.ford.FordB.set.n : 810))],
      ["car", T("fd_x_car"), add(h("span", { class: "ds-x-cell" }), dsSt("na"), tn("span", {}, T("fd_x_car_v")))], ["base", T("ds_x_base_t"), add(h("span", { class: "ds-x-cell" }), dsSt("na"), tn("span", {}, T("fd_x_base_v")))],
      ["clf", T("ds_x_clf"), T("fd_x_clf_v")], ["acc", T("fd_x_acc"), T("fd_x_acc_v", numL(mlp("FordA").accuracy, 3), numL(st("FordA").accuracy, 3), numL(mlp("FordB").accuracy, 3), numL(st("FordB").accuracy, 3))],
      ["filter", T("ds_x_filter"), T("fd_x_filter_v")], ["lic", T("fd_f_licence"), T("fd_f_licence_v")]];
    return add(h("div", { class: "fd-cmp", "data-fd": "cmp" }), tn("p", {}, T("fd_cmp_lead")),
      tTable([T("ds_x_row"), T("ds_ford_short")], rows.map((r) => ({ attrs: { "data-x": r[0] }, cells: r.slice(1) })), "fd-side"),
      add(h("div", { class: "elem-go" }), btn(esc(T("fd_card_go")), () => { setDs("ford"); }, "btn btn-small btn-accent", { "data-fd-go": "cmp" })));
  }
  function fdCmp(sec) {
    sec.appendChild(rvSection(T("fd_cmp_t"), "fd_cmp", [fdCmpCard()]));
    if (REP && filterOn("ds006890")) sec.appendChild(add(h("div", { class: "elem-go" }), btn(esc(T("ds_go_pressing_cmp")), () => { state.ds = DS.default; openCmp(); }, "btn btn-small btn-accent", { "data-ds-go": "pressing-cmp" })));
  }
  function renderFdView(sec) {
    sec.appendChild(fdHead());
    if (state.sb !== "home" && state.sb !== "cmp") sec.appendChild(add(h("div", { class: "sec-head sy-block-head" }), tn("h2", {}, `${SY_BLOCKS.indexOf(state.sb) + 1} · ${trString(blockOf[state.sb].title)}`), helpBtn(`fd_b_${state.sb}`)));
    ({ home: fdHome, carga: fdLoad, pre: fdPre, train: fdTrain, eval: fdEval, res: fdRes, cmp: fdCmp })[state.sb](sec);
    add(sec, syFoot());
  }
  // ------------------------------------------------------------------ the representation as the pipeline's global state (DEC-0085)
  // P01 shows RUN-0004, the full benchmark (9 models × 8 outer blocks × 3 seeds). Any other representation shows, inside
  // the same five blocks, what its pinned block runs did: the shared loading and RUN-0004's fold-00 z-score, block 2's
  // representation step (p10), one MLP on test, the reference models in inner folds, and only the metrics the runs
  // computed. Steps the battery does not run are marked; RUN-0004's version of a step stays one click away, folded.
  const BAT_STEP = "p10";
  const isBattery = () => !!REP && state.rep !== REP.order[0];
  const BAT_MODE = { t1: "battery", t2: "shared", t3: "replaced", t4: "battery", t5: "battery", t6: "notrun", t7: "battery", t8: "notrun", t9: "battery",
    v1: "battery", v2: "battery", v3: "battery", v4: "battery", v5: "battery", r1: "battery", r2: "battery", r3: "notrun", r4: "battery", r5: "notrun", r6: "battery" };
  function batMode(sid) {
    if (!REP || !D.steps[sid]) return "full";
    if (sid === BAT_STEP) return "rep";
    if (!isBattery()) return D.steps[sid].block === "carga" ? "shared" : "full";
    return BAT_MODE[sid] || "shared";
  }
  const roleOf = (it, m) => (it.models[m] ? it.models[m].role : "notrun");
  const MODEL_IDS = () => ((SH.schemas && SH.schemas.model && SH.schemas.model.variants) || []).map((v) => v.id);
  const yesNo = (b) => (b ? "✓" : "✗");
  const short = (x) => (x ? `${String(x).slice(0, 12)}…` : "—");
  function tTable(head, rows, cls = "") {
    return add(h("div", { class: `table-wrap ${cls}`, translate: "no" }), add(h("table"),
      add(h("thead"), add(h("tr"), head.map((x) => tn("th", {}, x)))),
      add(h("tbody"), rows.map((r) => add(h("tr", r.attrs || {}), (r.cells || r).map((c) => (c instanceof Node ? add(h("td"), c) : tn("td", {}, String(c)))))))));
  }
  const goStep = (sid, label) => btn(esc(label), () => selectStep(sid, { from: "dep" }), "btn btn-small btn-accent", { "data-goto": sid, translate: "no" });
  const cmpButton = () => add(h("div", { class: "res-cmp", translate: "no" }), btn(esc(T("res_cmp")), openCmp, "btn btn-small btn-accent", { "data-open-cmp": "1" }));
  function batArgs(it) { return [it.id, intL(it.dims_out), it.seeds.join(" · "), it.runs.length, (REP.planned.blocks || []).length, intL(it.n_test)]; }
  function batTag(st) {
    if (batMode(st.id) !== "shared") return null;
    const kids = [tn("span", { class: "rep-chip", style: `--c:${repColor(state.rep)}` }, state.rep), tn("span", {}, T(st.block === "carga" ? "bat_shared_load" : "bat_shared_pre", state.rep))];
    return add(h("div", { class: "bat-tag", role: "note", translate: "no" }), kids);
  }
  function batLead(sid, mode) {
    const it = REP.items[state.rep];
    const [cls, txt] = { battery: ["ok", T("bat_badge_battery")], replaced: ["warn", T("bat_badge_replaced")], notrun: ["off", T("bat_badge_notrun")] }[mode];
    return add(h("div", { class: `bat-lead ${mode}`, translate: "no" }),
      add(h("div", { class: "bat-lead-head" }), tn("span", { class: "rep-chip", style: `--c:${repColor(state.rep)}` }, state.rep), tn("span", { class: `tag ${cls}` }, txt), helpBtn("bat_mode")),
      tn("p", { class: "summary" }, T(`bl_${sid}`, ...batArgs(it))));
  }
  function r4Ref(kids) { // RUN-0004's version of the step, folded
    const d = h("details", { class: "r4-ref" });
    d.appendChild(add(h("summary", { translate: "no" }), tn("span", { class: "dr-title" }, T("r4_ref_title")), tn("span", { class: "dr-hint" }, T("r4_ref_hint"))));
    d.appendChild(add(h("div", { class: "r4-inner" }), kids));
    d.addEventListener("toggle", () => { if (d.open) mounted.forEach((m) => { if (d.contains(m.host)) redraw(m); }); });
    return d;
  }
  function batBanner(bid) {
    const it = REP.items[state.rep];
    return add(h("div", { class: "rep-banner bat-banner", role: "note", translate: "no", "data-banner": bid }), tn("span", { class: "rep-chip", style: `--c:${repColor(state.rep)}` }, state.rep),
      tn("span", {}, T(`bb_${bid}`, state.rep, intL(it.dims_out))),
      bid === "pre" || bid === "train" ? btn(esc(T("bat_go_rep")), () => selectStep(BAT_STEP), "btn btn-small btn-accent", { "data-goto": BAT_STEP }) : null);
  }
  // ---- pieces of a representation, shared by block 2's step and the battery panels
  function shapeChain(it) {
    const S = it.sample;
    const mid = !S ? "—" : S.kind === "timeseries" ? `${S.rows.length} ${T("channels")} × ${it.dims_in[1]} ${T("samples")}` :
      S.kind === "matrix" ? `${S.rows.length} × ${S.cols.length} (${T("channels")})` : `${S.rows.length} ${T("channels")} × ${S.cols.length} ${S.cols.some((c) => String(c).includes("@")) ? T("band_windows") : T("bands")}`;
    const shape = (lab, val, cls = "") => add(h("div", { class: `shape ${cls}` }), tn("span", { class: "sh-lab" }, lab), tn("b", {}, val));
    const arrow = () => tn("span", { class: "sh-arrow", "aria-hidden": "true" }, "→");
    return add(h("div", { class: "shape-chain", translate: "no", "data-dims": String(it.dims_out) }),
      shape(T("shape_in"), `(N, ${it.dims_in[0]}, ${it.dims_in[1]})`), arrow(), shape(T("shape_mid"), mid), arrow(),
      shape(T("shape_out"), `(N, ${intL(it.dims_out)})`, "out"), arrow(),
      shape(T("shape_matrix"), `${intL(it.fitted_on.n)} × ${intL(it.dims_out)} / ${intL(it.n_test)} × ${intL(it.dims_out)}`));
  }
  function stepsList(it) {
    const ol = h("ol", { class: "rv-steps", translate: "no" });
    it.steps.forEach((x) => ol.appendChild(add(h("li"), tn("code", { class: "rv-step" }, x.step),
      x.params && Object.keys(x.params).length ? kvTable(Object.entries(x.params).map(([k, v]) => [k, codeTxt(v)])) : null)));
    const learned = it.steps.some((x) => x.step === "TangentSpaceCovariance") ? `${T("learned_ref")}; ${T("learned_scale")}` : it.standardise !== "none" ? T("learned_scale") : T("learned_none");
    return [ol, tn("p", {}, it.standardise !== "none" ? T("steps_after", it.standardise) : T("steps_none")), add(h("p", { translate: "no" }), tn("b", {}, `${T("learned")}: `), tn("span", {}, learned))];
  }
  function predictorCard(it) {
    const P = it.predictor.representation || {}, Q = it.predictor.summaries || {};
    return add(h("div", { class: "card mcard", translate: "no" }), tn("h4", {}, `${T("predictor")} · Ridge`), tn("p", { class: "muted" }, T("predictor_body")), kvTable([
      [T("k_estimator"), codeTxt(P.estimator || "—")], [T("k_input"), T("in_rep", intL(P.n_features))],
      [T("k_fit"), `${intL(P.n_fit)} / ${intL(P.n_dev)} ${T("trials")}`],
      [T("k_spearman"), `${numL(P.fit_spearman, 3)} · ${numL(P.dev_spearman, 3)}`],
      [T("k_params"), codeTxt(`alpha = ${(P.params || {}).alpha}`)], [T("k_target"), codeTxt(P.target || "—")],
      [T("in_summaries"), `${T("k_spearman")}: ${numL(Q.fit_spearman, 3)} · ${numL(Q.dev_spearman, 3)}`]]));
  }
  function referenceCard(it) {
    const R = it.reference || {};
    return add(h("div", { class: "card mcard", translate: "no" }), tn("h4", {}, T("ref_card_title")), tn("p", { class: "muted" }, T("ref_body")), kvTable([
      [T("k_families"), codeTxt(Object.entries(R.families || {}).map(([f, ms]) => `${f}: ${ms.join(", ")}`).join(" · "))],
      [T("k_combine"), codeTxt(R.combine || "—")], [T("k_input"), T("in_rep", intL(it.dims_out))],
      [T("k_counts"), `${intL(R.n_scored)} / ${intL(R.n_predictor_fit)} / ${intL(R.n_development)}`]]));
  }
  function metricsBlock(it) {
    const M = it.metrics;
    const tile = (lab, val, helpKey) => withHelp(add(h("div", { class: "stat", translate: "no" }), tn("b", {}, val), tn("span", {}, lab)), helpKey);
    return [add(h("div", { class: "stats" }), tile(T("m_accept_all"), statTxt(M.accept_all), "m_accept_all"),
        tile(T("m_vs_p01"), M.vs_p01 ? `${sgnL(M.vs_p01.pp)} ${ciL(M.vs_p01.ci)}` : "—", "cmp_table"), tile(T("m_half"), statTxt(M.half_coverage), "m_half"),
        tile(T("m_dev"), statTxt(M.dev_spearman, (v) => numL(v, 3)), "m_dev"), tile(T("m_dims"), intL(it.dims_out), "m_dims"),
        tile(T("m_minutes"), statTxt(M.minutes, (v) => numL(v, 1)), "m_minutes"), tile(T("m_n"), String(it.runs.length), "cmp_table")),
      tn("p", { class: "legend small" }, T("mean_sd_note")),
      chartFigure(T("curve_title"), "cmp_curve", (w) => curveChart(REP.order, it.id, w), [repLegend(REP.order)])];
  }
  function unitsGrid(it) {
    const blocks = REP.planned.blocks || [];
    const rows = MODEL_IDS().map((m) => {
      const role = roleOf(it, m);
      return { attrs: { "data-model": m, "data-role": role }, cells: [tn("code", {}, m), ...blocks.map((b) => {
        const ran = it.blocks.includes(b);
        if (ran && role === "test") return tn("span", { class: "u-cell test" }, it.seeds.join(" · "));
        if (ran && role === "reference") return tn("span", { class: "u-cell ref" }, T("bat_cell_ref"));
        return tn("span", { class: "u-cell off", title: T("bat_badge_notrun") }, "—");
      })] };
    });
    return [tTable([T("h_model"), ...blocks.map((b) => `${T("h_block")} ${b}`)], rows, "units-grid"),
      tn("p", { class: "legend small" }, T("bat_units_legend", it.seeds.join(" · "), (REP.authorised_blocks || []).join(", ")))];
  }
  function fitTable(it) {
    return tTable([T("h_block"), T("h_seed"), T("h_record"), T("h_source"), T("h_iter"), T("h_conv"), T("h_ntrain"), T("h_dims")], it.runs.map((r) => {
      const c = r.clf || {}, f = c.refit;
      const src = c.source === "archived" ? `${T("bat_archived", c.unit || "mlp")}${f ? ` · ${T("bat_refit")}` : ""}` : T("bat_fitted");
      const it_ = f ? `${f.n_iter} / ${f.max_iter}` : c.n_iter != null ? `${c.n_iter} / ${c.max_iter}` : "—";
      const conv = f ? f.converged : c.converged;
      return { attrs: { "data-block": String(r.block), "data-seed": String(r.seed), class: conv === false ? "nc" : null }, cells: [String(r.block), String(r.seed), r.record || "—", src, it_, conv == null ? "—" : yesNo(conv), c.n_train != null ? intL(c.n_train) : "—", intL(c.input_dims || it.dims_out)] };
    }), "bat-fit");
  }
  function predTable(it) {
    const S = it.sample || { labels: [] };
    const rows = [];
    it.runs.forEach((r) => (r.predictions ? r.predictions.rows : []).forEach((p, k) => rows.push({ attrs: { "data-block": String(r.block), "data-seed": String(r.seed), "data-trial": p.trial },
      cells: [String(r.block), String(r.seed), p.trial, S.labels[k] || "—", p.predicted, numL(p.p_left_button, 4), numL(p.p_right_button, 4)] })));
    return add(h("div", { class: "bat-pred-wrap" }), tTable([T("h_block"), T("h_seed"), T("trial"), T("h_true"), T("h_pred"), "p(left_button)", "p(right_button)"], rows, "bat-pred"),
      tn("p", { class: "legend small" }, T("bat_pred_block1")));
  }
  function predFileTable(it) {
    return add(h("div", { class: "bat-pred-wrap" }), tTable([T("h_block"), T("h_seed"), T("h_record"), T("h_source"), T("h_rows"), "SHA-256"], it.runs.filter((r) => r.predictions).map((r) => {
      const p = r.predictions;
      return { attrs: { "data-block": String(r.block), "data-seed": String(r.seed) }, cells: [String(r.block), String(r.seed), r.record || "—", p.source === "archived" ? T("bat_archived", (r.clf || {}).unit || "mlp") : T("bat_fitted"), intL(p.n), tn("code", {}, short(p.sha256))] };
    }), "bat-predfile"), tn("p", { class: "legend small" }, T("bat_pred_block1")));
  }
  function labelsTable(it) {
    return tTable([T("h_block"), T("h_seed"), T("h_record"), T("h_n_test"), T("h_missing"), T("h_equal")], it.runs.map((r) => {
      const L = r.labels || {};
      return { attrs: { "data-block": String(r.block), "data-seed": String(r.seed) }, cells: [String(r.block), String(r.seed), r.record || "—", intL(L.n_test), intL(L.n_missing), yesNo(L.equal_to_fold)] };
    }), "bat-labels");
  }
  function accTable(it) {
    const rows = it.runs.map((r) => ({ attrs: { "data-block": String(r.block), "data-seed": String(r.seed) }, cells: [String(r.block), String(r.seed), r.record || "—", r.run_id, pct(r.accept_all)] }));
    const M = it.metrics;
    if (M.blocks_accept_all) rows.push({ attrs: { class: "mean-row", "data-mean": "runs" }, cells: [T("bat_mean"), "", "", T("bat_acc_runs", M.blocks_accept_all.n), statTxt(M.blocks_accept_all)] });
    rows.push({ attrs: { class: "mean-row", "data-mean": "pooled" }, cells: [T("bat_mean"), "", "", T("bat_acc_pooled"), statTxt(M.accept_all)] });
    return tTable([T("h_block"), T("h_seed"), T("h_record"), T("h_run"), T("m_accept_all")], rows, "bat-acc");
  }
  function innerTable(it) {
    return tTable([T("h_fold"), T("h_fit_sessions"), T("h_n_fit"), T("h_scored"), T("h_n_scored")],
      (it.inner || []).map((f) => [String(f.fold), String(f.fit_sessions), intL(f.n_fit), f.scored_sessions.join(", "), intL(f.n_scored)]), "bat-inner");
  }
  function filesTable(it) {
    const names = [...new Set(it.runs.flatMap((r) => Object.keys(r.files || {})))];
    return tTable([T("h_block"), T("h_seed"), T("h_record"), ...names], it.runs.map((r) => ({ attrs: { "data-block": String(r.block), "data-seed": String(r.seed) },
      cells: [String(r.block), String(r.seed), r.record || "—", ...names.map((n) => tn("code", {}, short((r.files || {})[n])))] })), "bat-files");
  }
  // ---- the model schema of a battery representation: same diagram, its real input dimension and roles
  function groupLike(n, sep) { const s = String(Math.round(n)); return sep ? s.replace(/\B(?=(\d{3})+(?!\d))/g, sep) : s; }
  function rangeLike(xs, sep) { const a = Math.min(...xs), b = Math.max(...xs); return a === b ? groupLike(a, sep) : `${groupLike(a, sep)}–${groupLike(b, sep)}`; }
  function batArch(A0, it, role, M, rows, vid) {
    // RUN-0004's architecture drawing, keeping only what the battery's runs determine: the input dimension, the
    // panel hyperparameters of config.json and, for the MLP (the test classifier), the weights that follow from them
    // and the stored prediction of the first sample trial. Values fitted in RUN-0004 (priors, support vectors, Platt
    // maps, example probabilities of other models) are not shown; the reference models keep only their input.
    const A = JSON.parse(JSON.stringify(A0)), d = it.dims_out, S = it.sample, hid = ((M.params || {}).hidden_layer_sizes || [100])[0];
    const swap = (txt) => String(txt)
      .replace(/1(\D?)450(?:\1)201/g, (m, sep) => groupLike(d * hid + hid + hid + 1, sep))
      .replace(/1(\D?)450(?:\1)100/g, (m, sep) => groupLike((d + 1) * hid, sep))
      .replace(/14(\D?)500/g, (m, sep) => groupLike(d, sep));
    const g3 = (x) => String(Number(Number(x).toPrecision(3)));
    // Hyperparameters drawn from RUN-0004's architecture that the battery's config.json does not record: they are
    // scikit-learn defaults and are labelled as such (CHG-0024). batch_size = auto → min(200, n) uses the run's n.
    const DEF = { "activación": "activation", solver: "solver", learning_rate_init: "learning_rate_init", batch_size: "batch_size" };
    const bs = Math.min(200, it.fitted_on.n), mp = M.params || {};
    const label = (l) => String(l)
      .replace(/^(batch_size = auto → )\d+$/, (m, a) => a + bs)
      .replace(/^(activación|solver|learning_rate_init|batch_size) = .*$/, (m, k) => (DEF[k] in mp ? m : `${m} · por defecto de scikit-learn`));
    if (role !== "test") A.parts = A.parts.filter((p) => p.id === "in");
    A.parts.forEach((p) => {
      p.sub = swap(p.sub);
      p.lines = (p.lines || []).map(swap).map(label);
      if (p.desc) p.desc = swap(p.desc).replace(/min\(200, n\) = \d+/, `min(200, n) = ${bs}`);
      p.params = [];
      if (p.id === "in") {
        if (S && S.kind !== "timeseries" && p.lines.length > 1) p.lines[1] = S.kind === "matrix" ? `${S.rows.length} × ${S.cols.length} → ${d}` : `${S.rows.length} × ${S.cols.length}`;
        p.data = { ...(p.data || {}), n: d };
        p.tdesc = T("bat_in_desc", intL(d), it.id);
        p.params = role === "test" ? [["filas de entrenamiento", `${it.fitted_on.n}`, "classifier_fitted"], ["n_features", `${d}`, "representation_fitted"]] : [["n_features", `${d}`, "rep_inner_fold_fitted"]];
      }
      if (p.id === "h1" && p.data) p.data.weights = (d + 1) * hid;
      if (p.id === "opt" && p.data) p.data.total = d * hid + hid + hid + 1;
      if (p.id === "out") {
        const run = it.runs.find((r) => r.block === 1 && r.seed === 72 && r.predictions) || it.runs.find((r) => r.predictions), first = run && run.predictions ? run.predictions.rows[0] : null;
        if (first) {
          const pr = [first.p_left_button, first.p_right_button];
          p.data = { ...(p.data || {}), example: { trial: `#${String(first.trial).split("#").pop()}`, predicted: first.predicted, p: pr, classes: ["left_button", "right_button"] } };
          p.lines = p.lines.slice(0, 2).concat([`1.er ensayo de prueba: izq. ${g3(pr[0])} · der. ${g3(pr[1])}`]);
        } else { p.lines = p.lines.slice(0, 2); if (p.data) delete p.data.example; }
      }
    });
    A.hp.sub = `[models.${vid}]`;
    A.hp.lines = rows.map(([k, v]) => `${k} = ${v}`);
    A.hp.params = rows;
    A.hp.tdesc = T("bat_hp_desc");
    A.hp.keys = rows.map((r) => r[0]);
    return A;
  }
  function batSchema(it) {
    const key = `model@${it.id}`;
    if (SH.schemas[key]) return key;
    const S = JSON.parse(JSON.stringify(SH.schemas.model)), d = it.dims_out, inner = it.inner || [];
    S.nodes.forEach((n) => { if (n.id === "xtr") n.sub = `(${it.fitted_on.n}, ${d})`; if (n.id === "xte") n.sub = `(${it.n_test}, ${d})`; });
    S.variants.forEach((v) => {
      const role = roleOf(it, v.id), M = it.models[v.id];
      v.role = role;
      if (role === "notrun") { v.arch = null; v.params = {}; v.tnote = T("bat_badge_notrun"); return; }
      v.tnote = role === "test" ? T("bat_variant_test", it.seeds.join(" · ")) : T("bat_variant_ref", inner.length);
      const rows = Object.entries(M.params || {}).map(([k, x]) => [k, typeof x === "string" ? x : JSON.stringify(x), `config.json → models.${v.id}`]);
      if (M.seed_param) rows.push([M.seed_param, it.seeds.join("/"), "config.json → campaign.seeds"]);
      v.params = { build: rows };
      if (role === "reference" && inner.length) {
        const sep = (String(S.nodes.find((n) => n.id === "xtr").sub).match(/\d(\D)\d{3}/) || [])[1] || "";
        v.subs = { ...(v.subs || {}), xtr: `(${rangeLike(inner.map((f) => f.n_fit), sep)}, ${d})`, xte: `(${rangeLike(inner.map((f) => f.n_scored), sep)}, ${d})` };
      }
      if (v.arch) v.arch = batArch(v.arch, it, role, M, rows, v.id);
    });
    SH.schemas[key] = S;
    return key;
  }
  function batSchemaVisual(it, sid, focus) {
    const ref = batSchema(it);
    VKEY = `${sid}#bat#${it.id}`;
    const el = schemaVisual({ kind: "schema", side: "out", title: "Arquitectura del modelado de una unidad", ref, focus, variant: "mlp" }, D.steps[sid]);
    VKEY = null;
    if (el) el.dataset.rep = it.id;
    return el;
  }
  // ---- what the battery did in each step of blocks 3–5
  function batPanel(sid) {
    const it = REP.items[state.rep], blk = D.steps[sid].block, kids = [];
    const metricBlock = blk === "eval" || blk === "res";
    if (metricBlock) kids.push(prelimNote());
    const sec = (title, helpKey, body) => kids.push(rvSection(title, helpKey, body));
    switch (sid) {
      case "t1": case "v5": sec(T("bat_units_title"), "bat_units", unitsGrid(it)); break;
      case "t3": sec(T("sec_shapes"), "rep_shapes", [shapeChain(it), goStep(BAT_STEP, T("bat_go_rep"))]); break;
      case "t4": sec(T("bat_models_title"), "rep_models", [batSchemaVisual(it, sid, "build"), add(h("div", { class: "mgrid" }), predictorCard(it), referenceCard(it))]); break;
      case "t5": sec(T("bat_fit_title"), "rep_models", [batSchemaVisual(it, sid, "fit"), fitTable(it)]); break;
      case "t7": sec(T("bat_pred_title"), "bat_pred", [batSchemaVisual(it, sid, "pred"), predTable(it)]); break;
      case "t9": sec(T("bat_predfile_title"), "bat_pred", [predFileTable(it), predTable(it)]); break;
      case "v1": sec(T("bat_predfile_title"), "bat_pred", [predFileTable(it)]); break;
      case "v2": sec(T("bat_labels_title"), "bat_pred", [labelsTable(it)]); break;
      case "v3": sec(T("bat_acc_title"), "m_accept_all", [accTable(it), tn("p", { class: "legend small" }, T("bat_not_computed"))]); break;
      case "v4": sec(T("bat_checks_title"), "rep_code", [repChecks(it), codeTable(it)]); break;
      case "r1": sec(T("runs_title"), "bat_units", [runsTable(it)]); break;
      case "r2": sec(T("sec_metrics"), "rep_metrics", metricsBlock(it)); break;
      case "r4": sec(T("bat_diff_title"), "bat_diff", [add(h("div", { class: "mgrid" }), predictorCard(it), referenceCard(it)), innerTable(it)]); break;
      case "r6": sec(T("bat_files_title"), "bat_files", [filesTable(it)]); break;
      default: break;
    }
    if (metricBlock) kids.push(cmpButton());
    return kids.length ? add(h("div", { class: "bat-panel", "data-rep": it.id, "data-step": sid }), kids) : null;
  }
  // ---- block 2's representation step: what the selected representation does to the z-scored block
  function repStep(box) {
    const id = state.rep, it = REP.items[id], S = it.sample;
    box.dataset.rep = id;
    box.appendChild(add(h("div", { class: "bat-lead rep", translate: "no" }),
      add(h("div", { class: "bat-lead-head" }), tn("span", { class: "rep-chip big", style: `--c:${repColor(id)}` }, id), tn("b", {}, repName(id)),
        tn("span", { class: `tag ${it.status === "approved" ? "ok" : "warn"}` }, `${T("m_status")}: ${statusTxt(it)}`),
        it.experimental ? tn("span", { class: "tag exp" }, T("experimental")) : null, helpBtn("rep_selector")),
      tn("p", {}, repBody(id))));
    if (!isBattery()) box.appendChild(add(h("div", { class: "bat-tag", role: "note", translate: "no" }), tn("span", {}, T("p10_p01_note")), goStep("t3", T("p10_go_t3"))));
    { const cn = campaignNote("p10"); if (cn) box.appendChild(cn); } // CHG-0030
    { const ig = repInfographic("p10"); if (ig) box.appendChild(rvSection(T("ig_title"), "rep_ig", [ig])); } // CHG-0044
    box.appendChild(rvSection(T("sec_input"), "rep_input", [tn("p", {}, T("input_body", it.dims_in[0], it.dims_in[1], intL(it.fitted_on.n), intL(it.n_test)))]));
    box.appendChild(rvSection(T("sec_steps"), "rep_steps", stepsList(it)));
    { const wa = windowAnim(); if (wa) box.appendChild(rvSection(T("win_title"), "win_anim", [wa])); }
    box.appendChild(rvSection(T("sec_shapes"), "rep_shapes", [shapeChain(it)]));
    box.appendChild(rvSection(T("sec_sample", S ? S.trials.length : 0), "rep_sample", [sampleBlock(it)]));
    box.appendChild(drawer("code-drawer", T("code_title"), T("bat_code_hint", (it.code_items || []).length), "code", (it.code_items || []).map((c) => codeBlock(c, c.label)), '<span class="dr-icon" aria-hidden="true">{ }</span>'));
    box.appendChild(auditDrawer([codeTable(it), repChecks(it), tn("h3", {}, T("runs_title")), runsTable(it),
      tn("p", { class: "legend small" }, T("planned", (REP.planned.blocks || []).length, (REP.planned.seeds || []).length, (REP.authorised_blocks || []).join(", "), REP.n_runs))]));
    const rd = refsDrawer(XREFS[`rep:${id}`], `rep:${id}`);
    if (rd) box.appendChild(rd);
  }

  function renderRepSelect() {
    const wrap = $("#rep-wrap");
    // the profile decides: a dataset with one representation, or without the filter campaign, has no selector (CHG-0032)
    if (!REP || altDs() || !filterOn() || (dsProfile() && dsProfile().available_representations.length < 2)) { wrap.hidden = true; return; } // CHG-0034: BCI III has its own chips
    wrap.hidden = false;
    $("#rep-label").textContent = T("rep_label");
    const sel = $("#rep-select");
    sel.innerHTML = "";
    REP.order.forEach((id) => sel.appendChild(h("option", { value: id }, esc(`${id} · ${repName(id)}`))));
    sel.value = state.rep;
    const hb = $("#rep-wrap button.help");
    if (hb) hb.remove();
    withHelp(wrap, "rep_selector");
    // CHG-0047: in the Pressing results view the aggregates combine three seeds and several representations
    const na = state.view === PR_VIEW, nb = $("#rep-wrap .ctl-na-badge");
    if (nb) nb.remove();
    sel.disabled = na;
    wrap.classList.toggle("ctl-na", na);
    if (na) { sel.setAttribute("aria-describedby", "rep-na"); wrap.appendChild(tn("span", { class: "ctl-na-badge", id: "rep-na", title: T("pr_na_controls") }, T("pr_na_short"))); } else sel.removeAttribute("aria-describedby");
  }
  function renderHeader() {
    // the study title of the Master Plan (CHG-0026); "Pipeline v2 · EXP-0002" and the run go to the secondary line
    $("#title").textContent = T("app_title");
    $("#title").title = T("nav_home_link");
    $("#subtitle").textContent = fordDs() ? T("fd_subtitle", FD.record, FD.report, META.anonymous ? T("build_anon") : T("build_local"))
      : bciDs() ? T("bc_subtitle", BC.record, BC.report, META.anonymous ? T("build_anon") : T("build_local"))
      : synthDs() ? T("sy_subtitle", SY.record, SY.report, META.anonymous ? T("build_anon") : T("build_local"))
      : T("subtitle", META.run_id, META.anonymous ? T("build_anon") : T("build_local"), META.title);
    $("#subtitle").title = $("#subtitle").textContent; // one line in the compact header (CHG-0027); the full text on hover
  }

  // ------------------------------------------------------------------ debug (local build only)
  function renderDebug() {
    const sec = $("#debug-view");
    sec.hidden = !state.debug || !D.debug;
    if (sec.hidden) return;
    sec.innerHTML = "";
    const G = D.debug;
    const card = h("div", { class: "card" });
    add(card, h("h2", {}, "Recorrido corto de depuración: del comando a la extracción"),
      h("p", {}, md("Configuración de comprobación, una sola grabación, parada tras `extract`. Vacía antes la caché para que la ventana se lea del EDF.")));
    const t = h("table");
    t.innerHTML = "<thead><tr><th>#</th><th>Línea</th><th>Condición</th><th>Mira</th><th>Valor esperado</th></tr></thead>";
    const tb = h("tbody");
    G.breakpoints.forEach((b, k) => {
      const tr = h("tr", { class: "bp" });
      tr.appendChild(h("td", {}, String(k + 1)));
      tr.appendChild(add(h("td"), h("code", {}, esc(`${b.ref.file.split("/").pop()}:${b.ref.line}`)), codeActions(b.ref, b.ref.abs ? `${b.ref.abs}:${b.ref.line}` : b.ref.file)));
      tr.appendChild(h("td", {}, md("`" + b.cond + "`")));
      tr.appendChild(h("td", {}, md(b.look.split(" · ").map((x) => "`" + x + "`").join(" · "))));
      tr.appendChild(h("td", {}, md(b.expect.split(" · ").map((x) => "`" + x + "`").join(" · "))));
      tb.appendChild(tr);
    });
    t.appendChild(tb);
    add(card, add(h("div", { class: "table-wrap" }), t), noteBlock({ text: G.command }),
      more("Entrada para launch.json del editor", [noteBlock({ text: JSON.stringify(G.launch, null, 2) })]),
      G.expected ? more("Salida esperada (run.log real de la comprobación)", [noteBlock({ text: G.expected })], true) : null,
      G.guide ? add(h("p", {}, md("Guía escrita completa:")), noteBlock({ text: G.guide })) : null);
    sec.appendChild(card);
  }

  // ------------------------------------------------------------------ search (Ctrl+K)
  const inAll = (t) => { // the text plus its translations, so a search works in any language
    const keep = LANG, out = [t];
    for (const [l] of LANGS) if (l !== "es") { LANG = l; out.push(trString(t)); }
    LANG = keep;
    return [...new Set(out)].join(" ");
  };
  const INDEX = Object.values(D.steps).map((st) => {
    const funcs = [st.main.func, st.main.label, ...st.deps.map((d) => d.item.func)].filter(Boolean);
    const files = [st.main.file, ...st.deps.map((d) => d.item.file || d.item.kind)].filter(Boolean);
    return { id: st.id, title: norm(inAll(st.title)), funcs: norm(funcs.join(" ")), files: norm(files.join(" ")),
      labels: norm(st.deps.map((d) => d.label).join(" ") + " " + st.path + " " + blockOf[st.block].title + " " +
        stepVisuals(st).map((v) => `${KIND_LABEL[v.kind]} ${v.kind} ${v.title || ""} ${v.source || ""}`).join(" ")),
      audit: norm(inAll(st.audit || "") + " " + st.checks.map((c) => c.text).join(" ")), summary: norm(inAll(st.summary)), funcList: [...new Set(funcs)], fileList: [...new Set(files)] };
  });
  function searchSteps(q) {
    const toks = norm(q).split(/\s+/).filter(Boolean);
    if (!toks.length) return ORDER.map((id) => ({ id, score: 0 }));
    const out = [];
    for (const e of INDEX) {
      let score = 0, all = true;
      for (const t of toks) {
        const sc = (e.title.includes(t) ? 6 : 0) + (e.funcs.includes(t) ? 5 : 0) + (e.files.includes(t) ? 4 : 0) + (e.audit.includes(t) ? 3 : 0) + (e.labels.includes(t) ? 2 : 0) + (e.summary.includes(t) ? 1 : 0);
        if (!sc) { all = false; break; }
        score += sc;
      }
      if (all) out.push({ id: e.id, score });
    }
    return out.sort((a, b) => b.score - a.score || ORDER.indexOf(a.id) - ORDER.indexOf(b.id));
  }
  let sel = 0, results = [];
  function renderResults() {
    const q = $("#search-input").value;
    results = [...prSearch(q).map((n) => ({ pr: n })), ...searchSteps(q)].slice(0, 12); // CHG-0047: the sections of the Pressing results view first
    sel = Math.min(sel, Math.max(0, results.length - 1));
    const ul = $("#search-results");
    ul.innerHTML = "";
    if (!results.length) { ul.appendChild(h("li", { class: "empty" }, "Sin resultados")); return; }
    const toks = norm(q).split(/\s+/).filter(Boolean);
    results.forEach((r, i) => {
      if (r.pr) {
        const li = h("li", { role: "option", id: `sr-pr${r.pr}`, "aria-selected": String(i === sel), class: i === sel ? "sel" : "", "data-pr-sec": String(r.pr), translate: "no",
          on: { click: () => { closeSearch(); openPr(r.pr); }, pointermove: () => { if (sel !== i) { sel = i; renderResults(); } } } });
        li.innerHTML = `<span class="sr-title">${esc(T("pr_title"))}</span><span class="sr-where">${esc(T("pr_search_where", r.pr, T(`pr_s${r.pr}_t`)))}</span>`;
        ul.appendChild(li);
        return;
      }
      const st = D.steps[r.id], e = INDEX.find((x) => x.id === r.id);
      const hits = [...e.funcList, ...e.fileList].filter((f) => toks.some((t) => norm(f).includes(t))).slice(0, 3);
      const li = h("li", { role: "option", id: `sr-${r.id}`, "aria-selected": String(i === sel), class: i === sel ? "sel" : "", "data-step": r.id,
        on: { click: () => { closeSearch(); selectStep(r.id, { from: "search" }); }, pointermove: () => { if (sel !== i) { sel = i; renderResults(); } } } });
      li.innerHTML = `<span class="sr-title">${st.audit ? '<span class="sr-shield" title="paso crítico">◆</span>' : ""}${esc(st.title)}</span>` +
        `<span class="sr-where">${esc(blockOf[st.block].title)} › ${esc(st.path)}</span>` + (hits.length ? `<span class="sr-hit">${hits.map((x) => `<code>${esc(x)}</code>`).join(" ")}</span>` : "");
      ul.appendChild(li);
    });
    $("#search-input").setAttribute("aria-activedescendant", results[sel] ? (results[sel].pr ? `sr-pr${results[sel].pr}` : `sr-${results[sel].id}`) : "");
  }
  function openSearch() { $("#search").hidden = false; const i = $("#search-input"); i.value = ""; sel = 0; renderResults(); i.focus(); }
  function closeSearch() { $("#search").hidden = true; }
  $("#search-btn").addEventListener("click", openSearch);
  $("#title").addEventListener("click", (e) => { e.preventDefault(); if ($("#hs-modal")) closeHs(true); overview(); }); // CHG-0028
  $("#search").addEventListener("click", (e) => { if (e.target.id === "search") closeSearch(); });
  $("#search-input").addEventListener("input", () => { sel = 0; renderResults(); });
  $("#search-input").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(results.length - 1, sel + 1); renderResults(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); renderResults(); }
    else if (e.key === "Enter" && results[sel]) { e.preventDefault(); const r = results[sel]; closeSearch(); if (r.pr) openPr(r.pr); else selectStep(r.id, { from: "search" }); }
    else if (e.key === "Escape") { e.preventDefault(); closeSearch(); }
  });

  // ------------------------------------------------------------------ navigation
  function render() {
    mounted.length = 0;
    hideTip();
    hideHelp();
    if (altDs() && (state.step || state.block || state.view || state.elem || state.debug)) state.ds = DS.default; // a page of ds006890 (search, a link): back to it
    $("#map").hidden = state.debug || !!state.view;
    if (state.elem) state.lastElem = state.elem;
    else if (!state.view && !state.debug) state.lastTour = { block: state.block, step: state.step };
    renderHeader();
    renderDsSelect();
    renderRepSelect();
    renderNav();
    renderHome();
    renderMap();
    renderIntegrity();
    renderRepView();
    renderCrumbs();
    renderRouteBar();
    renderDetail();
    renderDebug();
    renderDsView();
    if (altDs()) for (const id of ["#home", "#frontis", "#map", "#integrity", "#detail", "#rep-view", "#debug-view", "#crumbs", "#routebar"]) {
      const e = $(id); e.hidden = true; if (id === "#detail" || id === "#rep-view" || id === "#home") e.innerHTML = "";
    }
    writeHash();
    stickyHeights();
  }
  function overview() { state.block = null; state.step = null; state.debug = false; state.view = null; state.elem = null; state.back = null; state.sb = "home"; render(); window.scrollTo(0, 0); }
  function openBlock(id) { state.block = id; state.step = null; state.debug = false; state.view = null; state.elem = null; state.back = null; render(); }
  function openRep(id) { state.rep = id; state.route = null; selectStep(BAT_STEP); window.scrollTo(0, 0); }
  function openView(v) { if (v === PR_VIEW && state.view !== PR_VIEW) prEnter(); state.view = v; state.block = null; state.step = null; state.debug = false; state.route = null; state.elem = null; state.back = null; render(); window.scrollTo(0, 0); }
  function openCmp() { openView("cmp"); }
  function selectStep(id, opts = {}) {
    state.step = id; state.block = D.steps[id].block; state.debug = false; state.view = null; state.elem = null; state.back = opts.back || null;
    if (state.route && opts.from !== "route") {
      const r = D.routes.find((x) => x.id === state.route);
      const k = r.steps.indexOf(id);
      if (k >= 0) state.ri = k;
    }
    render();
    if (window.__selftest || !opts.from) return;
    if (opts.y !== undefined) window.scrollTo(0, opts.y); // back from a sheet of the elements: where the reader left the step
    else { const d = $("#detail"); if (d.scrollIntoView) d.scrollIntoView({ block: "start", behavior: "smooth" }); }
  }
  function startRoute(id) {
    state.route = id; state.ri = 0;
    $("#routes-menu").hidden = true; $("#routes-btn").setAttribute("aria-expanded", "false");
    selectStep(D.routes.find((r) => r.id === id).steps[0], { from: "route" });
  }
  function routeGo(i) {
    const r = D.routes.find((x) => x.id === state.route);
    state.ri = Math.max(0, Math.min(r.steps.length - 1, i));
    selectStep(r.steps[state.ri], { from: "route" });
  }
  function writeHash() {
    const p = new URLSearchParams();
    if (state.debug) p.set("v", "debug");
    else if (state.view) p.set("v", state.view);
    const prv = state.view === PR_VIEW; // CHG-0047: the view does not depend on the representation or the seed
    if (prv && prCur() > 1) p.set("pr", String(prCur())); // CHG-0051: a direct link to a section
    if (prv && prCur() === 4 && PRA.scene > 0) p.set("an", String(PRA.scene + 1)); // … and to a scene of the animation
    if (REP && state.rep && !prv) p.set("rep", state.rep);
    if (BC && BC.battery && state.seed && state.seed !== 47 && !prv) p.set("seed", String(state.seed)); // CHG-0034
    if (DS && state.ds && state.ds !== DS.default) { p.set("ds", state.ds); if (state.sb !== "home") p.set("sb", state.sb); if (state.sc !== "signal") p.set("case", state.sc); }
    if (state.block) p.set("b", state.block);
    if (state.step) p.set("s", state.step);
    if (state.route) { p.set("r", state.route); p.set("i", String(state.ri + 1)); }
    if (state.elem && !state.block && !state.step && !state.view && !state.debug) p.set("elem", state.elem);
    if (state.hs && !state.block && !state.step && !state.view && !state.debug) p.set("hs", state.hs);
    p.set("lang", LANG);
    const hash = p.toString();
    writeHash.last = hash; // what the address bar should show (browsers throttle replaceState under heavy use)
    try { history.replaceState(null, "", hash ? `#${hash}` : location.pathname + location.search); } catch (e) { /* file:// in some browsers */ }
  }
  function readHash(raw = location.hash) {
    const p = new URLSearchParams(String(raw).replace(/^#/, ""));
    state.debug = p.get("v") === "debug" && !!D.debug;
    state.view = VIEWS.includes(p.get("v")) ? p.get("v") : null;
    if (state.view === PR_VIEW) { const q = parseInt(p.get("pr"), 10), a = parseInt(p.get("an"), 10); state.prCur = q >= 1 && q <= 9 ? q : 1; state.prAn = state.prCur === 4 && a >= 1 && a <= 7 ? a : 0; }
    state.rep = REP && REP.items[p.get("rep")] ? p.get("rep") : (state.rep || (REP ? REP.order[0] : null));
    { const sq = parseInt(p.get("seed"), 10); state.seed = [47, 72, 122].includes(sq) ? sq : 47; } // CHG-0034
    const dsq = p.get("ds"); // CHG-0033: #ds=pressing names ds006890
    state.ds = DS && DS.items[dsq] ? dsq : DS && DS.aliases && DS.aliases[dsq] ? DS.aliases[dsq] : (DS ? DS.default : null);
    state.sb = SY_PAGES.includes(p.get("sb")) ? p.get("sb") : "home";
    state.sc = SY && ["signal", "null"].includes(p.get("case")) && SY.cases[p.get("case")] ? p.get("case") : "signal"; // "null" is a case name, and SY.cases[null] would find it
    state.block = blockOf[p.get("b")] ? p.get("b") : null;
    state.step = D.steps[p.get("s")] ? p.get("s") : null;
    if (REP && p.get("v") === "rep" && !state.step) state.step = BAT_STEP; // the old separate view: now the representation step of block 2
    if (state.step) state.block = D.steps[state.step].block;
    const r = D.routes.find((x) => x.id === p.get("r"));
    state.route = r ? r.id : null;
    state.ri = r ? Math.max(0, Math.min(r.steps.length - 1, (parseInt(p.get("i"), 10) || 1) - 1)) : 0;
    state.elem = ELEMS.includes(p.get("elem")) && !state.block && !state.step && !state.view ? p.get("elem") : null;
    state.hs = HS.includes(p.get("hs")) && !state.block && !state.step && !state.view ? p.get("hs") : null;
    const cmpQ = p.get("v") === "cmp" || p.get("elem") === "comparar" || p.get("elem") === "cmp";
    if (DS && state.ds !== DS.default) { // CHG-0033: a link to a sheet of the elements or to the comparison, on another dataset, opens that dataset's page
      const pg = cmpQ ? "cmp" : ELEM_PAGE[p.get("elem")];
      if (pg && !p.get("sb")) state.sb = pg;
      if (pg) { state.elem = null; state.view = null; }
    } else if (cmpQ && REP && filterOn() && !state.block && !state.step) { state.view = "cmp"; state.elem = null; }
    if (LOCALE[p.get("lang")] && p.get("lang") !== LANG) setLang(p.get("lang"), false);
  }

  // ------------------------------------------------------------------ theme
  const THEMES = ["auto", "light", "dark"];
  function applyTheme(t) {
    if (t === "auto") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
    $("#theme-btn").title = `Tema: ${t === "auto" ? "automático" : t === "light" ? "claro" : "oscuro"}`;
    themedImages();
  }
  try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", themedImages); } catch (e) { /* old browsers */ }
  let theme = "auto";
  try { theme = localStorage.getItem("viewer-theme") || "auto"; } catch (e) { theme = "auto"; }
  applyTheme(theme);
  $("#theme-btn").addEventListener("click", () => {
    theme = THEMES[(THEMES.indexOf(theme) + 1) % THEMES.length];
    try { localStorage.setItem("viewer-theme", theme); } catch (e) { /* storage unavailable */ }
    applyTheme(theme);
    mounted.forEach((m) => { if (m.host.isConnected) { m.host.innerHTML = ""; m.host.appendChild(m.draw(Math.max(280, m.host.clientWidth))); } });
  });

  // ------------------------------------------------------------------ language switcher
  const LS = $("#lang-switch");
  LANGS.forEach(([l, name]) => LS.appendChild(h("button", { type: "button", class: "lang-btn", "data-lang": l, lang: l, "aria-pressed": "false", on: { click: () => setLang(l, true) } }, esc(name))));
  const TITLE_ES = `${META.title} · visor forense`;
  // ------------------------------------------------------------------ CHG-0043: affordance, what can be clicked
  // One pass over every inserted node, so no builder has to remember it: the HTML controls that do not look like buttons
  // (cards, rows, drawers, pills, stage buttons) get .is-clickable (amber frame, ✦ in the corner); every clickable group of
  // an SVG gets a small ✦ on the top-right corner of its box (its first <rect>, read from its attributes, so it also works
  // while the figure is hidden), and its figure gets the label «✦ interactive figure» above its top-right corner.
  const AFF_HTML = ".rep-card, .pr-home-card, tr.cmp-row, tr.acc-row, .prep-st, .chip, .chain-step, .sc, .bt-day, button.bt-head, details > summary";
  const AFF_SVG = ".fblock, .node, .snode, .cev.haswin, .hday, .hcard-head, .apart, .ig-card";
  const AFF_TAG_SVG = "aff_svg";
  const affTag = (key) => add(tn("div", { class: "aff-tag", "data-k": key, "aria-hidden": "true" }), tn("b", {}, "✦"), tn("span", {}, ` ${T(key)}`));
  function affPin(g) {
    if (g.querySelector(":scope > .aff-pin")) return;
    const r = g.querySelector(":scope > rect");
    if (!r) return;
    const x = +r.getAttribute("x") || 0, y = +r.getAttribute("y") || 0, w = +r.getAttribute("width") || 0;
    const k = Math.min(6, w / 2), cx = x + w - k, cy = y + k, a = 4.2, b = 1.1; // a four-pointed star, like ✦
    g.classList.add("aff-g");
    g.appendChild(s("path", { class: "aff-pin", "aria-hidden": "true",
      d: `M${cx},${cy - a} L${cx + b},${cy - b} L${cx + a},${cy} L${cx + b},${cy + b} L${cx},${cy + a} L${cx - b},${cy + b} L${cx - a},${cy} L${cx - b},${cy - b} Z` }));
    const svg = g.ownerSVGElement, prev = svg && svg.previousElementSibling;
    if (svg && svg.parentNode && !(prev && prev.classList.contains("aff-tag"))) svg.parentNode.insertBefore(affTag(AFF_TAG_SVG), svg);
  }
  function affMark(root) {
    const all = (sel) => (root.matches(sel) ? [root] : []).concat([...root.querySelectorAll(sel)]);
    all(AFF_HTML).forEach((e) => e.classList.add("is-clickable"));
    all(AFF_SVG).forEach(affPin);
  }
  function affHandle(recs) {
    for (const r of recs) for (const n of r.addedNodes) if (n.nodeType === 1 && n.isConnected) affMark(n);
    // a label whose figure was redrawn elsewhere or removed goes with it
    for (const t of $$(".aff-tag:not(.aff-plate)")) { const nx = t.nextElementSibling; if (!nx || !nx.matches("svg") || !nx.querySelector(".aff-pin")) t.remove(); }
  }
  const affObs = typeof MutationObserver === "function" ? new MutationObserver(affHandle) : null;
  const affFlush = () => { if (affObs) affHandle(affObs.takeRecords()); };
  const affRelabel = () => $$(".aff-tag").forEach((t) => { t.lastChild.textContent = ` ${T(t.dataset.k)}`; });
  function setLang(l, redraw) {
    if (!LOCALE[l]) l = "es";
    if (i18nObs) i18nHandle(i18nObs.takeRecords()); // finish what is pending in the old language
    const y = window.scrollY;
    restoreTree(document.body);
    LANG = l;
    document.documentElement.lang = l;
    try { localStorage.setItem("viewer-lang", l); } catch (e) { /* storage unavailable (file:// in some browsers) */ }
    $$(".lang-btn", LS).forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.lang === l)));
    LS.setAttribute("aria-label", LANG_LABEL[l]);
    if (redraw) { hideTip(); keepingUi = true; try { render(); } finally { keepingUi = false; } }
    affFlush(); affRelabel();
    if (i18nObs) i18nObs.takeRecords();
    trTree(document.body);
    if (i18nObs) i18nObs.takeRecords();
    if (!window.__selftest || !/SELFTEST/.test(document.title)) document.title = trString(TITLE_ES);
    if (redraw && !window.__selftest) window.scrollTo(0, y);
  }
  let LANG0 = META.default_lang || "es";
  try { LANG0 = localStorage.getItem("viewer-lang") || LANG0; } catch (e) { /* storage unavailable */ }
  { const hl = new URLSearchParams(location.hash.replace(/^#/, "")).get("lang"); if (LOCALE[hl]) LANG0 = hl; }

  // ------------------------------------------------------------------ wiring
  document.title = TITLE_ES;
  if (REP) $("#rep-select").addEventListener("change", (e) => { state.rep = e.target.value; render(); });
  if (DS) $("#ds-select").addEventListener("change", (e) => setDs(e.target.value));
  $("#foot").innerHTML = `Generado por <code>build_viewer_data.py</code> el ${esc(META.built)}: ${META.n_refs} fragmentos de código localizados por ancla dentro de su función, ` +
    `${META.n_checks} comprobaciones recalculadas desde los artefactos del run y un SHA-256 por archivo del pipeline. Las micro-trazas muestran valores reales de ${META.samples && META.samples.train_trials ? META.samples.train_trials.length : 0} ensayos de muestra; el resto son agregados.`;
  if (D.debug) $("#debug-btn").hidden = false;
  const menu = $("#routes-menu");
  D.routes.forEach((r) => menu.appendChild(h("button", { type: "button", "data-route-id": r.id, on: { click: () => startRoute(r.id) } },
    `${esc(r.title)}<small>${r.steps.length} pasos: ${esc(D.steps[r.steps[0]].title)} → ${esc(D.steps[r.steps[r.steps.length - 1]].title)}</small>`)));
  $("#routes-btn").addEventListener("click", (e) => {
    e.stopPropagation();
    menu.hidden = !menu.hidden;
    $("#routes-btn").setAttribute("aria-expanded", String(!menu.hidden));
  });
  document.addEventListener("click", (e) => { if (!menu.hidden && !menu.contains(e.target)) { menu.hidden = true; $("#routes-btn").setAttribute("aria-expanded", "false"); } });
  $("#debug-btn").addEventListener("click", () => { state.debug = true; state.block = null; state.step = null; state.view = null; render(); });
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); if ($("#search").hidden) openSearch(); else closeSearch(); return; }
    if (e.target.closest("input, textarea, select")) return;
    // CHG-0028: Alt + ← / → walks the linear order (the foot bar's buttons); plain arrows keep scrolling tables and schemas
    if (e.altKey && (e.key === "ArrowRight" || e.key === "ArrowLeft")) {
      const b = $(`#sheet .tour.foot [data-tour="${e.key === "ArrowRight" ? "next" : "prev"}"]`);
      if (b && $("#search").hidden && !$("#hs-modal")) { e.preventDefault(); b.click(); }
      return;
    }
    if (e.key === "/" && $("#search").hidden) { e.preventDefault(); openSearch(); return; }
    if (e.key === "Escape" && !pop.hidden) { hideHelp(); return; }
    if (e.key === "Escape") { if (!$("#search").hidden) closeSearch(); else if (!menu.hidden) menu.hidden = true; else if (state.step) openBlock(state.block); else overview(); }
    if (state.view === PR_VIEW && PR && !e.altKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowRight" || e.key === "ArrowLeft") && $("#search").hidden && !e.target.closest("[role=tab]")) { e.preventDefault(); prStep(e.key === "ArrowRight" ? 1 : -1); return; } // CHG-0051
    if (state.route && e.key === "ArrowRight" && !e.target.closest("[role=tab]")) routeGo(state.ri + 1);
    if (state.route && e.key === "ArrowLeft" && !e.target.closest("[role=tab]")) routeGo(state.ri - 1);
  });
  // the sticky stack: header, navigation bar (CHG-0028) and the step groups of the open block; the inspector sits below it
  function stickyHeights() {
    const px = (el) => `${el ? Math.ceil(el.getBoundingClientRect().height) : 0}px`, r = document.documentElement.style;
    r.setProperty("--head-h", px($(".top")));
    r.setProperty("--nav-h", px($("#nav")));
    r.setProperty("--bar-h", px($("#map .stepbar")));
  }
  try { const ro = new ResizeObserver(stickyHeights); ro.observe($(".top")); ro.observe($("#nav")); } catch (e) { /* old browsers */ }
  stickyHeights();
  let rz;
  window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => mounted.forEach((m) => { if (m.host.isConnected) { m.host.innerHTML = ""; m.host.appendChild(m.draw(Math.max(280, m.host.clientWidth))); } }), 120); });
  window.addEventListener("hashchange", () => { readHash(); render(); if (state.hs && !$("#hs-modal")) openHs(state.hs); });
  if (i18nObs) i18nObs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: T_ATTRS });
  if (affObs) affObs.observe(document.body, { subtree: true, childList: true });
  affMark(document.body);
  readHash();
  setLang(/[?&]selftest\b/.test(location.search) ? "es" : LANG0, false);
  render();
  i18nFlush();
  if (state.hs && !/[?&]selftest\b/.test(location.search)) openHs(state.hs);
  if (state.elem && !/[?&]selftest\b/.test(location.search)) requestAnimationFrame(() => { const p = $("#elems"); if (p && p.scrollIntoView) p.scrollIntoView({ block: "start" }); });

  // ------------------------------------------------------------------ self-test (?selftest): expectations derived from the data
  if (/[?&]selftest\b/.test(location.search)) {
    window.__selftest = true;
    const problems = [];
    const counts2 = { viewport: document.documentElement.clientWidth, blocks: 0, steps: 0, deps_opened: 0, gotos: 0, charts: 0, checks_rendered: 0, routes: {}, search: 0,
      visuals: 0, kinds: {}, schema_nodes: 0, schema_variants: 0, heatmaps: 0, waveforms: 0, figures_loaded: 0, windows_opened: 0, chain_stages: 0, hier_folds: 0, hier_days_opened: 0, theme_swaps: 0, tree_nodes: 0, tree_days_opened: 0, arch_models: 0, arch_parts: 0, helps: 0, rep_views: 0, rep_cells: 0, rep_checks: 0, bib_cards: 0, mp_items: 0 };
    const expect = (ok, msg) => { if (!ok) problems.push(msg); };
    const click = (el, what) => { expect(!!el, `missing: ${what}`); if (el) el.dispatchEvent(new MouseEvent("click", { bubbles: true })); };
    const flush = () => mounted.forEach((m) => { if (m.host.isConnected && !m.host.firstChild) { m.host.appendChild(m.draw(Math.max(280, m.host.clientWidth))); } });
    const seenOverflow = new Set();
    const seenAff = new Set();
    function affCheck(where) { // CHG-0043: every clickable is marked, every clickable figure is labelled, in the reading language
      affFlush();
      const once = (ok, key, msg) => { if (!ok && !seenAff.has(key)) { seenAff.add(key); expect(false, `${where}: ${msg}`); } };
      for (const e of $$(AFF_HTML)) once(e.classList.contains("is-clickable"), `h:${e.className}`, `affordance: ${e.tagName.toLowerCase()}.${e.className} not marked`);
      for (const g of $$(AFF_SVG)) {
        if (!g.querySelector(":scope > rect")) continue;
        const svg = g.ownerSVGElement, prev = svg && svg.previousElementSibling;
        once(!!g.querySelector(":scope > .aff-pin"), `p:${g.getAttribute("class")}`, `affordance: ${g.getAttribute("class")} without its ✦`);
        once(!!prev && prev.classList.contains("aff-tag"), `t:${g.getAttribute("class")}`, `affordance: the figure of ${g.getAttribute("class")} without its label`);
      }
      for (const t of $$(".aff-tag")) once(t.textContent === `✦ ${T(t.dataset.k)}`, `l:${LANG}:${t.dataset.k}`, `affordance: label «${t.textContent}» not in ${LANG}`);
      once($("#frontis").hidden || !!$("#home > .aff-tag.aff-plate"), "plate", "affordance: the frontispiece without its label");
      for (const t of $$(".aff-tag")) { // the label is not covered by a help button (lanes, inputs, checks)
        const box = t.closest(".lanes-wrap, .io-wrap, .checks-wrap, .stat, .sha-row"), hb = box && $(":scope > button.help", box), a = t.getBoundingClientRect(), b = hb && hb.getBoundingClientRect();
        once(!b || !b.width || !a.width || b.left >= a.right - 1 || b.bottom <= a.top || b.top >= a.bottom || [...t.children].every((c) => c.getBoundingClientRect().right <= b.left + 1), `hb:${box && box.className}`, `affordance: a help button covers the label in ${box && box.className}`);
      }
      once($("#home").hidden || !!$("#home .aff-legend .aff-key"), "legend", "affordance: the home page without its key");
      once($$(".elem-card.is-clickable, .card:not(.rep-card).is-clickable, .ref-card.is-clickable").length === 0, "static", "affordance: a descriptive card marked as clickable");
    }
    function overflow(where) { // no element may stick out of the viewport horizontally (phone widths included)
      affCheck(where);
      const vw = document.documentElement.clientWidth;
      for (const el of $$("body *")) {
        if (el.closest("[hidden], .table-wrap, .schema-scroll, pre, .tooltip, #selftest-result")) continue;
        const r = el.getBoundingClientRect();
        if (r.width && r.right > vw + 1 && !(el.parentElement && el.parentElement.getBoundingClientRect().right > vw + 1)) {
          const key = `${el.tagName.toLowerCase()}.${(el.getAttribute("class") || "").split(" ")[0]}`;
          if (!seenOverflow.has(key)) { seenOverflow.add(key); expect(false, `${where}: ${key} «${(el.textContent || "").trim().slice(0, 50)}» sobresale ${Math.round(r.right - vw)} px (viewport ${vw})`); }
        }
      }
    }
    const hoverAll = (root, after) => { // tooltips are built on hover: visit them (harvest and language passes)
      for (const el of $$("svg g, svg rect, svg circle, svg path", root).filter((x) => !x.closest(".ig-svg")).slice(0, 500)) { // CHG-0044: the plate has no tooltips
        const r = el.getBoundingClientRect();
        el.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
        if (after && !tip.hidden) after();
      }
      hideTip();
    };
    click($('.lang-btn[data-lang="es"]'), "language es");
    overview(); flush();
    if (HARVEST) hoverAll($("#map"));
    counts2.blocks = $$("#map .fblock").length;
    expect(counts2.blocks === D.blocks.length, `overview: ${counts2.blocks} blocks, expected ${D.blocks.length}`);
    expect($$("#map .flow-arrow").length === D.blocks.length - 1, "overview: arrows between blocks");
    expect($("#detail").hidden && !$("#integrity").hidden, "overview: integrity card, no detail");
    overflow("overview");
    { // CHG-0025: frontispiece, pen strokes and the WCAG contrast of the theme tokens (parchment and sepia plate)
      const fr = $("#frontis"), im = $("#frontis img");
      expect(!fr.hidden && !$("#home").hidden, "overview: frontispiece shown with the home page");
      for (const t of ["dark", "light"]) {
        document.documentElement.dataset.theme = t; themedImages();
        expect(im.getAttribute("src") === (t === "dark" ? im.dataset.dark : im.dataset.light), `frontispiece follows the ${t} theme`);
        const lum = (v) => { const m = /^#([0-9a-f]{6})$/i.exec(css(v)); if (!m) return null; return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0); };
        const ratio = (a, b) => { const x = lum(a), y = lum(b); if (x === null || y === null) return 0; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
        const need = (fg, bgs, min) => bgs.forEach((bg) => { const r = ratio(fg, bg); expect(r >= min, `${t} theme: contrast ${fg} on ${bg} = ${r.toFixed(2)} (< ${min})`); });
        const papers = ["--bg", "--surface", "--surface-2", "--surface-3", "--code-bg"];
        need("--text", papers, 7); need("--muted", papers, 4.5); need("--accent", ["--bg", "--surface", "--surface-2", "--accent-soft"], 4.5);
        need("--aff-ink", [...papers, "--aff-tint", "--aff-tint-hi"], 4.5); need("--aff-ink-hi", ["--surface", "--aff-tint-hi"], 4.5); need("--text", ["--aff-tint", "--aff-tint-hi"], 7); // CHG-0043
        need("--accent-text", ["--accent"], 4.5); need("--good", ["--surface", "--good-soft"], 4.5); need("--bad", ["--surface", "--bad-soft"], 4.5); need("--warn", ["--surface", "--surface-2"], 4.5);
        ["kw", "str", "com", "num", "fn", "def", "dec", "sec", "key"].forEach((k) => need(`--tk-${k}`, ["--code-bg"], 4.5));
        ["--series-1", "--series-2", "--series-3", "--rep-1", "--rep-2", "--rep-3", "--rep-4", "--rep-5", "--rep-6", "--cls-left", "--cls-right"].forEach((v) => need(v, ["--surface"], 3));
        // CHG-0026: the rendered representation chips (stain background, light or ink text) reach 4.5:1
        const rgbOf = (s) => { const m = /rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)/.exec(s) || /color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/.exec(s); if (!m) return null; const k = s.startsWith("color(") ? 255 : 1; return [1, 2, 3].map((i) => +m[i] * k); };
        const lumRgb = (c) => c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
        for (let i = 1; i <= 6; i++) {
          const chip = document.body.appendChild(h("span", { class: "rep-chip", style: `--c:var(--rep-${i})` }, "P00"));
          const cs = getComputedStyle(chip), bg = rgbOf(cs.backgroundColor), fg = rgbOf(cs.color);
          const r = bg && fg ? (Math.max(lumRgb(bg), lumRgb(fg)) + 0.05) / (Math.min(lumRgb(bg), lumRgb(fg)) + 0.05) : 0;
          expect(r >= 4.5, `${t} theme: representation chip ${i} contrast ${r.toFixed(2)} (< 4.5; ${cs.color} on ${cs.backgroundColor})`);
          chip.remove();
        }
      }
      applyTheme(theme);
      expect($$("#map .flow-arrow").every((pth) => /[QC]/.test(pth.getAttribute("d"))), "overview: arrows drawn as pen strokes");
    }
    // CHG-0026: the study title of the Master Plan, and the five tabs of the elements of the study
    expect($("#title").textContent === T("app_title") && $("#subtitle").textContent.includes(META.title) && $("#subtitle").textContent.includes(META.run_id), "header: study title, then pipeline and run on the second line");
    if (D.elements) {
      const E = D.elements.dataset, P = D.elements.pre;
      expect(!$("#elems") && !writeHash.last.includes("elem=") && $('#nav .nav-mode[data-mode="home"]').getAttribute("aria-selected") === "true", "elements: not on the home page, no elem= in the address by default");
      click($('#nav .nav-mode[data-mode="synth"]'), "navigation: mode 2"); flush();
      expect(state.elem === ELEMS[0] && $("#elems").dataset.elem === ELEMS[0] && $$("#nav .elem-tab").length === ELEMS.length && !!$('#nav .nav-tab[data-tab="cmp"]') === !!REP &&
        $('#nav .nav-mode[data-mode="synth"]').getAttribute("aria-selected") === "true" && $("#home").hidden && $("#frontis").hidden, "navigation: mode 2 opens the first sheet; five element tabs and the comparison in the bar");
      for (const id of ELEMS) {
        click($(`#nav .elem-tab[data-elem="${id}"]`), `elements tab ${id}`); flush();
        const pan = $("#elem-panel");
        expect(state.elem === id && pan && pan.dataset.elem === id && writeHash.last.includes(`elem=${id}`) && $(`#elem-tab-${id}`).getAttribute("aria-selected") === "true", `elements ${id}: open, selected and in the address`);
        const refs = XREFS[`elem:${id}`] || [];
        expect(refs.length > 0 && $$(".refs-drawer .ref-card", pan).length === refs.length && $(".refs-drawer .dr-title", pan).textContent === T("biblio_title_n", refs.length), `elements ${id}: references drawer with ${refs.length} quotes`);
        expect($$(".refs-drawer .ref-gap", pan).length === (GAPS[`elem:${id}`] || []).length, `elements ${id}: its notes of decisions with no source`);
        for (const g of $$(".elem-go .btn[data-elem-go]", pan)) expect(!!D.steps[g.dataset.elemGo], `elements ${id}: link to an unknown step ${g.dataset.elemGo}`);
        for (const v of $$(".elem-vis", pan)) expect(!!v.firstElementChild && !!D.steps[v.dataset.fromStep], `elements ${id}: reused visual of ${v.dataset.fromStep}`);
        if (id === "datos") {
          expect($$(".fact", pan).length === 6 && $(".fact b", pan).textContent === intL(E.fs) && $$(".elem-sec tbody tr", pan).length >= E.excluded.length, "elements datos: facts and excluded channels");
          expect(E.n_used + E.excluded.length === E.n_electrodes && Object.values(E.labels).reduce((a, b) => a + b, 0) === E.n_trials && E.n_tested + E.n_never_tested === E.n_trials, "elements datos: channels and trials add up");
          expect(["b3", "b4", "b1"].every((s) => $(`.elem-vis[data-from-step="${s}"]`, pan)) && !!$('.elem-vis[data-from-step="b4"] img', pan), "elements datos: task, electrodes figure, BIDS tree and tensor reused");
        }
        if (id === "preprocesado") {
          const sts = $$(".prep-st", pan);
          expect(sts.length === 6 && sts.map((b) => b.dataset.elemGo).join() === "b4,p1,p2,p3,p5,p8" && $$(".prep-st.leak", pan).length === 2, "elements preprocesado: six steps in order, two that learn or split");
          expect(P.window_ms[1] - P.window_ms[0] === P.window_samples && P.crop_ms[1] - P.crop_ms[0] === P.crop_samples && P.baseline_ms[1] - P.baseline_ms[0] === P.baseline_samples && P.zscore.fit_on === "train" && P.zscore.n_fits === P.split.n_blocks, "elements preprocesado: intervals, samples and one z-score fit per block on training");
          sts[1].dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
          expect(state.step === "p1" && !state.elem, "elements preprocesado: a step opens it in the pipeline"); overview(); flush(); openElem(id, false); flush();
        }
        if (id === "representaciones" && REP) {
          const cards = $$(".rep-cat .elem-card", $("#elem-panel"));
          expect(cards.length === REP.order.length && cards.every((c, i) => c.dataset.repId === REP.order[i] && $(".shape-chain", c).dataset.dims === String(REP.items[REP.order[i]].dims_out)), "elements representaciones: one card per representation with its output dimension");
          expect(cards.every((c) => { const it = REP.items[c.dataset.repId]; return !it.sample || $$("svg.rv-heat .cell", c).length === it.sample.rows.length * it.sample.cols.length; }), "elements representaciones: the first sample trial of each one");
        }
        if (id === "modelos-ih") {
          expect(!!$(".formula", pan) && !!$('.elem-card[data-ih="run4"]', pan) && (!REP || !!$('.elem-card[data-ih="battery"]', pan)), "elements modelos-ih: the definition, RUN-0004 and the battery");
          for (const rid of REP ? REP.order : [null]) {
            if (rid) { state.rep = rid; openElem(id, false); flush(); }
            const pn = $("#elem-panel"), bat = !!(REP && isBattery()), S = bat ? SH.schemas[batSchema(REP.items[rid])] : SH.schemas.model;
            const mc = $$(".model-card", pn);
            expect(mc.length === S.variants.length && mc.every((c, i) => c.dataset.model === S.variants[i].id && (c.dataset.role === "notrun" ? !$(".arch", c) : !!$(".arch", c))), `elements modelos-ih ${rid || ""}: one card per model, architecture unless not run`);
            if (bat) expect(mc.filter((c) => c.dataset.role === "test").length === 1 && mc.filter((c) => c.dataset.role === "reference").length === 6 && $$(".model-card .kv-table code", pn).some((c) => c.textContent.includes(`, ${REP.items[rid].dims_out})`)), `elements modelos-ih ${rid}: one test model, six reference models, input dimension ${REP.items[rid].dims_out}`);
            else expect(mc.every((c) => !$(".hp-table", c) || $$(".hp-table tr.def", c).length > 0), "elements modelos-ih RUN-0004: scikit-learn defaults marked in every table");
          }
          if (REP) { state.rep = REP.order[0]; openElem(id, false); flush(); }
        }
        if (id === "metricas") expect($$(".metric-card", pan).length === 8 && !!$('.metric-card[data-metric="balanced_accuracy"] .tag.ok', pan) && !$('.metric-card[data-metric="balanced_accuracy"] .tag.warn', pan), "elements metricas: eight cards; balanced accuracy only in RUN-0004");
        overflow(`elements ${id}`);
      }
      // the address opens a tab directly
      readHash("#elem=metricas&lang=es"); render(); flush();
      expect(state.elem === "metricas" && $("#elems").dataset.elem === "metricas", "elements: #elem=metricas opens that tab");
      overview(); flush();
    }
    // CHG-0027: the sliding windows (tab and step p10), the media of steps and tabs, and "simulate one trial"
    if (REP) {
      const p17 = (REP.items.P17.steps.find((x) => x.step === "DynamicModeFeatures") || {}).params, n0 = REP.items[REP.order[0]].dims_in[1];
      for (const where of ["tab", "p10"]) {
        if (where === "tab") openElem("representaciones", false); else selectStep(BAT_STEP);
        flush();
        const wa = $(where === "tab" ? "#elem-panel .win-anim" : "#detail .win-anim");
        const nw = Math.floor((n0 - p17.window_samples) / p17.step_samples) + 1;
        expect(!!wa && +wa.dataset.nWindows === nw && $$(".win-box", wa).length === 3 && !!$(".win-sig", wa), `${where}: sliding windows: ${nw} windows of P17, P12 and P06`);
        if (wa) {
          const x0 = $(".win-box.moving", wa).getAttribute("x");
          $('[data-win="next"]', wa).dispatchEvent(new MouseEvent("click", { bubbles: true }));
          expect(wa.dataset.window === "1" && $(".win-box.moving", wa).getAttribute("x") !== x0, `${where}: the P17 window moves one step`);
        }
      }
      overview(); flush();
    }
    // CHG-0044: the plate of the six representations (tab and step p10): branches, diagrams, dimensions, panel, buttons
    if (REP) {
      const rep0 = state.rep;
      for (const id of REP.order) {
        const M = igModel(REP.items[id], 1000);
        expect(!!IG_KIND(REP.items[id]) && !!M.dims && M.dims[1] === REP.items[id].dims_out, `infographic: ${id}: ${M.dims && M.dims[0]} from the run's parameters = ${REP.items[id].dims_out}`);
      }
      const Z = igSignals();
      { const p17 = REP.items.P17 && (REP.items.P17.steps.find((x) => x.step === "DynamicModeFeatures") || {}).params;
        expect(!!Z && Z.fs === 1000 && Z.n === REP.items[REP.order[0]].dims_in[1] && !!Z.bars && Z.bars.length === Z.bands.length && Z.bars.every(Number.isFinite)
          && !!Z.cov && Z.cov.length === REP.items[REP.order[0]].dims_in[0] && Z.links.length === (Z.K * (Z.K - 1)) / 2
          && (!p17 || (Z.winPower && Z.winPower.length === Math.floor((Z.n - p17.window_samples) / p17.step_samples) + 1 && Z.winPower.every(Number.isFinite))),
        "infographic: the diagrams read the same sample trial's P06 band powers, P11 matrix and P17 window powers"); }
      for (const where of ["tab", "p10"]) {
        if (where === "tab") openElem("representaciones", false); else selectStep(BAT_STEP);
        flush(); affFlush();
        const ig = $(`${where === "tab" ? "#elem-panel" : "#detail"} .rep-ig`), cards = ig ? $$(".ig-card", ig) : [];
        const bad = cards.filter((c, i) => !(c.dataset.rep === IG_ORDER()[i] && !!$(".ig-diag", c).dataset.kind && $(".ig-diag", c).children.length > 2 && !!$(".aff-pin", c)))
          .map((c) => `${c.dataset.rep}:${$(".ig-diag", c).dataset.kind}/${$(".ig-diag", c).children.length}/${!!$(".aff-pin", c)}`);
        expect(!!ig && cards.length === REP.order.length && $$(".ig-link", ig).length === REP.order.length && !!$(".ig-src .ig-q", ig) && !bad.length
          && !!$(".aff-tag", ig), `${where}: infographic: the origin, six branches with their diagram, route, ✦ and label ${bad.join(" ")}`);
        if (!ig) continue;
        for (const id of REP.order) {
          const c = $(`.ig-card[data-rep="${id}"]`, ig), it = REP.items[id];
          c.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          const P = $(".ig-panel", ig), res = $(".ig-res-t", P) ? $(".ig-res-t", P).textContent : "";
          expect(ig.dataset.sel === id && c.classList.contains("ig-on") && c.getAttribute("aria-pressed") === "true" && $$(".ig-card.ig-on", ig).length === 1
            && !!$(`.ig-link.ig-on[data-rep="${id}"]`, ig) && P.dataset.rep === id && $$(".ig-calls code", P).length === it.steps.length
            && $$(".ig-calls code", P).every((k, j) => k.textContent === igCall(it.steps[j])) && res.includes(statTxt(it.metrics.accept_all))
            && (!BB || !BB.reps.includes(id) || res.includes(`${BB.seeds.map((sd) => BB.own[id][String(sd)].hits).join(" · ")} / 100`))
            && !!$("[data-ig-cmp]", P) && !!$(`[data-ig-rep="${id}"]`, P) && !!$(".ig-gl .gain p", P).textContent && !!$(".ig-gl .loss p", P).textContent,
            `${where}: infographic: ${id} chosen: its route lit, the panel with its steps, formula, Pressing and BCI III results`);
        }
        $(`.ig-card[data-rep="${REP.order[1]}"]`, ig).dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        expect(ig.dataset.sel === REP.order[1], `${where}: infographic: Enter chooses a branch`);
      }
      openElem("representaciones", false); flush();
      { const id = REP.order[3], ig = $("#elem-panel .rep-ig");
        $(`.ig-card[data-rep="${id}"]`, ig).dispatchEvent(new MouseEvent("click", { bubbles: true })); $(`[data-ig-rep="${id}"]`, ig).click(); flush();
        expect(state.step === BAT_STEP && state.rep === id && $("#detail").dataset.rep === id, "infographic: «activate» opens step p10 with that representation"); }
      openElem("representaciones", false); flush();
      $("#elem-panel .rep-ig [data-ig-cmp]").click(); flush();
      expect(state.view === "cmp", "infographic: the comparison button opens the comparison");
      state.rep = rep0;
      overview(); flush();
    }
    // CHG-0047 / CHG-0050 / CHG-0051: Pressing · results before the button release, as a nine-section report:
    // arithmetic, entry points, state isolation, navigation (1–9, ← / →, the hash), modes, printing, the D250 animation
    // (seven scenes, live L / R / D250 on synthetic waves), every new section, search, the way back
    if (PR) {
      const P = PR, Q = P.quartiles, sum = (a) => a.reduce((x, y) => x + y, 0), near = (a, b, tol) => Math.abs(a - b) <= tol + 1e-9;
      expect(sum(Q.left.hits) + sum(Q.left.errors) === P.design.test_left && sum(Q.right.hits) + sum(Q.right.errors) === P.design.test_right, "pressing results: the quartiles rebuild 1,677 left and 1,784 right");
      expect(sum(Q.left.hits) + sum(Q.right.hits) === P.pooled.D_hits && sum(Q.left.errors) + sum(Q.right.errors) === P.pooled.D_errors && P.pooled.D_hits + P.pooled.D_errors === P.design.test_trials,
        "pressing results: 2,424 hits + 1,037 errors of D = 3,461");
      expect(sum(Q.left.errors) === P.pooled.D_errors_left && sum(Q.right.errors) === P.pooled.D_errors_right, "pressing results: D's errors 513 left, 524 right");
      expect(near((100 * P.pooled.D_hits) / P.design.test_trials, P.pooled.D, 0.005) && near(P.pooled.S - P.pooled.D, P.comp.net_pp, 0.005), "pressing results: 70.04 % and the net change −2.37");
      for (const side of ["left", "right"]) for (let i = 0; i < 4; i++) {
        const q = Q[side];
        expect(near(q.w_errors[i] / (3 * q.errors[i]), q.y_errors[i], 0.0005) && near(q.w_hits[i] / (3 * q.hits[i]), q.y_hits[i], 0.0005)
          && near(q.n3_errors[i] / q.errors[i], q.u_errors[i], 0.0005) && near(q.n3_hits[i] / q.hits[i], q.u_hits[i], 0.0005), `pressing results: numerators of ${side} Q${i + 1} match the published fractions`);
      }
      // CHG-0051's figures
      const Hh = P.historical, Cv = P.coverage, A = P.audit, Dt = P.detect, G = P.geometry, Pp = P.prep;
      expect(Hh.coverage.length === 6 && Hh.coverage[0] === 100 && Hh.coverage.every((c, i) => !i || c < Hh.coverage[i - 1]) && Hh.acc.every((a, i) => !i || a > Hh.acc[i - 1]), "report: six historical points, coverage falling, accuracy rising");
      expect(Cv.acc[0] === P.pooled.D && Cv.coverage.every((c, i) => near((100 * Cv.accepted[i]) / P.design.test_trials, c, 0.005)) && Cv.coverage[Cv.headline] === 36.09 && Cv.acc[Cv.headline] === 78.94, "report: coverage = kept / 3,461; 70.04 → 78.94 % at 36.1 %");
      expect(A.tr01 + A.tr02 === A.physical && A.unannotated_left + A.unannotated_right === A.unannotated && A.physical - A.unannotated === A.annotated && A.annotated === P.design.trials, "report: 7,678 = 4,019 + 3,659; 7,678 − 2,905 = 4,773");
      expect(Dt.S.every((v) => Math.abs(v) <= Dt.S_abs_max) && Dt.variants.length === 4, "report: lateral selectivity within ±0.002");
      expect(Pp.acc.length === 4 && Pp.acc[3] === Math.max(...Pp.acc) && Pp.mixing > Pp.acc[3], "report: preprocessing variants and the session-mixing figure");
      const used = (sd) => G.elec.filter((e) => e[3] === sd && e[4] === "used").length;
      expect(G.elec.length === 32 && used("L") === 15 && used("R") === 14 && G.elec.filter((e) => e[4] !== "used").map((e) => e[0]).sort().join() === "CH11,CH26,CH27" && G.pairs.length === P.selection.pairs, "report: 15 + 14 active contacts, three discarded, 14 mirror pairs");
      const SL = prSynth("left"), SR = prSynth("right");
      const recomputed = SL.L.reduce((a, c) => a + c.slice(250).reduce((x, y) => x + y, 0), 0) / (15 * 250);
      expect(near(recomputed, SL.mL, 1e-9) && SL.d > PR_THETA + 2 && SR.d < PR_THETA - 2, `report: the synthetic examples fall on their side of the illustrative threshold (${SL.d.toFixed(2)} / ${SR.d.toFixed(2)})`);
      // the old link still opens the BCI III comparison; its Pressing link opens the view on ds006890, and «back» returns
      readHash("#rep=P01&seed=122&ds=bci3&sb=cmp&lang=es"); render(); flush();
      expect(state.ds === "bci3" && state.sb === "cmp" && state.seed === 122 && state.rep === "P01" && !state.view, `pressing results: the old link opens the BCI III comparison (${writeHash.last})`);
      const from = writeHash.last;
      click($('[data-pr-link="cmp"]'), "the Pressing results link in the BCI III comparison"); flush();
      expect(state.view === PR_VIEW && state.ds === DS.default && !$("#rep-view").hidden, "pressing results: the comparison's link opens the view on ds006890");
      expect(writeHash.last.includes("v=pressing-results") && !/(^|&)(rep|seed|ds|sb)=/.test(writeHash.last), `pressing results: the hash names no representation, seed or dataset (${writeHash.last})`);
      expect($("#rep-select").disabled && !!$("#rep-wrap .ctl-na-badge") && $("#rep-wrap").classList.contains("ctl-na"), "pressing results: the representation selector is dimmed and says it does not apply");
      const view = () => $("#rep-view");
      expect($$("#rep-view .pr-sec").length === 9 && Array.from({ length: 9 }, (_, i) => i + 1).every((n) => { const s0 = $(`#pr-b${n}`); return s0 && $(":scope > .sec-head h3", s0).textContent.startsWith(`${n} · `) && $("button.help", s0); }), "report: nine sections with their titles and help");
      expect($$("#rep-view [data-pr-go]").length === 9 && view().classList.contains("pr-present") && $$("#rep-view .pr-sec.pr-cur").length === 1 && $("#pr-b1").classList.contains("pr-cur"), "report: presentation mode, section 1 current, nine numbered buttons");
      // the quick overview at the top of section 1: six rows, each with its section links
      const ov = $("#pr-b1 > .pr-ov");
      expect(!!ov && ov.nextElementSibling && ov.nextElementSibling.classList.contains("sec-head") && $$(".pr-ov-r", ov).length === 6 && $$(".pr-ov-r", ov).every((r) => $(".pr-ov-what", r).textContent && $(".pr-ov-why", r).textContent && $$("button[data-pr-ov-go]", r).length >= 1)
        && $$("[data-pr-ov-go]", ov).map((b) => b.dataset.prOvGo).join() === "1,2,3,4,5,7,6,8,9", "overview: six rows above section 1's heading, each with its section buttons");
      expect([[1, `${prPct(PR.historical.acc[0])}`], [1, prPct(PR.historical.acc[5])], [1, intL(PR.historical.trials)], [2, prPct(PR.prep.acc[0])], [2, prPct(PR.prep.acc[3])], [2, prPct(PR.prep.mixing)], [3, prPct(PR.pooled.P22, 1)], [3, prPct(PR.pooled.D)], [3, intL(PR.pooled.D_hits)],
        [4, prPct(64.88)], [4, prPct(67.93)], [4, prPct(70.93)], [5, "29"], [5, "0/116"], [6, prPct(78.94)], [6, prPct(36.09, 1)], [6, intL(7678)]].every(([r, v]) => $(`.pr-ov-r[data-pr-ov="${r}"]`, ov).textContent.includes(v)), "overview: the figures of the linked sections");
      expect(getComputedStyle($(".pr-ov-p", ov)).display === "none" && !/0[.,]45/.test(ov.innerText), "overview: no p-value in the presentation mode");
      for (const n of [2, 3, 4, 5, 6, 7, 8, 9, 1]) {
        click($(`[data-pr-ov-go="${n}"]`, $("#pr-b1 > .pr-ov")), `overview link to section ${n}`); flush();
        expect(prCur() === n && $(`#pr-b${n}`).classList.contains("pr-cur") && $(`[data-pr-go="${n}"]`).getAttribute("aria-current") === "true" && (n === 1 ? !/(^|&)pr=/.test(writeHash.last) : new RegExp(`(^|&)pr=${n}(&|$)`).test(writeHash.last)) && document.activeElement === $(`#pr-b${n}`), `overview: its link opens section ${n} (${writeHash.last})`);
      }
      for (const k of ["ev", "hy", "lim"]) {
        const tags = $$(`#rep-view .pr-tag.pr-${k}`);
        expect(tags.length > 0 && tags.every((t) => t.textContent === `${PR_ICON[k]}${T(t.dataset.k)}` && t.closest(`.pr-box.pr-${k}`)), `pressing results: every «${k}» label has its icon and word inside its box`);
      }
      expect($$("#rep-view .pr-hist").length >= 2 && $$("#rep-view .pr-hist").every((b) => $(".pr-tag", b).dataset.k === "pr_tag_hist"), "report: the historical points always carry the historical label");
      expect(["2", "3", "4", "7"].every((n) => !!$(`#pr-b${n} .pr-syn`)), "report: every synthetic illustration says so");
      // navigation: buttons, keys and the hash
      click($('[data-pr-go="4"]'), "section 4"); flush();
      expect(prCur() === 4 && $("#pr-b4").classList.contains("pr-cur") && /(^|&)pr=4(&|$)/.test(writeHash.last) && document.activeElement === $("#pr-b4"), `report: section 4 by its button (${writeHash.last})`);
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })); flush();
      expect(prCur() === 5 && /(^|&)pr=5(&|$)/.test(writeHash.last), "report: → goes to section 5");
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true })); flush();
      expect(prCur() === 4, "report: ← goes back to section 4");
      const h4 = writeHash.last; readHash(h4); render(); flush();
      expect(state.view === PR_VIEW && prCur() === 4 && $("#pr-b4").classList.contains("pr-cur"), "report: a direct link opens section 4");
      // the animation: seven scenes, controls are buttons, live values
      const an = $("#pr-anim");
      expect(!!an && $$(".pr-steps [data-pra-scene]", an).length === 7 && $$(".pr-scrub [data-pra-scene]", an).length === 7 && !$(".pr-an-top [data-pra-scene]", an) && !$("#pr-b4 > .pr-an-dots")
        && $$("[data-pra], [data-pra-scene], [data-pra-ex]", an).every((b) => b.tagName === "BUTTON"), "animation: seven stages beside the stage and a seven-node scrubber in the foot, no scene bar on top; every control a button");
      praGo(0, 1); flush();
      expect($$('.pr-stage .pr-el[data-el^="CH"]', an).length === 32 && ["CH11", "CH26", "CH27"].every((c) => $(`.pr-stage .pr-el-x[data-el="${c}"]`, an)) && !!$(`.pr-stage .pr-el-l[data-el="CH10"]`, an), "animation 1: 32 electrodes, CH11 / CH26 / CH27 discarded in place, CH10 active");
      praGo(1, 1); flush();
      expect($$(".pr-stage .pr-wave-l", an).length === 15 && $$(".pr-stage .pr-wave-r", an).length === 14, "animation 2: 15 + 14 waves");
      praGo(2, 1); flush();
      expect(!!$(".pr-stage .pr-win", an) && $(".pr-stage", an).textContent.includes(String(P.design.late_samples)), "animation 3: the window [−250, 0) and its 250 samples");
      praGo(3, 1); flush();
      expect($(".pr-stage", an).textContent.includes(`L = ${sgnL(SL.mL, 2)} µV`) && $(".pr-anim-fx", an).textContent.includes(sgnL(SL.mR, 2)), "animation 4: L and R computed live and shown in the formulas");
      expect($('.pr-steps li[data-step="4"]', an).dataset.state === "done" && $('.pr-steps li[data-step="4"] .pr-step-r', an).textContent.includes(sgnL(SL.mL, 2)) && $('.pr-steps li[data-step="5"]', an).dataset.state === "todo"
        && !$('.pr-steps li[data-step="5"] .pr-step-r', an).textContent && $('.pr-scrub [data-pra-scene="4"]', an).getAttribute("aria-current") === "true", "animation: the stage list shows L and R once reached, nothing ahead; the scrubber marks scene 4");
      praGo(4, 1); flush();
      expect($(".pr-stage", an).textContent.includes(`D250 = L − R = ${sgnL(SL.d, 2)} µV`) && $(".pr-stage", an).textContent.includes(intL(P.design.contacts * P.design.late_samples)), "animation 5: D250 = L − R and the chain to 7,250 measurements");
      praGo(5, 1); flush();
      expect($(".pr-stage", an).textContent.includes(T("pr_sc6_say_l")), "animation 6: the left example falls on the left side");
      click($('[data-pra-ex="right"]', an), "example: right button"); flush();
      expect($(".pr-stage", an).textContent.includes(T("pr_sc6_say_r")) && $('[data-pra-ex="right"]', an).getAttribute("aria-pressed") === "true", "animation 6: the right example falls on the right side");
      click($('[data-pra-ex="left"]', an), "example: left button"); flush();
      praGo(6, 1); flush();
      const s7 = $(".pr-stage", an).textContent;
      expect(s7.includes(prPct(P.pooled.D)) && s7.includes(intL(P.pooled.D_hits)) && s7.includes(numL(P.scene.auroc_within, 4)) && s7.includes(prPct(P.pooled.P22, 1)) && s7.includes(prPct(Pp.acc[3])) && s7.includes(prPct(P.pooled.S))
        && s7.includes(`${P.d250.negative_sessions}/${P.design.test_sessions}`) && !!$('.pr-stage .pr-openq-en[lang="en"]', an), "animation 7: 70.04 %, 0.7714, 60.8 / 65.08 / 67.67 %, 32/32 and the open question in English");
      click($('[data-pra="fx"]', an), "formulas off"); flush();
      expect($(".pr-anim-fx", an).hidden, "animation: the formulas can be hidden");
      click($('[data-pra="fx"]', an), "formulas on"); flush();
      praGo(0, 0); praStop();
      // reading modes and printing
      click($('[data-pr-mode="tech"]'), "technical mode");
      expect($$("#rep-view details.pr-tech").length >= 5 && $$("#rep-view details.pr-tech").every((d) => d.open) && view().classList.contains("pr-tech-mode"), "report: technical detail opens every detail and shows every section");
      click($('[data-pr-mode="present"]'), "presentation mode");
      expect($$("#rep-view details.pr-tech").every((d) => !d.open) && view().classList.contains("pr-present"), "report: the presentation mode folds them");
      window.dispatchEvent(new Event("beforeprint"));
      expect($$("#rep-view details").every((d) => d.open) && view().classList.contains("pr-printing"), "report: printing opens every detail and every section");
      window.dispatchEvent(new Event("afterprint"));
      expect($$("#rep-view details.pr-tech").every((d) => !d.open) && !view().classList.contains("pr-printing"), "report: after printing, the mode is back");
      expect($$("#rep-view [data-pr-opt], #rep-view [data-pr-mode], #rep-view [data-pr-go], #rep-view [data-pr], #rep-view [data-pr-tx], #rep-view [data-pr-drift], #rep-view [data-pr-mark], #rep-view [data-pr-det]").every((b) => b.tagName === "BUTTON"), "pressing results: every control is a button (keyboard)");
      // section 1: the slider over the six historical points
      openPr(1); flush();
      const rg = $("#pr-s1-range");
      expect(!!rg && rg.max === "5" && $("#pr-b1 .pr-s1-read").textContent.includes(prPct(Hh.acc[0])), "section 1: the slider starts at 100 % kept");
      rg.value = "5"; rg.dispatchEvent(new Event("input")); flush();
      expect($("#pr-b1 .pr-s1-read").dataset.prHist === "5" && $("#pr-b1 .pr-s1-read").textContent.includes(prPct(Hh.acc[5])) && $("#pr-b1 .pr-s1-read").textContent.includes(prPct(Hh.coverage[5])) && $$("#pr-b1 .pr-g-acc").length === Math.round(Hh.coverage[5]), "section 1: the last point, 5.15 % kept → 91.53 %, 5 of 100 squares");
      // section 2: the two splits
      openPr(2); flush();
      click($('#pr-b2 [data-pr-drift="chrono"]'), "chronological split"); flush();
      expect($("#pr-b2 [data-pr-drift-live]").dataset.prDriftLive === "chrono:1" && !$('#pr-b2 [data-role="future"]'), "section 2: the chronological split never trains on later blocks");
      click($('#pr-b2 [data-pr-drift="hist"]'), "historical split"); flush();
      expect($$('#pr-b2 [data-role="future"]').length === 4 && $$("#pr-b2 .pr-s2-table tr").length === 7, "section 2: the historical fold 1 trains on the four later blocks; the table has six rows");
      // section 3: four variants, the session-mixing figure apart, seven representations
      openPr(3); flush();
      const mix = $("#pr-b3 .pr-mix"), prep = $("#pr-b3 .pr-prep");
      expect(!!prep && $$(".pr-bar", prep).length === 4 && Pp.acc.every((v) => prep.textContent.includes(prPct(v))) && !prep.textContent.includes(prPct(Pp.mixing)) && !!mix && mix.textContent.includes(prPct(Pp.mixing)) && mix.textContent.includes(prPct(P.pooled.S)), "section 3: 54.35–65.08 % in the chart; 67.67 % apart, told from the network's 67.67 %");
      expect($$("#pr-b3 [data-pr-tx]").length === 7, "section 3: seven representations");
      for (const k of PR_TX) { click($(`#pr-b3 [data-pr-tx="${k}"]`), `representation ${k}`); flush(); expect($("#pr-b3 [data-pr-tx-live]").dataset.prTxLive === k && !!$("#pr-b3 .pr-txc"), `section 3: representation ${k} drawn`); }
      // section 5: CHG-0050's selection and the mirror pairs
      if (PR.selection) {
        const S = PR.selection, n = P.design.test_trials;
        S.order.forEach((m, i) => expect(Math.round(10000 * (1 - S.errors[i] / (S.seeds_per_row[i] * n))) / 100 === S.acc[i], `selection: ${m} accuracy = 1 − ${S.errors[i]} / (${S.seeds_per_row[i]} × ${n})`));
        expect(S.searches * S.hito === S.candidates_total && S.subsets * S.windows_pairs === S.configurations && S.same_group_two_windows === 0 && Math.max(...S.acc.slice(1)) < S.acc[0], "selection: 72 × 262,144, 16,383 × 15, 0 of 72, none above D250");
        openPr(5); flush();
        const sec5 = $("#pr-b5"), fig = $(".pr-sel-fig", sec5), retro = $(".pr-retro", sec5), chartTxt = fig ? fig.textContent : "";
        expect(!!fig && $$(".pr-sel-row", fig).map((g) => g.dataset.sel).join() === S.order.join() && $$(".pr-sel-row", fig).every((g, i) => g.textContent.includes(prPct(S.acc[i]))), "selection: five rows in order, each with its accuracy visible");
        expect(!chartTxt.includes(numL(S.retro_ba_acc, 2)) && !S.ba.some((v) => chartTxt.includes(numL(v, 2))), "selection: neither the retrospective 70.93 % nor any BA in the chronological chart");
        expect(!!retro && !!fig && !fig.contains(retro) && retro.textContent.includes(prPct(S.retro_ba_acc)) && S.random_corr_max_ba.every((v) => retro.textContent.includes(prPct(v))) && retro.textContent.includes(prPct(S.retro_second_acc))
          && $(".pr-tag", retro).dataset.k === "pr_tag_retro", "selection: the retrospective box, apart, with 70.93 %, the random correspondences and the tie");
        expect($$(".pr-box.pr-ev", sec5).some((b) => b.textContent.includes(prPct(S.acc[0])) && b.textContent.includes(sgnL(S.primary_contrast_pp, 2))), "selection: headline with 70.04 % and the inconclusive GA − D250");
        expect($$(".pr-pair-line", sec5).length === S.pairs && $$(".pr-sel-row", fig).every((g) => g.getAttribute("tabindex") === "0"), "section 5: 14 mirror pairs drawn; every row takes the focus");
        click($('[data-pr-mode="tech"]'), "technical mode"); expect($(".pr-sel-how", sec5).open, "selection: «how» opens in technical mode");
        click($('[data-pr-mode="present"]'), "presentation mode"); expect(!$(".pr-sel-how", sec5).open, "selection: «how» folded in the presentation mode");
        counts2.pressing_selection = 1;
      }
      // section 6: the coverage curve, the historical panel apart, block 5's denominators in the technical detail
      openPr(6); flush();
      expect($$("#pr-b6 .pr-cov-pt").length === Cv.coverage.length + Hh.coverage.length && $("#pr-b6 .pr-box.pr-ev").textContent.includes(prPct(Cv.acc[Cv.headline])) && !!$("#pr-b6 .pr-two-h .pr-hist"), "section 6: 13 + 6 points in two panels, the headline 78.94 %, the historical label");
      const live = () => $("#pr-b6 .pr-q-live").dataset.prLive, row = (q) => $(`#pr-b6 tr[data-q="${q}"]`).textContent;
      expect(live() === "all:left" && $('#pr-b6 [data-pr-opt="prPop:all"]').getAttribute("aria-pressed") === "true", "pressing results: the denominators start with all trials, left button");
      expect(row("Q4").includes("338") && row("Q4").includes("95") && row("Q4").includes("433") && row("all").includes(intL(1677)), "pressing results: Q4 left shows 338 + 95 = 433, total 1677");
      click($('#pr-b6 [data-pr-opt="prPop:miss"]'), "population: D's errors"); flush();
      expect(live() === "miss:left" && row("Q4").includes(`${numL(95.4, 1)} %`) && row("Q4").includes("88") && row("all").includes(intL(513)), `pressing results: D's errors, left Q4: 95.4 %, 88 of 95 (${row("Q4")})`);
      click($('#pr-b6 [data-pr-opt="prBtn:right"]'), "button: right"); flush();
      expect(live() === "miss:right" && row("Q4").includes(`${numL(77.3, 1)} %`) && row("Q4").includes("68") && row("all").includes(intL(524)), `pressing results: D's errors, right Q4: 77.3 %, 68 of 100 (${row("Q4")})`);
      click($('#pr-b6 [data-pr-opt="prPop:hit"]'), "population: D's hits"); flush();
      expect(live() === "hit:right" && row("all").includes(intL(1260)), "pressing results: D's correct trials, right: 1,260");
      expect($$("#pr-b6 .pr-qbar").length === 4 && $$("#pr-b6 .pr-qbar").every((g) => g.getAttribute("tabindex") === "0"), "pressing results: the quartile bars take the focus");
      // section 7: the detector, the CH17 result, the 29-contact map
      openPr(7); flush();
      const dbox = $("#pr-b7 .pr-det"), dlive = () => $(".pr-q-live", dbox).dataset.prDetLive;
      flush();
      const final = dlive();
      expect(dbox.dataset.prDetT === "1.000" && final !== "0:0:0" && $$("#pr-b7 [data-at]").every((m) => m.getAttribute("visibility") === "visible"), `section 7: at rest the whole chart is shown (${final})`);
      click($('#pr-b7 [data-pr-det="play"]'), "detector: play");
      expect(dbox.dataset.prDetT === "0.000" && dlive() === "0:0:0" && $$("#pr-b7 [data-at]").every((m) => m.getAttribute("visibility") === "hidden") && +$("#pr-b7 #pr-det-clip rect").getAttribute("width") <= 2
        && $('#pr-b7 [data-pr-det="play"]').getAttribute("aria-pressed") === "true", "section 7: «play» starts again at 0: trace, events and alarms hidden");
      click($('#pr-b7 [data-pr-det="play"]'), "detector: pause");
      expect($('#pr-b7 [data-pr-det="play"]').getAttribute("aria-pressed") === "false" && +dbox.dataset.prDetT < 1, "section 7: «pause» freezes the partial state");
      const det = $$("#pr-b7 .pr-det-table tbody tr");
      expect(det.length === 4 && det[0].textContent.includes(prPct(100 * Dt.sens[0])) && $$("#pr-b7 .pr-det-table tbody tr").every((r) => r.textContent.includes(T("pr_det_inc"))), "section 7: four detectors, M1 0.61 %, every reading inconclusive");
      // the 29-contact map
      const Ct = P.contacts, m29 = () => $$("#pr-b7 .pr-m29 .pr-m29-c"), tile = (c) => $(`#pr-b7 .pr-m29 .pr-m29-c[data-el="${c}"]`), ci = (c) => Ct.order.indexOf(c);
      expect(!!Ct && m29().length === 29 && $$("#pr-b7 .pr-m29 .pr-el-x").length === 3 && !$("#pr-b7 .pr-el-dim") && !!$('#pr-b7 .pr-m29-first[data-el="CH17"]') && !!$("#pr-b7 .pr-m29-first-t"), "section 7: 29 contacts with values, CH17 first evaluated, 3 discarded, nothing pending");
      expect(!!Ct && $(".pr-m29-v", tile("CH17")).textContent === sgnL(100 * Ct.excess[ci("CH17")][0], 2) && $$("#pr-b7 .pr-m29-nom").map((g) => g.dataset.el).join() === "CH02,CH05,CH18"
        && m29().every((g) => /^[+−]\d/.test($(".pr-m29-v", g).textContent) && g.getAttribute("role") === "button" && g.getAttribute("tabindex") === "0"), "section 7: M1 by default, CH17 +0.36, CH02 / CH05 / CH18 nominal, a value and a button on every contact");
      expect(!!Ct && m29().every((g) => Math.abs(100 * +g.dataset.v) <= Ct.scale_pp) && $("#pr-b7 .pr-m29-ticks").textContent.includes(numL(Ct.scale_pp, 2)), "section 7: the fixed ±0.40 scale");
      click($('#pr-b7 [data-m29-det="M4"]'), "map: detector M4"); flush();
      expect(!!Ct && $$("#pr-b7 .pr-m29-nom").length === 1 && $(".pr-m29-v", tile("CH29")).textContent === `${sgnL(100 * Ct.excess[ci("CH29")][3], 2)}ⁿ` && $('#pr-b7 [data-m29-det="M4"]').getAttribute("aria-pressed") === "true", "section 7: M4 marks CH29 nominal");
      tile("CH29").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); flush();
      const pan = $("#pr-b7 .pr-m29-panel"), pl = () => $(".pr-m29-p", pan);
      expect(pan.textContent.includes("CH29") && $$("tbody tr", pan).length === 4 && tile("CH29").getAttribute("aria-pressed") === "true", "section 7: Enter opens a contact's four detectors");
      expect(!!pl() && pl().textContent.includes(numL(Ct.p_min[ci("CH29")], 4)) && getComputedStyle(pl()).display === "none", "section 7: no p-value in the presentation mode");
      click($('[data-pr-mode="tech"]'), "technical detail"); flush();
      expect(!!pl() && getComputedStyle(pl()).display !== "none" && $$("#pr-b7 .pr-m29-table tbody tr").length === 29 && $('#pr-b7 .pr-m29-table tr[data-el="CH29"]').textContent.includes(numL(Ct.p_min_holm[ci("CH29")], 2)), "section 7: p-values and the 29-row table in the technical detail");
      click($('[data-pr-mode="present"]'), "presentation mode"); click($('#pr-b7 [data-m29-det="M1"]'), "map: detector M1"); flush();
      expect($("#pr-b7 .pr-s7-head").textContent.includes(prPct(P.pooled.D)) && $("#pr-b7 .pr-s7-head").textContent.includes(`${Ct.blocks_required}`), "section 7: the headline and what it does not show (70.04 %)");
      // section 8: the counts
      openPr(8); flush();
      const t8 = $("#pr-b8").textContent;
      expect([A.annotated, A.unannotated, A.flagged, A.both, A.aborted, A.unannotated_left, A.unannotated_right].every((v) => t8.includes(intL(v))) && $("#pr-b8 .pr-au").getAttribute("aria-label").includes(intL(A.physical)), "section 8: 7,678 / 4,773 / 2,905 / 1,109 / 276 / 4,164 shown");
      // section 9: four themes, markers
      openPr(9); flush();
      expect($$("#pr-b9 .pr-qcard").length === 4 && $$("#pr-b9 [data-pr-q]").length === Object.values(PR_Q).reduce((a, b) => a + b, 0), "section 9: four themes with their questions");
      const q1 = $("#pr-b9 [data-pr-q]");
      click($('[data-pr-mark="discussed"]', q1), "marker: discussed");
      expect(q1.dataset.mark === "discussed" && $('[data-pr-mark="discussed"]', q1).getAttribute("aria-pressed") === "true", "section 9: a question marked as discussed");
      click($('[data-pr-mark="open"]', q1), "marker: open");
      // the way back: the exact BCI III comparison, with its seed and representation
      click($('#rep-view [data-pr="back"]'), "back");
      expect(state.ds === "bci3" && state.sb === "cmp" && state.seed === 122 && state.rep === "P01" && !state.view && writeHash.last === from, `pressing results: «back» returns to the BCI III comparison (${writeHash.last})`);
      // entering again: section 1, the denominators again with every trial
      setDs("ds006890"); overview(); flush();
      click($('#home [data-pr-link="home"]'), "the home page card"); flush();
      expect(state.view === PR_VIEW && prCur() === 1 && $("#pr-b6 .pr-q-live").dataset.prLive === "all:left", "pressing results: the home card opens section 1; the denominators back to all trials");
      expect(!!$('#nav [data-tab="pressing-results"]') && $('#nav [data-tab="pressing-results"]').getAttribute("aria-selected") === "true", "pressing results: its tab in the synthesis bar");
      // search: a figure leads to its section
      openSearch(); $("#search-input").value = "95,4"; $("#search-input").dispatchEvent(new Event("input"));
      const hit = $('#search-results li[data-pr-sec="6"]');
      expect(!!hit && $("#search-results li") === hit, "pressing results: searching «95,4» finds section 6 first");
      click(hit, "search result"); flush();
      expect(state.view === PR_VIEW && prCur() === 6 && document.activeElement === $("#pr-b6"), "pressing results: the search result opens section 6");
      openSearch(); $("#search-input").value = "D250 7250"; $("#search-input").dispatchEvent(new Event("input"));
      expect(!!$('#search-results li[data-pr-sec="4"]'), "pressing results: searching «D250 7250» finds section 4"); closeSearch();
      overview(); flush();
      counts2.pressing_results = 1;
    }
    for (const m of D.media || []) for (const tg of m.targets) {
      if (tg.startsWith("elem:")) openElem(tg.slice(5), false); else selectStep(tg);
      flush();
      const f = $(`${tg.startsWith("elem:") ? "#elem-panel" : "#detail"} [data-media="${m.id}"]`);
      expect(!!f && (m.kind === "video" ? !!$("video", f) && $("video", f).muted : $("img", f).getAttribute("src") === (isDark() && m.src_dark ? m.src_dark : m.src)) && !!$("figcaption", f).textContent, `media ${m.id} in ${tg}`);
    }
    overview(); flush();
    {
      selectStep("t4"); flush();
      const fig = $('#detail .visual[data-kind="schema"]');
      for (const id of ["mlp", "random_forest"]) {
        const chip = $(`.chip[data-variant="${id}"]`, fig);
        if (!chip) continue;
        chip.dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
        const box = $(".arch", fig), b = box && $(".sim-btn", box);
        expect(!!b, `t4 ${id}: a "simulate one trial" button`);
        if (!b) continue;
        b.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        const cap = $(".sim-cap", box).textContent;
        expect(box.dataset.sim === "done" && cap.includes("p̂(left_button)") && cap.includes("1 − p̂"), `t4 ${id}: the simulated trial ends in its probabilities and 1 − p̂(true class)`);
      }
      overview(); flush();
    }
    // CHG-0027: every step in two columns; its quotes in the inspector's bibliography tab, with their number
    for (const sid of ORDER) {
      if (sid === BAT_STEP) continue;
      const n = (D.steps[sid].references || []).length;
      selectStep(sid); flush();
      const det = $("#detail"), grid = $(":scope > .step-grid", det), insp = grid && $(".inspector", grid);
      expect(!!insp && insp.dataset.tab === "sum" && !$('.insp-panel[data-tab="sum"]', insp).hidden && $$(".insp-panel", insp).filter((p) => !p.hidden).length === 1, `${sid}: two columns, the inspector opens on the summary`);
      expect(!!grid.classList.contains("single") === !$(":scope > .canvas", grid), `${sid}: the canvas holds the visuals`);
      const rt = $('.insp-tab[data-tab="refs"]', insp);
      const ng = (GAPS[sid] || []).length;
      expect(n || ng ? !!rt && rt.textContent === (n ? T("insp_refs_n", n) : T("insp_refs")) && $$('.insp-panel[data-tab="refs"] .ref-card', insp).length === n && $$('.insp-panel[data-tab="refs"] .ref-gap', insp).length === ng : !rt,
        `${sid}: bibliography tab with ${n} quotes and ${ng} notes of decisions with no source`);
      expect(!!$('.insp-panel[data-tab="code"] .code-drawer.in-tab', insp) && $('.insp-panel[data-tab="code"]', insp).hidden, `${sid}: code in its tab, hidden until chosen`);
      for (const t of $$(".insp-tab", insp)) {
        t.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(insp.dataset.tab === t.dataset.tab && !$(`.insp-panel[data-tab="${t.dataset.tab}"]`, insp).hidden && t.getAttribute("aria-selected") === "true", `${sid}: inspector tab ${t.dataset.tab}`);
      }
      const bar = $("#map .stepbar");
      expect(!!bar && !!$(`.sc.current[data-step="${sid}"]`, bar) && $$(".sc", bar).length === blockOf[D.steps[sid].block].paths.reduce((a, p) => a + p.steps.length, 0), `${sid}: the step bar lists the block's steps`);
      { const [bi, pi] = PATH_OF[sid], ps = D.blocks[bi].paths;
        expect($$(".sg", bar).length === ps.length && $$(".sg", bar).every((g, k) => $$(".sc", g).map((c) => c.dataset.step).join() === ps[k].steps.join()) && $$(".sg.current", bar).length === 1 &&
          $(".sg.current", bar).dataset.path === String(pi) && !!$(`.sg.current .sc.current[data-step="${sid}"]`, bar), `${sid}: the step bar groups the steps by path, the current path marked`);
        expect($$("#map .lanes .lane-title.current").length >= 1 && $$("#map .lanes .lane-title.current").every((x) => x.dataset.path === String(pi)), `${sid}: the same path marked in the lanes`);
        expect($('#nav .nav-tab[aria-selected="true"]').dataset.tab === D.blocks[bi].id, `${sid}: its block's tab selected in the navigation bar`);
        expect(!!$(".inspector > .tour.compact:first-child [data-tour]", det) && $$("#detail > .tour.foot").length === 1, `${sid}: the walk-through in the inspector's head and at the foot`); }
      overflow(`${sid} (two columns)`);
    }
    overview(); flush();
    for (const b of D.blocks) {
      click($(`#map .fblock[data-block="${b.id}"]`), `block ${b.id}`); flush();
      expect($$("#map .lanes .node").length === b.paths.reduce((a, p) => a + p.steps.length, 0), `${b.id}: nodes`);
      expect($("#frontis").hidden, `${b.id}: frontispiece only on the home page`);
      expect($("#crumbs").textContent.includes(b.title), `${b.id}: crumb`);
      expect(!$$("#map .exp-head .btn").length && $("#map .exp-head .tour-pos").textContent === tourPos(tourIndex()) && $('#map .tour.foot [data-tour="next"]').textContent === T("tour_next", stTitle(b.paths[0].steps[0])),
        `${b.id}: no jump to the next block; the position in the walk-through, and next is the block's first step`);
      click($('#nav .nav-mode[data-mode="home"]'), `${b.id}: back to overview`); flush();
      expect(!$("#map .expansion"), `${b.id}: overview again`);
    }
    { // CHG-0028: Home is a root tab beside the two modes; mode 1 holds only the five blocks; the study title leads home
      overview(); flush();
      const roots = () => $$("#nav .nav-mode").map((b) => b.dataset.mode).join();
      expect(roots() === `home,tour${D.elements || REP ? ",synth" : ""}` && $('#nav .nav-mode[data-mode="home"]').getAttribute("aria-selected") === "true" && !$("#nav .nav-tabs") && $("#nav").dataset.mode === "home",
        "navigation: three root tabs, Home selected, no row of tabs under it");
      click($('#nav .nav-mode[data-mode="tour"]'), "navigation: mode 1 from Home"); flush();
      const bt = $$("#nav .nav-tabs .nav-tab");
      expect(state.block === D.blocks[0].id && !state.step && bt.length === D.blocks.length && bt.every((b, i) => b.dataset.block === D.blocks[i].id) && !$('#nav [data-tab="home"]') &&
        $('#nav .nav-mode[data-mode="tour"]').getAttribute("aria-selected") === "true", "navigation: mode 1 from Home opens block 1; its row holds only the five blocks");
      selectStep(ORDER[ORDER.length - 1]); flush();
      click($("#title"), "header title"); flush();
      expect(!state.block && !state.step && !$("#home").hidden && $('#nav .nav-mode[data-mode="home"]').getAttribute("aria-selected") === "true" && $("#title").title === T("nav_home_link"), "navigation: the study title leads home from a step");
      if (D.elements) { openElem(ELEMS[2], false); flush(); click($("#title"), "header title"); flush(); expect(!state.elem && !$("#home").hidden, "navigation: the study title leads home from a sheet"); }
      // Next from Home is block 1's first step; Previous from it is Home
      click($('#map .tour.foot [data-tour="next"]'), "walk-through: next from Home"); flush();
      expect(state.step === ORDER[0] && D.steps[ORDER[0]].block === D.blocks[0].id && $('#detail > .tour.foot [data-tour="prev"]').textContent === T("tour_prev", T("nav_home")), "walk-through: Home → block 1's first step, and back to Home");
      click($('#detail > .tour.foot [data-tour="prev"]'), "walk-through: previous to Home"); flush();
      expect(!state.block && !state.step && !$("#home").hidden, "walk-through: previous from block 1's first step is Home");
    }
    if (D.gaps) { // CHG-0029: every note of a decision with no source is shown where it belongs
      for (const [tg, gs] of Object.entries(GAPS)) {
        if (tg.startsWith("elem:")) { if (!D.elements) continue; openElem(tg.slice(5), false); }
        else if (D.steps[tg]) selectStep(tg); else continue;
        flush();
        const root = $(tg.startsWith("elem:") ? "#elem-panel" : "#detail");
        for (const g of gs) expect(!!$(`.refs-drawer .ref-gap[data-gap="${g.id}"]`, root) && $(`.ref-gap[data-gap="${g.id}"]`, root).textContent.includes(pick(g.text)), `bibliography: note ${g.id} in ${tg}`);
      }
      overview(); flush();
    }
    if (BL) { // CHG-0031: the baseline-length view (RUN-0020 / RUN-0021, F5.19 §10)
      overview(); flush();
      click($('#nav .nav-mode[data-mode="synth"]'), "synthesis mode"); flush();
      const tab = $('#nav .nav-tab[data-tab="baseline"]');
      expect(!!tab, "baseline: a tab of the synthesis mode");
      if (tab) { click(tab, "baseline tab"); flush(); }
      const v = $("#rep-view"), F = BL.findings;
      expect(state.view === "baseline" && !v.hidden && v.dataset.view === "baseline" && writeHash.last.includes("v=baseline") &&
        $('#nav .nav-tab[data-tab="baseline"]').getAttribute("aria-selected") === "true", "baseline: open, selected and in the address");
      expect($$(".lb-e1 tbody tr", v).length === BL.e1.rows.length && $$(".lb-e1 tbody tr.same", v).length === BL.e1.rows.length && !!$('[data-e1="pass"]', v), "baseline: E1 bit for bit at every stage");
      expect($$(".lb-b0 tbody tr.diff", v).length === BL.b0.rows.filter((r) => r.values_different).length && $$(".lb-b0 tbody tr.diff", v).length > 0, "baseline: B-0 marks the stages that differ");
      expect($$(".lb-find", v).length === 3 && F.invariant.every((id) => $('.lb-find[data-find="invariant"]', v).textContent.includes(id)) &&
        F.sensitive.every((id) => $('.lb-find[data-find="sensitive"]', v).textContent.includes(id)) && $('.lb-find[data-find="sensitive"]', v).textContent.includes(ppL(F.sens_min, 1)) &&
        $('.lb-find[data-find="minimal"]', v).textContent.includes(ciL(F.p11_ci)), "baseline: the invariant, the minimal and the sensitive representations, with their figures");
      BL.order.forEach((id) => {
        const R = BL.reps[id], row = $(`.lb-table tr[data-rep="${id}"]`, v);
        expect(!!row && row.children[2].textContent === `${ppL(R.accept_all.change.mean)} ± ${numL(R.accept_all.change.sd, 2)}` && row.children[3].textContent === ciL(R.accept_all.ci) &&
          row.children[4].textContent === seedsL(R.classes_changed), `baseline: ${id}: change, interval and classes changed per seed`);
      });
      expect($$(".lb-forest .fgroup", v).length === BL.order.length, "baseline: the interval chart, one line per representation");
      for (const inp of BL.inputs) {
        const b = $(`.lb-inp [data-input="${inp}"]`, v);
        if (b) { click(b, `baseline input ${inp}`); flush(); }
        const figs = $$(".lb-grid .lb-cell", v);
        expect($(".lb-filter", v).dataset.input === inp && figs.length === BL.order.length && figs.every((f) => {
          const cs = BL.reps[f.dataset.rep].cuts[inp];
          return $$(".arm-a .pdot", f).length === cs.reduce((a, c) => a + c.pts_a.length, 0) && $$(".arm-b .pdot", f).length === cs.reduce((a, c) => a + c.pts_b.length, 0);
        }), `baseline: ${inp}: six Pareto panels with every observed cut × seed point of both arms`);
        expect($$(".lb-cuts-drawer table", v).length === BL.order.length && $$(".lb-cuts-drawer tbody tr", v).length === BL.order.length * 9 &&
          $$(".lb-equal-drawer tbody tr", v).length === BL.order.reduce((a, id) => a + BL.reps[id].equal_rejection[inp].length, 0), `baseline: ${inp}: the ten cuts and the estimates at equal rejection`);
      }
      expect($$(".lb-dev tbody tr", v).length === BL.order.length * BL.inputs.length && $$(".lb-dec tbody tr", v).length === BL.order.length * BL.inputs.length, "baseline: development concordance and decisions per representation and input");
      expect(!!$('.refs-drawer .ref-card[data-ref="alday2019-baseline-difficulties"]', v), "baseline: Alday (2019)'s warning in its references");
      selectStep("p2"); flush();
      const x = $('#detail [data-xlink="baseline"]');
      expect(!!x, "baseline: step p2 links to the view");
      if (x) { click(x, "p2 → baseline"); flush(); }
      expect(state.view === "baseline", "baseline: opened from p2");
      if (D.elements) {
        openElem("preprocesado", false); flush();
        const y = $('#elem-panel [data-open-view="baseline"]');
        expect(!!y, "baseline: linked from the preprocessing sheet");
        if (y) { click(y, "preprocessing sheet → baseline"); flush(); }
        expect(state.view === "baseline", "baseline: opened from the preprocessing sheet");
      }
      overview(); flush();
    }
    if (CP) { // CHG-0031: the overview of the 21 runs (F5.20)
      overview(); flush();
      openView("campaigns"); flush();
      const v = $("#rep-view");
      expect(state.view === "campaigns" && v.dataset.view === "campaigns" && writeHash.last.includes("v=campaigns") &&
        $('#nav .nav-tab[data-tab="campaigns"]').getAttribute("aria-selected") === "true", "campaigns: open, selected and in the address");
      expect($$(".cp-chrono tbody tr", v).length === CP.rows.length && CP.rows.reduce((a, r) => a + r.runs.length, 0) === CP.n_runs &&
        CP.rows.every((r) => $(`.cp-chrono tr[data-run="${r.runs[0]}"]`, v).children[4].textContent === T(`cp_st_${r.status}`)), `campaigns: chronology of the ${CP.n_runs} runs with each record's status`);
      expect($$(".cp-card", v).length === 7 + (REP ? 1 : 0) + (BL ? 1 : 0) && $$(".cp-card li", v).every((li) => !/—/.test(li.textContent)), "campaigns: one card per experimental block, every figure present");
      expect($(".cp-contrast", v).textContent.includes(cpF("cb_both")) && $(".cp-contrast", v).textContent.includes(cpF("contrast_amin")), "campaigns: the contrast between the two splits");
      expect($$(".cp-acc tbody tr", v).length === 6 + (REP ? 1 : 0) + (BL ? 1 : 0) && $$(".cp-filter tbody tr", v).length === 3 + (REP ? 1 : 0) && $$(".cp-auroc tbody tr", v).length === 1 + (REP ? 1 : 0),
        "campaigns: the three cross-experiment tables");
      expect($$(".cp-open li", v).length === CP.open_items && $$(".cp-disc [data-disc]", v).length === CP.discrepancies.length &&
        CP.discrepancies.every((x) => $(".cp-acc", v).textContent.includes(`${cpF(x.id)} †`)), "campaigns: open points, and the figures where the report's rounding differs marked †");
      for (const go of ["cmp", "baseline"]) {
        const b = $(`.cp-card [data-cp-go="${go}"]`, v);
        if (!b) continue;
        click(b, `campaigns → ${go}`); flush();
        expect(state.view === go, `campaigns: a card opens ${go}`);
        openView("campaigns"); flush();
      }
      overview(); flush();
    }
    if (DS && SY) { // CHG-0032: the Dataset / Benchmark selector and Synth-E2E (RUN-0023, F5.22)
      overview(); flush();
      expect(!$("#ds-wrap").hidden && $$("#ds-select option").length === DS.order.length && $("#ds-select").value === DS.default && $("#ds-badge").hidden && !synthDs(),
        "datasets: the selector lists every dataset, ds006890 by default, no synthetic badge");
      const pr = dsProfile("ds006890"), ps = dsProfile("synth");
      expect(pr.folds.length === pr.n_blocks && pr.n_sessions === pr.sessions.length && ps.n_sessions === ps.sessions.length && ps.folds.length === ps.n_blocks && ps.folds.every((f) => f.train + f.test <= ps.n_sessions),
        "datasets: the two profiles are self-consistent (sessions, blocks, folds)");
      const card = $('#map [data-ds-card="home"]');
      expect(!!card && card.textContent.includes(T("ds_synth_badge")), "datasets: the Synth-E2E card on the home page, with its label");
      if (card) { click($('[data-ds-go="home"]', card), "home card → Synth-E2E"); flush(); }
      const v = $("#ds-view");
      expect(synthDs() && !v.hidden && v.dataset.page === "home" && writeHash.last.includes("ds=synth") && $("#ds-select").value === "synth",
        "synth: opened from the home card, selected and in the address");
      expect(!$("#ds-badge").hidden && $("#ds-badge").textContent === T("ds_synth_badge") && $("#rep-wrap").hidden && $("#home").hidden && $("#map").hidden && $("#detail").hidden && $("#rep-view").hidden,
        "synth: the verification label always visible, ds006890's sections hidden, no representation selector");
      expect($$(".sy-expect tbody tr", v).length === 7 && $(".sy-why", v).textContent.includes(numL(100 * SY.preprocessing.decoy_agree, 1)) && $$("#nav .nav-tab", v.ownerDocument).length === 0,
        "synth: home with why it exists and the expected / observed table");
      for (const sc of ["signal", "null"]) {
        syGo("carga"); flush();
        const rb = $(`.sy-case [data-case="${sc}"]`, v);
        if (rb) { click(rb, `case ${sc}`); flush(); }
        const C = SY.cases[sc];
        expect(state.sc === sc && v.dataset.case === sc && (sc === "signal" || writeHash.last.includes("case=null")) && $$('#nav .nav-tab[data-sb]').length === SY_BLOCKS.length + 1, `synth ${sc}: the case selected, in the address; five blocks and the comparison in the bar`);
        expect($$(".sy-trial .chip", v).length === SY.samples.length && $$(".sy-tgrid .sy-cell", v).length === 4 && $$(".sy-tgrid .sy-line", v).length === 8, `synth ${sc}: sample trials at the four stages`);
        for (let i = 0; i < SY.samples.length; i++) {
          click($(`.sy-trial [data-trial="${i}"]`, v), `trial ${i}`); flush();
          const c = SY.samples[i].cases[sc];
          expect($(".sy-tgrid", v).dataset.trial === String(i) && $(".sy-samples .kv-table", v).textContent.includes(T(`sy_cl_${c.label}`)) &&
            (c.role !== "test" || $(".sy-samples .kv-table", v).textContent.includes(T(c.accepted ? "sy_t_acc" : "sy_t_rej", numL(c.difficulty, 3), c.bin))), `synth ${sc}: trial ${i}: label, bin and decision`);
        }
        syGo("pre"); flush();
        expect($$(".sy-grid .sy-cell", v).length === 12 && $$(".sy-grid .sy-line", v).length === 24 && $(".sy-grid", v).dataset.case === sc, `synth ${sc}: class means, 3 traces × 4 stages`);
        expect($$(".sy-diff tbody tr", v).length === SY.preprocessing.class_diff.length && $$(".sy-diff tr.sy-sig", v).length === 6, `synth ${sc}: class differences of F5.22 §3`);
        expect($$(".sy-cal rect", v).length === ps.n_sessions * ps.n_blocks && $$('.sy-cal [data-role="test"]', v).length === SY.folds.reduce((a, f) => a + f.test.length, 0) &&
          $$(".sy-folds tbody tr", v).length === ps.n_blocks, `synth ${sc}: the calendar, ${ps.n_sessions} sessions × ${ps.n_blocks} blocks`);
        syGo("train"); flush();
        expect(v.textContent.includes(intL(SY.design.n_features)) && v.textContent.includes(T("sy_m_order_v")), `synth ${sc}: the classifier's input and the order of events`);
        syGo("eval"); flush();
        expect($$(".sy-nofilter tbody tr", v).length === 3 && ["47", "72", "122"].every((s) => $(`.sy-nofilter tr[data-seed="${s}"]`, v).textContent.includes(intL(C.per_seed[s].correct))), `synth ${sc}: accuracy without filter per seed`);
        for (const inp of ["representation", "summaries"]) {
          const ib = $(`.sy-inp [data-input="${inp}"]`, v);
          if (ib) { click(ib, `input ${inp}`); flush(); }
          const c7 = C.cuts[inp][SY.shown.cut];
          expect($$(".sy-cuts-table tbody tr", v).length === 9 && $$(".sy-cuts .fdot", v).length === 9 &&
            $(`.sy-cuts-table tr[data-cut="${SY.shown.cut}"]`, v).textContent.includes(sgnL(c7.delta)) && $(`.sy-cuts-table tr[data-cut="${SY.shown.cut}"]`, v).textContent.includes(ciL(c7.ci)),
            `synth ${sc} ${inp}: nine cuts, chart and table, cut ${SY.shown.cut}'s ΔAcc and interval`);
        }
        syIns.inp = "representation";
        syGo("res"); flush();
        expect($$(".sy-null-table tbody tr", v).length === 9 && $$(".sy-null-table .dcell.excl", v).length === SY.coverage.intervals_excluding_0.length &&
          $$(".sy-perm-null tbody tr", v).length === SY.coverage.n_intervals && $$(".sy-worked tbody tr", v).length === 3 && $(".sy-cov", v).textContent.includes(numL(SY.coverage.normal["8"], 2)),
          `synth ${sc}: null control, permutation, coverage note and worked example`);
      }
      syGo("cmp"); flush();
      expect($$(".ds-compare tbody tr", v).length === 8 && $(".ds-compare", v).textContent.includes(numL(SY.cases.signal.accept_all_mean, 3)) && $(".ds-compare", v).textContent.includes(numL(SY.cases.null.accept_all_mean, 3)) &&
        (!REP || $(".ds-compare", v).textContent.includes(numL(REP.items.P01.metrics.accept_all.mean, 3))) && $$(".ds-reading li", v).length === 3 && !!$(".sy-claim", v), "synth: the comparison with ds006890, its three readings and the pending interpretation");
      // Alt + arrows walk the synthetic pages; the last page leads back to its home
      syGo("home"); flush();
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true })); flush();
      expect(state.sb === SY_BLOCKS[0], "synth: Alt + → opens block 1");
      syGo("cmp"); flush();
      expect(!!$('#ds-view .tour.foot [data-tour="restart"]'), "synth: the last page leads back to the synthetic home");
      // a dataset without the filter campaign (BCI Competition III-like): the filter's panels go, classification stays
      const keepS = ps.has_filter_campaign;
      ps.has_filter_campaign = false;
      syGo("eval"); flush();
      expect(!$(".sy-cuts-table", v) && !$(".sy-inp", v) && !!$(".sy-nofilter-campaign", v) && $$(".sy-nofilter tbody tr", v).length === 3, "datasets: has_filter_campaign = false hides the filter's panels and keeps classification");
      ps.has_filter_campaign = keepS;
      const sel = $("#ds-select");
      sel.value = "ds006890"; sel.dispatchEvent(new Event("change", { bubbles: true })); flush();
      expect(!synthDs() && v.hidden && !$("#home").hidden && $("#ds-badge").hidden && !writeHash.last.includes("ds="), "datasets: back to ds006890 from the selector");
      const keepR = pr.has_filter_campaign;
      pr.has_filter_campaign = false;
      openView("campaigns"); flush();
      expect(!$('#nav .nav-tab[data-tab="cmp"]') && $("#rep-wrap").hidden, "datasets: ds006890 without a filter campaign would hide the comparison tab and the selector");
      pr.has_filter_campaign = keepR;
      overview(); flush();
      if (REP) {
        openCmp(); flush();
        const cc = $('#rep-view [data-ds-card="cmp"]');
        expect(!!cc, "datasets: the Synth-E2E card in ds006890's comparison");
        if (cc) { click($('[data-ds-go="cmp"]', cc), "comparison card → Synth-E2E"); flush(); }
        expect(synthDs() && state.sb === "cmp", "datasets: the comparison card opens Synth-E2E's comparison");
      }
      selectStep(ORDER[0]); flush();
      expect(!synthDs() && state.step === ORDER[0] && !$("#detail").hidden, "datasets: a step of the pipeline (search, links) returns to ds006890");
      overview(); flush();
    }
    if (DS && BC) { // CHG-0033: Benchmark BCI III (RUN-0024, F5.23), the direct links and the dataset comparison
      overview(); flush();
      const pb = dsProfile("bci3"), v = $("#ds-view");
      expect($$("#ds-select option").length === DS.order.length && DS.order.slice(0, 3).join() === "ds006890,synth,bci3" && pb.n_sessions === 2 && pb.n_blocks === 1 && pb.has_filter_campaign === !!BB && pb.n_channels === 64 && pb.window_ms.join() === "0,3000" &&
        (!BB || (pb.available_representations.join() === "P01,P17,P06,P11,P12,P19" && pb.seeds.join() === "47,72,122")),
        "bci3: three datasets in the selector; BCI III's profile (2 sessions, 1 block, 64 channels, [0, 3000) ms; RUN-0025: six representations, three seeds, filter)");
      const card = $('#map [data-bc-card="home"]');
      expect(!!card && card.textContent.includes(T("ds_bci3_badge")), "bci3: its card on the home page, with its label");
      const sel = $("#ds-select"); sel.value = "bci3"; sel.dispatchEvent(new Event("change", { bubbles: true })); flush();
      expect(bciDs() && !v.hidden && v.dataset.ds === "bci3" && v.dataset.page === "home" && writeHash.last.includes("ds=bci3") && !$("#ds-badge").hidden && $("#ds-badge").textContent === T("ds_bci3_badge") && $("#rep-wrap").hidden && $("#home").hidden,
        "bci3: opened from the selector, in the address, its label visible, ds006890's sections and the representation selector hidden");
      expect(!!$(".bc-cite", v) && $(".bc-cite", v).textContent.includes("Lal") && $(".bc-cite", v).textContent.includes("NIPS") && $$(".bc-stats .stat", v).length === 4 && $('.bc-stats [data-v="car"] b', v).textContent === "82 / 100",
        "bci3: home with the dataset card, the required citation and the four tiles (82 / 100)");
      syGo("carga"); flush();
      expect($$("#nav .nav-tab[data-sb]").length === SY_BLOCKS.length + 1 && $("#nav .nav-mode.nav-home span").textContent === T("bc_page_home"), "bci3: five blocks and the comparison in the bar");
      expect($$(".bc-steps tbody tr", v).length === 6 && $$(".bc-trial [data-trial]", v).length === 2, "bci3 load: the six steps of the pressing protocol and the two followed trials");
      for (let i = 0; i < 2; i++) {
        click($(`.bc-trial [data-trial="${i}"]`, v), `trial ${i}`); flush();
        const tr = BC.followed[i];
        expect($(".bc-route", v).dataset.trial === String(tr.index) && $$(".bc-route li", v).length === 6 && $('.bc-route [data-st="count"] .tag', v).classList.contains(tr.correct ? "ok" : "exp") && $(".bc-route", v).textContent.includes(tr.label),
          `bci3 load: trial #${tr.index} from its source file to the count`);
      }
      syGo("pre"); flush();
      expect($$(".bc-shift rect.bc-bar", v).length === 12 && $$(".bc-split rect.bc-seg", v).length === 8 && $(".bc-split", v).textContent.includes("6 / 94") && v.textContent.includes(numL(BC.shift.car.mean, 1)),
        "bci3 pre: the day-2 shift per band (2 × 6 bars) and the predicted classes (4 × 2 segments; 6 / 94 without CAR)");
      syGo("train"); flush();
      expect($$(".bc-reps .bc-rep", v).length === (REP ? REP.order.length : 1) && $$('.bc-reps [data-state="run"]', v).length === (BB ? 6 : 1) && !!$('.bc-reps [data-rep="P06"][data-state="run"]', v), "bci3 train: the representations run (six with RUN-0025)");
      if (BB) { // CHG-0034: RUN-0025's block runs, panel, filter and map; the representation and the seed synchronised with the address and with Pressing
        expect($$(".bb-own tbody tr", v).length === 6 && $$(".bb-own tbody td span[data-seed]", v).length === 18 && BB.reps.every((r) => BB.seeds.every((s) => $(`.bb-own tr[data-rep="${r}"] span[data-seed="${s}"]`, v).textContent === `${BB.own[r][s].hits} / 100`)),
          "bb: the 18 block runs (6 representations × 3 seeds), own-MLP hits");
        click($('.bb-chips[data-where="train"] .bb-rep [data-rep="P11"]', v), "rep P11"); flush();
        click($('.bb-chips[data-where="train"] .bb-seed [data-seed="72"]', v), "seed 72"); flush();
        expect(state.rep === "P11" && state.seed === 72 && writeHash.last.includes("rep=P11") && writeHash.last.includes("seed=72") && $(".bb-sel", v).dataset.rep === "P11" && $(".bb-sel", v).dataset.seed === "72" &&
          $(".bb-sel", v).textContent.includes(`${BB.own.P11["72"].hits} / 100`) && $$(".bb-conf td", v).map((x) => x.textContent).join() === BB.own.P11["72"].confusion.flat().join(), "bb: representation and seed chips → P11, seed 72, in the address, its run, hits and confusion");
        expect($$(".bb-panel tbody tr", v).length === 9 && !!$('.bb-panel tr[data-model="lda_shrinkage"] [data-st="mem"]', v) && $('.bb-panel tr[data-model="lda_shrinkage"]', v).textContent.includes(`${BB.panel.P01_bin20.lda_shrinkage["72"]} / 100`) && !!$('.bb-mem [data-st="mem"]', v),
          "bb: the panel, LDA × the whole temporal signal Omitted (memory), LDA on the 20-ms bins run; the consensus note (6 → 5 models)");
      }
      syGo("eval"); flush();
      const row = (k) => $(`.bc-results tr[data-v="${k}"]`, v).textContent;
      expect($$(".bc-results tbody tr", v).length === 3 && row("car").includes("82 / 100") && row("nocar").includes("56 / 100") && row("graz").includes("59 / 100") && row("car").includes(numL(0.731, 3)) && row("car").includes(numL(0.89, 3)) && $$(".bc-conf", v).length === 3,
        "bci3 eval: 82, 56 and 59 / 100, the primary's exact interval [0.731, 0.890], three confusion matrices");
      const cm = (k) => $$(`.bc-conf[data-v="${k}"] td`, v).map((x) => x.textContent).join();
      expect(cm("car") === "49,1,17,33" && cm("nocar") === "6,44,0,50" && cm("graz") === "11,39,2,48", "bci3 eval: the confusion matrices [[49, 1], [17, 33]], [[6, 44], [0, 50]], [[11, 39], [2, 48]]");
      if (BB) {
        const F = BB.filter.P11.representation.own, c0 = $('.bb-filter-table tr[data-cut="0"]', v);
        expect(state.rep === "P11" && $$(".bb-filter-table tbody tr", v).length === 10 && c0.textContent.includes(numL(F[0].rejected_pct, 1)) && c0.textContent.includes(sgnL(F[0].delta, 1)) && c0.textContent.includes(ciL(F[0].ci, 1)) &&
          $$(".bb-filter-ctl ~ figure .sy-cuts .fdot, .chart .sy-cuts .fdot", v).length === F.filter((c) => c.cut < 9 && c.delta != null).length, "bb eval: P11's filter (representation, own network): ten cuts, cut 0's real rejected %, ΔAcc and interval; ΔAcc against the real rejected %");
        click($('.bb-mask [data-k="summaries"]', v), "mask summaries"); flush(); click($('.bb-net [data-k="fixed"]', v), "net fixed"); flush();
        const G = BB.filter.P11.summaries.fixed;
        expect($('.bb-filter-table tr[data-cut="4"]', v).textContent.includes(numL(G[4].rejected_pct, 1)), "bb eval: mask and network chips (summaries, fixed decoder)");
        bbIns.mask = "representation"; bbIns.net = "own";
      } else expect(!$(".sy-cuts-table", v) && !$(".sy-inp", v) && !!$('.bc-na [data-st="na"]', v) && !!$(".sy-nofilter-campaign", v), "bci3 eval: no filter panel; the filter marked Not applicable");
      syGo("res"); flush();
      expect($$(".bc-pub circle.bc-dot", v).length === 27 && $$(".bc-pub .bc-mark", v).length === 3 && $$("[data-diff]", v).length === 6 && $$("[data-limit]", v).length === 6 && !!$(".bc-cite", v),
        "bci3 res: 27 published entries, the three variants, the Graz differences, the limits and the citation");
      if (BB) expect($$(".bb-map tbody tr", v).length === 35 && $$('.bb-map [data-st="t_no_equivalent"]', v).length === BB.test_counts.no_equivalent && $$('.bb-map [data-st="t_pending"]', v).length === BB.test_counts.pending, "bb res: the 35 tests of the battery and their states");
      syGo("cmp"); flush();
      expect($$(".ds-side tbody tr", v).length === 15 && !!$('.ds-side [data-x="base"] [data-st="na"]', v) && !!$('.ds-side [data-x="chrono"] [data-st="na"]', v) && $$('.ds-side [data-x="w500"] [data-st="pending"]', v).length === 2 &&
        !!$('[data-ds-card="cmp"]', v) && $$(".acc-chart .acc-s", v).length >= 2, "bci3 cmp: Pressing next to BCI III with its technical card, Not applicable (design), Pending (500-ms window), the filter charts, the synthetic check one click away");
      if (BB) {
        expect($('.ds-side [data-x="res"]', v).textContent.includes(`${BB.own.P11["72"].hits} / 100`) && $('.ds-side [data-x="res"]', v).textContent.includes(`${BC.variants.car.correct} / 100`) && !$('.ds-side [data-x="lda"] [data-st="mem"]', v),
          "bci3 cmp: P11 · seed 72 carried over from the train page: its own MLP and the initial test side by side; LDA run for P11");
        click($('.bb-chips[data-where="cmp"] .bb-rep [data-rep="P17"]', v), "rep P17"); flush();
        expect(!!$('.ds-side [data-x="lda"] [data-st="mem"]', v) && $('.ds-side [data-x="res"]', v).textContent.includes(`${BB.own.P17["72"].hits} / 100`), "bci3 cmp: P17 → LDA Omitted (memory) on the whole signal");
      }
      syGo("home"); flush();
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true })); flush();
      expect(bciDs() && state.sb === SY_BLOCKS[0], "bci3: Alt + → opens block 1");
      // direct links
      readHash(`#ds=bci3&lang=${LANG}`); render(); flush();
      expect(bciDs() && state.sb === "home", "link: #ds=bci3 opens the benchmark's home");
      readHash(`#ds=bci3&rep=P06&elem=representaciones&lang=${LANG}`); render(); flush();
      expect(bciDs() && state.sb === "train" && !state.elem, "link: #ds=bci3&rep=P06&elem=representaciones opens the benchmark's representation page");
      readHash(`#ds=bci3&elem=comparar&lang=${LANG}`); render(); flush();
      expect(bciDs() && state.sb === "cmp", "link: #ds=bci3&elem=comparar opens the benchmark's comparison");
      readHash(`#ds=pressing&rep=P06&elem=representaciones&lang=${LANG}`); render(); flush();
      expect(!altDs() && state.ds === "ds006890" && state.elem === "representaciones" && state.rep === "P06" && !$("#map").hidden, "link: #ds=pressing&rep=P06&elem=representaciones opens Pressing's sheet of representations with P06");
      readHash(`#rep=P06&elem=representaciones&lang=${LANG}`); render(); flush();
      expect(!altDs() && state.elem === "representaciones" && state.rep === "P06", "link: the old #rep=P06&elem=representaciones still opens Pressing");
      readHash(`#elem=comparar&lang=${LANG}`); render(); flush();
      expect(!altDs() && state.view === "cmp" && !!$("#rep-view .ds-side") && !!$('#rep-view [data-bc-card="cmp"]') && $$("#rep-view .acc-glob tbody tr").length === ACC_REPS().length && $$("#rep-view .acc-chart .acc-s").length >= 2 && writeHash.last.includes("v=cmp"),
        "link: #elem=comparar opens the comparison, Pressing next to BCI III at its top");
      readHash(`#ds=synth&lang=${LANG}`); render(); flush();
      expect(synthDs() && state.sb === "home", "link: #ds=synth opens the synthetic check");
      if (BB) {
        readHash(`#ds=bci3&rep=P12&seed=122&elem=representaciones&lang=${LANG}`); render(); flush();
        expect(bciDs() && state.sb === "train" && state.rep === "P12" && state.seed === 122 && $(".bb-sel").dataset.rep === "P12" && $(".bb-sel").dataset.seed === "122", "link: #ds=bci3&rep=P12&seed=122&elem=representaciones opens that run");
        readHash(`#elem=comparar&rep=P06&seed=72&lang=${LANG}`); render(); flush();
        expect(state.view === "cmp" && $('#rep-view .ds-side [data-x="res"]').textContent.includes(`${BB.own.P06["72"].hits} / 100`), "link: #elem=comparar&rep=P06&seed=72: the comparison of Pressing follows the representation and the seed");
      }
      if (BB) { // CHG-0035: the global table, the real-accuracy chart and its toggle, the transition table
        readHash(`#elem=comparar&lang=${LANG}`); render(); flush();
        const rv = $("#rep-view");
        expect($$(".acc-glob tbody tr", rv).length === 6 && $$(".acc-glob td[data-b]", rv).length === (FD ? 30 : 24) && $('.acc-glob tr[data-rep="P06"] td[data-b="initial"]', rv).textContent === pctL(BC.variants.car.accuracy) &&
          $('.acc-glob tr[data-rep="P01"] td[data-b="synth"]', rv).textContent.includes(pctL(SY.cases.signal.accept_all_mean)), "acc: the global table, 6 representations × 4 benchmarks, the initial test on P06 and Synth-E2E on P01");
        click($('.acc-glob tr[data-rep="P11"]', rv), "row P11"); flush();
        const rv2 = $("#rep-view"), bs = accSeries("bci3", "P11", "representation");
        expect(state.rep === "P11" && writeHash.last.includes("rep=P11") && $(".acc-glob tr.current", rv2).dataset.rep === "P11" && $(".acc-chart", rv2).classList.contains("mode-acc") &&
          $$(".acc-chart .acc-s", rv2).length === 2 && $$('.acc-chart .acc-dot[data-cut="base"]', rv2).length === 2, "acc: a row selects P11; % Acc real by default, both benchmarks from their 0 %-rejected origin");
        click($('.acc-bench [data-k="bci3"]', rv2), "bench bci3"); flush();
        const r0 = $('.acc-trans tr[data-cut="0"]', $("#rep-view"));
        expect(r0.textContent.includes(`${pctL(bs.base)} → ${pctL(bs.pts[0].acc)}`) && r0.textContent.includes(`${pctL(0.61)} → ${pctL(0.6707822909950569)}`) && r0.textContent.includes(sgnL(6.078229099505695, 1)) &&
          r0.textContent.includes(ciL([-3.3983211703840763, 14.994929400478444], 1)) && $$(".acc-trans tbody tr").length === 10 && $(".acc-note").dataset.bench === "bci3", "acc: the transition table of BCI III, P11, cut 0: 61.0 % → 67.1 %, +6.1 pp [−3.4; +15.0]");
        click($('.acc-mode [data-k="delta"]'), "mode delta"); flush();
        expect($(".acc-chart").classList.contains("mode-delta") && $$(".acc-chart .acc-ci").length > 0, "acc: the toggle shows ΔAcc (pp) with intervals");
        click($('.acc-glob tr[data-rep="P01"]'), "row P01"); flush();
        expect($$(".acc-chart .acc-s").length === 3 && !!$('.acc-bench [data-k="synth_null"]'), "acc: P01 adds Synth-E2E to the chart and its two cases to the table");
        accIns.mode = "acc"; accIns.inp = "representation"; accIns.bench = "pressing";
      }
      state.seed = 47;
      if (REP) state.rep = REP.order[0];
      setDs("ds006890"); overview(); flush();
    }
    if (SG) { // CHG-0041: the stage-by-stage inspector of every dataset, and FordA / FordB (DEC-0107)
      overview(); flush();
      const pct2 = (v) => `${numL(v, 2)} %`;
      const noCd = (sel, root) => $$(sel, root).filter((e) => !e.closest(".st-cd")); // the stage's own panel, without the CAR-per-sheet block
      openElem("preprocesado", false); flush();
      let ins = $('.st-insp[data-ds="ds006890"]');
      const P = stChainOf("ds006890");
      expect(!!ins && ins.dataset.stage === "car" && $$(".st-table thead th", ins).length === P.stages.length + 1 && $$(".st-stage", ins).length === P.stages.length &&
        $('.st-table tr[data-k="neg_pct"] td:nth-child(2)', ins).textContent === pct2(P.stages[0].stats.neg_pct) && $('.st-table tr[data-k="shape"] td:nth-child(5)', ins).textContent.includes("500"),
        "inspector Pressing: the chain (raw → CAR → baseline → crop → z-score → representation → standardisation), the forensic table, % negatives of the raw stage, the crop's shape");
      expect(noCd(".st-cols .st-col", ins).length === 2 && noCd(".st-wave", ins).length === 2 && noCd(".st-band", ins).length === 4 && !!$(".st-note", ins), "inspector Pressing: before / after, aggregated profiles with their IQR bands, the automatic note");
      { // CHG-0041 follow-up: input (grey) and result (blue) named by number and role; what each operation subtracted; the crop's discarded span
        const pc = P.C, nm = (i) => `${i + 1}. ${stLabel(P.stages[i], P.rep)}`;
        expect($$(".st-over", ins).length === 2 && $$(".st-line.st-in", ins).length === 2 && $$(".st-line.st-out", ins).length === 2 &&
          $(".st-legend", ins).textContent.includes(T("st_in_car", 1, T("st_sig_raw"))) && $(".st-legend", ins).textContent.includes(T("st_out_car", 2, T("st_sig_car"))) &&
          pc.ops.set.car_ref.length >= 2 && pc.ops.set.car_ref.every(([g]) => $('.st-ops[data-op="car"]', ins).textContent.includes(g)) &&
          $$(".st-table thead th", ins).slice(1).every((th, i) => th.textContent.startsWith(nm(i))),
          "inspector Pressing CAR: «1. Señal cruda (antes de CAR)» in grey, «2. Señal tras CAR (resultante)» in blue, the spatial reference subtracted per group, the table's numbered stages");
        { const D = pc.car_diag, cd = $(".st-cd", ins);
          expect(!!D && !!cd && D.sheets.length === 2 && D.sheets.every((x) => !!$(`.st-cd-table tr[data-sheet="${x.sheet}"]`, cd) && !!$(`.st-cd-fig[data-sheet="${x.sheet}"] .st-band.st-c0`, cd) &&
              x.after[2] <= D.eps && x.ci[0] <= x.auc && x.auc <= x.ci[1] && x.classes.every((c) => c.mean.length === x.classes[0].mean.length)) &&
              $$('.st-cd-fig [data-shade="win"]', cd).length === 2 && D.sheets.every((x) => $(".st-cd-note", cd).textContent.includes(x.sheet)) &&
              D.sheets.reduce((a, x) => a + x.n_ch, 0) === pc.all_channels.length && D.n_test === pc.set.n,
            "inspector Pressing CAR per sheet: before / μ_sheet(t) / after per sheet (|mean| ≤ 1e-12 µV), Left vs Right separability, class curves with the window, the automatic note"); }
        click($('.st-stage[data-stage="baseline"]', ins), "stage baseline"); flush(); ins = $('.st-insp[data-ds="ds006890"]');
        expect(!!$('.st-ops[data-op="baseline"]', ins) && pc.channels.every((c) => $('.st-ops[data-op="baseline"]', ins).textContent.includes(c)) && $$('[data-shade="win"]', ins).length === 2,
          "inspector Pressing baseline: the mean subtracted per channel over −700..−500 ms, the window marked");
        click($('.st-stage[data-stage="crop"]', ins), "stage crop"); flush(); ins = $('.st-insp[data-ds="ds006890"]');
        expect($$('[data-shade="drop"]', ins).length === 2 && $(".st-legend", ins).textContent.includes(T("st_discarded", intL(200))) &&
          $(".st-legend", ins).textContent.includes(T("st_in_crop", 3, T("st_sig_baseline"), intL(700))), "inspector Pressing crop: the 700-sample signal, the discarded 200 samples marked, the 500-sample result over it");
        click($('.st-stage[data-stage="zscore"]', ins), "stage zscore"); flush(); ins = $('.st-insp[data-ds="ds006890"]');
        expect(!!$(".st-zexpl", ins) && $$(".st-over", ins).length === 0 && $$(".st-col", ins).length === 2 && $$(".st-col .chart-title", ins)[0].textContent === T("st_in_zscore", 4, T("st_sig_crop"), "µV"),
          "inspector Pressing z-score: input in µV and result in z side by side (two axes), why the waveform is kept");
        click($('.st-stage[data-stage="car"]', ins), "stage car"); flush(); ins = $('.st-insp[data-ds="ds006890"]');
      }
      click($('.st-view [data-k="sA"]', ins), "trial A"); flush(); ins = $('.st-insp[data-ds="ds006890"]');
      expect(noCd(".st-wave", ins).length === 2 && $$(".heat-svg", ins).length === 2, "inspector Pressing: the authorised training trial, waves and maps before and after");
      click($('.st-stage[data-stage="std"]', ins), "stage std"); flush(); ins = $('.st-insp[data-ds="ds006890"]');
      expect(ins.dataset.stage === "std" && (state.rep === "P01" ? !!$(".st-na", ins) : $$(".heat-svg", ins).length >= 1), "inspector Pressing: the representation's standardisation (or Not applicable for P01)");
      click($('.st-rep [data-k="P06"]', ins), "rep P06"); flush(); ins = $('.st-insp[data-ds="ds006890"]');
      expect(state.rep === "P06" && $('.st-stage[data-stage="rep"]', ins).textContent.includes("P06") && $$(".heat-svg", ins).length === 2, "inspector Pressing: the representation follows the chips (P06, standardised)");
      state.rep = REP ? REP.order[0] : state.rep;
      openElem("datos", false); flush();
      expect($('.st-insp[data-ds="ds006890"]').dataset.stage === "raw", "inspector Pressing: the sheet «Datos» opens on the raw stage");
      overview(); flush();
      if (SY && SG.synth) {
        setDs("synth"); syGo("pre"); flush();
        const si = $('.st-insp[data-ds="synth"]');
        expect(!!si && $$(".st-stage", si).length === 5 && noCd(".st-wave", si).length === 2, "inspector Synth-E2E: five stages (raw with decoy → CAR → baseline → crop → z-score), before / after");
      }
      if (BC && SG.bci3) {
        setDs("bci3"); syGo("pre"); flush();
        let bi = $('.st-insp[data-ds="bci3"]');
        expect(!!bi && $$(".st-stage.na", bi).length === (stChainOf("bci3").rep === "P01" ? 3 : 2) && $$(".st-rep .chip", bi).length === 2, "inspector BCI III: baseline and crop Not applicable (and P01's standardisation); P01 and P06");
        click($('.st-view [data-k="sB"]', bi), "trial #2"); flush(); bi = $('.st-insp[data-ds="bci3"]');
        expect($$(".heat-svg", bi).length === 2 && bi.textContent.includes("#2"), "inspector BCI III: trial #2 (authorised), waves and maps");
        expect(!!$('.st-ops[data-op="car"]', bi) && $('.st-ops[data-op="car"]', bi).textContent.includes(T("st_car_all", intL(64))) && $$(".st-over", bi).length === 2,
          "inspector BCI III CAR: the mean of the 64 channels subtracted in trial #2, raw (grey) and after CAR (blue) on one axis");
        { const D = SG.bci3.car_diag, cd = $(".st-cd", bi);
          expect(!!D && !!cd && D.sheets.length === 1 && D.sheets[0].n_ch === 64 && $$(".st-cd-table tbody tr", cd).length === 1 && $(".st-cd-table", cd).textContent.includes(T("st_cd_grid", intL(64))) &&
              D.n_test === 100 && $$(".st-cd-fig [data-shade]", cd).length === 0 && cd.textContent.includes(T("st_cd_cls_y_minus1")),
            "inspector BCI III CAR: the 8 × 8 grid as one sheet, classes y−1 / y+1, LDA day 1 → day 2 over the whole window"); }
        click($('.st-stage[data-stage="baseline"]', bi), "stage baseline"); flush(); bi = $('.st-insp[data-ds="bci3"]');
        expect(!!$(".st-na", bi) && $$(".st-wave", bi).length === 0, "inspector BCI III: the baseline stage says why it does not apply");
      }
      if (FD && SG.ford) {
        setDs("ford"); flush();
        const fv = $("#ds-view");
        expect(fordDs() && !fv.hidden && $("#ds-badge").textContent === T("ds_ford_badge") && $$('.stats [data-k]', fv).length === 2, "ford: selected, its label, two STSF tiles");
        syGo("pre"); flush();
        let fi = $('.st-insp[data-ds="ford"]');
        expect(!!fi && $$("svg", fi).length === 0 && !!$(".st-statsonly", fi) && $$(".st-stage.na", fi).length === 2 && $$(".st-table thead th", fi).length === 7,
          "ford inspector: statistics only (no SVG: no series, wave or map), CAR and baseline Not applicable, six stages");
        click($('.st-sub [data-k="FordB"]', fi), "FordB"); flush(); fi = $('.st-insp[data-ds="ford"]');
        expect($$("svg", fi).length === 0 && $('.st-table tr[data-k="neg_pct"] td:nth-child(2)', fi).textContent === pct2(SG.ford.FordB.stages[0].stats.neg_pct), "ford inspector: FordB's statistics");
        syGo("train"); flush();
        expect($$(".fd-panel tbody tr", fv).length === 10 && $('.fd-panel tr[data-clf="stsf"]', fv).textContent.includes(numL(FD.panel.FordA.find((x) => x.classifier === "stsf").accuracy, 4)) &&
          $$(".fd-pairs tbody tr", fv).length === 5 && $$(".fd-disc p", fv).length === FD.discrepancies.length && fv.textContent.includes(numL(0.14, 2)), "ford: the panel of 10 (STSF), STSF's Spearman pairs with the documented discrepancies, |ρ| ≤ 0.14");
        syGo("eval"); flush();
        expect($$(".fd-masks tbody tr", fv).length === 8 && $('.fd-masks tr[data-ds="FordA"][data-inp="summaries"][data-clf="stsf"]', fv).textContent.includes("2 / 146"), "ford: the same masks on the MLP and STSF (FordA summaries: 2 of 146 errors)");
        syGo("res"); flush();
        expect($$(".fd-cons tbody tr", fv).length === 16 && $('.fd-cons tr[data-ds="FordB"][data-inp="summaries"][data-cons="stsf_tree_ensembles"]', fv).textContent.includes(sgnL(3.70, 2)), "ford: consensus with and without STSF (FordB summaries at 20 %: +3.70 pp)");
        syGo("cmp"); flush();
        expect($$(".fd-side tbody tr", fv).length === 9 && $$('.fd-side [data-st="na"]', fv).length === 2, "ford cmp: its metadata, CAR and baseline Not applicable");
        readHash(`#elem=comparar&lang=${LANG}`); render(); flush();
        expect(!!$('#rep-view .fd-side') && !!$('#rep-view .acc-glob td[data-b="ford"]'), "ford in Pressing's comparison: its card and its column in the table without filter");
        readHash(`#ds=ford&sb=train&lang=${LANG}`); render(); flush();
        expect(fordDs() && state.sb === "train", "link: #ds=ford&sb=train");
      }
      setDs("ds006890"); overview(); flush();
    }
    { // CHG-0028: the linear walk-through crosses every page from the home page to the comparison, with no dead end, and back
      overview(); flush();
      const seen = [], footBar = () => $$("#sheet .tour.foot").filter((b) => !b.closest("[hidden]"));
      for (let k = 0; k <= TOUR.length; k++) {
        const pos = tourIndex(), bars = footBar();
        seen.push(TOUR[pos]);
        expect(bars.length === 1, `walk-through: one foot bar on ${TOUR[pos]} (${bars.length})`);
        const nx = bars[0] && $('[data-tour="next"]', bars[0]);
        expect(!bars[0] || $('[data-tour="pos"]', bars[0]).textContent === tourPos(pos), `walk-through: position shown on ${TOUR[pos]}`);
        if (!nx) { expect(pos === TOUR.length - 1 && !!bars[0] && !!$('[data-tour="restart"]', bars[0]), `walk-through: only the last page has no «next», and it leads home (${TOUR[pos]})`); break; }
        expect(nx.classList.contains("tour-next") && nx.textContent === nextLabel(pos, pos + 1), `walk-through: «next» on ${TOUR[pos]} names ${TOUR[pos + 1]}`);
        nx.click(); flush();
      }
      expect(seen.join() === TOUR.join(), `walk-through: ${seen.length} pages in the canonical order, expected ${TOUR.length} (home, ${ORDER.length} steps${REP ? ", comparison" : ""})`);
      let back = 0;
      while (tourIndex() > 0 && back <= TOUR.length) { const pv = $('#sheet .tour.foot [data-tour="prev"]'); if (!pv) break; pv.click(); flush(); back += 1; }
      expect(tourIndex() === 0 && back === TOUR.length - 1, `walk-through: back to the home page in ${back} steps`);
      // the labels announce a new path and the next block
      const b0 = D.blocks[0], b1 = D.blocks[1];
      if (b0.paths.length > 1) { const p1 = b0.paths[1], last0 = b0.paths[0].steps[b0.paths[0].steps.length - 1]; selectStep(last0); flush();
        expect($('#detail > .tour.foot [data-tour="next"]').textContent === T("tour_next_path", 2, trString(p1.title), stTitle(p1.steps[0])), `walk-through: ${last0} announces the next path`); }
      const lastB0 = ORDER[ORDER.indexOf(b1.paths[0].steps[0]) - 1];
      selectStep(lastB0); flush();
      expect($('#detail > .tour.foot [data-tour="next"]').textContent === T("tour_next_block", 2, trString(b1.title), stTitle(b1.paths[0].steps[0])), `walk-through: ${lastB0} announces the next block`);
      // Alt + → / ← (on the page, not on a tab or a table)
      overview(); flush();
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true })); flush();
      expect(state.step === ORDER[0], "walk-through: Alt + → opens the first step");
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", altKey: true, bubbles: true, cancelable: true })); flush();
      expect(state.step === ORDER[1], "walk-through: Alt + → again, the second step");
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", altKey: true, bubbles: true, cancelable: true })); flush();
      expect(state.step === ORDER[0], "walk-through: Alt + ← goes back");
      const sel0 = state.step;
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true })); flush();
      expect(state.step === sel0, "walk-through: a plain arrow does not move");
      overview(); flush();
    }
    if (D.elements) { // CHG-0028: a step and its sheet, both ways, back to the same place
      for (const [sid, el] of [["p8", "preprocesado"], [BAT_STEP, "representaciones"], ["b3", "datos"], ["t4", "modelos-ih"], ["v3", "metricas"]]) {
        if (!D.steps[sid] || (sid === BAT_STEP && !REP)) continue;
        selectStep(sid); flush();
        const tab = sid === BAT_STEP ? null : "code";
        if (tab) click($(`#detail .insp-tab[data-tab="${tab}"]`), `${sid}: inspector tab ${tab}`);
        const x = $('#detail [data-xlink="elem"]');
        expect(!!x && x.dataset.elem === el, `${sid}: a link to the sheet «${el}»`);
        if (!x) continue;
        x.click(); flush();
        const bk = $('#elems [data-xlink="back"]');
        expect(state.elem === el && $('#nav .nav-mode[data-mode="synth"]').getAttribute("aria-selected") === "true" && $(`#nav .elem-tab[data-elem="${el}"]`).getAttribute("aria-selected") === "true" && !!bk && bk.dataset.step === sid,
          `${sid}: the sheet «${el}» opens in mode 2 with the way back`);
        if (!bk) continue;
        bk.click(); flush();
        expect(state.step === sid && !state.elem && $('#nav .nav-mode[data-mode="tour"]').getAttribute("aria-selected") === "true" && (!tab || $("#detail .inspector").dataset.tab === tab), `${sid}: back to the same step${tab ? `, inspector on «${tab}»` : ""}`);
      }
      openElem("datos", false); flush();
      const go = $("#elem-panel [data-elem-go]");
      expect(!!go, "elements datos: a link to a step");
      if (go) {
        const sid = go.dataset.elemGo;
        go.click(); flush();
        const bk = $('#detail [data-xlink="back"]');
        expect(state.step === sid && !!bk, `elements datos → ${sid}: the step offers the way back to the sheet`);
        if (bk) { bk.click(); flush(); expect(state.elem === "datos", `${sid} → elements datos: back to the sheet`); }
      }
      // each mode remembers where the reader left it
      selectStep("t4"); flush();
      click($('#nav .nav-mode[data-mode="synth"]'), "mode 2"); flush();
      expect(state.elem === "datos", "navigation: mode 2 reopens the last sheet");
      click($('#nav .nav-mode[data-mode="tour"]'), "mode 1"); flush();
      expect(state.step === "t4", "navigation: mode 1 reopens the last step");
      overview(); flush();
    }
    function checkStep(sid, where) {
      const st = D.steps[sid], det = $("#detail");
      flush();
      expect(!det.hidden && det.dataset.step === sid, `${where}: detail of ${sid}`);
      expect($("#map .expansion").dataset.block === st.block, `${where}: block ${st.block} expanded`);
      expect($$("#map .node.active").length === 1 && $("#map .node.active").dataset.step === sid, `${where}: active node`);
      if (REP && sid === BAT_STEP) { // block 2's representation step: drawn from the selected representation, not from RUN-0004's spec
        const it = REP.items[state.rep];
        expect(det.dataset.rep === state.rep && $(".shape-chain", det).dataset.dims === String(it.dims_out) && $$(".code-drawer .codeblock", det).length === it.code_items.length &&
          $$(".rv-checks li", det).length === it.checks.length, `${where}: representation step of ${state.rep}`);
        return;
      }
      const main = $(".main-code .codeblock", det);
      expect(main && $(".ln.hit .n", main).textContent === String(st.main.line), `${where}: highlighted line`);
      expect(!!main && (!st.main.vscode) === !$("a.btn", main), `${where}: editor link only in the local build`);
      const deps = $$(".deps > .dep", det);
      expect(deps.length === st.deps.length, `${where}: ${deps.length} deps, expected ${st.deps.length}`);
      deps.forEach((d, k) => { $("summary", d).click(); expect(d.open && !!$(".codeblock, pre.file", d), `${where}: dep ${k} opens with content`); counts2.deps_opened += 1; });
      const nChecks = $$(".checklist li", det).length;
      expect(nChecks === st.checks.length, `${where}: ${nChecks} checks rendered, expected ${st.checks.length}`);
      expect($$(".checklist li.bad", det).length === st.checks.filter((c) => !c.ok).length, `${where}: failed checks shown as failed`);
      counts2.checks_rendered += nChecks;
      const nTr = st.traces.length;
      expect($$(".traces > *", det).length === nTr, `${where}: traces`);
      counts2.charts += $$(".traces svg.svg-chart, .traces .shapes", det).length;
      expect(!!$(".refs", det) === !!(st.references && st.references.length), `${where}: references only when present`);
      const vis = stepVisuals(st), shown = $$(".visuals > .visual", det);
      expect(shown.length === vis.length, `${where}: ${shown.length} visuals, expected ${vis.length}`);
      vis.forEach((v, k) => { expect(shown[k] && shown[k].dataset.kind === v.kind, `${where}: visual ${k} is ${v.kind}`); counts2.kinds[v.kind] = (counts2.kinds[v.kind] || 0) + 1; });
      counts2.visuals += shown.length;
      if (st.io && st.io.kinds) for (const k of Object.values(st.io.kinds)) expect(!!$(`.io .vk-link[data-vk="${k}"]`, det) && !!$(`.visual[data-kind="${k}"]`, det), `${where}: declared kind ${k} has a badge and a visual`);
      const ofKind = (kind) => [shown.filter((f) => f.dataset.kind === kind), vis.filter((x) => x.kind === kind)];
      { const [els, vs] = ofKind("table"); els.forEach((f, k) => expect($$(".tc-table tbody tr", f).length === vs[k].rows.length, `${where}: table card rows`)); }
      { const [els, vs] = ofKind("tensor"); els.forEach((f, k) => { expect($$(".tshape", f).length === vs[k].stages.length && $$(".heat svg", f).length === vs[k].stages.filter((x) => x.heat).length, `${where}: tensor stages and heatmaps`); counts2.heatmaps += $$(".heat svg", f).length; }); }
      { const [els, vs] = ofKind("waveform"); els.forEach((f, k) => {
        const v = vs[k], C = v.ref ? SH[v.ref] : null;
        if (v.mode === "continuous") {
          const wins = C.events.filter((e) => e.trial);
          expect($$(".cev", f).length === C.events.length && $$(".cev.haswin", f).length === wins.length && $$("path.cont-line", f).length === C.channels.length,
            `${where}: continuous view: ${$$(".cev", f).length} marks, ${$$("path.cont-line", f).length} lanes`);
          expect($$("svg.cont rect.wkeep", f).length === wins.length && $$("svg.cont rect.wband", f).length === wins.length, `${where}: continuous view: one window per selected event`);
          expect(C.values.every((ch) => ch.length === C.values[0].length) && Math.abs(C.values[0].length / C.fs - (C.t_stop - C.t_start)) < 1e-6, `${where}: continuous view: samples cover the stretch`);
          wins.forEach((e) => {
            $(`.cev.haswin[data-trial="${e.trial}"]`, f).dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
            const on = $$(".cev.on", f), head = $(".cont-zoom .cz-head", f);
            expect(on.length === 1 && on[0].dataset.trial === e.trial && $$(".cont-zoom path.wl", f).length === C.channels.length && !!head && head.textContent.includes(shortTrial(e.trial)) &&
              C.zoom[e.trial][0].length === -C.window.start_ms * C.zoom_fs / 1000, `${where}: window of ${e.trial} opens full-rate`);
            counts2.windows_opened += 1;
          });
        } else if (v.mode === "chain") {
          const cur = $(".chain-step[aria-checked=\"true\"]", f);
          expect(!!cur && cur.dataset.stage === v.focus && !!$(`.chain-step.here[data-stage="${v.focus}"]`, f), `${where}: chain opens on ${v.focus}`);
          C.stages.forEach((x, i) => {
            $(`.chain-step[data-stage="${x.id}"]`, f).dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
            const prev = i ? C.stages[i - 1] : null, ov = !!prev && prev.unit === x.unit;
            expect($$(".chain-plot path.wl.after", f).length === C.channels.length && $$(".chain-plot path.wl.before", f).length === (prev ? C.channels.length : 0) &&
              $$(".chain-plot svg", f).length === (prev && !ov ? 2 : 1), `${where}: chain stage ${x.id}: lines (the input in grey: same axis, or its own axis when the unit changes)`);
            expect(!prev || LANG !== "es" || $(".chain-info .ci-io", f).textContent.includes(prev.in) && $(".chain-info .ci-io", f).textContent.includes(x.out), `${where}: chain stage ${x.id}: input and result named`);
            if (x.id === "car") expect(C.car_ref.length >= 2 && C.car_ref.every(([g]) => $('.ci-ops[data-op="car"]', f).textContent.includes(g)), `${where}: chain CAR: the spatial reference subtracted per group`);
            if (x.id === "base") expect(C.channels.every((c) => $('.ci-ops[data-op="base"]', f).textContent.includes(c)), `${where}: chain baseline: the mean subtracted per channel`);
            if (x.id === "crop") expect($$(".chain-plot rect.wband", f).length === 1 && (LANG !== "es" || f.textContent.includes(`Descartada (${C.n_full - C.n_crop} muestras)`)), `${where}: chain crop: the discarded samples marked`);
            expect($(".chain-info", f).textContent.includes(x.source) && (x.step === sid || !!$(`.chain-info [data-goto="${x.step}"]`, f)), `${where}: chain stage ${x.id}: source and link to ${x.step}`);
            counts2.chain_stages += 1;
          });
        } else expect($$("path.wl", f).length === v.channels.length * v.series.length, `${where}: waveform lines`);
        counts2.waveforms += 1;
      }); }
      { const [els, vs] = ofKind("hierarchy"); els.forEach((f, k) => {
        const Hd = SH[vs[k].ref];
        if (vs[k].mode === "tree") {
          const B = Hd, ds = B.dataset;
          expect(f.dataset.mode === "tree" && $(".bt-dataset > .bt-head", f).textContent.includes(intEs(ds.n_edf)) && $(".bt-dataset > .bt-head", f).textContent.includes(intEs(ds.n_sessions)),
            `${where}: tree: dataset level with ${ds.n_edf} EDF`);
          expect(B.subjects.reduce((a, x) => a + x.n_runs, 0) === ds.n_edf, `${where}: tree: subjects add up to the EDF count`);
          expect($$(".bt-subject", f).length === B.subjects.length && $$(".bt-subject.sel", f).length === 1 && $(".bt-subject.sel", f).dataset.key === `sub:${B.subject}`, `${where}: tree: subjects, ${B.subject} selected`);
          B.subjects.forEach((sj) => {
            const nd = $(`.bt-subject[data-key="sub:${sj.name}"]`, f);
            expect(!!nd && $$(".bt-task", nd).length === sj.tasks.length && $(".bt-head", nd).textContent.includes(intEs(sj.n_runs)), `${where}: tree: sub-${sj.name}: ${sj.tasks.length} tasks, ${sj.n_runs} runs`);
            expect(sj.tasks.reduce((a, t) => a + t.n_runs, 0) === sj.n_runs, `${where}: tree: sub-${sj.name}: tasks add up`);
            counts2.tree_nodes += 1 + sj.tasks.length;
          });
          expect($$(".bt-task.sel", f).length === 1 && $(".bt-task.sel", f).dataset.key === `task:${B.subject}:${B.task}`, `${where}: tree: task filter`);
          const head = $(`.bt-subject[data-key="sub:${B.subject}"] > .bt-head`, f), kids = head.nextElementSibling;
          head.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          expect(kids.hidden && head.getAttribute("aria-expanded") === "false", `${where}: tree: subject collapses`);
          head.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          expect(!kids.hidden && head.getAttribute("aria-expanded") === "true", `${where}: tree: subject expands`);
          expect($$(".bt-day", f).length === B.days.length && $$(".bt-day.has", f).length === B.days.filter((d) => d.trials).length, `${where}: tree: ${B.days.length} day chips`);
          expect(B.days.reduce((a, d) => a + d.trials, 0) === B.n_trials && B.days.reduce((a, d) => a + d.runs.filter((r) => r.selected).length, 0) === B.n_scope, `${where}: tree: days add up to ${B.n_trials} trials and ${B.n_scope} runs`);
          const cardsOk = () => $$(".bt-daycard", f).every((c) => {
            const d = B.days.find((x) => x.name === c.dataset.day), sel = d.runs.filter((r) => r.selected);
            return $$(".bt-run", c).length === d.runs.length && $$(".bt-run.sel .bt-file", c).length === 4 * sel.length && $$(".bt-run.sel", c).length === sel.length &&
              sel.every((r) => $(`.bt-run[data-run="${r.key}"]`, c).textContent.includes(intEs(r.trials)) && (!r.acq || $(`.bt-run[data-run="${r.key}"] .bt-time`, c).textContent === r.acq.slice(11, 19)));
          });
          expect($$(".bt-daycard", f).length === B.defaults.length && B.defaults.every((d) => !!$(`.bt-daycard[data-day="${d}"]`, f)) && cardsOk(), `${where}: tree: default days ${B.defaults.join(", ")} open with runs and files`);
          expect($$(".bt-run.example", f).length === 1, `${where}: tree: the example recording is marked`);
          for (const d of B.days.filter((x) => !B.defaults.includes(x.name)).slice(0, 3)) {
            $(`.bt-day[data-day="${d.name}"]`, f).dispatchEvent(new MouseEvent("click", { bubbles: true }));
            expect($$(".bt-daycard", f).length === B.defaults.length + 1 && !!$(`.bt-daycard[data-day="${d.name}"]`, f) && cardsOk(), `${where}: tree: ses-${d.name} opens`);
            $(`.bt-daycard[data-day="${d.name}"] .bt-close`, f).dispatchEvent(new MouseEvent("click", { bubbles: true }));
            expect($$(".bt-daycard", f).length === B.defaults.length && $(`.bt-day[data-day="${d.name}"]`, f).getAttribute("aria-pressed") === "false", `${where}: tree: ses-${d.name} closes`);
            counts2.tree_days_opened += 1;
          }
          return;
        }
        Hd.folds.forEach((fo, b) => {
          $(`.chip[data-block="${b}"]`, f).dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
          expect($$(".hday", f).length === Hd.days.length && $$(".hday.train", f).length === fo.train.length && $$(".hday.test", f).length === fo.test.length,
            `${where}: fold ${b}: days by side`);
          const tr = $('.hsubset[data-side="train"]', f), te = $('.hsubset[data-side="test"]', f);
          expect(!!tr && !!te && +tr.dataset.n === fo.n_train && +te.dataset.n === fo.n_test && tr.textContent.includes(intEs(fo.n_train)) && te.textContent.includes(intEs(fo.n_test)),
            `${where}: fold ${b}: subset sizes`);
          const runsOf = (names) => names.reduce((a, nm) => a + Hd.days.find((d) => d.name === nm).n, 0);
          expect(runsOf(fo.train) === fo.n_train && runsOf(fo.test) === fo.n_test, `${where}: fold ${b}: days add up to the subsets`);
          expect(!!$(".hunused", f) === (Hd.days.length > fo.train.length + fo.test.length), `${where}: fold ${b}: later days shown apart`);
          const cards = $$(".hcard", f);
          expect(cards.length === 2, `${where}: fold ${b}: ${cards.length} days open by default, expected 2`);
          cards.forEach((c) => {
            const d = Hd.days.find((x) => x.name === c.dataset.day), side = fo.train.includes(d.name) ? "train" : "test";
            expect(c.classList.contains(side) && $$(".hrun", c).length === d.runs.length, `${where}: fold ${b}: ${d.name} shows its ${d.runs.length} runs on the ${side} side`);
          });
          const other = $(".hday:not(.open)", f), name = other && other.dataset.day;
          if (other) other.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          flush();
          expect(!!name && $$(".hcard", f).length === 3 && !!$(`.hcard[data-day="${name}"]`, f), `${where}: fold ${b}: clicking ${name} opens it`);
          const close = $(`.hcard[data-day="${name}"] .hcard-head`, f);
          if (close) close.dispatchEvent(new MouseEvent("click", { bubbles: true }));
          flush();
          expect($$(".hcard", f).length === 2, `${where}: fold ${b}: closing ${name}`);
          counts2.hier_folds += 1; counts2.hier_days_opened += 1;
        });
        $('.chip[data-block="0"]', f).dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
      }); }
      { const [els, vs] = ofKind("figure"); els.forEach((f, k) => {
        const im = $("img", f), v = vs[k];
        if (!v.src_dark) return;
        for (const t of ["dark", "light"]) {
          document.documentElement.dataset.theme = t; themedImages();
          expect(im.getAttribute("src") === (t === "dark" ? v.src_dark : v.src), `${where}: figure follows the ${t} theme`);
          counts2.theme_swaps += 1;
        }
        applyTheme(theme);
      }); }
      { const [els, vs] = ofKind("schema"); els.forEach((f, k) => {
        const v = vs[k], S = SH.schemas[v.ref];
        expect($$(".snode", f).length === S.nodes.length, `${where}: schema ${v.ref} nodes`);
        expect(!!$(`.snode.here[data-node="${v.focus}"]`, f) && !!$(`.snode.sel[data-node="${v.focus}"]`, f), `${where}: schema focus ${v.focus}`);
        for (const n of S.nodes) {
          $(`.snode[data-node="${n.id}"]`, f).dispatchEvent(new MouseEvent("click", { bubbles: true }));
          const hit = $(".schema-panel .ln.hit .n", f);
          expect(!!hit && hit.textContent === String(n.code.line), `${where}: schema node ${n.id} opens its code`);
          expect(!n.step || n.step === sid || !!$(`.schema-panel [data-goto="${n.step}"]`, f), `${where}: schema node ${n.id} links to ${n.step}`);
          counts2.schema_nodes += 1;
        }
        for (const x of S.variants || []) {
          $(`.chip[data-variant="${x.id}"]`, f).dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
          const off = S.nodes.filter((n) => n.branch && !x.branches.includes(n.branch)).length;
          expect($$(".snode.off", f).length === off, `${where}: variant ${x.id}: ${$$(".snode.off", f).length} nodes off, expected ${off}`);
          counts2.schema_variants += 1;
          if (x.arch) {
            const A = x.arch, box = $(".arch", f), all = A.parts.concat([A.hp]);
            expect(!!box && box.dataset.family === A.family && box.dataset.model === x.id && $$(".apart", f).length === all.length, `${where}: ${x.id}: architecture ${A.family} with ${all.length} parts`);
            const flat = (t) => norm(t).replace(/\s+/g, "");
            for (const p of all) {
              const g = $(`.apart[data-part="${p.id}"]`, f);
              if (!g) { expect(false, `${where}: ${x.id}: part ${p.id} missing`); continue; }
              g.dispatchEvent(new MouseEvent("click", { bubbles: true }));
              const hit = $(".schema-panel .ln.hit .n", f), g2 = $(`.apart[data-part="${p.id}"]`, f);
              expect(!!hit && hit.textContent === String(p.code.line) && g2.classList.contains("sel"), `${where}: ${x.id}.${p.id} opens its code`);
              expect($$(".schema-panel .sp-params tbody tr", f).length === p.params.length, `${where}: ${x.id}.${p.id}: ${p.params.length} effective parameters`);
              const txt = flat(g2.textContent);
              p.lines.forEach((line) => expect(txt.includes(flat(line)), `${where}: ${x.id}.${p.id} paints "${line}"`));
              expect(!p.step || p.step === sid || !!$(`.schema-panel [data-goto="${p.step}"]`, f), `${where}: ${x.id}.${p.id} links to ${p.step}`);
              counts2.arch_parts += 1;
            }
            counts2.arch_models += 1;
          }
        }
      }); }
      overflow(where);
      counts2.steps += 1;
    }
    for (const r of D.routes) {
      click($("#routes-btn"), "routes button");
      click($(`#routes-menu [data-route-id="${r.id}"]`), `route ${r.id}`);
      r.steps.forEach((sid, k) => {
        if (k) click($('#routebar [data-route="next"]'), `${r.id}: next`);
        expect($('#routebar [data-route="pos"]').textContent === `Paso ${k + 1} de ${r.steps.length}`, `${r.id}: position ${k + 1}`);
        checkStep(sid, `${r.id}/${k + 1}`);
      });
      counts2.routes[r.id] = r.steps.length;
    }
    state.route = null;
    for (const sid of Object.keys(D.steps)) {
      D.steps[sid].deps.filter((d) => d.step).forEach((d) => {
        selectStep(sid);
        click($(`#detail .dep [data-goto="${d.step}"]`), `${sid}: goto ${d.step}`);
        expect($("#detail").dataset.step === d.step, `${sid}: goto lands on ${d.step}`);
        counts2.gotos += 1;
      });
    }
    // search: every step is findable by its title and by its main function
    for (const st of Object.values(D.steps)) {
      expect(searchSteps(st.title)[0] && searchSteps(st.title).some((r) => r.id === st.id), `search: title of ${st.id}`);
      if (st.main.func) expect(searchSteps(st.main.func).some((r) => r.id === st.id), `search: function ${st.main.func} → ${st.id}`);
      counts2.search += 1;
    }
    openSearch(); $("#search-input").value = "zscore"; $("#search-input").dispatchEvent(new Event("input"));
    expect($$("#search-results li[data-step]").length > 0, "search: results list");
    closeSearch();
    if (D.debug) { click($("#debug-btn"), "debug button"); expect($$("#debug-view tr.bp").length === D.debug.breakpoints.length && $("#map").hidden, `debug view: ${$$("#debug-view tr.bp").length}/${D.debug.breakpoints.length} breakpoints, map hidden ${$("#map").hidden}, debug ${state.debug}`); }
    else expect($("#debug-btn").hidden, "anonymous: no debug button");
    expect(!document.body.innerHTML.includes("vscode:") || !META.anonymous, "anonymous: no editor links in the page");
    // ---- home page, contextual help, representations, comparison, bibliography
    overview(); flush();
    // CHG-0027/CHG-0029: the context of the study opens only from the four hotspots on the engraving
    {
      const fr = $("#frontis"), ir = $("img", fr).getBoundingClientRect();
      const pins = $$(".hs-pin", fr);
      expect(pins.length === 4 && pins.every((p, i) => p.dataset.hs === HS[i]), "home: four hotspots on the engraving");
      expect(!$(".hs-pills, .hs-pill") && $$("#home .hs-hint").length === 1 && $("#home .hs-hint").textContent === T("hs_hint"), "home: no row of buttons under the engraving, one hint that the pins open");
      for (const p of pins) { const d = $(".hs-dot", p).getBoundingClientRect(); expect(d.left >= ir.left - 1 && d.right <= ir.right + 1 && d.top >= ir.top - 1 && d.bottom <= ir.bottom + 1, `home: hotspot ${p.dataset.hs} on the engraving`); }
      for (const k of HS) {
        const pin = $(`.hs-pin[data-hs="${k}"]`, fr);
        pin.dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
        const card = $("#hs-modal .hs-card");
        expect(!!card && card.dataset.hs === k && $("h2", card).textContent === pick(C.intro[`${k}_t`]) && writeHash.last.includes(`hs=${k}`) && pin.getAttribute("aria-expanded") === "true", `home: hotspot ${k} opens its card`);
        const refs = XREFS[`hs:${k}`] || [], gs = GAPS[`hs:${k}`] || [];
        expect(refs.length > 0 && $$(".refs-drawer .ref-card", card).length === refs.length && $$(".refs-drawer .ref-gap", card).length === gs.length && $(".refs-drawer .dr-title", card).textContent === T("biblio_title_n", refs.length), `home: hotspot ${k}: bibliography drawer with ${refs.length} quotes`);
        if (k === "prove") for (const key of ["rq", "h"]) {
          const n = $$(`[data-mp="${key}"] .mp-items > li`, card).length;
          expect(n === C.mp[key].length && n > 0, `home: ${n} ${key} items, expected ${C.mp[key].length} from the Master Plan`);
          counts2.mp_items += n;
        }
        overflow(`home: hotspot ${k}`);
        $("#hs-modal").dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        // the focus goes back to the pin (checked only when the document has the system focus: headless runs may not)
        expect(!$("#hs-modal") && !state.hs && !writeHash.last.includes("hs=") && (document.activeElement === pin || !document.hasFocus()), `home: hotspot ${k} closes with Escape and gives the focus back`);
      }
      readHash("#hs=how&lang=es"); render(); openHs(state.hs);
      expect(!!$('#hs-modal .hs-card[data-hs="how"]'), "home: #hs=how opens that card"); closeHs(); overview(); flush();
      // one screen: on a desktop window the five blocks and the tabs of the elements are visible without scrolling
      if (innerWidth >= 1300 && innerHeight >= 700) {
        const nav = $("#nav").getBoundingClientRect(), flow = $("#map .flow-host").getBoundingClientRect(), nx = $('#map .tour.foot [data-tour="next"]').getBoundingClientRect();
        expect(scrollY === 0 && nav.bottom <= innerHeight && flow.bottom <= innerHeight && nx.bottom <= innerHeight, `home: navigation bar, flow and «next» within the first screen (${Math.round(nx.bottom)} / ${innerHeight} px)`);
      }
    }
    const tryHelps = (root, where) => {
      for (const b of $$("button.help", root)) {
        b.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(!pop.hidden && pop.dataset.help === b.dataset.help && $$(".hp-row", pop).length === 3 && !!$(".hp-title", pop).textContent, `${where}: help ${b.dataset.help} opens with what / source / reading`);
        b.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        expect(pop.hidden, `${where}: help ${b.dataset.help} closes`);
        counts2.helps += 1;
      }
    };
    expect($$("#home button.help, #map button.help").length >= 1, "overview: help icons");
    tryHelps(document.body, "overview");
    for (const sid of ORDER) {
      const st = D.steps[sid];
      selectStep(sid); flush();
      const det = $("#detail"), isRep = !!REP && sid === BAT_STEP;
      const hiddenOrClosed = (d) => !!d && (d.classList.contains("in-tab") ? !!d.closest(".insp-panel").hidden : !d.open);
      expect(!!$("h2 button.help", det) && hiddenOrClosed($(".code-drawer", det)), `${sid}: help on the title, code out of sight until asked for`);
      expect(!!$(".audit-drawer", det) === (isRep || !!(st.audit || st.checks.length || st.evidence.length)) && (!$(".audit-drawer", det) || hiddenOrClosed($(".audit-drawer", det))), `${sid}: audit out of sight until asked for`);
      expect(!$$(".checklist", det).some((c) => !c.closest(".audit-drawer")), `${sid}: no check list outside the audit drawer`);
      const refs = isRep ? (XREFS[`rep:${state.rep}`] || []) : st.references;
      const cards = $$(".ref-card", det);
      expect(cards.length === refs.length, `${sid}: ${cards.length} bibliography cards, expected ${refs.length}`);
      cards.forEach((c, k) => expect(c.textContent.includes(refs[k].quote) && c.textContent.includes(refs[k].page), `${sid}: reference ${refs[k].id} shows its quote and page`));
      counts2.bib_cards += cards.length;
    }
    if (REP) {
      // ---- the representation is the pipeline's global state: blocks 2-5 follow the selector (DEC-0085)
      const sel = $("#rep-select");
      expect(!$("#rep-wrap").hidden && $$("option", sel).length === REP.order.length, `selector: ${$$("option", sel).length} representations, expected ${REP.order.length}`);
      const digits = (t) => String(t || "").replace(/\D/g, "");
      for (const id of REP.order) {
        overview(); flush();
        sel.value = id; sel.dispatchEvent(new Event("change")); flush();
        const it = REP.items[id], bat = id !== REP.order[0];
        openElem("representaciones"); flush();
        expect(state.rep === id && $(".rep-cat .elem-card.current") && $(".rep-cat .elem-card.current").dataset.repId === id && writeHash.last.includes(`rep=${id}`), `selector: ${id} marks its card in the representations tab and the hash`);
        // block 1: shared by the whole battery
        openBlock("carga"); flush();
        expect(!!$('#map .bat-banner[data-banner="carga"]'), `${id}: block 1 says loading and windowing are shared`);
        selectStep("b4"); flush();
        expect($("#detail").dataset.bat === "shared" && !!$("#detail .bat-tag"), `${id}: b4 carries the shared tag`);
        // block 2: the lane and the representation step
        openBlock("pre"); flush();
        const node = $(`#map .node[data-step="${BAT_STEP}"]`);
        expect(!!node && $(".nrep", node).textContent.includes(id) && digits($(".nrep", node).textContent).endsWith(String(it.dims_out)), `${id}: block 2's lane shows ${id} and ${it.dims_out}`);
        expect(!!$('#map .bat-banner[data-banner="pre"]') === bat, `${id}: block 2 banner only for a battery representation`);
        if (bat) expect($$('#map .node[data-bat="shared"]').length === 9, `${id}: the nine preprocessing steps of RUN-0004 marked shared`);
        click(node, `${id}: representation node`); flush();
        let det = $("#detail");
        expect(det.dataset.step === BAT_STEP && det.dataset.rep === id && writeHash.last.includes(`s=${BAT_STEP}`), `${id}: representation step and hash`);
        expect($$(".rv-steps > li", det).length === it.steps.length && $(".shape-chain", det).dataset.dims === String(it.dims_out), `${id}: ${it.steps.length} steps and the shape chain to ${it.dims_out}`);
        expect($$(".code-drawer .codeblock", det).length === it.code_items.length && it.code_items.length > 0 &&
          it.code_items.every((c) => c.file.endsWith("preprocessing/representations.py")), `${id}: ${it.code_items.length} exact classes of representations.py in the code drawer`);
        expect(!!$(".bat-tag", det) === !bat, `${id}: P01's note on RUN-0004's flattening only for P01`);
        const S = it.sample;
        if (S) {
          S.trials.forEach((t) => {
            $(`.rv-sample .chip[data-trial="${t}"]`, det).dispatchEvent(new MouseEvent("click", { bubbles: true }));
            const n = $$(".rv-heat rect.cell", det).length;
            expect(n === S.rows.length * S.cols.length && $(".rv-heat-host", det).dataset.trial === t, `${id}: trial ${t}: ${n} cells, expected ${S.rows.length * S.cols.length}`);
            counts2.rep_cells += n;
          });
        }
        expect($$(".rv-checks li", det).length === it.checks.length && !$(".rv-checks li.bad", det), `${id}: ${it.checks.length} reproduction checks rendered, none failed`);
        counts2.rep_checks += it.checks.length;
        expect($$(".rv-runs tbody tr", det).length === it.runs.length && $$(".rv-code tbody tr", det).length === it.code.length, `${id}: runs and code modules in the audit drawer`);
        expect(!!$('.rv-code tr[data-status="experimental"]', det) === it.code.some((c) => c.status === "experimental"), `${id}: experimental modules labelled`);
        expect($$(".ref-card", det).length === (XREFS[`rep:${id}`] || []).length, `${id}: bibliography cards`);
        tryHelps(det, `${id} ${BAT_STEP}`);
        overflow(`${id} ${BAT_STEP}`);
        // block 3: what the battery trains
        openBlock("train"); flush();
        expect(!!$('#map .bat-banner[data-banner="train"]') === bat, `${id}: block 3 banner only for a battery representation`);
        if (bat) expect(["t6", "t8"].every((x) => $(`#map .node[data-step="${x}"]`).classList.contains("bat-notrun")) && $('#map .node[data-step="t3"]').classList.contains("bat-replaced"), `${id}: block 3 lanes mark t6, t8 not run and t3 replaced`);
        selectStep("t4"); flush(); det = $("#detail");
        if (!bat) {
          const fig = $('#detail .visual[data-kind="schema"]');
          expect(det.dataset.bat === "full" && !$(".bat-lead", det) && !$(".r4-ref", det) && $$(".chip[data-variant]", fig).length === SH.schemas.model.variants.length && !$(".chip[data-role]", fig), `${id}: t4 shows RUN-0004's nine models in full`);
        } else {
          expect(det.dataset.bat === "battery" && !!$(".bat-lead", det) && !!$(".r4-ref", det) && !$(".r4-ref", det).open, `${id}: t4 battery lead, RUN-0004 folded`);
          const fig = $('.bat-panel .visual[data-kind="schema"]', det);
          expect(!!fig && fig.dataset.rep === id && digits($('.snode[data-node="xtr"] .ssub', fig).textContent).endsWith(String(it.dims_out)) &&
            digits($('.snode[data-node="xte"] .ssub', fig).textContent).endsWith(String(it.dims_out)), `${id}: t4 schema input dimension ${it.dims_out}`);
          for (const m of $$(".chip[data-variant]", fig).map((c) => c.dataset.variant)) {
            const role = it.models[m] ? it.models[m].role : "notrun", chip = $(`.chip[data-variant="${m}"]`, fig);
            expect(chip.dataset.role === role, `${id}: t4 model ${m} is ${chip.dataset.role}, expected ${role}`);
            chip.dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
            expect(!!$(`.schema-panel .sp-role.${role}`, fig), `${id}: t4 ${m} panel names its role`);
            if (role !== "notrun") {
              expect(digits($('.apart[data-part="in"] .asub', fig).textContent).endsWith(String(it.dims_out)), `${id}: t4 ${m} architecture input = ${it.dims_out}`);
              $('.apart[data-part="hp"]', fig).dispatchEvent(new MouseEvent("click", { bubbles: true }));
              const hp = $(".schema-panel", fig).textContent;
              expect(Object.keys(it.models[m].params).every((k) => hp.includes(k)), `${id}: t4 ${m} hyperparameters from the runs' config.json`);
            } else expect(!$(".arch", fig), `${id}: t4 ${m} has no architecture (not run)`);
          }
          expect(["test", "reference"].every((r) => Object.values(it.models).some((x) => x.role === r)) && Object.values(it.models).filter((x) => x.role === "reference").length === 6, `${id}: one test model and six reference models`);
          {
            const A = SH.schemas[`model@${id}`].variants.find((x) => x.id === "mlp").arch, mp = it.models.mlp.params, hid = (mp.hidden_layer_sizes || [100])[0];
            const ls = A.parts.flatMap((p) => p.lines || []), def = (k) => ls.some((l) => l.startsWith(`${k} =`) && l.endsWith("· por defecto de scikit-learn"));
            expect(["activación", "solver", "learning_rate_init", "batch_size"].every(def) && Object.keys(mp).every((k) => !def(k)), `${id}: t4 MLP labels the scikit-learn defaults and only them`);
            expect(digits(A.parts.find((p) => p.id === "opt").desc).includes(String(it.dims_out * hid + 2 * hid + 1)) && digits(A.parts.find((p) => p.id === "h1").desc).includes(String(it.dims_out)), `${id}: t4 MLP descriptions follow the dimension ${it.dims_out}`);
          }
          tryHelps(det, `${id} t4`);
          overflow(`${id} t4`);
          selectStep("t1"); flush(); det = $("#detail");
          expect($$(".units-grid .u-cell.test", det).length === it.blocks.length && $$(".units-grid .u-cell.ref", det).length === 6 * it.blocks.length &&
            $$(".units-grid tbody tr", det).length === SH.schemas.model.variants.length, `${id}: t1 units: test classifier and six reference models in block ${it.blocks.join(", ")}`);
          selectStep("t3"); flush();
          expect($("#detail").dataset.bat === "replaced" && !!$(`#detail [data-goto="${BAT_STEP}"]`), `${id}: t3 replaced by the representation step`);
          for (const x of ["t6", "t8", "r3", "r5"]) { selectStep(x); flush(); expect($("#detail").dataset.bat === "notrun" && !!$("#detail .bat-lead.notrun") && !!$("#detail .r4-ref"), `${id}: ${x} not run in the battery`); }
          selectStep("t5"); flush();
          expect($$("#detail .bat-fit tbody tr").length === it.runs.length && $$("#detail .bat-fit tbody tr.nc").length === REP.campaign.findings.not_converged[id],
            `${id}: t5 one fit row per run, ${REP.campaign.findings.not_converged[id]} marked as not converged`);
          selectStep("t7"); flush();
          const pr = it.runs.filter((r) => r.predictions), nPred = pr.length * (S ? S.trials.length : 0);
          expect(pr.length === it.seeds.length && pr.every((r) => r.block === 1) && $$("#detail .bat-pred tbody tr").length === nPred && nPred > 0 &&
            $$('#detail .bat-pred tbody tr:not([data-block="1"])').length === 0, `${id}: t7 predictions of the sample trials, block-1 runs only (${nPred})`);
          selectStep("t9"); flush();
          expect($$("#detail .bat-predfile tbody tr").length === pr.length && $$("#detail .bat-pred tbody tr").length === nPred, `${id}: t9 file and rows`);
        }
        // blocks 4 and 5: only the metrics each run computed, the preliminary label, the comparison one click away
        for (const x of ["v1", "v2", "v3", "v4", "v5", "r1", "r2", "r3", "r4", "r5", "r6"]) {
          selectStep(x); flush(); det = $("#detail");
          if (bat) {
            expect(det.dataset.bat === BAT_MODE[x] && !!$(".bat-panel .prelim", det) && !!$(".bat-panel [data-open-cmp]", det), `${id}: ${x} battery (${BAT_MODE[x]}) with the preliminary label and the comparison`);
            expect(!$(".bat-panel svg.confusion, .bat-panel .chart.confusion", det), `${id}: ${x} no confusion matrix computed by the viewer`);
            tryHelps($(".bat-panel", det), `${id} ${x}`);
          } else expect(det.dataset.bat === "full" && !$(".bat-panel", det) && !$(".bat-lead", det), `${id}: ${x} shows RUN-0004`);
          overflow(`${id} ${x}`);
        }
        if (bat) {
          selectStep("v3"); flush();
          expect($$("#detail .bat-acc tbody tr").length === it.runs.length + 2 && $('#detail .bat-acc [data-mean="pooled"]').textContent.includes(statTxt(it.metrics.accept_all)) &&
            $('#detail .bat-acc [data-mean="runs"]').textContent.includes(statTxt(it.metrics.blocks_accept_all)), `${id}: v3 accept-all of the ${it.runs.length} runs, their mean and the pooled one per seed`);
          selectStep("r2"); flush();
          expect(!!$(`#detail svg.cmp-curve .cgroup[data-rep="${id}"]:not(.dim)`), `${id}: r2 curve with ${id} in focus`);
          openBlock("res"); flush();
          expect(!!$("#map .prelim") && !!$("#map [data-open-cmp]"), `${id}: block 5 header keeps the preliminary label and the comparison button`);
        }
        counts2.rep_views += 1;
      }
      // the old address of the separate view lands on block 2's representation step
      readHash(`#v=rep&rep=${REP.order[2]}&lang=${LANG}`); render(); flush();
      expect(state.step === BAT_STEP && state.rep === REP.order[2] && !state.view && $("#detail").dataset.rep === REP.order[2] && writeHash.last.includes(`s=${BAT_STEP}`) && !writeHash.last.includes("v=rep"),
        `old #v=rep&rep= opens the representation step (step ${state.step}, rep ${state.rep}, view ${state.view}, hash ${writeHash.last})`);
      openBlock("res"); flush();
      click($("#map [data-open-cmp]"), "comparison button"); flush();
      const v = $("#rep-view");
      expect(v.dataset.view === "cmp" && writeHash.last.includes("v=cmp"), "comparison: view and hash");
      expect($$(".cmp-table tbody tr", v).length === REP.order.length && !!$(".prelim", v), "comparison: one row per representation and the campaign label");
      { // CHG-0030: RUN-0019's 144 runs and its evaluation (F5.17 §5)
        const Cp = REP.campaign, F = Cp.findings;
        expect(Cp.n_runs === 144 && REP.order.every((id) => REP.items[id].runs.length === Cp.per_rep &&
          new Set(REP.items[id].runs.map((r) => `${r.block}/${r.seed}`)).size === Cp.per_rep), "comparison: 6 × 24 runs, one per block × seed");
        REP.order.forEach((id) => {
          const row = $(`.cmp-table tr[data-rep="${id}"]`, v).children, M = REP.items[id].metrics;
          expect(row[2].textContent === String(Cp.per_rep) && row[5].textContent.startsWith(sgnL(M.vs_p01.pp)) && row[5].textContent.includes(ciL(M.vs_p01.ci)) &&
            row[8].textContent === `${F.not_converged[id]} / ${Cp.per_rep}`, `comparison: ${id}: runs, difference to P01 with its interval, MLP not converged`);
        });
        const note = $(".camp-find .camp-note", v), nt = note ? note.textContent : "";
        expect(!!note && nt.includes(numL(F.acc_min, 2)) && nt.includes(numL(F.acc_max, 2)) && F.above.every((r) => nt.includes(vsP01(r))) && F.below_excl.every((r) => nt.includes(vsP01(r))) &&
          nt.includes(T("camp_sel", F.ci_excl, F.ci_total)) && nt.includes(numL(F.auroc_min, 2)) && REP.order.every((r) => !F.not_converged[r] || nt.includes(T("camp_conv_item", r, F.not_converged[r], Cp.per_rep, "").slice(0, -2))),
          "comparison: F5.17 §5's observations (accuracy range, P01 differences, ΔAcc intervals, AUROC, convergence)");
        const dt = $$(".delta-drawer .delta-table", v);
        expect(dt.length === 4 && dt.every((x) => $$("tbody tr", x).length === REP.order.length && $$("tbody tr", x).every((r) => $$(".dcell", r).length === 9)) &&
          $$('.delta-drawer .dcell[data-excl="1"]', v).length === F.ci_excl && F.ci_total === 4 * REP.order.length * 9,
          `comparison: ΔAcc tables, ${$$('.delta-drawer .dcell[data-excl="1"]', v).length} of ${F.ci_total} intervals exclude 0 (expected ${F.ci_excl})`);
        const keep = state.rep;
        for (const id of [REP.order[0], "P19"]) {
          state.rep = id;
          for (const sid of ["p10", "t4", "r2", "r5"]) {
            selectStep(sid); flush();
            const cn = $(`#detail .camp-note[data-camp="${sid}"]`), ct = cn ? cn.textContent : "";
            const want = { p10: [numL(F.acc_min, 2), REP.items[id].metrics.vs_p01 ? sgnL(REP.items[id].metrics.vs_p01.pp) : ""], r2: [numL(F.acc_max, 2)],
              t4: ["P12", "P19", String(F.not_converged.P19), String(F.max_iter[0]), T("camp_conv_repeat", "P19")], r5: [String(F.ci_excl), String(F.ci_total), numL(F.auroc_max, 2)] }[sid];
            expect(!!cn && want.every((w) => ct.includes(w)), `${id}: ${sid} shows the campaign's note (${want.join(" · ")})`);
          }
        }
        state.rep = keep; openCmp(); flush();
      }
      expect($$("svg.cmp-curve .cgroup", v).length === REP.order.length && $$("svg.cmp-bars .bgroup", v).length === REP.order.length && $$(".cost-row", v).length === REP.order.length, "comparison: curve, bars and cost per representation");
      REP.order.forEach((id) => {
        const m = REP.items[id].metrics.accept_all, cell = $(`.cmp-table tr[data-rep="${id}"]`, v).children[4].textContent;
        expect(m.n === 3 && cell === statTxt(m), `comparison: ${id} shows the mean ± SD of the 3 seeds («${cell}»)`);
      });
      expect($$(".ref-card", v).length === (XREFS.cmp || []).length, "comparison: bibliography");
      counts2.bib_cards += $$(".ref-card", v).length;
      tryHelps(v, "comparison");
      overflow("comparison");
      $(`.cmp-table tr[data-rep="${REP.order[1]}"]`, v).dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
      expect(state.step === BAT_STEP && $("#detail").dataset.rep === REP.order[1] && $("#rep-view").hidden, "comparison: a row opens its representation step");
      state.rep = REP.order[0];
    }
    overview();
    // ---- languages: the state survives a switch; every view in en / ja / zh / es with nothing left in Spanish and nothing sticking out
    function traverse(L, check) { // every view and interactive state a reader can reach, in the current language
      let left = 0, tips = 0;
      overview(); flush(); i18nFlush();
      left += check(document.body, `${L}: overview`); overflow(`${L}: overview`);
      if (D.elements) for (const id of ELEMS) for (const rid of REP && (id === "modelos-ih" || id === "representaciones") ? REP.order : [state.rep]) {
        if (rid) state.rep = rid;
        openElem(id, false); flush(); i18nFlush();
        left += check($("#map"), `${L}: elements ${id} ${rid || ""}`) + check($("#nav"), `${L}: navigation, elements ${id}`); overflow(`${L}: elements ${id} ${rid || ""}`);
      }
      if (REP) state.rep = REP.order[0];
      overview(); flush(); i18nFlush();
      for (const k of HS) { openHs(k); i18nFlush(); left += check($("#hs-modal"), `${L}: hotspot ${k}`); overflow(`${L}: hotspot ${k}`); closeHs(); }
      click($("#routes-btn"), "routes button"); left += check($("#routes-menu"), `${L}: routes`); click($("#routes-btn"), "routes button");
      for (const b of D.blocks) { openBlock(b.id); flush(); i18nFlush(); hoverAll($("#map")); left += check($("#map"), `${L}: ${b.id}`) + check($("#crumbs"), `${L}: ${b.id}`); }
      for (const sid of ORDER) {
        selectStep(sid); flush(); i18nFlush();
        const det = $("#detail");
        for (const fig of $$('.visual[data-kind="schema"]', det)) {
          for (const id of $$(".chip[data-variant]", fig).map((c) => c.dataset.variant)) {
            $(`.chip[data-variant="${id}"]`, fig).dispatchEvent(new MouseEvent("click", { bubbles: true })); flush(); i18nFlush();
            for (const part of $$(".apart", fig).map((g) => g.dataset.part)) {
              $(`.apart[data-part="${part}"]`, fig).dispatchEvent(new MouseEvent("click", { bubbles: true })); i18nFlush();
              left += check($(".schema-panel", fig), `${L}: ${sid} ${id}.${part}`);
            }
            left += check(fig, `${L}: ${sid} ${id}`);
          }
          for (const node of $$(".snode", fig).map((g) => g.dataset.node)) {
            const g = $(`.snode[data-node="${node}"]`, fig);
            if (g) { g.dispatchEvent(new MouseEvent("click", { bubbles: true })); i18nFlush(); left += check($(".schema-panel", fig), `${L}: ${sid} node ${node}`); }
          }
        }
        for (const fig of $$('.visual[data-kind="hierarchy"]', det)) for (const c of $$(".chip[data-block]", fig)) { c.dispatchEvent(new MouseEvent("click", { bubbles: true })); flush(); i18nFlush(); left += check(fig, `${L}: ${sid} fold`); }
        for (const fig of $$('.visual[data-kind="waveform"]', det)) for (const c of $$(".chain-step, .cev.haswin", fig)) { c.dispatchEvent(new MouseEvent("click", { bubbles: true })); flush(); i18nFlush(); left += check(fig, `${L}: ${sid} wave`); }
        hoverAll(det, () => { i18nFlush(); tips += 1; left += check(tip, `${L}: ${sid} tooltip`); });
        left += check(det, `${L}: ${sid}`) + check($("#map"), `${L}: ${sid} map`) + check($("#crumbs"), `${L}: ${sid} crumbs`);
        overflow(`${L}: ${sid}`);
      }
      if (REP) {
        for (const id of REP.order) {
          state.rep = id;
          for (const x of [BAT_STEP, "t1", "t3", "t4", "t5", "t6", "t7", "t9", "v1", "v2", "v3", "v4", "v5", "r1", "r2", "r4", "r6"]) {
            selectStep(x); flush(); i18nFlush();
            left += check($("#detail"), `${L}: ${id} ${x}`) + check($("#map"), `${L}: ${id} ${x} map`) + check($("#crumbs"), `${L}: ${id} ${x} crumbs`);
            overflow(`${L}: ${id} ${x}`);
          }
        }
        state.rep = REP.order[0];
        openCmp(); flush(); i18nFlush(); left += check($("#rep-view"), `${L}: comparison`); overflow(`${L}: comparison`);
        overview(); flush();
      }
      if (BL) { openView("baseline"); flush(); $$("#rep-view details").forEach((d) => { d.open = true; }); i18nFlush(); left += check($("#rep-view"), `${L}: baseline`); overflow(`${L}: baseline`); overview(); flush(); }
      if (CP) { openView("campaigns"); flush(); i18nFlush(); left += check($("#rep-view"), `${L}: campaigns`); overflow(`${L}: campaigns`); overview(); flush(); }
      if (PR) { // CHG-0047 / CHG-0051: the Pressing results report in every language (technical detail: every section shown), every scene of the animation, no internal identifier (DEC-0118 D3, DEC-0124 D3)
        state.prMode = "tech"; openView(PR_VIEW); flush(); $$("#rep-view details").forEach((d) => { d.open = true; }); i18nFlush(); left += check($("#rep-view"), `${L}: pressing results`); overflow(`${L}: pressing results`);
        for (let k = 0; k < 7; k++) { praGo(k, 1); flush(); i18nFlush(); left += check($("#pr-anim"), `${L}: animation scene ${k + 1}`); overflow(`${L}: animation scene ${k + 1}`); }
        praGo(0, 1); state.prMode = "present";
        const tw = document.createTreeWalker($("#rep-view"), NodeFilter.SHOW_TEXT), parts = []; for (let n = tw.nextNode(); n; n = tw.nextNode()) parts.push(n.data);
        const txt = parts.join(" ") + " " + $$("#rep-view [aria-label], #rep-view [title]").map((e) => `${e.getAttribute("aria-label") || ""} ${e.getAttribute("title") || ""}`).join(" ");
        const ids = txt.match(/\b(RUN|DEC|CHG|EXP|INC|CLAIM|TOOL|HR|RES|H)-\d{2,4}\b|\bF[0-9]\.\d+|\b[0-9a-f]{7,40}\b/g);
        expect(!ids, `${L}: pressing results shows internal identifiers: ${(ids || []).slice(0, 5).join(", ")}`);
        overview(); flush();
      }
      if (DS && SY) { // CHG-0032: every page of Synth-E2E, both cases
        for (const sc of ["signal", "null"]) for (const pg of SY_PAGES) {
          setDs("synth"); state.sc = sc; syGo(pg); flush(); $$("#ds-view details").forEach((d) => { d.open = true; }); i18nFlush();
          left += check($("#ds-view"), `${L}: synth ${sc} ${pg}`) + check($("#nav"), `${L}: synth nav`) + check($("#ds-badge"), `${L}: synth badge`);
          overflow(`${L}: synth ${sc} ${pg}`);
        }
        setDs("ds006890"); state.sc = "signal"; flush(); i18nFlush(); left += check($("#map"), `${L}: home with the dataset cards`);
      }
      if (DS && BC) { // CHG-0033: every page of Benchmark BCI III, both followed trials, and the comparison with its new section
        for (const pg of SY_PAGES) {
          setDs("bci3"); syGo(pg); flush(); $$("#ds-view details").forEach((d) => { d.open = true; }); i18nFlush();
          left += check($("#ds-view"), `${L}: bci3 ${pg}`) + check($("#nav"), `${L}: bci3 nav`) + check($("#ds-badge"), `${L}: bci3 badge`);
          overflow(`${L}: bci3 ${pg}`);
        }
        syGo("carga"); flush(); click($('#ds-view .bc-trial [data-trial="1"]'), "trial 1"); flush(); i18nFlush(); left += check($("#ds-view .bc-trials"), `${L}: bci3 trial #2`);
        setDs("ds006890"); flush();
        if (REP) { openCmp(); flush(); i18nFlush(); left += check($("#rep-view"), `${L}: comparison with BCI III`); overflow(`${L}: comparison with BCI III`); overview(); flush(); }
      }
      if (FD) { // CHG-0041: every page of FordA / FordB
        for (const pg of SY_PAGES) { setDs("ford"); syGo(pg); flush(); i18nFlush(); left += check($("#ds-view"), `${L}: ford ${pg}`) + check($("#ds-badge"), `${L}: ford badge`); overflow(`${L}: ford ${pg}`); }
        setDs("ds006890"); flush();
      }
      if (SG) for (const [d, pg] of [["synth", "pre"], ["bci3", "pre"]]) { if (!DS.items[d]) continue; // the inspectors in their sample view too
        setDs(d); syGo(pg); flush(); const vb = $('.st-view [data-k="sA"]'); if (vb) { click(vb, "trial A"); flush(); } i18nFlush(); left += check($("#ds-view"), `${L}: ${d} inspector`); overflow(`${L}: ${d} inspector`);
        setDs("ds006890"); flush();
      }
      for (const r of D.routes) { startRoute(r.id); i18nFlush(); left += check($("#routebar"), `${L}: routebar`); routeGo(1); i18nFlush(); left += check($("#routebar"), `${L}: routebar`); }
      state.route = null;
      openSearch(); $("#search-input").value = "zscore"; $("#search-input").dispatchEvent(new Event("input")); i18nFlush();
      left += check($("#search"), `${L}: search`); closeSearch();
      if (D.debug) { click($("#debug-btn"), "debug button"); i18nFlush(); left += check($("#debug-view"), `${L}: debug`); }
      overview(); i18nFlush();
      return { steps: ORDER.length, tooltips: tips, leftovers: left };
    }
    if (HARVEST) {
      ["Tema: automático", "Tema: claro", "Tema: oscuro", "Copiado: texto", "Copia con Ctrl+C:"].forEach((t) => trString(t));
      counts2.harvest = traverse("es", () => 0);
      const pre = h("pre", { id: "harvest-out", translate: "no" });
      pre.textContent = JSON.stringify([...HARVEST]);
      document.body.appendChild(pre);
    } else {
      counts2.langs = {};
      const seenLeft = new Set();
      const leftovers = (root, where) => {
        if (!root) return 0;
        const bad = new Set(), w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = w.nextNode())) {
          const pe = n.parentElement;
          if (!pe || skipped(pe) || !LETTERS.test(n.data)) continue;
          if (/^\s*(NaN|undefined)\s*$|\bundefined\b|\{\d+\}/.test(n.data)) bad.add(`raw «${n.data.trim().slice(0, 60)}»`);
          else if (looksSpanish(n.data)) bad.add(`«${n.data.trim().slice(0, 70)}»`);
        }
        for (const el of [root, ...$$("*", root)]) {
          if (skipped(el)) continue;
          for (const a of T_ATTRS) { const v = el.getAttribute(a); if (v && (looksSpanish(v) || /\bundefined\b/.test(v))) bad.add(`@${a} «${v.slice(0, 60)}»`); }
        }
        bad.forEach((b) => { const k = `${LANG}|${b}`; if (!seenLeft.has(k)) { seenLeft.add(k); expect(false, `${where}: sin traducir ${b}`); } });
        return bad.size;
      };
      const pickLang = (l) => { click($(`.lang-btn[data-lang="${l}"]`), `language ${l}`); i18nFlush(); };
      // state survives: a schema with a non-default model and an architecture part open, then a fold of the hierarchy
      const withVis = (pred) => ORDER.find((id) => stepVisuals(D.steps[id]).some(pred));
      const sStep = withVis((v) => v.kind === "schema" && SH.schemas && SH.schemas[v.ref] && (SH.schemas[v.ref].variants || []).some((x) => x.arch));
      if (sStep) {
        selectStep(sStep); flush();
        const fig = $("#detail .arch").closest(".visual"), ids = $$(".chip[data-variant]", fig).map((c) => c.dataset.variant), pick = ids[Math.min(3, ids.length - 1)];
        $(`.chip[data-variant="${pick}"]`, fig).dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
        $('.apart[data-part="out"]', fig).dispatchEvent(new MouseEvent("click", { bubbles: true }));
        pickLang("en"); flush();
        const fig2 = $("#detail .arch") && $("#detail .arch").closest(".visual");
        expect($("#detail").dataset.step === sStep && !!fig2 && $(".arch", fig2).dataset.model === pick && $(`.chip[data-variant="${pick}"]`, fig2).getAttribute("aria-checked") === "true" &&
          $('.apart[data-part="out"]', fig2).classList.contains("sel") && !!$(".schema-panel .ln.hit", fig2), `language: ${sStep} keeps model ${pick} and its open part`);
        expect(writeHash.last.includes(`s=${sStep}`) && writeHash.last.includes("lang=en") && document.documentElement.lang === "en", "language: hash and <html lang>");
        let stored = "en";
        try { stored = localStorage.getItem("viewer-lang"); } catch (e) { stored = "en"; }
        expect(stored === "en", "language: preference stored");
        counts2.lang_state = 1;
        pickLang("es");
      }
      const hStep = withVis((v) => v.kind === "hierarchy" && v.mode !== "tree");
      if (hStep) {
        selectStep(hStep); flush();
        const fig = $('#detail .visual[data-kind="hierarchy"] .chip[data-block]').closest(".visual"), last = $$(".chip[data-block]", fig).length - 1;
        $(`.chip[data-block="${last}"]`, fig).dispatchEvent(new MouseEvent("click", { bubbles: true })); flush();
        pickLang("ja"); flush();
        const fig2 = $('#detail .visual[data-kind="hierarchy"] .chip[data-block]').closest(".visual");
        expect($("#detail").dataset.step === hStep && $(`.chip[data-block="${last}"]`, fig2).getAttribute("aria-checked") === "true", `language: ${hStep} keeps fold ${last}`);
        counts2.lang_state += 1;
        pickLang("es");
      }
      for (const L of ["en", "ja", "zh", "es"]) {
        pickLang(L);
        expect(document.documentElement.lang === L && $(`.lang-btn[data-lang="${L}"]`).getAttribute("aria-pressed") === "true" && writeHash.last.includes(`lang=${L}`), `${L}: switch (html lang ${document.documentElement.lang}, hash ${writeHash.last})`);
        counts2.langs[L] = traverse(L, leftovers);
      }
    }
    const srcs = [...new Set(Object.values(D.steps).flatMap((st) => (st.figures || []).flatMap((f) => [f.src, f.src_dark].filter(Boolean))))];
    srcs.push($("#frontis img").dataset.light, $("#frontis img").dataset.dark);
    for (const m of D.media || []) if (m.kind === "image") srcs.push(...[m.src, m.src_dark].filter(Boolean));
    Promise.all(srcs.map((src) => new Promise((ok) => { const im = new Image(); im.onload = () => ok(im.naturalWidth > 0); im.onerror = () => ok(false); im.src = src; })))
      .then((loaded) => {
        loaded.forEach((good, i) => { expect(good, `figure ${srcs[i]} does not load`); if (good) counts2.figures_loaded += 1; });
        expect(!T_MISSING.size, `curated texts missing from content.toml: ${[...T_MISSING].join(", ")}`);
        const out = $("#selftest-result");
        out.hidden = false;
        const lang = (x) => (/sin traducir raw/.test(x) ? 1 : /sin traducir/.test(x) ? 2 : 0);
        problems.sort((x, y) => lang(x) - lang(y)); // structural problems first
        out.textContent = JSON.stringify({ ok: problems.length === 0, problems: problems.slice(0, 40), n_problems: problems.length, n_untranslated: problems.filter((x) => lang(x) === 2).length, counts: counts2 }, null, 1);
        document.title = problems.length ? "SELFTEST FAIL" : "SELFTEST OK";
      });
  }
})();
