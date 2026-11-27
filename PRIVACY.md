# Privacy Policy

Local Translator does not collect, transmit or share any data. It has no analytics or
telemetry, and messages are translated on your own computer.

## What the add-on reads

- **The message you are viewing**, to detect its language and, when you ask for it (or for
  languages you chose to always translate), to translate its text.
- **The message you right-click in the message list, or the text you select**, when you
  use the "Translate message (local)" or "Translate selection (local)" menu items.

## Where the text goes

The add-on only connects to `127.0.0.1` and `localhost`:

- **The local translation server** (`server/ltserver.py`, default `http://127.0.0.1:5005`),
  which you install yourself. It receives the text to translate and the source and target
  languages, and returns the translation. It listens only on `127.0.0.1` and makes no
  network requests while translating.
- **Ollama** (default `http://127.0.0.1:11434`), if you choose the LLM engine. It receives
  the same text with a translation instruction.

Both addresses can be changed in the options. If you point them at another machine, the
text is sent there instead; the add-on's permissions only allow `127.0.0.1` and
`localhost`.

Nothing is stored by the server: translations are kept neither by the server nor by the
add-on.

## Network use by the server installer

`install-server.sh` and `server/ltserver.py install` / `available` download the model
index and translation models (from the Argos Translate package index), and `uv`
downloads the server's Python packages from PyPI on first run. No message content is
involved.

## Data stored on your computer

- **Add-on settings** (languages, engine, server addresses) are kept in Thunderbird's
  extension storage.
- **Translation models** are kept in `~/.local/share/thunderbird-local-translator/models`.

## Removing your data

Uninstalling the add-on removes its settings. To remove the server, run
`systemctl --user disable --now local-translator`, delete
`~/.config/systemd/user/local-translator.service` and
`~/.local/share/thunderbird-local-translator`, and delete the repository.
