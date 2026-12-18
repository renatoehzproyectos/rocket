/* The loading screen between Play and the game's first frame, over the canvas: the RocketWASM logo, "loading..." with
   bouncing dots, "port by" with the animated zay wordmark (port-by.mp4, a cropped and shrunk watermark.mp4) at the
   size of the text, a progress bar and the loader's status line. The bar follows what the page can measure: the game
   code download and compiling (their share is the time they took), then the game's own startup steps, read from its log (STEPS below: each
   step's share is how long it took in a recorded start, and within a step the bar eases toward the next one but never
   passes it, so a slow step waits instead of running ahead). It fades out once the game has
   presented its first frame (Module.uewPresents with WebGPU, the "[gl] frame 1" line with WebGL 2) and two more
   browser frames have passed, so the frame is on screen underneath first. A load error stays on it, in red. */
(() => {
  "use strict";
  const LOGO = UEWConfig.media.logo, PORT_BY = UEWConfig.media.portBy;   // make-single-file.py swaps these for data: URLs

  const css = `
    #splash { position: fixed; inset: 0; z-index: 30; background: #000; color: #fff; display: none;
              font-family: "Clarity City", system-ui, -apple-system, "Segoe UI", sans-serif; -webkit-font-smoothing: antialiased;
              opacity: 1; transition: opacity 0.6s ease; user-select: none; }
    #splash.on { display: flex; align-items: center; justify-content: center; }
    #splash.gone { opacity: 0; pointer-events: none; }
    /* one centered column, so nothing overlaps at any window size */
    #splash-box { display: flex; flex-direction: column; align-items: center; width: min(320px, calc(100vw - 32px));
                  padding: 16px 0; }
    #splash-logo { width: min(520px, calc(100vw - 32px), 75vh); height: auto; max-width: none; margin-bottom: clamp(14px, 4vh, 32px);
                   mix-blend-mode: screen; pointer-events: none; }
    #splash-text { margin: 0; font-size: clamp(1.1rem, 0.8rem + 1vw, 1.6rem); font-weight: 600; letter-spacing: 0.03em;
                   line-height: 1.35; white-space: nowrap; }
    #splash-dots span { display: inline-block; animation: splash-dot 1.1s ease-in-out infinite; }
    #splash-dots span:nth-child(2) { animation-delay: 140ms; }
    #splash-dots span:nth-child(3) { animation-delay: 280ms; }
    @keyframes splash-dot { 0%, 100% { transform: translateY(0); } 50% { transform: translateY(-0.18em); } }
    #splash-by { display: flex; align-items: center; justify-content: center; gap: 8px; margin: 6px 0 14px;
                 color: #9a9a9a; font-size: 0.8rem; letter-spacing: 0.04em; line-height: 1; }
    /* the wordmark turns in 3D: a fixed box keeps the line from jumping while it does */
    #splash-by video { width: 64px; height: 32px; object-fit: contain; display: block; mix-blend-mode: screen; pointer-events: none; }
    #splash-bar { width: 100%; height: 4px; overflow: hidden; border-radius: 999px; background: #333; }
    #splash-fill { display: block; width: 0; height: 100%; border-radius: inherit; background: #fff; transition: width 0.25s ease; }
    #splash-details { width: 100%; margin-top: 8px; display: flex; justify-content: space-between; gap: 12px; color: #bbb;
                      font-size: 0.75rem; letter-spacing: 0.03em; line-height: 1.3; }
    #splash-status { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-transform: lowercase; }
    #splash.failed #splash-status { color: #ff8a7a; white-space: normal; text-transform: none; }
    #splash.failed #splash-box { width: min(420px, calc(100vw - 32px)); }
    @media (prefers-reduced-motion: reduce) { #splash-dots span { animation: none; } }`;
  const style = document.createElement("style");
  style.textContent = css;
  document.head.appendChild(style);

  const el = document.createElement("div");
  el.id = "splash";
  el.setAttribute("role", "status");
  el.innerHTML = `
    <div id="splash-box">
      <img id="splash-logo" alt="RocketWASM">
      <h1 id="splash-text">loading<span id="splash-dots"><span>.</span><span>.</span><span>.</span></span></h1>
      <div id="splash-by"><span>port by</span><video muted loop autoplay playsinline preload="auto" aria-label="zay"></video></div>
      <div id="splash-bar" role="progressbar" aria-label="Loading progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><span id="splash-fill"></span></div>
      <div id="splash-details"><span id="splash-status">starting...</span><span id="splash-percent">0%</span></div>
    </div>`;
  el.querySelector("#splash-logo").src = LOGO;
  const video = el.querySelector("video");
  video.src = PORT_BY;
  document.body.appendChild(el);

  const fill = el.querySelector("#splash-fill"), bar = el.querySelector("#splash-bar");
  const statusEl = el.querySelector("#splash-status"), percentEl = el.querySelector("#splash-percent");
  const pageStatus = document.getElementById("status");
  let quitAt = -1e9, shown = 0, startedAt = 0, timer = 0, glFirst = false, done = false;
  // the game's startup, as its log shows it: [line it prints, seconds into startup when it printed it (two starts to the
  // main menu, 2026-11-23, same within a second), what the bar says while waiting for it]. "Flushed async loaders"
  // appears twice; steps only match in order (the next two), so the first one can't skip ahead
  const STEPS = [
    [/Breadcrumbs: Startup_PreInit/, 3.0, "starting the engine"],
    [/Breadcrumbs: Startup_LoadGlobalShaders/, 3.2, "loading shaders"],
    [/Breadcrumbs: Startup_LoadScriptPackages/, 25.7, "loading game scripts"],
    [/Breadcrumbs: Startup_LoadNonNativePackages/, 26.6, "loading game data"],
    [/Breadcrumbs: Startup_CreateViewport/, 27.9, "setting up the display"],
    [/LoadMap: MENU_Main_p/, 28.3, "starting online services"],
    [/Flushed async loaders/, 34.4, "loading the main menu"],
    [/Breadcrumbs: Startup_Total/, 37.5, "loading the main menu"],
    [/OnLoaded LocalID/, 41.3, "loading your profile"],
    [/Flushed async loaders/, 43.5, "loading the main menu"],
  ];
  const FIRST_FRAME = 44.2;
  let step = 0, stepAt = 0, gameAt = 0, START = 0;

  const setPercent = p => {
    shown = Math.max(shown, Math.min(100, p));
    fill.style.width = shown.toFixed(1) + "%";
    percentEl.textContent = Math.floor(shown) + "%";
    bar.setAttribute("aria-valuenow", String(Math.floor(shown)));
  };

  // the WebGL 2 build reports its first frame in the log ("[gl] frame 1 (...)"): watch the game's print
  const watchPrint = () => {
    const M = window.Module;
    if (!M || M.uewSplashHooked) return;
    M.uewSplashHooked = true;
    for (const key of ["print", "printErr"]) {
      const orig = M[key];
      M[key] = message => {
        if (typeof message === "string") {
          if (!gameAt) gameAt = performance.now();            // the game's first line: its startup has begun
          if (!glFirst && message.startsWith("[gl] frame 1 ")) glFirst = true;
          // the menu's Quit runs the console command "Qzay" (scripts/patch-quit-portfolio.py): the portfolio, in a new tab
          if (message.includes("Qzay") && performance.now() - quitAt > 2000) {
            quitAt = performance.now();
            window.open(UEWConfig.urls.portfolio, "_blank", "noopener");
          }
          // the next step's line (or the one after, should one not be printed) moves the bar there
          for (let i = step; i < Math.min(step + 2, STEPS.length); i++)
            if (STEPS[i][0].test(message)) { step = i + 1; stepAt = performance.now(); break; }
          // the code's share of the bar: how long it took, against the startup still to come
          if (!START && gameAt && startedAt) { const code = (gameAt - startedAt) / 1000; START = Math.max(shown, 100 * code / (code + FIRST_FRAME)); }
        }
        if (orig) orig(message);
      };
    }
  };

  const finish = () => {
    if (done) return;
    done = true;
    clearInterval(timer);
    setPercent(100);
    statusEl.textContent = "ready";
    // two browser frames, so the game's frame is composited underneath before the fade starts
    requestAnimationFrame(() => requestAnimationFrame(() => {
      el.classList.add("gone");
      setTimeout(() => { el.remove(); video.removeAttribute("src"); video.load(); }, 700);
    }));
  };

  const tick = () => {
    const text = pageStatus ? pageStatus.textContent.trim() : "";
    if (/^Failed|needs|must send/i.test(text)) {
      el.classList.add("failed");
      statusEl.textContent = text;
      clearInterval(timer);
      return;
    }
    const m = text.match(/Loading code (\d+)(?: \/ (\d+))? MB/);
    // before the game runs, the bar never gets ahead of the time spent so far against the startup to come: a cached
    // download finishing at once doesn't jump it to a quarter
    const elapsed = (performance.now() - startedAt) / 1000, timeShare = 100 * elapsed / (elapsed + FIRST_FRAME);
    if (m && m[2] && !gameAt) { setPercent(Math.min(timeShare, 25 * Number(m[1]) / Math.max(1, Number(m[2])))); statusEl.textContent = "downloading game code"; }
    else if (/Compiling/i.test(text) && !gameAt) { setPercent(Math.min(timeShare, 25)); statusEl.textContent = "compiling"; }
    else if (gameAt) {
      // the steps done so far, and part of the one under way: it moves toward the next step's mark at the pace it went
      // when recorded, and stops short of it until the game prints that step
      const doneAt = step ? STEPS[step - 1][1] : 0, nextAt = step < STEPS.length ? STEPS[step][1] : FIRST_FRAME;
      const since = (performance.now() - (step ? stepAt : gameAt)) / 1000, span = Math.max(0.3, nextAt - doneAt);
      const t = doneAt + span * Math.min(0.95, since / span);   // steady through the step, holding short of the next
      setPercent(START + (100 - START) * t / FIRST_FRAME);
      statusEl.textContent = step < STEPS.length ? STEPS[step][2] : "drawing the first frame";
    } else if (text) statusEl.textContent = text.toLowerCase();
    const presents = (window.Module && window.Module.uewPresents) | 0;
    if (presents >= 1 || glFirst) finish();
  };

  // shown when the game starts loading: the start screen (account.js) goes away on Play
  const begin = () => {
    if (startedAt) return;
    startedAt = performance.now();
    el.classList.add("on");
    video.play().catch(() => {});
    timer = setInterval(tick, 100);
    tick();
  };
  // hooked now, before the game's script copies Module.print (it loads after Play)
  watchPrint();
  const waitForPlay = setInterval(() => {
    if (!document.getElementById("account")) { clearInterval(waitForPlay); begin(); }
  }, 50);
})();

