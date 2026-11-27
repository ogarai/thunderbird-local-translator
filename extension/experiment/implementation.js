/* Privileged part of Local Translator.
 *
 * Messages are displayed in same-process documents: the classic message pane, Thunderbird's
 * conversation view (one about:message per message) and the Conversations add-on (one
 * iframe per message inside its own page). Extensions can't script those, so this code
 * watches for message documents being created, adds a translate bar at the top of each,
 * and translates the text nodes in place, leaving images, links, tables and styles alone.
 * Settings, language detection and the actual translation are done by the extension's
 * background page, through the onRequest event.
 */

/* global ExtensionCommon, ExtensionAPI, Services */
"use strict";

const MESSAGE_URL =
  /^(imap|mailbox|news|snews|nntp|ews|x-moz-ews|owl|jmap|graph)[a-z-]*:|[?&]type=application\/x-message-display/i;
const SKIP_TAGS = new Set([
  "SCRIPT", "STYLE", "NOSCRIPT", "TEXTAREA", "CODE", "KBD", "SAMP", "SVG", "MATH", "TITLE", "HEAD",
  "SELECT", "OPTION", "BUTTON", "INPUT",
]);
const BREAK_TAGS = new Set(["BR", "IMG", "HR", "VIDEO", "AUDIO", "IFRAME", "OBJECT", "EMBED", "PICTURE", "CANVAS"]);
const STYLE_TAGS = new Set([
  "B", "STRONG", "I", "EM", "U", "S", "STRIKE", "DEL", "INS", "MARK", "SMALL", "BIG", "SUP", "SUB", "TT", "Q", "CITE",
]);
const QUOTE_SEL =
  "blockquote, .moz-cite-prefix, .gmail_quote, .gmail_attr, .yahoo_quoted, #divRplyFwdMsg, #appendonsend, [type=cite]";
const HAS_LETTER = /\p{L}/u;

let fireRequest = null; // set while the background page listens
let started = false;
const controllers = new Set();
const seenDocs = new WeakSet();

function request(kind, data) {
  if (!fireRequest) return Promise.reject(new Error("Local Translator is not running"));
  return fireRequest(kind, data);
}

function langName(code) {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) || code;
  } catch {
    return code;
  }
}

function isMessageDoc(doc) {
  const url = doc?.documentURI || "";
  return MESSAGE_URL.test(url) && !/[?&]filename=/.test(url) && !!doc.defaultView;
}

// ------------------------------------------------------------------ finding text

function isBlock(win, el) {
  const d = win.getComputedStyle(el)?.display || "block";
  return !(d.startsWith("inline") || d === "contents" || d === "ruby" || d === "none");
}

function isPre(win, el) {
  const ws = win.getComputedStyle(el)?.whiteSpace || "";
  return ws.startsWith("pre") || ws === "break-spaces";
}

const LIST_ITEM = /^\s*([-*•·]|\d+[.)])\s/;

/**
 * Collect the translatable text of a message as "units". A unit is one paragraph: a list
 * of ranges in text nodes ("runs") that belong together, with the formatting around each
 * (kind 0 plain, 1 bold/italic/..., 2 link). In normal HTML a unit is the text of one block
 * between line breaks. In preformatted text (plain-text mail) a unit is a paragraph of
 * lines; hard-wrapped lines (~72 columns) are joined, short lines (greetings, signatures)
 * stay separate, and the paragraph can go on across a link in the middle of a line.
 */
function collectUnits(doc, { translateQuotes, skip }) {
  const win = doc.defaultView;
  const units = [];
  let cur = null;
  let lineLen = 0; // length of the current preformatted line so far
  const flush = () => {
    if (cur && cur.ranges.some((r) => HAS_LETTER.test(r.node.data.slice(r.start, r.end)))) {
      units.push({
        ranges: cur.ranges,
        kinds: cur.kinds,
        runs: cur.ranges.map((r) => r.node.data.slice(r.start, r.end).replace(/\s+/g, " ")),
      });
    }
    cur = null;
  };
  const add = (node, start, end, kind) => {
    if (!cur) cur = { ranges: [], kinds: [] };
    const last = cur.ranges[cur.ranges.length - 1];
    if (last && last.node === node && cur.kinds[cur.kinds.length - 1] === kind && last.end <= start) {
      last.end = end; // continues the same text node (a joined line)
    } else {
      cur.ranges.push({ node, start, end });
      cur.kinds.push(kind);
    }
  };
  const addPre = (node, kind) => {
    const data = node.data;
    let pos = 0;
    const lines = data.split("\n");
    lines.forEach((line, li) => {
      if (li > 0) {
        // A line break: join the next line only if this one looks hard-wrapped.
        const join = lineLen >= 50 && line.trim() && !LIST_ITEM.test(line);
        if (!join) flush();
        lineLen = 0;
      }
      if (line.trim()) {
        // Trim indentation and line-end spaces, but keep the spaces where the line goes
        // on in the next node (e.g. "Mira " <a>…</a> " cuando puedas").
        const start = li === 0 ? 0 : line.length - line.trimStart().length;
        const end = li === lines.length - 1 ? line.length : line.trimEnd().length;
        add(node, pos + start, pos + end, kind);
        lineLen += line.length;
      }
      pos += line.length + 1;
    });
  };
  const walk = (parent, kind, preCtx) => {
    for (const child of parent.childNodes) {
      if (child.nodeType === 3) {
        if (preCtx) {
          addPre(child, kind);
        } else if (child.data.trim()) {
          add(child, 0, child.data.length, kind);
        }
        continue;
      }
      if (child.nodeType !== 1) continue;
      const el = child;
      const tag = el.tagName.toUpperCase();
      if (el === skip || SKIP_TAGS.has(tag)) continue;
      if (el.getAttribute("translate") === "no" || el.classList.contains("notranslate")) {
        flush();
        continue;
      }
      if (!translateQuotes && el.matches(QUOTE_SEL)) {
        flush();
        continue;
      }
      if (BREAK_TAGS.has(tag)) {
        flush();
        lineLen = 0;
        continue;
      }
      if (isBlock(win, el)) {
        flush();
        lineLen = 0;
        walk(el, 0, isPre(win, el));
        flush();
        lineLen = 0;
      } else {
        let k = kind;
        if (tag === "A" && el.hasAttribute("href")) k = 2;
        else if (STYLE_TAGS.has(tag) && k === 0) k = 1;
        walk(el, k, preCtx || isPre(win, el));
      }
    }
  };
  if (doc.body) walk(doc.body, 0, isPre(win, doc.body));
  flush();
  return units;
}

/** Rebuild a text node from its original text and the translated ranges in it. */
function rebuild(original, pieces) {
  let out = "";
  let pos = 0;
  for (const p of [...pieces].sort((a, b) => a.start - b.start)) {
    out += original.slice(pos, p.start) + p.text;
    pos = p.end;
  }
  return out + original.slice(pos);
}

// ------------------------------------------------------------------ the bar

const BAR_CSS = `
:host { all: initial; display: block; margin: 0 0 12px 0; }
.bar {
  display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px;
  font: 13px/1.4 system-ui, sans-serif; color: #1c1b22;
  background: #eef3fb; border: 1px solid #c9d8ef; border-radius: 6px; padding: 6px 10px;
}
.icon { font-size: 14px; }
.msg { color: #3b3a44; }
.err { color: #b3261e; flex-basis: 100%; white-space: pre-wrap; }
button, select {
  font: inherit; color: #0a62d6; background: transparent; border: none; padding: 0; cursor: pointer;
}
button:hover { text-decoration: underline; }
button.primary { color: #fff; background: #0a62d6; border-radius: 4px; padding: 2px 10px; }
button.primary:hover { text-decoration: none; background: #0950b0; }
select { border: 1px solid #c9d8ef; border-radius: 4px; padding: 1px 4px; color: #1c1b22; background: #fff; }
.spacer { flex: 1; }
.close { color: #6b6a75; font-size: 15px; line-height: 1; }
.meta { color: #6b6a75; font-size: 12px; }
@media (prefers-color-scheme: dark) {
  .bar { color: #fbfbfe; background: #26303f; border-color: #3a4a63; }
  .msg { color: #d6d6de; }
  .meta, .close { color: #a8a6b3; }
  button { color: #7db4ff; }
  button.primary { color: #0b1a2e; background: #7db4ff; }
  button.primary:hover { background: #a3caff; }
  select { color: #fbfbfe; background: #1c1b22; border-color: #3a4a63; }
  .err { color: #ff8a80; }
}`;

class Controller {
  constructor(doc, lang, settings) {
    this.doc = doc;
    this.lang = lang;
    this.settings = settings;
    this.state = "offer"; // offer | working | translated | original | error
    this.originals = new Map(); // text node -> original data
    this.translated = new Map(); // text node -> translated data
    this.engine = settings.engine;
    this.target = settings.targetLangs[0];
    this.host = doc.createElement("div");
    this.host.setAttribute("data-local-translator", "");
    this.shadow = this.host.attachShadow({ mode: "closed" });
    doc.body.insertBefore(this.host, doc.body.firstChild);
    controllers.add(this);
    this.render();
    if (settings.autoLangs.includes(lang)) this.translate();
  }

  el(tag, props = {}, ...children) {
    const e = this.doc.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k === "onclick") e.addEventListener("click", v);
      else if (k === "class") e.className = v;
      else e.setAttribute(k, v);
    }
    for (const c of children) e.append(typeof c === "string" ? this.doc.createTextNode(c) : c);
    return e;
  }

  render() {
    const s = this.shadow;
    while (s.firstChild) s.firstChild.remove();
    const style = this.doc.createElement("style");
    style.textContent = BAR_CSS;
    s.append(style);
    const bar = this.el("div", { class: "bar" }, this.el("span", { class: "icon" }, "🌐"));
    const from = langName(this.lang);
    const to = langName(this.target);
    const targetPicker = () => {
      if (this.settings.targetLangs.length < 2) return this.doc.createTextNode(to);
      const sel = this.el("select");
      for (const t of this.settings.targetLangs) {
        const o = this.el("option", { value: t }, langName(t));
        if (t === this.target) o.setAttribute("selected", "");
        sel.append(o);
      }
      sel.addEventListener("change", () => {
        this.target = sel.value;
        if (this.state === "translated" || this.state === "original") this.translate();
      });
      return sel;
    };
    const auto = this.settings.autoLangs.includes(this.lang);
    const autoBtn = this.el(
      "button",
      { onclick: () => this.toggleAuto(), title: "Translate messages in this language without asking" },
      auto ? `Stop translating ${from} automatically` : `Always translate ${from}`
    );
    const otherEngine = this.engine === "fast" ? "ollama" : "fast";
    const engineBtn = this.el(
      "button",
      {
        onclick: () => {
          this.engine = otherEngine;
          this.translate();
        },
        title: otherEngine === "ollama" ? "Translate again with the Ollama LLM (slower, better wording)" : "Translate again with the fast local engine",
      },
      otherEngine === "ollama" ? "Retry with LLM" : "Retry with Fast"
    );
    if (this.state === "offer") {
      bar.append(this.el("span", { class: "msg" }, `This message is in ${from}.`));
      if (this.settings.targetLangs.length < 2) {
        bar.append(this.el("button", { class: "primary", onclick: () => this.translate() }, `Translate to ${to}`));
      } else {
        bar.append(this.el("button", { class: "primary", onclick: () => this.translate() }, "Translate to"), targetPicker());
      }
      bar.append(autoBtn);
    } else if (this.state === "working") {
      bar.append(this.el("span", { class: "msg" }, `Translating from ${from} to ${to}…${this.progress || ""}`));
    } else if (this.state === "translated" || this.state === "original") {
      const showing = this.state === "translated";
      bar.append(
        this.el("span", { class: "msg" }, showing ? `Translated from ${from} to ` : `Original (${from}). `),
        showing ? targetPicker() : this.doc.createTextNode(""),
        this.el("button", { onclick: () => this.toggleOriginal() }, showing ? "Show original" : "Show translation"),
        engineBtn,
        autoBtn,
        this.el("span", { class: "meta" }, this.meta || "")
      );
    } else if (this.state === "error") {
      bar.append(
        this.el("span", { class: "msg" }, `Could not translate from ${from}.`),
        this.el("button", { onclick: () => this.translate() }, "Try again"),
        engineBtn,
        this.el("div", { class: "err" }, this.error || "")
      );
    }
    bar.append(
      this.el("span", { class: "spacer" }),
      this.el("button", { class: "close", title: "Hide this bar", onclick: () => this.destroy() }, "×")
    );
    s.append(bar);
    this.fixHeight();
  }

  /** The Conversations add-on sizes each message iframe to its content once. */
  fixHeight() {
    const fe = this.doc.defaultView?.frameElement;
    if (fe && /\bconvIframe/.test(fe.className || "")) {
      fe.style.height = "20px";
      fe.style.height = this.doc.documentElement.scrollHeight + 3 + "px";
    }
  }

  async toggleAuto() {
    const auto = new Set(this.settings.autoLangs);
    if (auto.has(this.lang)) auto.delete(this.lang);
    else auto.add(this.lang);
    this.settings.autoLangs = [...auto];
    await request("setSettings", { autoLangs: this.settings.autoLangs });
    if (auto.has(this.lang) && this.state === "offer") this.translate();
    else this.render();
  }

  toggleOriginal() {
    const showOrig = this.state === "translated";
    for (const [node, text] of showOrig ? this.originals : this.translated) node.data = text;
    this.state = showOrig ? "original" : "translated";
    this.render();
  }

  restoreOriginal() {
    for (const [node, text] of this.originals) node.data = text;
  }

  async translate() {
    const myRun = (this.run = (this.run || 0) + 1);
    this.restoreOriginal();
    this.originals.clear();
    this.translated.clear();
    this.state = "working";
    this.progress = "";
    this.render();
    const units = collectUnits(this.doc, { translateQuotes: this.settings.translateQuotes, skip: this.host });
    const t0 = Date.now();
    const pieces = new Map(); // text node -> [{start, end, text}] in original offsets
    const apply = (unit, runs) => {
      const touched = new Set();
      unit.ranges.forEach((r, i) => {
        let text = runs[i];
        if (text === undefined) return;
        const { node } = r;
        if (!this.originals.has(node)) this.originals.set(node, node.data);
        const orig = this.originals.get(node).slice(r.start, r.end);
        // keep spacing at the edges of the range where the translation has none
        if (text) {
          if (i > 0 && /^\s/.test(orig) && !/^\s/.test(text)) text = " " + text;
          if (i < unit.ranges.length - 1 && /\s$/.test(orig) && !/\s$/.test(text)) text += " ";
        }
        if (!pieces.has(node)) pieces.set(node, []);
        pieces.get(node).push({ start: r.start, end: r.end, text });
        touched.add(node);
      });
      for (const node of touched) {
        node.data = rebuild(this.originals.get(node), pieces.get(node));
        this.translated.set(node, node.data);
      }
    };
    try {
      const base = { src: this.lang, tgt: this.target, engine: this.engine };
      if (this.engine === "fast") {
        const res = await request("translateUnits", {
          ...base,
          blocks: units.map((u) => u.runs),
          kinds: units.map((u) => u.kinds),
        });
        if (myRun !== this.run) return;
        if (res?.error) throw Object.assign(new Error(res.error), { hint: res.hint });
        units.forEach((u, i) => apply(u, res.blocks[i]));
      } else {
        // Formatted phrases translated on their own by the fast engine (if it has the
        // language), to find them in the LLM's translation of the whole paragraph.
        const pieces = [];
        for (const u of units) {
          if (u.runs.length < 2) continue;
          u.kinds.forEach((k, i) => k && u.runs[i].trim() && pieces.push([u, i]));
        }
        if (pieces.length) {
          const res = await request("translatePieces", { ...base, texts: pieces.map(([u, i]) => u.runs[i].trim()) });
          if (myRun !== this.run) return;
          if (res?.texts) {
            pieces.forEach(([u, i], j) => {
              u.alone = u.alone || {};
              u.alone[i] = res.texts[j];
            });
          }
        }
        // The LLM is slow: translate paragraph by paragraph so the text changes as it goes.
        for (let i = 0; i < units.length; i++) {
          this.progress = ` ${i + 1}/${units.length}`;
          this.render();
          const u = units[i];
          const res = await request("translateText", { ...base, text: u.runs.join("").replace(/\s+/g, " ").trim() });
          if (myRun !== this.run) return;
          if (res?.error) throw Object.assign(new Error(res.error), { hint: res.hint });
          apply(u, placeLLM(u, res.text));
          this.fixHeight();
        }
      }
      const secs = ((Date.now() - t0) / 1000).toFixed(2);
      this.meta = `${this.engine === "fast" ? "Fast" : "LLM"} · ${secs} s`;
      this.state = "translated";
    } catch (e) {
      if (myRun !== this.run) return;
      this.restoreOriginal();
      this.state = "error";
      this.error = [e.message, e.hint].filter(Boolean).join("\n");
    }
    this.render();
  }

  destroy() {
    this.run = (this.run || 0) + 1;
    this.restoreOriginal();
    this.host.remove();
    controllers.delete(this);
    this.fixHeight();
  }
}

/** Put an LLM translation of a paragraph back into its runs. Formatted runs whose text
 * appears unchanged in the translation (addresses, URLs, names, numbers) keep that part;
 * the rest goes into the plain runs around them. Links that can't be found keep their
 * original text so they stay usable; other formatting that can't be found is dropped. */
function findPhrase(text, pos, cands) {
  const low = text.toLowerCase();
  const clean = cands.filter(Boolean).map((c) => c.trim().replace(/[.,;:!?]+$/, "").trim());
  for (const c of clean) {
    if (c.length < 2 && !/^\d$/.test(c)) continue;
    const at = low.indexOf(c.toLowerCase(), pos);
    if (at >= 0) return [at, at + c.length];
  }
  // longest run of the phrase's words ("the document" in "the attached document")
  for (const c of clean) {
    const words = c.split(/\s+/);
    for (let size = words.length - 1; size > 0; size--) {
      for (let k = 0; k + size <= words.length; k++) {
        const phrase = words.slice(k, k + size).join(" ").replace(/^[.,;:!?]+|[.,;:!?]+$/g, "");
        if (phrase.length < 4) continue;
        const re = new RegExp(`(^|[^\\p{L}\\p{N}])(${phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?![\\p{L}\\p{N}])`, "iu");
        const m = re.exec(text.slice(pos));
        if (m) {
          const at = pos + m.index + m[1].length;
          return [at, at + m[2].length];
        }
      }
    }
  }
  return null;
}

function placeLLM(unit, text) {
  const n = unit.runs.length;
  if (n === 1) return [text];
  const out = new Array(n).fill("");
  const spans = [];
  let pos = 0;
  unit.runs.forEach((r, i) => {
    if (!unit.kinds[i] || !r.trim()) return;
    const hit = findPhrase(text, pos, [r, unit.alone?.[i]]);
    if (hit) {
      spans.push([i, ...hit]);
      pos = hit[1];
    } else if (unit.kinds[i] === 2) {
      out[i] = (unit.alone?.[i] || r).trim();
    }
  });
  const plain = unit.kinds.map((k, i) => (k === 0 && unit.runs[i].trim() ? i : -1)).filter((i) => i >= 0);
  for (const [i, a, b] of spans) out[i] = text.slice(a, b);
  const marks = [[-1, 0, 0], ...spans, [n, text.length, text.length]];
  for (let g = 0; g < marks.length - 1; g++) {
    const [loRun, , loEnd] = marks[g];
    const [hiRun, hiStart] = marks[g + 1];
    const gap = text.slice(loEnd, hiStart);
    if (!gap) continue;
    const target = plain.find((i) => i > loRun && i < hiRun);
    if (target !== undefined) out[target] += gap;
    else if (loRun >= 0) out[loRun] += gap;
    else if (hiRun < n) out[hiRun] = gap + out[hiRun];
    else out[0] += gap;
  }
  return out;
}

// ------------------------------------------------------------------ watching documents

async function setup(doc) {
  if (seenDocs.has(doc) || !doc.body) return;
  seenDocs.add(doc);
  let settings;
  try {
    settings = await request("settings");
  } catch {
    return;
  }
  if (!settings.inlineBar || !doc.body || doc.body.querySelector("[data-local-translator]")) return;
  const units = collectUnits(doc, { translateQuotes: false });
  const sample = units
    .map((u) => u.runs.join(""))
    .join("\n")
    .slice(0, 4000);
  if (sample.replace(/\s/g, "").length < 20) return;
  const lang = await request("detect", sample).catch(() => null);
  if (!lang || settings.targetLangs.includes(lang)) return;
  if (!doc.defaultView || !doc.body) return; // navigated away meanwhile
  new Controller(doc, lang, settings);
}

function onDocument(doc) {
  if (!isMessageDoc(doc)) return;
  if (doc.readyState === "loading") {
    doc.addEventListener("DOMContentLoaded", () => setup(doc), { once: true });
  } else {
    setup(doc);
  }
}

const observer = {
  observe(subject, topic) {
    if (topic === "document-element-inserted") {
      try {
        onDocument(subject);
      } catch (e) {
        console.error("Local Translator:", e);
      }
    }
  },
};

/** Find message documents already on screen (nested browsers and iframes). */
function scanWindow(win, depth = 0) {
  if (!win || depth > 6) return;
  let doc;
  try {
    doc = win.document;
  } catch {
    return;
  }
  if (!doc) return;
  if (isMessageDoc(doc)) {
    if (doc.readyState !== "loading") setup(doc);
    return;
  }
  for (const frame of doc.querySelectorAll("browser, iframe")) {
    try {
      if (frame.contentWindow) scanWindow(frame.contentWindow, depth + 1);
    } catch {
      /* remote or inaccessible */
    }
  }
}

function scanAll() {
  for (const win of Services.wm.getEnumerator("mail:3pane")) scanWindow(win);
  for (const win of Services.wm.getEnumerator("mail:messageWindow")) scanWindow(win);
}

var ltInline = class extends ExtensionAPI {
  onShutdown(isAppShutdown) {
    if (isAppShutdown) return;
    if (started) Services.obs.removeObserver(observer, "document-element-inserted");
    started = false;
    for (const c of [...controllers]) c.destroy();
  }

  getAPI(context) {
    return {
      ltInline: {
        async start() {
          if (!started) {
            Services.obs.addObserver(observer, "document-element-inserted");
            started = true;
          }
          scanAll();
        },
        async refresh() {
          for (const c of [...controllers]) {
            if (c.state === "offer" || c.state === "error") c.destroy();
          }
          // let setup() look at every document again with the new settings
          seenDocsReset();
          scanAll();
        },
        onRequest: new ExtensionCommon.EventManager({
          context,
          name: "ltInline.onRequest",
          register(fire) {
            fireRequest = (kind, data) => fire.async(kind, data);
            return () => {
              fireRequest = null;
            };
          },
        }).api(),
      },
    };
  }
};

function seenDocsReset() {
  // WeakSet has no clear(); documents with a live bar are skipped by the querySelector check.
  for (const win of Services.wm.getEnumerator("mail:3pane")) forgetIn(win);
  for (const win of Services.wm.getEnumerator("mail:messageWindow")) forgetIn(win);
}

function forgetIn(win, depth = 0) {
  if (!win || depth > 6) return;
  let doc;
  try {
    doc = win.document;
  } catch {
    return;
  }
  if (!doc) return;
  if (isMessageDoc(doc)) {
    seenDocs.delete(doc);
    return;
  }
  for (const frame of doc.querySelectorAll("browser, iframe")) {
    try {
      if (frame.contentWindow) forgetIn(frame.contentWindow, depth + 1);
    } catch {
      /* ignore */
    }
  }
}
