# Rocket League Web Port — infrastructure repository (unofficial)

Modular, tested source for the page that boots the Rocket League WebAssembly webport. It was extracted from a single
506 KB `index.html`. **This repository contains no game code or game data**; see [docs/LEGAL.md](docs/LEGAL.md).

Unofficial, non-commercial fan project. Not affiliated with, endorsed by or connected to Psyonix or Epic Games.
Rocket League is a trademark of Psyonix LLC.

## What is here

| Path | Contents |
|---|---|
| `index.html` | Page shell (start form, canvas) + ordered `<script>` list |
| `src/core/config.js` | All endpoints, sizes and query switches, validated; Node-testable |
| `src/loader/wasm-loader.js` | 14-part gzip → single WebAssembly stream (retry, mirror, bounded memory) |
| `src/bootstrap/` | `Module` creation, GPU probe, start screen, splash/progress, FPS, intro skip, background-tab frame pump |
| `src/runtime/` | On-demand shader fetch redirect, FilterContent (garage) memory patch |
| `src/networking/` | Matchmaking client + UDP bridge, WebRTC direct channels, online counts, Play-menu integration |
| `src/host/` | The runtime's `--pre-js` host modules: block file system + LRU cache, IndexedDB saves, debug panel, WISP client |
| `vendor/emscripten/` | Generated Emscripten glue (head + tail), kept verbatim; `npm run build` re-joins it with `src/host/` into `build/game.js` |
| `config/` | `resources.manifest.json` (hashes of the 14 parts), `script-order.json`, `provenance.json` |
| `scripts/` `tests/` `tools/` `docs/` | Build/dev/verify scripts, 51 tests, migration tool, documentation |

## Quick start

Requires Node ≥ 20 (tested on 22) and, to actually play, a current Chrome/Edge/Brave (memory64, JSPI, `table64`).

```bash
npm run validate        # static checks + all tests (no payloads or network needed)
npm run dev             # builds build/game.js, serves http://localhost:8080 with COOP/COEP headers
```

`npm run dev` as-is uses the same remote origins as the original page (jsDelivr, R2 bucket, Worker gateway).
To use your own copies of the code parts: put `game.wasm.0.gz … game.wasm.13.gz` in `resources/wasm/`, then

```bash
npm run verify:resources                     # hashes + order check against config/resources.manifest.json
open "http://localhost:8080/?wasmbase=/resources/wasm"
```

Game *data* (the `data/` block store) is still read from `assets`/`UEW_ASSET_BASE`; see
[docs/CONFIGURATION.md](docs/CONFIGURATION.md). Hosting your own data store is outside this repository.

## Deploying (Vercel / any static host)

`vercel.json` runs `npm run build:site`, which writes `dist/` (index.html, `src/`, `build/game.js`) and serves it with the
COOP/COEP headers the game needs (cross-origin isolation). Without `vercel.json`, Vercel serves `public/` and the site is empty.
The deployed page still loads the WASM parts and game data from the remote origins in `config.js` unless you override them;
resources you host yourself must send `Cross-Origin-Resource-Policy: cross-origin` (or CORS) because of COEP `require-corp`.

## Documentation

[AGENTS.md](AGENTS.md) (start here if you are an AI agent) · [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) ·
[docs/CONFIGURATION.md](docs/CONFIGURATION.md) · [docs/LEGAL.md](docs/LEGAL.md) · [docs/MIGRATION_AUDIT.md](docs/MIGRATION_AUDIT.md)
