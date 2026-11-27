# addons.thunderbird.net listing

Text to paste into the ATN submission form.

## Summary

Translate emails on your own computer, in place, like Gmail's translate bar. Works in the
classic reader, the conversation view and Thunderbird Conversations. Nothing leaves your
machine.

## Description

Local Translator shows a bar at the top of messages written in another language: "Translate
to English". The message is translated in place, so images, links, tables, colours and the
rest of the layout stay where they were. "Show original" switches back.

**Features**

- Translation runs on your computer: a small local translation server (OPUS-MT / Argos
  Translate models, about 0.1 s per email on a CPU), or Ollama with a local LLM such as
  translategemma.
- Works in the classic message reader, Thunderbird's conversation view and the Thunderbird
  Conversations add-on.
- Keeps formatting: bold, italic and links stay on the translated words where possible.
- Several target languages; messages already in one of them get no bar.
- "Always translate" for languages you receive often.
- Right-click a message, or selected text, to translate it in a window.

**Requires a local translation server.** Install it from the project page by running
`install-server.sh` (Linux with systemd and `uv`; it downloads only the models for the
languages you choose): https://github.com/ogarai/thunderbird-local-translator
Ollama can be used instead or as well.

**Data:** the text of the message you translate is sent only to the local server or Ollama
on `127.0.0.1` / `localhost`. Nothing leaves your computer. See the privacy policy.

## Privacy policy

Paste the contents of PRIVACY.md.

## Notes to reviewer

- Source is plain, unminified JavaScript with no build step. The XPI is a zip of the
  `extension/` directory (`build.sh` builds it).
- **Experiment API** (`experiment/implementation.js`, namespace `ltInline`): add-ons can't
  otherwise change how a message is displayed. It watches for message documents being
  created (`document-element-inserted`) in the classic message pane, the conversation view
  (about:message) and Thunderbird Conversations' message iframes, adds a bar in a closed
  shadow root, and replaces text nodes with the translated text (restoring the original on
  "Show original"). It only reads and writes text nodes; it never inserts HTML. Translation
  requests go from the experiment to the background script through the `onRequest` event,
  and the background script talks to the server. Everything is removed on shutdown.
- To test: run `./install-server.sh es` (downloads the Spanish to English model and starts
  the server on 127.0.0.1:5005), install the XPI, and open a message in Spanish.
  `test/inline.html` shows the bar on a sample email in a normal browser, with
  Thunderbird's internals stubbed.
- Data collection: the manifest declares `data_collection_permissions: ["none"]`. Host
  permissions are limited to `http://127.0.0.1/*` and `http://localhost/*`.
- Permissions: `messagesRead` (read the message to translate; language detection),
  `menus` (translate message / selection menu items), `storage` (settings),
  `http://127.0.0.1/*` and `http://localhost/*` (the local server and Ollama).
