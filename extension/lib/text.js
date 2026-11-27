"use strict";
/* Getting readable text out of a message, and preparing it for translation. */

const REPLY_HEADER_END =
  /(wrote|escribió|escribiu|a écrit|schrieb|ha scritto|escreveu|schreef|napisał|skrev|kirjoitti|írta|napsal|написал\(а\)|написал|yazdı)\s*:\s*$/i;
const REPLY_HEADER_START = /^(On|El|Le|Am|Il|Em|Op|W dniu|Den|Dne|Il giorno|В)\s/;
const ORIGINAL_MSG =
  /^\s*-{2,}\s*(Original Message|Forwarded message|Mensaje original|Mensaxe orixinal|Message d'origine|Ursprüngliche Nachricht|Messaggio originale|Mensagem original)/i;
const OUTLOOK_FROM = /^\s*\*?(From|De|Von|Da|Van|Od)\s*:\*?\s/;
const OUTLOOK_NEXT = /^\s*\*?(Sent|Date|Enviado|Fecha|Gesendet|Datum|Envoyé|Inviato|Data|Verzonden|Wysłano)\s*:/;

/** Remove quoted replies from plain text. Returns { text, removed }. */
function stripQuoted(text) {
  const lines = text.split("\n");
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (ORIGINAL_MSG.test(l)) {
      cut = i;
      break;
    }
    if (OUTLOOK_FROM.test(l) && lines.slice(i + 1, i + 5).some((n) => OUTLOOK_NEXT.test(n))) {
      cut = i;
      break;
    }
    if (REPLY_HEADER_END.test(l)) {
      // The attribution line is often wrapped onto two lines.
      cut = i > 0 && !REPLY_HEADER_START.test(l) && REPLY_HEADER_START.test(lines[i - 1]) ? i - 1 : i;
      break;
    }
  }
  const kept = lines.slice(0, cut).filter((l) => !/^\s*>/.test(l));
  const removed = cut < lines.length || kept.length < cut;
  return { text: kept.join("\n").replace(/\s+$/, ""), removed };
}

const BLOCK_TAGS = new Set([
  "ADDRESS", "ARTICLE", "ASIDE", "BLOCKQUOTE", "DIV", "DL", "DT", "DD", "FIELDSET", "FIGURE", "FOOTER",
  "FORM", "H1", "H2", "H3", "H4", "H5", "H6", "HEADER", "HR", "LI", "MAIN", "NAV", "OL", "P", "PRE",
  "SECTION", "TABLE", "TR", "UL",
]);
const PARA_TAGS = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "TABLE", "UL", "OL", "BLOCKQUOTE", "PRE"]);

/** Convert an HTML body to plain text with paragraph breaks. Returns { text, removed }. */
function htmlToText(html, hideQuoted) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, head, title, meta, link, img, svg").forEach((e) => e.remove());
  let removed = false;
  if (hideQuoted) {
    const quoted = doc.querySelectorAll(
      "blockquote, .gmail_quote, .gmail_attr, .moz-cite-prefix, .yahoo_quoted, #appendonsend, #divRplyFwdMsg, [type=cite]"
    );
    if (quoted.length) removed = true;
    // Outlook puts the whole previous thread after #divRplyFwdMsg / #appendonsend.
    for (const marker of doc.querySelectorAll("#divRplyFwdMsg, #appendonsend")) {
      let n = marker;
      while (n && n !== doc.body) {
        while (n.nextSibling) n.nextSibling.remove();
        n = n.parentNode;
      }
    }
    quoted.forEach((e) => e.isConnected && e.remove());
  }
  let out = "";
  const walk = (node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.data.replace(/\s+/g, " ");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = node.tagName;
    if (tag === "BR") {
      out += "\n";
      return;
    }
    if (tag === "PRE") {
      out += "\n\n" + node.textContent + "\n\n";
      return;
    }
    const block = BLOCK_TAGS.has(tag);
    if (block) out += PARA_TAGS.has(tag) ? "\n\n" : "\n";
    if (tag === "LI") out += "- ";
    if (tag === "TD" || tag === "TH") out += " ";
    for (const c of node.childNodes) walk(c);
    if (block) out += PARA_TAGS.has(tag) ? "\n\n" : "\n";
  };
  walk(doc.body || doc.documentElement);
  const text = out
    .split("\n")
    .map((l) => l.replace(/^[ \t]+|[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { text, removed };
}

function collectParts(part, acc = []) {
  if (part.body !== undefined && /^text\/(plain|html)/i.test(part.contentType || "")) {
    acc.push({ contentType: part.contentType.toLowerCase().split(";")[0], content: part.body });
  }
  for (const p of part.parts || []) collectParts(p, acc);
  return acc;
}

/** Returns { text, removed } for a message id. */
async function getMessageText(id, hideQuoted) {
  let parts;
  if (messenger.messages.listInlineTextParts) {
    parts = await messenger.messages.listInlineTextParts(id);
  } else {
    parts = collectParts(await messenger.messages.getFull(id));
  }
  const plain = parts.find((p) => p.contentType === "text/plain");
  const html = parts.find((p) => p.contentType === "text/html");
  let res;
  if (plain && plain.content.trim()) {
    res = { text: plain.content.replace(/\r\n/g, "\n"), removed: false };
  } else if (html) {
    res = htmlToText(html.content, hideQuoted);
  } else {
    res = { text: "", removed: false };
  }
  if (hideQuoted) {
    const s = stripQuoted(res.text);
    res = { text: s.text, removed: res.removed || s.removed };
  }
  return res;
}

const LIST_ITEM = /^\s*([-*•·]|\d+[.)])\s/;

/**
 * Re-join hard-wrapped lines (plain-text mail is often wrapped at ~72 columns) so that
 * sentences are not cut in half. Short lines (greetings, signatures) stay separate.
 */
function unwrap(text) {
  const paras = text.replace(/\r\n/g, "\n").split(/\n\s*\n/);
  return paras
    .map((p) => {
      const lines = p.split("\n");
      const out = [];
      for (const line of lines) {
        const prev = out[out.length - 1];
        if (
          prev !== undefined &&
          prev.length >= 50 &&
          line.trim() &&
          !LIST_ITEM.test(line) &&
          !/^-- ?$/.test(line) &&
          !/[:]$/.test(prev)
        ) {
          out[out.length - 1] = prev.replace(/\s+$/, "") + " " + line.trim();
        } else {
          out.push(line.replace(/\s+$/, ""));
        }
      }
      return out.join("\n");
    })
    .filter((p) => p.trim())
    .join("\n\n");
}

/** Split text into chunks of whole paragraphs, each at most ~maxLen characters. */
function chunkParagraphs(text, maxLen) {
  const chunks = [];
  let cur = "";
  for (const p of text.split("\n\n")) {
    if (cur && cur.length + p.length + 2 > maxLen) {
      chunks.push(cur);
      cur = p;
    } else {
      cur = cur ? cur + "\n\n" + p : p;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

async function detectLang(text) {
  try {
    const r = await messenger.i18n.detectLanguage(text.slice(0, 4000));
    const best = (r.languages || [])[0];
    if (best && best.language && best.language !== "und") {
      const code = best.language.split("-")[0];
      return code === "nn" || code === "no" ? "nb" : code;
    }
  } catch (e) {
    console.warn("language detection failed", e);
  }
  return null;
}
