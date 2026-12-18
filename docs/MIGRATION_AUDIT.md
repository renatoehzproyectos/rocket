# Migration audit: original `index.html` → this repository

Original: 12 inline scripts (1 text/plain glue of 9 751 lines + 11 page scripts, 506 210 bytes). Verified by `tests/structure.test.cjs`.

## Preserved verbatim (byte- or line-identical slices; see `tools/extract_from_single_file.py`)
Emscripten glue incl. the four host modules (reassembles to the original sha256 `a881702b…1f6b`), FPS counter, background-tab
frame pump, FilterContent patch, splash/progress, WebRTC layer, matchmaking/UDP bridge, population + menu population,
Play-menu integration, intro skipper, start screen. Only the endpoint literals in `splash.js`, `net.js`, `population.js`
were replaced by `UEWConfig` reads (patch strings asserted to match exactly once).

## Refactored (behaviour kept unless listed under Changed)
Boot script → `config.js`, `boot.js`, `lazy-shaders.js`, `gpu-detect.js`, `wasm-loader.js`, platform checks in `boot.js`.

## Changed (deliberate)
| Change | Reason |
|---|---|
| Endpoints/URLs centralised and validated (`?assets=`, `?mm=`, globals); warning on non-default origins | security/maintainability |
| New `?wasmbase=` / `UEW_WASM_BASE`, `UEW_GATEWAY_URL`, `UEW_GAME_URL` | run with user-provided payloads |
| Loader: HTTP 4xx other than 408/429 seen on both origins is fatal immediately | original burned ~30 s retrying a 404 |
| Loader: `maxConcurrent` (default = all parts, as original), `abort()`, part buffer released after hand-off | bounded loading, no leaks |
| `boot.js` refuses double initialisation; missing prerequisites throw a clear error | init guards |
| `lazy-shaders` prefetch poll stops after 5 min if the file index never appears | original polled forever |
| Game glue is a normal file (`build/game.js`) instead of a blob from an inline `text/plain` script | modularity |
| Dropped unused `window.uewCoopGlue`, `COOP` object (no readers in supplied code); `uewCoopParts` kept | dead code |

## Not migrated / not supplied
`make-single-file.py` outputs (embedded font/media/code as data URLs), `game-coop.js`, `cache-sw.js`, `wisp/worker.js`, `mm/*`
Workers, `scripts/patch-*.py`, `README-cloudflare.md`, `runtime_fast/*` C sources, `data/`, `data-sclazy/`, shader store.
`DOWNLOAD_REPORT.txt` shows 23 of 42 probes failed (author's Worker 401/unreachable, R2 root 404, reference links): the
R2 root 404 is expected for a bucket without listing; none of those failures affects the repository's offline checks.

## Supplied resources inventory
`wasm/` 14 parts (verified, manifest generated) · `media/` logo, `port-by.mp4`, `uew-out.js` (identical in purpose to the
AudioWorklet source embedded in the glue; kept in `public/` as the one small original-code file) · `fonts/` Clarity City ·
`favicon/` · `DOWNLOAD_REPORT.txt`. Media/fonts/favicon are not committed (rights unclear).

## Validation actually executed
* `node scripts/build-game.mjs --verify`: glue hash matches the original. ✔
* `npm run check`: 17 scripts + glue parse; md links; no payload-like files. ✔
* `node --test`: 51 tests, 50 pass, 1 skipped (real-payload test needs `resources/wasm`; the same check was run by hand below). ✔
  Covers config parsing/precedence/validation, resolution maths, part order, retry/backoff/mirror/short-read/HTML/404/429, bounded
  concurrency, abort, manifest, resource verifier (missing/corrupt/non-gzip/wrong order), dev-server traversal, boot init
  guards, error surfacing, the real `uew_files.js` (index parse, block reads, LRU eviction + re-fetch accounting, true-LRU
  touch, retry, permanent failure, request coalescing).
* `verify-resources` on the real 14 parts: all gzip sizes/hashes OK, concatenation 332 985 762 bytes, hash matches. ✔
* `smoke-wasm` with the real parts through the production loader via HTTP: stream bytes/hash match manifest. ✔

## NOT validated (be explicit)
* No browser launch, no game start, no WebGPU/WebGL, no JSPI: not available here. **Startup in a real browser is untested.**
* `WebAssembly.compile` on the real module fails in Node 22 (`invalid table elements limits flags`, i.e. no table64); whether
  Chrome ≥ 137 accepts it is unverified by me.
* `uew_save.js` (IDBFS), `uew_wisp.js`, `uew_debug.js`, `rtc.js`, `net.js`, `online.js`, `splash.js`, `account.js` run only in a
  browser/game; they are covered by parsing and structure checks, not behavioural tests. Persistence is tested only at the
  interface level (the file layer), not IndexedDB.
* Network services (gateway, matchmaker, R2 store) were not reachable.
