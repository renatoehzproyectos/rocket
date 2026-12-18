/* On-demand shader cache (default; ?sclazy=0 disables). Requires UEWConfig.
   RefShaderCache ships with every shader stubbed and the real code lives in RefShaderCode.bin; the runtime reads it
   when a shader is created. Requests for /data/index.txt and the two shader files are redirected to data-sclazy/,
   and the first (hot) part of the store is warmed into the browser cache once the file index is known.
   Moved verbatim in behaviour from the original boot script; only constants now come from UEWConfig. */
(() => {
  "use strict";
  const C = window.UEWConfig;
  if (!C.lazyShaders) return;
  const SCLAZY = C.sclazy, ASSET_BASE = C.assetBase;
  const realFetch = window.fetch.bind(window);
  const re = new RegExp(String.raw`\/data\/(index\.txt|(?:${SCLAZY.cache}|${SCLAZY.store})(?:\.\d+)?)$`);
  const absBase = new URL(ASSET_BASE + "/", location.href).href;
  const swap = (u) => (u.startsWith(ASSET_BASE + "/") || u.startsWith(absBase) ? u.replace(re, "/data-sclazy/$1") : u);
  window.fetch = (input, init) => {
    if (typeof input === "string") return realFetch(swap(input), init);
    if (input instanceof Request) { const u = swap(input.url); if (u !== input.url) return realFetch(new Request(u, input), init); }
    return realFetch(input, init);
  };
  let tries = 0;
  const prefetch = setInterval(() => {
    const F = window.Module && Module.uewFiles;
    if (!F || !F.files || !F.files.length) {
      if (++tries > 6000) clearInterval(prefetch);   // 5 min: the game never started; stop polling (original polled forever)
      return;
    }
    clearInterval(prefetch);
    const f = F.lookup("/game/TAGame/CookedPCConsole/RefShaderCode.bin");
    if (!f || f.dir) return console.warn("[sclazy] RefShaderCode.bin is not in the index");
    // into the browser's cache (cache-sw.js), not the game's small block cache
    F.warm(f.id, 0, Math.ceil(SCLAZY.hotBytes / 1048576) - 1);
    console.log(`[sclazy] on-demand shader cache; warming ${(SCLAZY.hotBytes / 1048576).toFixed(1)} MB of shader code`);
  }, 50);
})();
