#!/usr/bin/env python3
"""One-off migration tool: slice the original single-file index.html into this repository's modules.

Usage: python3 tools/extract_from_single_file.py path/to/original/index.html [repo_root]

The line ranges below are tied to the exact original file recorded in config/provenance.json
(sha256 is checked). Verbatim slices are written as-is; the few places where the original hard-coded an
endpoint are patched with exact-string replacements that must match exactly once (otherwise the tool aborts),
so nothing is changed silently. Hand-written modules (config, loader, boot, ...) are NOT produced here.
"""
import hashlib, json, pathlib, sys

src = pathlib.Path(sys.argv[1])
root = pathlib.Path(sys.argv[2]) if len(sys.argv) > 2 else pathlib.Path(__file__).resolve().parents[1]
raw = src.read_bytes()
prov = json.loads((root / "config/provenance.json").read_text())
if hashlib.sha256(raw).hexdigest() != prov["originalIndexHtml"]["sha256"]:
    sys.exit("original index.html does not match config/provenance.json (different build?)")
L = raw.decode("utf-8").split("\n")           # L[n-1] is original line n

def lines(a, b):                               # inclusive, 1-based
    return "\n".join(L[a - 1:b]) + "\n"

def patch(text, old, new):
    if text.count(old) != 1:
        sys.exit(f"patch target must occur exactly once, found {text.count(old)}: {old[:70]!r}")
    return text.replace(old, new)

def out(rel, text):
    p = root / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text, encoding="utf-8", newline="\n")
    print("wrote", rel, len(text), "bytes")

# --- Emscripten glue (script id="uew-game", lines 67-9817), split at its --pre-js include markers -------------
out("vendor/emscripten/game-head.js", lines(67, 97))
out("src/host/uew_files.js", lines(98, 513))
out("src/host/uew_save.js", lines(514, 559))
out("src/host/uew_debug.js", lines(560, 755))
out("src/host/uew_wisp.js", lines(756, 905))
out("vendor/emscripten/game-tail.js", lines(906, 9817))

# --- page scripts ---------------------------------------------------------------------------------------------
out("src/bootstrap/fps-counter.js", lines(9827, 9856))

splash = lines(10190, 10362)
splash = patch(splash,
    'const LOGO = "https://cdn.jsdelivr.net/gh/squidward5/rl-webport@media-v1/rocketwasm-logo.png", PORT_BY = "https://cdn.jsdelivr.net/gh/squidward5/rl-webport@media-v1/port-by.mp4";',
    'const LOGO = UEWConfig.media.logo, PORT_BY = UEWConfig.media.portBy;')
splash = patch(splash, '"https://squidward5.github.io/zays-portfolio"', 'UEWConfig.urls.portfolio')
out("src/bootstrap/splash.js", splash)

out("src/networking/rtc.js", lines(10365, 10584))

net = lines(10587, 11073)
net = patch(net, 'const GATEWAY = "https://rl-gw-k7q2x9.tenneymauzy.workers.dev/mm";', 'const GATEWAY = UEWConfig.urls.matchmaking;')
out("src/networking/net.js", net)

out("src/networking/menu-population.js", lines(11076, 11350))

pop = lines(11353, 11486)
pop = patch(pop, 'const GATEWAY = "https://rl-gw-k7q2x9.tenneymauzy.workers.dev/mm";', 'const GATEWAY = UEWConfig.urls.matchmaking;')
out("src/networking/population.js", pop)

out("src/networking/online.js", lines(11489, 11891))
out("src/bootstrap/intro.js", lines(11894, 11988))
out("src/bootstrap/account.js", lines(11991, 12108))

# --- pieces of the big boot script (hand-refactored modules take their code from these slices) ----------------
out("tools/_boot_orig_frame_pump.txt", lines(9863, 9898))
out("tools/_boot_orig_filter_content.txt", lines(10122, 10178))
