"use strict";

const params = new URLSearchParams(location.search);
const isWindow = params.has("window");
document.body.classList.add(isWindow ? "window" : "popup");

const $ = (id) => document.getElementById(id);
const srcSel = $("src");
const tgtSel = $("tgt");
const list = $("list");
let settings;
let items = [];

function fillLangs() {
  const sorted = [...LANG_CODES].sort((a, b) => langName(a).localeCompare(langName(b)));
  srcSel.append(new Option("Detect language", "auto"));
  for (const c of sorted) srcSel.append(new Option(langName(c), c));
  for (const c of settings.targetLangs) tgtSel.append(new Option(langName(c), c));
  if (settings.targetLangs.length) tgtSel.append(new Option("──────────", "", false, false));
  tgtSel.lastElementChild.disabled = true;
  for (const c of sorted) if (!settings.targetLangs.includes(c)) tgtSel.append(new Option(langName(c), c));
}

function setEngineButtons() {
  for (const b of $("engine").querySelectorAll("button")) {
    b.classList.toggle("on", b.dataset.engine === settings.engine);
  }
}

async function getActiveMessages() {
  const [tab] = await messenger.tabs.query({ active: true, currentWindow: true });
  if (!tab) return [];
  let msgs = [];
  try {
    const r = await messenger.messageDisplay.getDisplayedMessages(tab.id);
    msgs = Array.isArray(r) ? r : r?.messages || [];
  } catch {
    /* not a message tab */
  }
  if (!msgs.length) {
    try {
      const r = await messenger.mailTabs.getSelectedMessages(tab.id);
      msgs = r?.messages || [];
    } catch {
      /* not a mail tab */
    }
  }
  return msgs;
}

const SUBJECT_PREFIX = /^((?:(?:re|fwd?|aw|wg|sv|vs|rv|tr|enc|res|r)\s*(?:\[\d+\])?\s*:\s*)+)/i;

/** "Re: Fwd: Hola" -> ["Re: Fwd: ", "Hola"]: reply prefixes are kept as they are. */
function splitSubject(subject) {
  const m = (subject || "").match(SUBJECT_PREFIX);
  return m ? [m[1], subject.slice(m[1].length)] : ["", subject || ""];
}

function fmtDate(d) {
  try {
    return new Date(d).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  } catch {
    return "";
  }
}

function makeCard(item, collapsed) {
  const node = $("card-tpl").content.firstElementChild.cloneNode(true);
  item.el = {
    card: node,
    subject: node.querySelector(".subject"),
    from: node.querySelector(".from"),
    status: node.querySelector(".status"),
    body: node.querySelector(".body"),
    orig: node.querySelector(".toggle-orig"),
  };
  item.el.subject.textContent = item.subject || "(no subject)";
  item.el.from.textContent = item.from || "";
  node.classList.toggle("collapsed", collapsed);
  node.querySelector(".head").addEventListener("click", (e) => {
    if (e.target === item.el.orig) return;
    if (node.classList.contains("collapsed")) {
      node.classList.remove("collapsed");
      translateItem(item);
    }
  });
  item.el.orig.addEventListener("click", () => {
    item.showOrig = !item.showOrig;
    item.el.orig.classList.toggle("on", item.showOrig);
    render(item);
  });
  list.append(node);
}

function render(item) {
  const { el } = item;
  if (item.showOrig) {
    el.subject.textContent = item.subject || "(no subject)";
    el.body.textContent = item.text ?? "";
    el.body.classList.remove("pending");
    return;
  }
  el.subject.textContent = item.tSubject || item.subject || "(no subject)";
  el.body.textContent = item.tBody ?? "";
}

function setStatus(item, parts, error) {
  const s = item.el.status;
  s.textContent = parts.filter(Boolean).join(" · ");
  if (error) {
    const e = document.createElement("div");
    e.className = "err";
    e.textContent = error.message || String(error);
    s.append(e);
    if (error.hint) {
      const h = document.createElement("div");
      h.textContent = error.hint;
      s.append(h);
    }
  }
}

async function loadText(item) {
  if (item.kind !== "msg") return;
  if (item.text !== undefined && item.textHideQuoted === settings.hideQuoted) return;
  const r = await getMessageText(item.id, settings.hideQuoted);
  item.text = unwrap(r.text);
  item.removedQuotes = r.removed;
  item.textHideQuoted = settings.hideQuoted;
  item.detected = await detectLang(item.text || item.subject || "");
}

async function translateItem(item) {
  if (item.el.card.classList.contains("collapsed")) return;
  item.abort?.abort();
  const ctl = new AbortController();
  item.abort = ctl;
  const engineId = settings.engine;
  const tgt = tgtSel.value;
  try {
    setStatus(item, ["Reading message…"]);
    await loadText(item);
    if (ctl.signal.aborted) return;
    const src = srcSel.value === "auto" ? item.detected : srcSel.value;
    const quotes = item.removedQuotes ? "quoted text hidden" : "";
    if (!item.text?.trim()) {
      item.tBody = "";
      render(item);
      setStatus(item, ["This message has no text to translate"]);
      return;
    }
    if (!src) {
      item.tBody = item.text;
      render(item);
      setStatus(item, ["Could not detect the language; pick one at the top left"]);
      return;
    }
    if (src === tgt) {
      item.tBody = item.text;
      item.tSubject = item.subject;
      render(item);
      setStatus(item, [`Already in ${langName(tgt)}`, quotes]);
      return;
    }
    const key = `${engineId}|${src}|${tgt}|${settings.hideQuoted}`;
    const cached = item.cache.get(key);
    if (cached) {
      Object.assign(item, cached.result);
      render(item);
      setStatus(item, cached.status);
      return;
    }
    const route = `${langName(src)} → ${langName(tgt)}`;
    const engineLabel = engineId === "ollama" ? `LLM (${settings.ollamaModel})` : "Fast";
    const t0 = performance.now();
    item.el.body.classList.add("pending");
    if (engineId === "ollama") {
      item.tBody = "";
      setStatus(item, [route, engineLabel, "translating…"]);
      if (!item.showOrig) item.el.body.textContent = "…";
      await OllamaEngine.translateStream(item.text, src, tgt, settings, {
        signal: ctl.signal,
        onUpdate: (t) => {
          item.tBody = t;
          item.el.body.classList.remove("pending");
          if (!item.showOrig) item.el.body.textContent = t;
        },
      });
      const [pre, subj] = splitSubject(item.subject);
      if (subj.trim()) {
        item.tSubject =
          pre + (await OllamaEngine.translateStream(subj, src, tgt, settings, { signal: ctl.signal, onUpdate: () => {} }));
      }
    } else {
      setStatus(item, [route, engineLabel, "translating…"]);
      const [pre, subj] = splitSubject(item.subject);
      const texts = subj.trim() ? [item.text, subj] : [item.text];
      const out = await FastEngine.translate(texts, src, tgt, settings, { signal: ctl.signal });
      item.tBody = out[0];
      item.tSubject = out[1] !== undefined ? pre + out[1] : item.subject;
    }
    item.el.body.classList.remove("pending");
    const secs = ((performance.now() - t0) / 1000).toFixed(2);
    const status = [route, engineLabel, `${secs} s`, quotes];
    item.cache.set(key, { result: { tBody: item.tBody, tSubject: item.tSubject }, status });
    render(item);
    setStatus(item, status);
  } catch (e) {
    if (e.name === "AbortError") return;
    console.error(e);
    item.el.body.classList.remove("pending");
    item.tBody = item.text ?? "";
    render(item);
    setStatus(item, ["Translation failed"], e);
  }
}

function retranslateAll() {
  for (const it of items) translateItem(it);
}

async function init() {
  settings = await getSettings();
  fillLangs();
  srcSel.value = "auto";
  tgtSel.value = settings.targetLangs[0];
  if (!tgtSel.value) tgtSel.value = "en";
  $("hideQuoted").checked = settings.hideQuoted;
  setEngineButtons();

  srcSel.addEventListener("change", retranslateAll);
  tgtSel.addEventListener("change", retranslateAll);
  $("engine").addEventListener("click", async (e) => {
    const id = e.target.dataset?.engine;
    if (!id || id === settings.engine) return;
    settings.engine = id;
    setEngineButtons();
    await setSettings({ engine: id });
    retranslateAll();
  });
  $("hideQuoted").addEventListener("change", async (e) => {
    settings.hideQuoted = e.target.checked;
    await setSettings({ hideQuoted: settings.hideQuoted });
    retranslateAll();
  });
  $("options").addEventListener("click", () => messenger.runtime.openOptionsPage());

  let query = null;
  if (params.has("sel")) {
    const key = params.get("sel");
    const stored = await messenger.storage.session.get(key);
    await messenger.storage.session.remove(key);
    const text = stored[key] || "";
    items = [{ kind: "text", subject: "Selected text", from: "", text: unwrap(text), cache: new Map() }];
    items[0].detected = await detectLang(text);
    query = null;
  } else {
    let msgs;
    if (params.has("ids")) {
      const ids = params.get("ids").split(",").map(Number);
      msgs = await Promise.all(ids.map((id) => messenger.messages.get(id)));
    } else {
      msgs = await getActiveMessages();
    }
    msgs = msgs.filter(Boolean).sort((a, b) => new Date(b.date) - new Date(a.date)).slice(0, 50);
    items = msgs.map((m) => ({
      kind: "msg",
      id: m.id,
      subject: m.subject,
      from: [m.author, fmtDate(m.date)].filter(Boolean).join(" · "),
      cache: new Map(),
    }));
    query = { ids: msgs.map((m) => m.id).join(",") };
  }

  $("openWindow").addEventListener("click", async () => {
    if (!query) return;
    await messenger.runtime.sendMessage({ type: "openWindow", query });
    window.close();
  });
  $("openWindow").disabled = !query;

  if (!items.length) {
    const n = document.createElement("div");
    n.className = "notice";
    n.textContent = "Select a message to translate.";
    list.append(n);
    return;
  }
  // Newest message open; older ones in the same selection are translated when clicked.
  items.forEach((it, i) => makeCard(it, i > 0));
  translateItem(items[0]);
}

init().catch((e) => {
  console.error(e);
  list.textContent = `Error: ${e.message}`;
});
