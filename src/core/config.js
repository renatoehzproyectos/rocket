/* Centralized configuration for the webport page.
 *
 * Every endpoint, URL, size and query-string switch that the original single-file page hard-coded lives here.
 * Defaults reproduce the original page exactly. Overrides are additive and validated.
 *
 * Browser:  <script src="src/core/config.js"> defines window.UEWConfig = resolve(location.search, window, viewport)
 * Node:     const { resolve } = require("./config.js")   (used by tests; no DOM access)
 *
 * resolve(search, globals, viewport) is pure: same inputs, same output, no side effects except `warnings`.
 *   search    query string ("?res=1280x720&online=1")
 *   globals   { UEW_ASSET_BASE, UEW_MM_URL, UEW_WASM_BASE, UEW_GATEWAY_URL }  (all optional; see docs/CONFIGURATION.md)
 *   viewport  { innerWidth, innerHeight, devicePixelRatio, availWidth, availHeight }
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof window !== "undefined" && root === window) {
    window.UEWConfig = api.resolve(
      location.search,
      window,
      { innerWidth, innerHeight, devicePixelRatio: window.devicePixelRatio, availWidth: screen.availWidth, availHeight: screen.availHeight },
    );
    for (const w of window.UEWConfig.warnings) console.warn("[config] " + w);
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  // ---- defaults (values copied from the original index.html) ------------------------------------------------
  const DEFAULTS = Object.freeze({
    assetBase: "https://pub-b14bfbc58a3a4e4cadd0d6491f2db5dd.r2.dev",   // R2 bucket: game data blocks, shader store
    codeRepo: "https://cdn.jsdelivr.net/gh/squidward5/rl-webport",       // jsDelivr mirror of the GitHub repo
    codeRepoRawMirror: "https://raw.githubusercontent.com/squidward5/rl-webport",  // fallback host for the same files
    gateway: "https://rl-gw-k7q2x9.tenneymauzy.workers.dev",             // WISP + /mm gateway Worker
    portfolio: "https://squidward5.github.io/zays-portfolio",           // opened by the menu's Quit command ("Qzay")
    // parts 0-6 are published under tag coop-c21-a, parts 7-13 under coop-c21-b (as in the original)
    wasm: { tagFirst: "coop-c21-a", tagSecond: "coop-c21-b", firstTagParts: 7, dir: "r2-gz-c21", count: 14, tag: "c21" },
    mediaTag: "media-v1",
    // on-demand shader cache: ids of the stubbed shader cache and the shader store in data-sclazy/, and how many
    // bytes of the store are warmed first
    sclazy: { cache: 10531, store: 21128, hotBytes: 50954544 },
    memory: { cacheMB: 160, guestMB: 2304, guestMBCoop: 2064, gpuMB: 384 },
    resolution: { maxWidth: 3840, maxHeight: 2160, maxDpr: 3, minWidth: 320, minHeight: 200 },
  });

  const warnings = [];
  const isHttpUrl = (s) => { try { const u = new URL(s); return u.protocol === "https:" || u.protocol === "http:"; } catch (e) { return false; } };
  const stripSlash = (s) => s.replace(/\/+$/, "");

  /** An origin-like override: absolute http(s) URL, or a same-site path ("/assets", "./assets"). Anything else is ignored. */
  function checkedBase(name, value, out) {
    if (value == null || value === "") return null;
    const s = String(value);
    if (/^(\/|\.\/)/.test(s) || isHttpUrl(s)) return stripSlash(s);
    out.push(`${name}: ignored "${s}" (must be an http(s) URL or a path starting with / or ./)`);
    return null;
  }

  function partTag(i, d) { return i < d.wasm.firstTagParts ? d.wasm.tagFirst : d.wasm.tagSecond; }

  /** The 14 gzip parts of the game code, in the only valid order (their concatenation, decompressed, is one .wasm). */
  function wasmPartUrls(d, wasmBase) {
    const urls = [];
    for (let i = 0; i < d.wasm.count; i++) {
      urls.push(wasmBase
        ? `${wasmBase}/game.wasm.${i}.gz`
        : `${d.codeRepo}@${partTag(i, d)}/${d.wasm.dir}/game.wasm.${i}.gz`);
    }
    return urls;
  }

  /** Canvas size from ?res=native | ?res=WxH, as the original computed it. Returns {width,height} (0 = keep the canvas default). */
  function resolveResolution(requested, vp, d) {
    const r = d.resolution;
    let width = 0, height = 0;
    if (requested === "native") {
      const dpr = Math.min(vp.devicePixelRatio || 1, r.maxDpr);
      width = (vp.innerWidth || vp.availWidth || 1280) * dpr;
      height = (vp.innerHeight || vp.availHeight || 720) * dpr;
      const scale = Math.min(1, r.maxWidth / width, r.maxHeight / height);
      width = Math.round(width * scale) & ~7;
      height = Math.round(height * scale) & ~7;
    } else {
      const m = /^(\d{3,5})x(\d{3,5})$/.exec(requested);
      if (m) { width = +m[1]; height = +m[2]; }
    }
    const valid = width >= r.minWidth && height >= r.minHeight;
    return { width: valid ? width : 0, height: valid ? height : 0, applied: valid };
  }

  function resolve(search, globals, viewport) {
    const g = globals || {};
    const q = new URLSearchParams(search || "");
    const d = DEFAULTS;
    const out = warnings.slice(0, 0);   // fresh array per call

    const assetBase = checkedBase("assets", q.get("assets"), out) || checkedBase("UEW_ASSET_BASE", g.UEW_ASSET_BASE, out) || stripSlash(d.assetBase);
    const wasmBase = checkedBase("wasmbase", q.get("wasmbase"), out) || checkedBase("UEW_WASM_BASE", g.UEW_WASM_BASE, out);
    const gateway = checkedBase("UEW_GATEWAY_URL", g.UEW_GATEWAY_URL, out) || d.gateway;
    const mmOverride = checkedBase("mm", q.get("mm"), out) || checkedBase("UEW_MM_URL", g.UEW_MM_URL, out) || "";

    // original rule: a path that already is an absolute URL or "./..." is used as is; anything else hangs off assetBase
    const asset = (path) => (/^(https?:|\.\/)/.test(path) ? path : `${assetBase}/${path}`);

    const lazyShaders = q.get("sclazy") !== "0";
    const guestOverride = Number(q.get("guestmb")) || 0;   // documented in the original comments; honoured by the runtime
    const mediaBase = `${d.codeRepo}@${d.mediaTag}`;
    const parts = wasmPartUrls(d, wasmBase);
    const res = resolveResolution(q.get("res") || "native", viewport || {}, d);

    const nonDefaultOrigins = [];
    if (assetBase !== stripSlash(d.assetBase)) nonDefaultOrigins.push("assets=" + assetBase);
    if (wasmBase) nonDefaultOrigins.push("wasmbase=" + wasmBase);
    if (mmOverride) nonDefaultOrigins.push("mm=" + mmOverride);
    if (nonDefaultOrigins.length) out.push("using non-default resource origins: " + nonDefaultOrigins.join(", "));

    return Object.freeze({
      query: q,
      assetBase,
      asset,
      dataUrl: asset("data/"),
      lazyShaders,
      sclazy: d.sclazy,
      resolution: res,
      wasm: Object.freeze({
        parts,                       // same list for both builds in this single-file variant (WebGPU and WebGL 2)
        coopParts: parts,
        count: d.wasm.count,
        tag: d.wasm.tag,
        // used only for the optional second origin tried on odd retry attempts (jsDelivr -> raw.githubusercontent)
        mirror: (url) => url.replace(/^https:\/\/cdn\.jsdelivr\.net\/gh\/squidward5\/rl-webport@([^/]+)\//, d.codeRepoRawMirror + "/$1/"),
        maxAttempts: 6,
      }),
      media: Object.freeze({ logo: `${mediaBase}/rocketwasm-logo.png`, portBy: `${mediaBase}/port-by.mp4`, audioWorklet: `${mediaBase}/uew-out.js` }),
      urls: Object.freeze({
        gateway,
        matchmaking: (mmOverride || `${gateway}/mm`),
        wisp: gateway.replace(/^http/, "ws") + "/",
        portfolio: d.portfolio,
      }),
      online: q.get("online") === "1",
      memory: Object.freeze({
        cacheMB: d.memory.cacheMB,
        guestMB: lazyShaders ? d.memory.guestMB : 0,
        guestMBCoop: d.memory.guestMBCoop,
        guestMBOverride: guestOverride,
        gpuMB: d.memory.gpuMB,
      }),
      extraArgs: q.getAll("arg"),
      forceGL: q.get("gl"),
      warnings: out,
    });
  }

  return { DEFAULTS, resolve, resolveResolution, wasmPartUrls, partTag };
});
