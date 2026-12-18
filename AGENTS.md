# AGENTS.md — guide for AI coding agents

## Purpose
Maintain the browser-side infrastructure of an **unofficial** Rocket League WebAssembly port: page shell, configuration,
multi-part WASM loader, on-demand game-file layer, saves, online play glue, debugging. There is **no game source** here and
none may be invented. Payloads (WASM parts, game data) are external; read [docs/LEGAL.md](docs/LEGAL.md) before touching anything near them.

## Map
| Dir | Responsibility | Interface |
|---|---|---|
| `src/core/config.js` | Single source of endpoints/options | `window.UEWConfig` (frozen); Node: `resolve(search, globals, viewport)` |
| `src/loader/wasm-loader.js` | N gzip parts → one stream | `createWasmLoader(opts)` → `{stream, failure(), progress(), abort()}` |
| `src/bootstrap/` | Page start-up (see order below) | globals `Module`, `uewUseWebGL`, `uewStartGame` |
| `src/runtime/` | Patches of the running game (fetch redirect, guest memory) | none (side effects) |
| `src/networking/` | Matchmaking, UDP bridge, WebRTC, counts | `UEWOnline`, `UEWRtc`, `UEWPopulation`, `UEWMenuPopulation` |
| `src/host/` | Emscripten `--pre-js` sources (files/LRU, saves, debug, WISP) | `Module.uewFiles`, `Module.uewNet` |
| `vendor/emscripten/` | Generated glue — **do not hand-edit** | joined into `build/game.js` |
| `config/` | manifest (hashes), script order, provenance | read by scripts and tests |

## Runtime initialization flow
`config.js → platform-flags → fps-counter → frame-pump → lazy-shaders → wasm-loader → gpu-detect → boot → filter-content-patch →
splash → rtc → net → menu-population → population → online → intro → account (Play ⇒ injects build/game.js)`.
Details: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). The order is load-bearing and enforced by `tests/structure.test.cjs`;
when adding a script, edit **both** `index.html` and `config/script-order.json`.

## Commands
```bash
npm run validate          # check + tests  (always run before finishing)
npm run check             # syntax of all scripts + assembled glue, glue hash, md links, forbidden payload files
npm test                  # builds build/game.js (hash-verified) then node --test (51 tests)
npm run build             # build/game.js
npm run dev               # serve with COOP/COEP on :8080
npm run verify:resources  # check resources/wasm against the manifest
node --experimental-wasm-memory64 scripts/smoke-wasm.mjs   # real payload through the production loader (needs resources/wasm)
```

## Conventions
* Classic scripts, no bundler, no TypeScript, no runtime dependencies (zero npm deps; keep it so).
* Each page script is an IIFE with `"use strict"`; share state only through the documented globals.
* Modules that must be unit-tested use the UMD footer (`module.exports` / `window.X`) and avoid touching the DOM at load.
* New endpoints/limits go in `config.js` (and its test), never inline. Validate any externally supplied URL.
* Never leave a promise un-caught; failures must reach `#status` (loader) or `console.warn/error` with context.
* Tests use `node:test`; fake network with `tests/helpers.cjs`; never claim a test passed without running it.

## Rules for sensitive systems
1. **WASM parts**: never concatenate/rename/re-compress them in this repo; order = index; verify with the manifest. If a new build
   ships, regenerate `config/resources.manifest.json` and bump the tags in `config.js` (`DEFAULTS.wasm`).
2. **Guest-memory patches** (`filter-content-patch.js`, `menu-population.js`): constants are specific to one wasm build. Any
   change must keep the "verify then write, otherwise do nothing" structure. Do not use the game's `set` console command for
   writes (it flags cheats and breaks listen servers).
3. **Glue** (`vendor/emscripten/*`, `src/host/*`): `config/provenance.json` pins the assembled hash. Editing `src/host/*` is
   allowed, but update `glueSha256` deliberately (the build prints the new value) and say why in the commit.
4. **Log-line contracts** (`splash.js` STEPS, `intro.js`, `online.js` `Qmm…` lines) depend on the game's output; re-record on a new build.
5. Never commit `*.wasm`, `*.gz`, `*.bin`, media or fonts (`npm run check` fails). Never commit credentials; the gateway hostname in `config.js` is public.

## Common failure scenarios
| Symptom (`#status` / console) | Cause | Where |
|---|---|---|
| `This host must send cross-origin-isolation headers…` | page not served with COOP/COEP | use `npm run dev` or set headers |
| `Failed to load: HTTP 404 for …game.wasm.N.gz` | wrong tag/base or missing part | `?wasmbase=`, `config.js` |
| `…sent a web page instead of the game code` | host quota/HTML fallback | wait / change host |
| `short read for …` repeated | flaky connection or proxy | loader retries 6× |
| `needs 64-bit WebAssembly memory` / no JSPI message | browser too old | Chrome/Edge/Brave ≥ 137 |
| `[files] no data/index.txt` | `assets` base wrong or blocked | `?assets=` |
| `[items] … left as is` | guest layout differs from patch constants | rebuild constants |

## Known limitations
* A real game launch was **not** run in this environment (no browser, no data store, no gateway). See docs/MIGRATION_AUDIT.md.
* Fonts, logo, favicon and intro video still load from the author's jsDelivr tags; no local fallback yet.
* Original `make-single-file.py` (single-file packaging), `game-coop.js`, `cache-sw.js` (service worker), `wisp/` and `mm/` Workers and the
  `scripts/patch-*.py` package patchers are referenced in comments but were **not supplied**; they are not reconstructed.
* Online play needs the author's Worker gateway (the download report shows it answering 401/failing). `UEWLobby` (party lobby) is referenced but not supplied.

## Outstanding engineering tasks
1. Choose and add a LICENSE for the page code and `src/host/*`; confirm font and media rights.
2. Local fallback/self-hosting for media and fonts (extend `config.js`, remove the `.mp4/.woff2` exclusions deliberately).
3. Browser E2E smoke test (Playwright/Chrome ≥ 137 with `--enable-unsafe-webgpu`) once a data store is available.
4. Make the FilterContent memory patch opt-in via a query flag.
5. Merge the duplicated helpers listed in ARCHITECTURE §8 (behaviour-neutral, with tests first).
6. Re-derive guest-memory constants automatically from the build (needs the original runtime's build outputs).
