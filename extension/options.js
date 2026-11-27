"use strict";

const $ = (id) => document.getElementById(id);
const FIELDS = ["engine", "inlineBar", "translateQuotes", "fastUrl", "ollamaUrl", "ollamaModel", "ollamaKeepAlive"];
const SORTED = [...LANG_CODES].sort((a, b) => langName(a).localeCompare(langName(b)));

function chip(code, onRemove) {
  const c = document.createElement("span");
  c.className = "chip";
  c.textContent = langName(code);
  if (onRemove) {
    const x = document.createElement("button");
    x.textContent = "×";
    x.title = "Remove";
    x.addEventListener("click", onRemove);
    c.append(x);
  }
  return c;
}

async function renderLangs() {
  const s = await getSettings();
  const targets = $("targets");
  targets.textContent = "";
  for (const code of s.targetLangs) {
    targets.append(
      chip(code, s.targetLangs.length > 1 ? () => saveLangs("targetLangs", s.targetLangs.filter((c) => c !== code)) : null)
    );
  }
  const add = document.createElement("select");
  add.append(new Option("Add…", ""));
  for (const c of SORTED) if (!s.targetLangs.includes(c)) add.append(new Option(langName(c), c));
  add.addEventListener("change", () => add.value && saveLangs("targetLangs", [...s.targetLangs, add.value]));
  targets.append(add);

  const autos = $("autos");
  autos.textContent = "";
  if (!s.autoLangs.length) autos.textContent = "none";
  for (const code of s.autoLangs) {
    autos.append(chip(code, () => saveLangs("autoLangs", s.autoLangs.filter((c) => c !== code))));
  }

  const sources = s.targetLangs.includes("en") ? "es fr de" : "en";
  $("install-cmd").textContent = `./install-server.sh --to ${s.targetLangs.join(",")} ${sources} …`;
}

async function saveLangs(key, list) {
  await setSettings({ [key]: list });
  renderLangs();
}

async function loadOllamaModels(s) {
  const sel = $("ollamaModel");
  sel.textContent = "";
  let names = [];
  try {
    const r = await fetch(`${s.ollamaUrl.replace(/\/+$/, "")}/api/tags`);
    names = (await r.json()).models.map((m) => m.name.replace(/:latest$/, ""));
  } catch {
    /* Ollama not reachable */
  }
  if (!names.includes(s.ollamaModel)) names.unshift(s.ollamaModel);
  for (const n of names) sel.append(new Option(n, n));
  sel.value = s.ollamaModel;
}

async function loadFastLangs(s) {
  try {
    const langs = await FastEngine.languages(s);
    $("fast-langs").textContent =
      langs.map((l) => `${langName(l.code)} → ${l.targets.map(langName).join(", ")}`).join("; ") || "none";
  } catch (e) {
    $("fast-langs").textContent = `server not reachable (${e.message})`;
  }
}

async function init() {
  const s = await getSettings();
  renderLangs();
  for (const f of FIELDS) {
    const el = $(f);
    if (el.type === "checkbox") el.checked = s[f];
    else if (f !== "ollamaModel") el.value = s[f];
    el.addEventListener("change", async () => {
      const v = el.type === "checkbox" ? el.checked : el.value.trim();
      await setSettings({ [f]: v });
      const now = await getSettings();
      if (f === "ollamaUrl") loadOllamaModels(now);
      if (f === "fastUrl") loadFastLangs(now);
    });
  }
  loadOllamaModels(s);
  loadFastLangs(s);

  $("test").addEventListener("click", async () => {
    const out = $("test-out");
    const st = await getSettings();
    const tgt = st.targetLangs[0];
    const src = tgt === "es" ? "en" : "es";
    const sample = src === "es" ? "Hola, ¿podemos hablar mañana por la tarde sobre el informe?" : "Hi, can we talk about the report tomorrow afternoon?";
    out.textContent = `Sample (${src} → ${tgt}): ${sample}\n`;
    let t0 = performance.now();
    try {
      const [r] = await FastEngine.translate([sample], src, tgt, st);
      out.textContent += `Fast: ${r}  (${((performance.now() - t0) / 1000).toFixed(2)} s)\n`;
    } catch (e) {
      out.textContent += `Fast: ${e.message} ${e.hint || ""}\n`;
    }
    t0 = performance.now();
    try {
      const r = await OllamaEngine.translateStream(sample, src, tgt, st, { onUpdate: () => {} });
      out.textContent += `LLM: ${r}  (${((performance.now() - t0) / 1000).toFixed(2)} s)\n`;
    } catch (e) {
      out.textContent += `LLM: ${e.message} ${e.hint || ""}\n`;
    }
  });
}

init();
