/* Creates window.Module (the Emscripten Module object) and the WASM instantiation hook.
   Requires: UEWConfig (src/core/config.js), UEWWasmLoader (src/loader/wasm-loader.js), DOM #canvas and #status.
   Guards: running twice is a no-op (window.Module already set by this file). */
(() => {
  "use strict";
  if (window.Module && window.Module.uewBooted) { console.warn("[boot] already initialised; ignoring second boot"); return; }
  const C = window.UEWConfig;
  const status = document.getElementById("status");
  const canvas = document.getElementById("canvas");
  if (!C || !window.UEWWasmLoader || !canvas || !status) throw new Error("[boot] missing UEWConfig, UEWWasmLoader, #canvas or #status");

  const { width, height, applied } = C.resolution;
  if (applied) {
    canvas.width = width;
    canvas.height = height;
    canvas.style.aspectRatio = `${width} / ${height}`;
  }

  window.uewCoopParts = C.wasm.coopParts;
  window.Module = {
    uewBooted: true,
    canvas,
    arguments: [
      "--image", "/image.bin",
      "--root", "/game",
      "--save", "/save/RocketLeague",
      "--exe", "Binaries/Win64/RocketLeague.exe",
      `-ResX=${width || 1280}`,
      `-ResY=${height || 720}`,
      ...C.extraArgs,
    ],
    uewDataUrl: C.asset("data/"),
    uewSave: "/save/RocketLeague",
    uewSeed: {},
    uewAsyncShaders: true,
    uewDebugPanel: true,
    uewNetPlaceholders: false,
    // decompressed file blocks kept in the tab (see git history of the original for the tuning notes: 256 -> 160 MB)
    uewCacheMB: C.memory.cacheMB,
    // guest memory reserved (all of it is wasm memory from the start). 2304 is the floor; ?guestmb=N overrides in the runtime
    uewGuestMB: C.memory.guestMB,
    // video memory the game is told it has; it sizes its texture pool from it
    uewGpuMB: C.memory.gpuMB,
    // real network connections through the WISP gateway, only with ?online=1
    uewWisp: C.online ? { url: C.urls.wisp } : {},
    print: (message) => console.log(message),
    printErr: (message) => console.log(message),
    setStatus: (message) => { if (message) status.textContent = message; },
    onRuntimeInitialized: () => { status.textContent = ""; },
  };

  // The generated loader asks for game.wasm; this supplies the split binary.
  Module.instantiateWasm = (imports, done) => {
    const mb = (n) => Math.round(n / 1048576);
    let loader;
    try {
      loader = UEWWasmLoader.createWasmLoader({
        parts: Module.uewWasmParts || C.wasm.parts,
        mirror: C.wasm.mirror,
        maxAttempts: C.wasm.maxAttempts,
        onProgress: (received, expected) => {
          status.textContent = expected ? `Loading code ${mb(received)} / ${mb(expected)} MB` : `Loading code ${mb(received)} MB`;
        },
        onPhase: (phase) => { if (phase === "compiling") status.textContent = "Compiling..."; },
      });
    } catch (error) {
      status.textContent = `Failed to load: ${error.message}`;
      console.error(error);
      return {};
    }
    WebAssembly.instantiateStreaming(new Response(loader.stream, { headers: { "Content-Type": "application/wasm" } }), imports)
      .then((result) => done(result.instance, result.module))
      .catch((error) => {
        // a part's own failure says more than the compiler's "failed to read from a ReadableStream"
        const cause = loader.failure();
        status.textContent = `Failed to load: ${(cause || error).message}`;
        console.error(error);
      });
    return {};
  };

  // platform requirements (messages are matched by splash.js: /^Failed|needs|must send/)
  const memory64 = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 0]));
  if (!memory64) status.textContent = "This game needs 64-bit WebAssembly memory (memory64): use a current Chrome, Edge, or Brave.";
  else if (!self.crossOriginIsolated) status.textContent = "This host must send cross-origin-isolation headers before real threads can run.";
})();
