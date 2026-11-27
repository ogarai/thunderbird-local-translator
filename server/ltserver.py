#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10,<3.14"
# dependencies = ["ctranslate2>=4.4", "sentencepiece", "sacremoses", "subword-nmt"]
# ///
"""Small local machine-translation server for the Thunderbird Local Translator add-on.

Runs OPUS-MT / Argos Translate models with CTranslate2 on the CPU. It speaks a
subset of the LibreTranslate HTTP API (GET /languages, POST /translate), so the
add-on can also be pointed at a real LibreTranslate instance.

Usage:
  ltserver.py available            list languages that can be installed
  ltserver.py install es de fr     install models to translate these languages into English
  ltserver.py install --to en,es de  ... into English and Spanish (direct or through English)
  ltserver.py remove de            remove every model for a language (or a pair like de_en)
  ltserver.py list                 list installed models
  ltserver.py serve [--port 5005]  run the HTTP server (binds to 127.0.0.1 only)

Models live in $XDG_DATA_HOME/thunderbird-local-translator/models. The only network
access is `available` / `install`; `serve` never touches the network.
"""

import argparse
import io
import json
import os
import re
import shutil
import sys
import threading
import time
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

INDEX_URL = "https://raw.githubusercontent.com/argosopentech/argospm-index/main/index.json"
DATA_DIR = Path(os.environ.get("XDG_DATA_HOME", Path.home() / ".local/share")) / "thunderbird-local-translator"
MODELS_DIR = DATA_DIR / "models"
PIVOT = "en"


def log(*a):
    print(*a, file=sys.stderr, flush=True)


# ---------------------------------------------------------------- model install

def http_get(url, timeout):
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0 (local-translator model installer)"})
    return urllib.request.urlopen(req, timeout=timeout)


def fetch_index():
    with http_get(INDEX_URL, 60) as r:
        return json.load(r)


def cmd_available(_args):
    idx = fetch_index()
    langs = {}
    for p in idx:
        langs[p["from_code"]] = p["from_name"]
        langs[p["to_code"]] = p["to_name"]
    installed = {d.name for d in MODELS_DIR.glob("*_*")} if MODELS_DIR.exists() else set()
    for code in sorted(langs):
        if code == PIVOT:
            continue
        mark = "*" if f"{code}_{PIVOT}" in installed else " "
        print(f"{mark} {code:4} {langs[code]}")
    print("\n* = installed. Install with: ltserver.py install <code> ...")


def safe_extract(zf: zipfile.ZipFile, dest: Path):
    dest = dest.resolve()
    for m in zf.infolist():
        target = (dest / m.filename).resolve()
        if not str(target).startswith(str(dest) + os.sep) and target != dest:
            raise RuntimeError(f"unsafe path in archive: {m.filename}")
    zf.extractall(dest)


def install_package(pkg):
    name = f"{pkg['from_code']}_{pkg['to_code']}"
    final = MODELS_DIR / name
    meta_path = final / "metadata.json"
    if meta_path.exists():
        old = json.loads(meta_path.read_text())
        if old.get("package_version") == pkg["package_version"]:
            log(f"{name}: already installed ({pkg['package_version']})")
            return
    url = pkg["links"][0]
    log(f"{name}: downloading {url}")
    with http_get(url, 600) as r:
        data = r.read()
    tmp = MODELS_DIR / f".{name}.tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True)
    with zipfile.ZipFile(io.BytesIO(data)) as zf:
        safe_extract(zf, tmp)
    # Archives contain a single top-level directory.
    inner = [p for p in tmp.iterdir() if p.is_dir()]
    src = inner[0] if len(inner) == 1 else tmp
    shutil.rmtree(src / "stanza", ignore_errors=True)  # we use our own sentence splitter
    shutil.rmtree(final, ignore_errors=True)
    src.rename(final)
    shutil.rmtree(tmp, ignore_errors=True)
    log(f"{name}: installed ({len(data) / 1e6:.0f} MB download)")


def needed_pairs(sources, targets, available):
    """Models needed to translate every source into every target: direct when a model
    exists, otherwise through English."""
    need, missing = [], []
    for s in sources:
        for t in targets:
            if s == t:
                continue
            if (s, t) in available:
                route = [(s, t)]
            elif s != PIVOT and t != PIVOT and (s, PIVOT) in available and (PIVOT, t) in available:
                route = [(s, PIVOT), (PIVOT, t)]
            else:
                missing.append((s, t))
                continue
            need += [p for p in route if p not in need]
    return need, missing


def cmd_install(args):
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    idx = fetch_index()
    by_pair = {(p["from_code"], p["to_code"]): p for p in idx}
    targets = [t.strip() for t in ",".join(args.to).split(",") if t.strip()]
    need, missing = needed_pairs(args.langs, targets, by_pair)
    for s, t in missing:
        log(f"{s} -> {t}: no model available (see `ltserver.py available`)")
    for pair in need:
        install_package(by_pair[pair])


def cmd_remove(args):
    for d in sorted(MODELS_DIR.glob("*_*")) if MODELS_DIR.exists() else []:
        if d.name in args.names or any(code in args.names for code in d.name.split("_")):
            shutil.rmtree(d)
            log(f"{d.name}: removed")


def cmd_list(_args):
    for d in sorted(MODELS_DIR.glob("*_*")) if MODELS_DIR.exists() else []:
        meta = json.loads((d / "metadata.json").read_text())
        print(f"{d.name:8} {meta.get('from_name')} -> {meta.get('to_name')} (v{meta.get('package_version')})")


# ---------------------------------------------------------------- translation

SENT_SPLIT = re.compile(
    r"(?<=[.!?…])[\"'”’)\]]*\s+(?=[\"'“‘(\[¿¡]?[\w\d])"  # Latin-style: punctuation + space
    r"|(?<=[。！？])"  # CJK full stops, no space needed
)
LEAD = re.compile(r"^(\s*(?:[-*•·>]+|\d+[.)])?\s*)")


def split_sentences(text):
    parts = [s for s in SENT_SPLIT.split(text) if s and s.strip()]
    return parts or [text]


# URLs and e-mail addresses are never sent to the model (it mangles them).
PROTECT = re.compile(r"((?:https?|ftp)://\S+?|www\.\S+?|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)(?=[.,;:!?)\]]*(?:\s|$))")


def translatable(part):
    return bool(part) and not PROTECT.fullmatch(part) and any(c.isalpha() for c in part)


PLACEHOLDER = re.compile(r"\b(?:URL|EMAIL)\s?\d+\b", re.I)


def restore_placeholders(text, found):
    """Put the protected strings back; None if one of the placeholders went missing."""
    for k, value in enumerate(found, 1):
        pat = re.compile(r"\b(?:URL|EMAIL)\s?" + str(k) + r"\b", re.I)
        if len(pat.findall(text)) != 1:
            return None
        text = pat.sub(lambda _m, v=value: v, text)
    return text


def find_phrase(text, pos, cands):
    """Find a candidate phrase in text at or after pos (case-insensitive, ignoring
    trailing punctuation). If no candidate is found whole, use the longest run of its
    words that is (e.g. "the document" in "the attached document" -> "document").
    Returns (start, end) or None."""
    low = text.lower()
    cands = [c.strip().rstrip(".,;:!?").strip() for c in cands]
    for c in cands:
        if len(c) < 2 and not c.isdigit():
            continue
        i = low.find(c.lower(), pos)
        if i >= 0:
            return i, i + len(c)
    for c in cands:
        words = c.split()
        for size in range(len(words) - 1, 0, -1):
            for k in range(len(words) - size + 1):
                phrase = " ".join(words[k:k + size]).strip(".,;:!?")
                if len(phrase) < 4:
                    continue
                m = re.compile(r"\b" + re.escape(phrase.lower()) + r"\b").search(low, pos)
                if m:
                    return m.start(), m.end()
    return None


def place_runs(full, runs, kinds, alone):
    """Split the translation `full` of a paragraph back into its runs (see translate_runs)."""
    n = len(runs)
    if n == 1:
        return [full]
    out = [""] * n
    spans, pos = [], 0  # (run, start, end) of formatted runs found in `full`
    for ri in range(n):
        if ri not in alone:
            continue
        hit = find_phrase(full, pos, [runs[ri], alone[ri]])
        if hit:
            spans.append((ri, *hit))
            pos = hit[1]
        elif kinds[ri] == 2:
            out[ri] = alone[ri]  # keep the link clickable, with its own translation
    plain = [ri for ri in range(n) if not kinds[ri] and runs[ri].strip()]
    # Text before, between and after the found spans goes to a plain run in that gap.
    for ri, a, b in spans:
        out[ri] += full[a:b]
    marks = [(-1, 0, 0)] + spans + [(n, len(full), len(full))]
    for g in range(len(marks) - 1):
        lo_run, _, lo_end = marks[g]
        hi_run, hi_start, _ = marks[g + 1]
        text = full[lo_end:hi_start]
        if not text:
            continue
        target = next((ri for ri in plain if lo_run < ri < hi_run), None)
        if target is not None:
            out[target] += text
        elif lo_run >= 0:
            out[lo_run] += text  # no plain run in this gap: after the formatted run before it
        elif hi_run < n:
            out[hi_run] = text + out[hi_run]  # ... or before the one after it
        else:
            out[0] += text
    return out


class Model:
    def __init__(self, path: Path, threads: int):
        import ctranslate2

        self.path = path
        self.meta = json.loads((path / "metadata.json").read_text())
        self.src, self.tgt = self.meta["from_code"], self.meta["to_code"]
        self.translator = ctranslate2.Translator(
            str(path / "model"), device="cpu", compute_type="int8", inter_threads=2, intra_threads=threads
        )
        self.target_prefix = self.meta.get("target_prefix") or None
        if (path / "sentencepiece.model").exists():
            import sentencepiece as spm

            self.sp = spm.SentencePieceProcessor(model_file=str(path / "sentencepiece.model"))
            self.kind = "spm"
        elif (path / "bpe.model").exists():
            from sacremoses import MosesDetokenizer, MosesTokenizer
            from subword_nmt.apply_bpe import BPE

            with open(path / "bpe.model", encoding="utf-8") as f:
                self.bpe = BPE(f)
            self.mtok = MosesTokenizer(lang=self.src)
            self.mdetok = MosesDetokenizer(lang=self.tgt)
            self.kind = "bpe"
        else:
            raise RuntimeError(f"{path}: no tokenizer model found")

    def encode(self, s):
        if self.kind == "spm":
            return self.sp.encode(s, out_type=str)
        return self.bpe.process_line(self.mtok.tokenize(s, return_str=True, escape=False)).split()

    def decode(self, toks):
        if self.target_prefix and toks and toks[0] == self.target_prefix:
            toks = toks[1:]
        if self.kind == "spm":
            # Target pieces are not always in the source sentencepiece vocabulary, so
            # sp.decode() can leave "▁" markers behind. Join the pieces directly.
            return "".join(toks).replace("▁", " ").strip()
        return self.mdetok.detokenize(" ".join(toks).replace("@@ ", "").removesuffix("@@").split())

    def translate_sentences(self, sents):
        if not sents:
            return []
        batch = [self.encode(s) for s in sents]
        kw = {}
        if self.target_prefix:
            kw["target_prefix"] = [[self.target_prefix]] * len(batch)
        res = self.translator.translate_batch(
            batch, beam_size=2, max_batch_size=32, max_decoding_length=512, repetition_penalty=1.05, **kw
        )
        return [self.decode(r.hypotheses[0]) for r in res]


class Registry:
    def __init__(self, threads):
        self.threads = threads
        self.models = {}
        self.lock = threading.Lock()

    def pairs(self):
        return {tuple(d.name.split("_", 1)) for d in MODELS_DIR.glob("*_*") if (d / "metadata.json").exists()}

    def get(self, src, tgt):
        key = (src, tgt)
        with self.lock:
            if key not in self.models:
                t0 = time.time()
                self.models[key] = Model(MODELS_DIR / f"{src}_{tgt}", self.threads)
                log(f"loaded {src}_{tgt} in {time.time() - t0:.2f}s")
            return self.models[key]

    def route(self, src, tgt):
        pairs = self.pairs()
        if (src, tgt) in pairs:
            return [(src, tgt)]
        if (src, PIVOT) in pairs and (PIVOT, tgt) in pairs:
            return [(src, PIVOT), (PIVOT, tgt)]
        return None

    def languages(self):
        pairs = self.pairs()
        codes = {c for p in pairs for c in p}
        out = []
        for c in sorted(codes):
            targets = sorted(t for t in codes if t != c and self.route(c, t))
            if targets:
                out.append({"code": c, "name": c, "targets": targets})
        return out

    def check_route(self, src, tgt):
        route = self.route(src, tgt)
        if route is None:
            raise LookupError(f"no model for {src} -> {tgt}; run: ltserver.py install --to {tgt} {src}")
        return route

    def translate_runs(self, blocks, kinds, src, tgt):
        """Translate paragraphs whose text is split into runs (text nodes), keeping
        formatted runs (kind 1 = bold/italic/..., 2 = link) where they belong.

        Each paragraph is translated as a whole. Each formatted run is also translated
        on its own and looked up in the paragraph's translation; where it is found, that
        part of the translation goes into the formatted run, and the text around it goes
        into the plain runs. Returns the new text of every run."""
        self.check_route(src, tgt)
        lines = [" ".join("".join(b).split()) for b in blocks]
        styled = [
            (bi, ri)
            for bi, b in enumerate(blocks)
            if len(b) > 1
            for ri, k in enumerate(kinds[bi])
            if k and b[ri].strip()
        ]
        pieces = [" ".join(blocks[bi][ri].split()) for bi, ri in styled]
        res = self.translate_text("\n".join(lines + pieces), src, tgt).split("\n")
        full, alone = res[: len(lines)], dict(zip(styled, res[len(lines):]))
        return [
            place_runs(full[bi], b, kinds[bi], {ri: t for (i, ri), t in alone.items() if i == bi})
            for bi, b in enumerate(blocks)
        ]

    def translate_text(self, text, src, tgt):
        """Translate keeping the line structure: each non-empty line is split into sentences."""
        route = self.check_route(src, tgt)
        lines = text.split("\n")
        jobs = []  # (line index, lead, number of sentences)
        sents = []
        for i, line in enumerate(lines):
            if not line.strip():
                continue
            m = LEAD.match(line)
            lead, body = m.group(1), line[m.end():]
            if not body.strip():
                continue
            ss = split_sentences(body.strip())
            jobs.append((i, lead, len(ss)))
            sents += ss
        done = self.translate_sentences(sents, route)
        out = list(lines)
        k = 0
        for i, lead, n in jobs:
            out[i] = lead + " ".join(done[k:k + n])
            k += n
        return "\n".join(out)

    def _run_route(self, sents, route):
        for a, b in route:
            sents = self.get(a, b).translate_sentences(sents)
        return sents

    def translate_sentences(self, sents, route):
        """URLs and e-mail addresses are replaced by placeholders (URL1, EMAIL1), which the
        models copy, and put back afterwards. If a placeholder gets lost, that sentence is
        translated in pieces around the addresses instead."""
        masked, found = [], []
        for s in sents:
            f = []

            def sub(m, f=f):
                f.append(m.group(1))
                return ("EMAIL" if "@" in m.group(1) and "://" not in m.group(1) else "URL") + str(len(f))

            masked.append(PROTECT.sub(sub, s))
            found.append(f)
        todo = [i for i, m in enumerate(masked) if any(c.isalpha() for c in PLACEHOLDER.sub("", m))]
        res = list(sents)
        for i, t in zip(todo, self._run_route([masked[i] for i in todo], route)):
            res[i] = restore_placeholders(t, found[i])
        for i in todo:
            if res[i] is None:
                res[i] = self._translate_pieces(sents[i], route)
        return res

    def _translate_pieces(self, sent, route):
        parts = PROTECT.split(sent)
        idx = [j for j, p in enumerate(parts) if translatable(p)]
        lead_re = re.compile(r"[^\w¿¡\"'“‘(\[]*")
        leads = {j: lead_re.match(parts[j].strip()).group() for j in idx}
        texts = self._run_route([parts[j].strip()[len(leads[j]):] for j in idx], route)
        for j, t in zip(idx, texts):
            p = parts[j]
            # keep leading punctuation/space (", por favor" after a URL) as is
            parts[j] = p[: len(p) - len(p.lstrip())] + leads[j] + t + p[len(p.rstrip()):]
        return "".join(parts).strip()


class Handler(BaseHTTPRequestHandler):
    registry: Registry = None
    server_version = "LocalTranslator/1.0"

    def log_message(self, fmt, *args):
        pass

    def _send(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def post_runs(self):
        """{source, target, blocks: [[run, ...], ...]} -> {blocks: [[run, ...], ...]}"""
        try:
            req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
            src, tgt, blocks = req.get("source"), req.get("target"), req.get("blocks")
            if not src or src == "auto" or not tgt or not isinstance(blocks, list):
                return self._send(400, {"error": "source, target and blocks are required"})
            blocks = [[str(r) for r in b] for b in blocks]
            t0 = time.time()
            kinds = req.get("kinds") or [[0] * len(b) for b in blocks]
            out = self.registry.translate_runs(blocks, kinds, src, tgt)
            dt = time.time() - t0
            log(f"{src}->{tgt}: {len(blocks)} blocks, {sum(len(r) for b in blocks for r in b)} chars in {dt:.2f}s")
            self._send(200, {"blocks": out, "elapsed": round(dt, 3)})
        except LookupError as e:
            self._send(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            log("error:", repr(e))
            self._send(500, {"error": str(e)})

    def do_GET(self):
        if self.path.split("?")[0] == "/languages":
            return self._send(200, self.registry.languages())
        if self.path.split("?")[0] in ("/", "/health"):
            return self._send(200, {"ok": True, "pairs": sorted("_".join(p) for p in self.registry.pairs())})
        self._send(404, {"error": "not found"})

    def do_POST(self):
        path = self.path.split("?")[0]
        if path == "/translate_runs":
            return self.post_runs()
        if path != "/translate":
            return self._send(404, {"error": "not found"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            raw = self.rfile.read(n)
            if self.headers.get("Content-Type", "").startswith("application/json"):
                req = json.loads(raw)
            else:
                from urllib.parse import parse_qs

                req = {k: v[0] for k, v in parse_qs(raw.decode()).items()}
            q, src, tgt = req.get("q"), req.get("source"), req.get("target")
            if not src or src == "auto" or not tgt:
                return self._send(400, {"error": "source and target language codes are required"})
            t0 = time.time()
            if isinstance(q, list):
                out = [self.registry.translate_text(x, src, tgt) for x in q]
            else:
                out = self.registry.translate_text(q or "", src, tgt)
            dt = time.time() - t0
            log(f"{src}->{tgt}: {sum(map(len, q)) if isinstance(q, list) else len(q or '')} chars in {dt:.2f}s")
            self._send(200, {"translatedText": out, "elapsed": round(dt, 3)})
        except LookupError as e:
            self._send(400, {"error": str(e)})
        except Exception as e:  # noqa: BLE001
            log("error:", repr(e))
            self._send(500, {"error": str(e)})


def cmd_serve(args):
    reg = Registry(args.threads)
    pairs = reg.pairs()
    if not pairs:
        log(f"warning: no models installed in {MODELS_DIR}; run `ltserver.py install <lang>`")
    for a, b in sorted(pairs):  # loading is cheap (~0.2s each) and keeps the first request fast
        try:
            reg.get(a, b)
        except Exception as e:  # noqa: BLE001
            log(f"failed to load {a}_{b}: {e}")
    Handler.registry = reg
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    log(f"listening on http://127.0.0.1:{args.port} ({len(pairs)} models)")
    srv.serve_forever()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("available").set_defaults(fn=cmd_available)
    p = sub.add_parser("install", help="install models to translate the given languages into --to")
    p.add_argument("langs", nargs="+", help="source language codes, e.g. es fr de")
    p.add_argument("--to", action="append", default=None, help="target language(s), default en; e.g. --to en,es")
    p.set_defaults(fn=cmd_install)
    p = sub.add_parser("remove", help="remove models for a language (all its pairs) or a pair like es_en")
    p.add_argument("names", nargs="+")
    p.set_defaults(fn=cmd_remove)
    sub.add_parser("list").set_defaults(fn=cmd_list)
    p = sub.add_parser("serve")
    p.add_argument("--port", type=int, default=5005)
    p.add_argument("--threads", type=int, default=min(8, os.cpu_count() or 4))
    p.set_defaults(fn=cmd_serve)
    args = ap.parse_args()
    if getattr(args, "to", "x") is None:
        args.to = ["en"]
    args.fn(args)


if __name__ == "__main__":
    main()
