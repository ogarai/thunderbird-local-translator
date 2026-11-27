"use strict";
/* Translation back ends. Both only talk to services on this machine. */

class EngineError extends Error {
  constructor(message, hint) {
    super(message);
    this.hint = hint;
  }
}

async function fetchJson(url, opts, what, hint) {
  let res;
  try {
    res = await fetch(url, opts);
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new EngineError(`Cannot reach ${what} at ${new URL(url).origin}.`, hint);
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok) {
    throw new EngineError(body?.error || `${what} returned HTTP ${res.status}.`, res.status === 403 ? hint : undefined);
  }
  return body;
}

const FAST_HINT =
  "Start the local MT server: systemctl --user start local-translator (or run server/ltserver.py serve).";

const FastEngine = {
  id: "fast",
  label: "Fast",
  /** texts: string[] -> string[] */
  async translate(texts, src, tgt, settings, { signal } = {}) {
    const base = settings.fastUrl.replace(/\/+$/, "");
    const body = await fetchJson(
      `${base}/translate`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ q: texts, source: src, target: tgt, format: "text" }),
        signal,
      },
      "the local MT server",
      FAST_HINT
    );
    const out = body.translatedText;
    return Array.isArray(out) ? out : [out];
  },
  /** In-place translation: blocks of text runs -> same structure, formatting kept. */
  async translateRuns(blocks, kinds, src, tgt, settings) {
    const base = settings.fastUrl.replace(/\/+$/, "");
    const body = await fetchJson(
      `${base}/translate_runs`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ blocks, kinds, source: src, target: tgt }),
      },
      "the local MT server",
      FAST_HINT
    );
    return body.blocks;
  },
  async languages(settings) {
    const base = settings.fastUrl.replace(/\/+$/, "");
    return fetchJson(`${base}/languages`, {}, "the local MT server", FAST_HINT);
  },
};

const OLLAMA_HINT =
  "Is Ollama running? Thunderbird add-ons also need OLLAMA_ORIGINS=moz-extension://* in the Ollama service environment.";

function gemmaPrompt(text, src, tgt) {
  const S = langName(src);
  const T = langName(tgt);
  return (
    `You are a professional ${S} (${src}) to ${T} (${tgt}) translator. Your goal is to accurately convey ` +
    `the meaning and nuances of the original ${S} text while adhering to ${T} grammar, vocabulary, and ` +
    `cultural sensitivities.\nProduce only the ${T} translation, without any additional explanations or ` +
    `commentary. Keep the line breaks and paragraph structure. Please translate the following ${S} text into ${T}:\n\n\n${text}`
  );
}

const OllamaEngine = {
  id: "ollama",
  label: "LLM",
  /** Streams one text. onUpdate(partialTranslation) is called as tokens arrive. */
  async translateStream(text, src, tgt, settings, { signal, onUpdate }) {
    const base = settings.ollamaUrl.replace(/\/+$/, "");
    const chunks = chunkParagraphs(text, 2000);
    let done = "";
    for (const chunk of chunks) {
      let res;
      try {
        res = await fetch(`${base}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: settings.ollamaModel,
            stream: true,
            keep_alive: settings.ollamaKeepAlive,
            options: { temperature: 0 },
            messages: [{ role: "user", content: gemmaPrompt(chunk, src, tgt) }],
          }),
          signal,
        });
      } catch (e) {
        if (e.name === "AbortError") throw e;
        throw new EngineError(`Cannot reach Ollama at ${base}.`, OLLAMA_HINT);
      }
      if (!res.ok) {
        let msg = `Ollama returned HTTP ${res.status}.`;
        try {
          msg = (await res.json()).error || msg;
        } catch {
          /* ignore */
        }
        throw new EngineError(msg, res.status === 403 ? OLLAMA_HINT : undefined);
      }
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      let part = "";
      const prefix = done ? done + "\n\n" : "";
      for (;;) {
        const { value, done: eof } = await reader.read();
        if (eof) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.error) throw new EngineError(msg.error);
          part += msg.message?.content || "";
          onUpdate(prefix + part.replace(/^\s+/, ""));
        }
      }
      done = prefix + part.trim();
    }
    onUpdate(done);
    return done;
  },
};
