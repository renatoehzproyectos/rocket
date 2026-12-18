/* Background-tab frame pump (verbatim from the original boot script; moved to its own module).
   Must load BEFORE anything calls requestAnimationFrame: it replaces window.requestAnimationFrame. */
(() => {
  "use strict";
  // The game advances one step per requestAnimationFrame (runtime_fast/web/uew_host.js uew_js_frame_request, and the
  // cooperative build's host_frame_yield). A tab in the background gets no animation frames at all, so a player who
  // switched tabs or windows froze, and in an online match the others dropped them after the 30 s connection timeout
  // (everyone, when it was the host). While the page is hidden, a Worker's timer (page timers are throttled in the
  // background, a Worker's are not) runs the waiting frame callbacks at ~60 Hz; when it is visible again the browser's
  // own frames take over. Native Rocket League keeps running when alt-tabbed too.
  (() => {
    const raf = window.requestAnimationFrame && window.requestAnimationFrame.bind(window);
    const caf = window.cancelAnimationFrame && window.cancelAnimationFrame.bind(window);
    if (!raf || typeof Worker === "undefined") return;
    const waiting = new Map();          // browser frame id -> callback not run yet
    let ticker = null;
    const runWaiting = () => {
      if (document.visibilityState !== "hidden") { if (ticker) { ticker.terminate(); ticker = null; } return; }
      const now = performance.now(), due = [...waiting.values()];
      waiting.clear();
      for (const cb of due) { try { cb(now); } catch (e) { console.error(e); } }
    };
    const startTicker = () => {
      if (ticker) return;
      try {
        const src = URL.createObjectURL(new Blob(["setInterval(() => postMessage(0), 16);"], { type: "text/javascript" }));
        ticker = new Worker(src);
        ticker.onmessage = runWaiting;
      } catch (e) { ticker = null; }
    };
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") startTicker(); });
    window.requestAnimationFrame = cb => {
      let id = 0;
      id = raf(t => { if (waiting.delete(id)) cb(t); });
      waiting.set(id, cb);
      if (document.visibilityState === "hidden") startTicker();
      return id;
    };
    window.cancelAnimationFrame = id => { waiting.delete(id); if (caf) caf(id); };
  })();
})();
