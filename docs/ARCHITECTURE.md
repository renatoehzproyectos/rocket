# Architecture (as found in the original `index.html`, and as migrated)

Everything below was read from the supplied sources. Where something is inferred, it says so.

## 1. Pieces and ownership

```
                         index.html (shell: #canvas #status #fps #account form)
                                         │ classic <script>s, order = config/script-order.json
  ┌──────────────────────────────────────┼──────────────────────────────────────────────┐
  │ core/config.js ──► window.UEWConfig  │ (every other script reads it)                │
  │ bootstrap/platform-flags.js  fps-counter.js  frame-pump.js                           │
  │ runtime/lazy-shaders.js  (wraps window.fetch)                                        │
  │ loader/wasm-loader.js ─► UEWWasmLoader     bootstrap/gpu-detect.js (uewUseWebGL)     │
  │ bootstrap/boot.js ─► window.Module { arguments, uew* options, instantiateWasm }      │
  │ runtime/filter-content-patch.js  (polls guest memory)                                │
  │ bootstrap/splash.js (hooks Module.print)   networking/* (online play)                │
  │ bootstrap/intro.js                         bootstrap/account.js ─► injects game.js   │
  └──────────────────────────────────────────────────────────────────────────────────────┘
                 build/game.js = vendor head + src/host/{uew_files,uew_save,uew_debug,uew_wisp} + vendor tail
```

## 2. Startup sequence

1. `config.js` resolves query + globals → `UEWConfig` (warnings logged).
2. `platform-flags.js`: `uewGameUrl` (default `build/game.js`), `uewNeedsJSPI=true`, asks for persistent storage.
3. `fps-counter.js` (reads `Module.uewPresents`), `frame-pump.js` (replaces `requestAnimationFrame`; while the tab is
   hidden a Worker timer at ~16 ms runs queued frame callbacks so the game, and online peers, don't freeze).
4. `lazy-shaders.js`: unless `?sclazy=0`, wraps `fetch` so `<assets>/data/{index.txt, 10531*, 21128*}` become
   `/data-sclazy/…`; once `Module.uewFiles` has an index it warms the first ≈48.6 MB of `RefShaderCode.bin`.
5. `gpu-detect.js`: `uewGpuCheck` (WebGPU adapter?) and `uewUseWebGL`.
6. `boot.js`: sizes canvas, creates `window.Module`, defines `Module.instantiateWasm`, checks memory64 and
   cross-origin isolation (failure text goes to `#status`; `splash.js` matches it with `/^Failed|needs|must send/`).
7. Rest of the page modules register (splash waits for the start form to disappear; online hooks wait for the game log).
8. `account.js`: player name/ID (localStorage `uewUserName`, `uewUserId`), user presses **Play** → pushes `-nomovie
   -FTEDisabled` if intro skipping, picks WebGPU/WebGL build (both use the same glue in this variant; WebGL sets
   `Module.uewWebGL=1`, guest memory 2064 MB), and appends `<script src=uewGameUrl>`.
9. The glue starts; `uew_files.js` fetches `data/index.txt`; the glue calls `Module.instantiateWasm` → loader streams
   the parts; `uew_save.js` mounts IDBFS at `/save/RocketLeague` and syncs every 5 s / on hide; game runs; splash fades
   after the first presented frame.

## 3. WebAssembly payload (verified on the real files)

* 14 files `game.wasm.0.gz … .13.gz`, gzip (`gzip -t` OK). Decompressed: parts 0–12 are exactly 25 165 824 bytes (24 MiB),
  part 13 is 5 830 050; total **332 985 762** bytes. Part 0 starts `00 61 73 6d 01 00 00 00` (`\0asm`, v1); parts 1–13 start
  mid-section. **They are fragments of one module, not independent modules.** Only the in-order concatenation is valid.
* Compressed total ≈ 61 MB. The loader keeps downloads as gzip and decompresses part *i* only when the compiler pulls
  it (`DecompressionStream`), so peak memory ≈ compressed total.
* Retry model: whole-part re-download (never mid-stream resume), ≤ 6 attempts, backoff `min(8000, 500<<n)` ms, odd attempts
  use the mirror (`raw.githubusercontent.com`), short reads (`Content-Length` mismatch) retry, HTML responses (host quota
  page) are fatal.
* Whether V8 accepts the module could **not** be verified in Node 22 (`invalid table elements limits flags`: needs
  `table64`, shipped in Chrome 137+). Byte-level integrity (sha256 of the whole payload) is verified.

## 4. On-demand game files (`src/host/uew_files.js`)

`data/index.txt` (`uewasm-files` header, then `size⇥mtime⇥flags⇥path⇥blocks`) → in-memory file table, case-insensitive paths.
Data is read in 1 MiB blocks (`data/<id>` first 16 MiB part, `data/<id>.<n>` further parts) with HTTP Range; if a server
ignores Range every block of the part is cached. Flags: `1` stub (zeros), `2` deflate-raw blocks (random access, e.g. shader
store). Block cache is an LRU keyed `id*2^20+block` capped at `Module.uewCacheMB` (160) — blocks a green thread is waiting
for are protected from eviction. Retries: block download 4 tries; HTTP-level retry (5xx/429/HTML page) up to ~2 min.
Counters (`F.fetched`, `F.refetched`, `F.requests`) feed the debug panel. `?cachetrace=1` records block access order.

## 5. Persistence (`uew_save.js`)

`FS.mount(IDBFS, {}, "/save/RocketLeague")`, `syncfs(true)` before start (run dependency `uew-save`), seed files from
`window.uewSeedFiles` (test hook) and settings blocks from `Module.uewSeed` (replace the `; UEWASM begin/end` section),
flush every 5 s, on `pagehide` and when hidden. A second IndexedDB `uew-pipelines` caches GPU pipelines (inside the glue).
Browser storage in the page scripts: `localStorage` keys `uewUserName`, `uewUserId`, `uewSkipIntro`, `uewFps`.

## 6. Networking

* **WISP** (`uew_wisp.js`, github.com/MercuryWorkshop/wisp-protocol): TCP+UDP multiplexed over one WebSocket; every host the game uses that no offline backend handles goes out for real (TLS stays end-to-end in the game). Enabled by `?online=1` (→ `Module.uewWisp.url` = gateway as `wss://…/`) or directly by `?wisp=<url>` / `?wisp=origin` / `?wisp=0`. Reached through `Module.uewNet.wisp` by the runtime's sockets. **Security note:** `?wisp=` is read by the glue itself, so a crafted link can choose the relay; it is not covered by `config.js` validation.
* **Matchmaking client** (`net.js`, `window.UEWOnline`): talks HTTP/WebSocket to `<gateway>/mm`; the game's UDP (listen
  port 7777, host seen as 10.77.0.1, clients as 10.77.0.N) is tunnelled in frames with a 4-byte src/dst port header.
* **WebRTC** (`rtc.js`, `window.UEWRtc`): unordered/unreliable data channels host↔client, stall detection (1.5 s) falling
  back to the relay, rebuild on failure, STUN `stun.cloudflare.com`, `stun.l.google.com`.
* **Play menu** (`online.js`): the game's own tiles log `Qmm <tile>`; the page queues, then injects UE console commands
  (`open <arena>?listen?…`, `open 10.77.0.1:7777?Lan?Team=…`). Scores are reported from `QmmS <blue> <orange>` log lines.
* **Population** (`population.js`, `menu-population.js`): live count into the game's menu by writing guest memory (found by
  walking the engine's object table) — deliberately not via the `set` console command (marks cheats, blocks listen servers).

## 7. Debugging

`uew_debug.js`: panel on `\` or Insert; mirrors every `console.log/warn/error` (200 000-line ring) and can save logs,
dump green threads or capture a frame. `?fps=1`, Ctrl+Shift+F, `?capture=1`, `?cachetrace=1`.

## 8. Coupling and fragility (findings)

* **Build-specific guest-memory constants**: `filter-content-patch.js` (image base 0x400000, offsets 0x27d20c8, 0x28f1f18,
  0x28f1f60 …), `menu-population.js` (guest base guesses 39048400, 38431344, 39735144). They are validated at runtime and
  fail closed, but must be re-derived for every new wasm build.
* **Log-line contract**: `splash.js` (`STEPS` regexes + timings), `intro.js`, `online.js` all parse the game's console output.
* **Duplicated logic** (kept, not merged, to avoid behaviour change): the guest-image locator in two files; the
  gateway URL in `net.js` and `population.js` (now both from config); `validName` in `account.js` and `online.js`;
  `load/save` localStorage helpers in three files; fetch retry in `uew_files.js` vs `wasm-loader.js` (different policies).
* **Global coupling**: modules communicate through `window.Module`, `window.UEWOnline`, `window.uew*`.
* **Performance**: all 14 parts download concurrently (≈61 MB buffered); 160 MB block cache + 2.3 GB guest memory by design.
