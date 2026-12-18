# Configuration

All configuration is resolved once, in `src/core/config.js`, into the frozen object `window.UEWConfig`.
Defaults equal the original page. Overrides are validated: URLs must be `http(s)://…` or start with `/` or `./`;
anything else is ignored with a console warning (`[config] …`). Using a non-default origin also logs a warning, because
query parameters can be put in shared links.

## Query parameters

| Parameter | Effect | Default |
|---|---|---|
| `assets=<base>` | Base URL of the game data store (`<base>/data/…`) | R2 bucket |
| `wasmbase=<base>` | Fetch parts as `<base>/game.wasm.N.gz` instead of jsDelivr (**new**) | jsDelivr tags `coop-c21-a/b` |
| `mm=<url>` | Matchmaking API base | `<gateway>/mm` |
| `wisp=<url>\|origin\|0` | Read directly by `src/host/uew_wisp.js` (not validated by config.js) | per `online` |
| `online=1` | Enable the WISP network client | off (offline) |
| `res=native` \| `WxH` | Canvas size; native is capped at 3840×2160 and rounded to multiples of 8 | `native` |
| `sclazy=0` | Disable the on-demand shader cache (guest memory then 0 = build default) | on |
| `gl=1` / `gl=0` | Force WebGL 2 / WebGPU build path | auto-detect |
| `arg=<x>` (repeatable) | Extra game command-line arguments | none |
| `fps=1\|0` | FPS overlay (also Ctrl+Shift+F) | remembered |
| `rtc=0\|1` | Force relay / forbid relay (tests) | auto |
| `cachemb=N`, `guestmb=N`, `capture=1`, `cachetrace=1` | Read directly by `src/host/*` and the runtime | see source |

## Window globals (set before `config.js` loads)

`UEW_ASSET_BASE`, `UEW_MM_URL` (original), `UEW_WASM_BASE`, `UEW_GATEWAY_URL` (new), `UEW_GAME_URL` (path of the glue,
default `build/game.js`). Query parameters win over globals.

## Resource manifest

`config/resources.manifest.json` lists the 14 parts with gzip size/sha256, decompressed size and the sha256 of the
whole concatenated payload. The part order is the only valid order.
