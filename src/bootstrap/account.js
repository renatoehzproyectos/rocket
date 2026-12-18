/* The start screen, before the game loads: the player picks a name and plays. The game runs offline: it gets that name
   and a player ID (offline Steam signs that player in, so there's no "not logged in" notice and the name shows in game).
   Only the name and the ID are kept in this browser. There is no sign-in of any kind: the Epic Games sign-in that was
   here was taken out on 2026-11-24 (it had players paste an Epic authorization code, which is how account-stealing
   pages work, and the site was reported as phishing for it); the page never asks for a password or an account code. */
(() => {
  "use strict";

  const NAME_KEY = "uewUserName", ID_KEY = "uewUserId", OLD_ACCOUNT_KEY = "uewAccount", SKIP_KEY = "uewSkipIntro";
  const load = key => { try { return localStorage.getItem(key); } catch (e) { return null; } };
  const save = (key, value) => { try { localStorage.setItem(key, value); } catch (e) {} };
  const drop = key => { try { localStorage.removeItem(key); } catch (e) {} };

  // the player ID, per browser, so different people's saves stay apart (31 bits, never 0)
  let playerId = Number(load(ID_KEY)) | 0;
  if (playerId <= 0) {
    const r = new Uint32Array(1);
    crypto.getRandomValues(r);
    playerId = (r[0] & 0x7fffffff) || 1;
    save(ID_KEY, String(playerId));
  }
  // a name and ID saved by the old Epic sign-in: its name becomes the suggested name, the rest is forgotten
  let old = null;
  try { old = JSON.parse(load(OLD_ACCOUNT_KEY) || "null"); } catch (e) {}
  drop(OLD_ACCOUNT_KEY);

  const validName = name => /^[A-Za-z0-9 _.\-]{2,20}$/.test(name) && name.trim().length >= 2;

  const box = document.getElementById("account");
  const $ = sel => box.querySelector(sel);
  const hint = $(".hint"), idLine = $(".id");
  const nameInput = $("#player-name"), playButton = $("[data-play]"), skipBox = $("#skip-intro");
  // the intro (startup movies + first-time tutorial) is skipped unless the player turns the box off; the choice is kept
  let skipIntro = load(SKIP_KEY) !== "0";
  if (skipBox) {
    skipBox.checked = skipIntro;
    skipBox.addEventListener("change", () => { skipIntro = skipBox.checked; save(SKIP_KEY, skipIntro ? "1" : "0"); });
  }
  let gpuWarning = "";   // stays under the name field unless something more urgent needs the line
  const say = t => { hint.textContent = t || gpuWarning || ""; };

  const start = (name, id) => {
    window.Module.uewUserName = name;
    window.Module.uewUserId = id;
    // `-nomovie` drops the startup movies; `-FTEDisabled` is the game's own first-time-experience override
    // (FirstTimeExperienceManager_TA.UseCommandlineOverride), so it never starts the tutorial/onboarding match. intro.js
    // keeps a menu-command fallback for builds that ignore the switch.
    window.Module.uewSkipIntro = skipIntro;
    save(SKIP_KEY, skipIntro ? "1" : "0");
    if (skipIntro && Array.isArray(window.Module.arguments)) {
      for (const arg of ["-nomovie", "-FTEDisabled"])
        if (!window.Module.arguments.includes(arg)) window.Module.arguments.push(arg);
    }
    console.log(`[account] ${name} (player ID ${id})${skipIntro ? ", skipping the intro" : ""}`);
    box.remove();
    const s = document.createElement("script");
    // WebGPU: the four-thread build; no WebGPU: the cooperative-thread build, drawing with WebGL 2 (loader.js)
    Promise.resolve(window.uewUseWebGL).then(webgl => {
      if (webgl) {
        window.Module.uewWebGL = 1;
        window.Module.uewWasmParts = window.uewCoopParts;
        // the cooperative build (c18 on) takes guest memory down to 2064 MB; the real-thread build stops at 2304
        if (window.Module.uewGuestMB) window.Module.uewGuestMB = 2064;
        console.log("[gpu] no WebGPU here: the WebGL 2 version");
        s.src = window.uewGameUrl; // the same cooperative build, from inside this file
      } else
        s.src = window.uewGameUrl; // game.js, from inside this file
      document.body.appendChild(s);
    });
    document.getElementById("canvas").focus();
  };

  // the online panel (online.js) starts the same game, with a match behind it
  window.uewStartGame = start;

  const check = () => {
    const ok = validName(nameInput.value.trim());
    playButton.disabled = !ok;
    say(ok || !nameInput.value ? "" : "2 to 20 letters, numbers, spaces, _ - or .");
  };
  let suggested = load(NAME_KEY) || "";
  if (!suggested && old && typeof old.name === "string") {
    const n = old.name.replace(/[^A-Za-z0-9 _.\-]/g, "").trim().slice(0, 20);
    if (validName(n)) suggested = n;
  }
  nameInput.value = suggested;
  nameInput.addEventListener("input", check);
  box.addEventListener("submit", e => {
    e.preventDefault();
    const name = nameInput.value.trim();
    if (!validName(name)) return;
    save(NAME_KEY, name);
    start(name, playerId);
  });
  idLine.textContent = `Player ID ${playerId}`;
  check();
  nameInput.focus();
  nameInput.select();

  document.getElementById("status").textContent = "";
  // No usable WebGPU adapter (hardware acceleration off, a driver the browser blocks): the page starts the WebGL 2
  // build, which is much slower, so say why and label the button before it is pressed. ?gl=1 asks for WebGL on purpose.
  Promise.resolve(window.uewGpuCheck).then(gpu => {
    if (!gpu || gpu.ok || new URLSearchParams(location.search).get("gl") === "1") return;
    gpuWarning = `${gpu.reason} The page will use the slower WebGL 2 version; for WebGPU, use Chrome, Edge or Brave 137+ with hardware acceleration on.`;
    playButton.textContent = "Play (WebGL 2)";
    say("");
  });
  // the cooperative build (single-file.html, and the site's WebGL version) switches its threads with JSPI; the site's
  // WebGPU build uses real threads and doesn't need it
  Promise.resolve(window.uewUseWebGL).then(webgl => {
    if (!(webgl || window.uewNeedsJSPI) || typeof WebAssembly.Suspending == "function") return;
    for (const el of box.querySelectorAll("button, input")) el.disabled = true;
    nameInput.removeEventListener("input", check);
    say("This browser can't run the game's threads (no WebAssembly JSPI). Use Chrome, Edge or Brave 137 or later.");
  });
})();

