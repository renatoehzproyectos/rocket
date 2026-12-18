/* WebGPU adapter probe. Sets window.uewGpuCheck ({ok, reason}) and window.uewUseWebGL (Promise<boolean>).
   ?gl=1 / ?gl=0 force WebGL 2 / WebGPU. Requires UEWConfig. */
(() => {
  "use strict";
  const forced = window.UEWConfig.forceGL;
  window.uewGpuCheck = (async () => {
    if (!navigator.gpu) return { ok: false, reason: "This browser has no WebGPU." };
    try {
      const adapter = await navigator.gpu.requestAdapter();
      return adapter ? { ok: true } : { ok: false, reason: "WebGPU found no graphics adapter." };
    } catch (e) {
      return { ok: false, reason: "WebGPU failed: " + (e && e.message ? e.message : e) };
    }
  })();
  window.uewUseWebGL = (async () => {
    if (forced) return forced === "1";
    return !(await window.uewGpuCheck).ok;
  })();
})();
