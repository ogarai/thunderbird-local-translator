"use strict";
/* Shared between background, popup and options pages (loaded as a classic script). */

const DEFAULT_SETTINGS = {
  engine: "fast", // "fast" (local MT server) | "ollama"
  targetLangs: ["en"], // languages you read; the first is the default target
  autoLangs: [], // translate messages in these languages without asking
  inlineBar: true, // show the translate bar at the top of messages
  translateQuotes: false, // translate quoted replies too (in-place translation)
  hideQuoted: true, // popup: leave out quoted replies
  fastUrl: "http://127.0.0.1:5005",
  ollamaUrl: "http://127.0.0.1:11434",
  ollamaModel: "translategemma",
  ollamaKeepAlive: "30m",
};

async function getSettings() {
  const stored = await messenger.storage.local.get(DEFAULT_SETTINGS);
  const s = { ...DEFAULT_SETTINGS, ...stored };
  if (!s.targetLangs.length) s.targetLangs = [...DEFAULT_SETTINGS.targetLangs];
  return s;
}

async function setSettings(patch) {
  await messenger.storage.local.set(patch);
}

const LANG_CODES = [
  "ar", "az", "bg", "bn", "ca", "cs", "da", "de", "el", "en", "eo", "es", "et", "eu", "fa", "fi",
  "fr", "ga", "gl", "he", "hi", "hu", "id", "it", "ja", "ko", "lt", "lv", "ms", "nb", "nl", "pl",
  "pt", "ro", "ru", "sk", "sl", "sq", "sv", "sw", "th", "tl", "tr", "uk", "ur", "vi", "zh",
];

const _langNames = new Intl.DisplayNames(["en"], { type: "language" });
function langName(code) {
  try {
    return _langNames.of(code) || code;
  } catch {
    return code;
  }
}
