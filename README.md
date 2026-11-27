# Local Translator for Thunderbird

Translates emails without anything leaving the machine. Like Gmail, a bar at the top of a
message in another language offers "Translate to English"; the message is then translated
**in place**, so images, links, tables, colours and the rest of the layout stay where they
were. "Show original" switches back.

It works in the classic message reader, Thunderbird's own conversation view, and the
**Thunderbird Conversations** add-on.

Two engines:

- **Fast** (default): a small local server (`server/ltserver.py`) that runs OPUS-MT / Argos
  Translate models with CTranslate2 on the CPU. A typical email takes about 0.1 s.
- **LLM**: Ollama (default model `translategemma`). Better wording, several seconds per email
  on CPU; the message is translated paragraph by paragraph. "Retry with LLM" on the bar
  switches for one message; the default is in the settings.

## Requirements

- Thunderbird 128 or later.
- For the fast server: Linux with systemd, and [uv](https://docs.astral.sh/uv/) (it fetches
  Python and the server's packages). The server itself is a single Python script, so other
  systems can run `server/ltserver.py serve` by hand.
- For the LLM engine: [Ollama](https://ollama.com).

## Setup

1. Install the fast server and the models for the languages you receive mail in. Models are
   only downloaded for the directions you need, into the languages you read (`--to`,
   default English):

   ```sh
   ./install-server.sh es fr de              # Spanish, French, German -> English
   ./install-server.sh --to en,es de fr      # ... -> English and Spanish
   ```

   Directions without a direct model go through English. The models go into
   `~/.local/share/thunderbird-local-translator/models`, and the systemd user service
   `local-translator` serves them on `http://127.0.0.1:5005`.

   `server/ltserver.py available` lists the languages, `server/ltserver.py list` what is
   installed, and `server/ltserver.py remove gl` removes a language (then
   `systemctl --user restart local-translator`).

2. Install the add-on from
   [addons.thunderbird.net](https://addons.thunderbird.net/thunderbird/addon/local-translator/),
   or build it yourself with `./build.sh` and in Thunderbird use Add-ons and Themes → gear
   menu → Install Add-on From File → `dist/local-translator.xpi`. It uses an Experiment API (privileged code, like the
   Conversations add-on), because extensions can't otherwise change how messages are shown.

3. Settings (Add-ons and Themes → Local Translator → Options): the languages you read
   ("Translate into"; messages in these languages get no bar), languages to always translate,
   whether to translate quoted replies, and the engines.

4. For the LLM engine, Ollama needs `OLLAMA_ORIGINS=moz-extension://*` in its environment.

## Other ways to translate

- Right-click a message in the list → "Translate message (local)" opens a window with the
  plain text of the message translated, with a language picker.
- Right-click selected text → "Translate selection (local)" (where Thunderbird offers it).

## How formatting is kept

Each paragraph is translated as a whole, so the wording is right. Bold, italic and link text
inside a paragraph is translated on its own and looked up in the paragraph's translation to
put the formatting back. When it can't be found (the translation used other words), the
text is still complete and correct, only that bit of formatting is dropped; a link keeps its
own translated text so it stays clickable. URLs and email addresses are never translated.

## Privacy

The add-on only talks to `127.0.0.1` / `localhost`. The server binds to `127.0.0.1` and never
uses the network while serving; only `ltserver.py install` / `available` download model files
and the model index. See the [privacy policy](PRIVACY.md).

## Development

- `test/inline.html` and `test/plain.html`: the in-message bar on a sample HTML and plain-text
  email, with Thunderbird's internals stubbed. `test/harness.html`: the popup with a mock
  `messenger` API. Serve the repository with `python3 -m http.server 8099` and open
  `http://localhost:8099/test/inline.html` (the pages use the server on port 5005).

## License

[Mozilla Public License 2.0](LICENSE).
