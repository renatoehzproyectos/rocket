/* Skip intro (the start screen's check box): a first-time game plays its startup movies and its tutorial/onboarding
   match before the menus. `-nomovie` (added by account.js) drops the movies; this file watches the game log for the
   tutorial/onboarding map and sends the same `open MENU_Main_p` command the game's own menus use, so the player lands
   at the main menu instead. It only runs when `Module.uewSkipIntro` is set by account.js, never interferes with an
   online match, and stops once the main menu has loaded. */
(() => {
  "use strict";

  let hooked = false, done = false, firstAt = 0, lastAt = 0, lastPress = 0, attempts = 0, timer = 0;
  const enabled = () => !!(window.Module && window.Module.uewSkipIntro);
  // a room/join/queue means the player already chose online play: never send a menu command over it
  const inOnlineMatch = () => {
    const s = window.UEWOnline && window.UEWOnline.state;
    return !!(s && (s.room || s.joined || s.matched || s.queueSocket));
  };

  // The startup screen ("PRESS ANY BUTTON TO START") is not a movie and has no commandline switch. Its own
  // TitleScreenClicked path removes the splash sequences and runs PrimaryPlayerSetup, so send it the same key the
  // player would. Synthetic events go through the page's SDL listener just like real input.
  function pressAnyButton() {
    const canvas = document.getElementById("canvas");
    if (!canvas || Date.now() - lastPress < 6000) return;
    lastPress = Date.now();
    try { canvas.focus(); } catch (e) {}
    const init = { key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true };
    for (const target of [canvas, document, window]) {
      for (const type of ["keydown", "keyup"]) {
        const ev = new KeyboardEvent(type, init);
        try { Object.defineProperty(ev, "keyCode", { value: 13 }); Object.defineProperty(ev, "which", { value: 13 }); } catch (e) {}
        try { target.dispatchEvent(ev); } catch (e) {}
      }
    }
  }

  function command(force) {
    if (!enabled() || done || inOnlineMatch() || (firstAt && Date.now() - firstAt > 70000)) return false;
    if (typeof Module === "undefined" || typeof Module.uewCommand !== "function") return false;
    // the game's console tables are not ready at first (the command logs "can't run ..."): retry until the menu loads
    if (!force && Date.now() - lastAt < 4000) return false;
    lastAt = Date.now();
    attempts++;
    Module.uewCommand("open MENU_Main_p");
    console.log(`[intro] skipping to the main menu (attempt ${attempts})`);
    return true;
  }

  function onLog(line) {
    if (!enabled() || done) return;
    if (inOnlineMatch()) { done = true; clearInterval(timer); timer = 0; return; }
    if (/LoadMap: MENU_Main_p(?!\?failed)/i.test(line)) {
      done = true;
      console.log("[intro] main menu reached");
      clearInterval(timer); timer = 0;
      return;
    }
    // a command sent before the engine's tables existed did not run: try again on the next tick
    if (/\[uecmd\] can't run "open MENU_Main_p"/.test(line)) { lastAt = 0; return; }
    // the first-time tutorial/onboarding match (and its car-select intro): leave it as soon as it starts loading
    if (firstAt && Date.now() - firstAt < 70000 &&
        (/LoadMap: (?!MENU_Main_p)/i.test(line) || /GameInfo_Tutorial|TutorialBeginner|MENU_CarSelect_Intro/i.test(line)))
      command(true);
  }

  function hook() {
    const M = window.Module;
    if (!M) return false;
    // Wrap before game.js caches Module.print / printErr at load time, and re-wrap if another script replaces them.
    for (const key of ["print", "printErr"]) {
      const prev = M[key];
      if (typeof prev !== "function" || prev.__uewIntroHook) continue;
      const wrap = line => { prev(line); onLog(String(line)); };
      wrap.__uewIntroHook = true;
      M[key] = wrap;
    }
    return typeof M.uewCommand === "function";
  }

  function tick() {
    if (!enabled() || done) return;
    if (!firstAt) firstAt = Date.now();
    if (inOnlineMatch()) { done = true; clearInterval(timer); timer = 0; return; }
    if (!hook()) return;
    // The command is only the fallback for a build that ignores -FTEDisabled: onLog sends it when a tutorial map
    // actually starts loading. Do not send it while the game is still starting (the engine's tables are not there yet,
    // and the retries only put console commands into a session that is about to play online).
    const age = Date.now() - firstAt;
    if (age > 18000) pressAnyButton();
    if (age > 70000) { done = true; clearInterval(timer); timer = 0; }
  }

  hook();
  timer = setInterval(tick, 1000);
  window.UEWSkipIntro = { enabled, done: () => done };
})();

