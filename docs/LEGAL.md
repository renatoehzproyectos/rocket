# Legal and third-party boundaries

Nothing in the supplied files establishes a right to redistribute any of the following. This repository therefore
treats them as **external, user-provided payloads**, keeps them out of git (`.gitignore`, enforced by `npm run check`),
and documents only the interface.

| Payload | Origin | Status |
|---|---|---|
| `game.wasm.{0..13}.gz` (333 MB decompressed) | Evidently derived from Rocket League: the runtime is started with `--exe Binaries/Win64/RocketLeague.exe`, and the page checks for a Windows PE image (`MZ`) in guest memory. The exact derivation (static translation vs. emulation host) is not documented in the supplied files | Derived from proprietary software. Redistribution rights **not established**. Not committed. |
| `data/` block store, `data-sclazy/` (R2 bucket) | Rocket League game files (packages, textures, shader code) | Proprietary, **not established**. Not included; page reads it from a configurable base URL. |
| `rocketwasm-logo.png`, `port-by.mp4` | Port author's branding | Rights holder: port author. Not copied here; referenced from the author's CDN. |
| `clarity-city-var.woff2` | Third-party typeface | Licence **not verified**. Not copied; referenced from the author's CDN. |
| Emscripten glue (`vendor/`) | Emscripten (MIT/UCSD) output plus the port author's host modules (`src/host/`) | Included verbatim as supplied; the author's licence for `src/host/` and the page scripts is **not stated** — add one before publishing. |
| Gateway Worker (`rl-gw-k7q2x9.tenneymauzy.workers.dev`) | Author's Cloudflare infrastructure | Not part of this repository; HTTP 401/failed when probed by the download report. Configurable. |

Do not describe any of the above as redistributable until their holders have said so. If you publish a build, publish
this repository only and let users supply payloads, or obtain authorization first.

Also note: the page patches the game's memory at runtime (`src/runtime/filter-content-patch.js`) to list every garage
item offline. That is a modification of the proprietary program's behaviour; keep it documented and opt-in-able
(see AGENTS.md → outstanding tasks) when you decide how to publish.
