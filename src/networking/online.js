/* Online play from the game's own Play menu (its playlist tiles, scripts/patch-play-tiles.py). A tile click shows the
   game's own search bar (the patch calls the game's SetSearching) and logs "Qmm <tile>"; this page queues that mode with
   our matchmaking Worker in place of Psyonix's servers. The bar's Cancel logs "Qmm Cancel" and the page leaves the
   queue. Once a match is formed the page puts the two (or four, six or eight) games in touch; nothing is drawn over the
   game except a short note when something goes wrong. The game has no server browser in this port, so the page gives it
   the UE console commands itself: the host runs `open <arena>?listen?Lan?Team=0?Q=<players>[?Game=...]` and the
   clients run `open 10.77.0.1:7777?Lan?Team=<0|1>` (hle_uecon.c runs them inside the game's own script). `Q` and `Team`
   switch on the matchmade rules (scripts/patch-matchmade-rules.py): each player is put on the team the matchmaker chose
   and can't change it, kickoff waits until all <players> are in, and nobody is match admin. UDP goes through the match room
   (net.js), direct over WebRTC when it can. Only the name and player ID the start screen keeps are used; nothing here
   signs anyone in.

   The result: at the end of the match every player's game logs "QmmS <blue> <orange>" (scripts/patch-match-score.py)
   and this page sends it to the Worker, which records it only when enough players from both teams report the same
   score. No page, the host's included, can decide a result alone. */
(() => {
  "use strict";

  const NAME_KEY = "uewUserName", ID_KEY = "uewUserId";
  // Play-menu tile NodeID -> mode key (the Worker's /v1/modes is the source of truth for what each key starts)
  const TILES = {
    OnesCasual: "casual-1v1", TwosCasual: "casual-2v2", ThreesCasual: "casual-3v3", QuadsCasual: "casual-4v4",
    OnesCompetitive: "competitive-1v1", TwosCompetitive: "competitive-2v2", ThreesCompetitive: "competitive-3v3", QuadsCompetitive: "competitive-4v4",
    LargePartyCasual: "casual-largeparty",
    ExtraCompetitive0: "extra-hoops", ExtraCompetitive1: "extra-rumble", ExtraCompetitive2: "extra-dropshot",
    SeasonalExtraCompetitive: "extra-snowday",
    ArcadeCasual1: "arcade-heatseeker", ArcadeCasual2: "arcade-spikerush",
  };
  // kept in step with mm/modes.js; the Worker's error says more if it changes
  const UNAVAILABLE = {
    "extra-rumble": "Rumble needs the playlist settings this port gets from PsyNet",
  };
  const LABELS = {
    "casual-1v1": "Casual 1v1", "casual-2v2": "Casual 2v2", "casual-3v3": "Casual 3v3", "casual-4v4": "Casual 4v4",
    "competitive-1v1": "Competitive 1v1", "competitive-2v2": "Competitive 2v2", "competitive-3v3": "Competitive 3v3", "competitive-4v4": "Competitive 4v4",
    "casual-largeparty": "Large Party 4v4", "extra-hoops": "Hoops", "extra-rumble": "Rumble", "extra-dropshot": "Dropshot",
    "extra-snowday": "Snow Day", "arcade-heatseeker": "Heatseeker", "arcade-spikerush": "Spike Rush",
  };
  // the Worker's /v1/modes is the source of truth (labels, 4v4 sizes, what can actually be started); the tables above
  // keep the page working before that request lands and if it fails
  let serverModes = null;
  const labelOf = mode => (serverModes && serverModes[mode] && serverModes[mode].label) || LABELS[mode] || mode;
  const load = key => { try { return localStorage.getItem(key); } catch (e) { return null; } };
  const save = (key, value) => { try { localStorage.setItem(key, value); } catch (e) {} };
  const validName = name => /^[A-Za-z0-9 _.\-]{2,20}$/.test(name) && name.trim().length >= 2;

  const box = document.getElementById("account");
  if (!box) return;
  const nameInput = box.querySelector("#player-name");

  let controller = null, matched = false, room = null;
  let menuReady = false;      // the game reached its menus (the local player exists: "OnLoaded LocalID" in its log)
  let myReadySent = false, connectAt = 0, hostCommandAt = 0, hostSaid = false;
  let commandSentAt = 0, retried = 0, retryAt = 0;

  const playerId = () => Number(load(ID_KEY)) | 0;
  // progress goes to the console only (the game's search bar is the status); problems get a short note over the game
  const say = text => { if (text) console.log("[mm] " + text); };
  const warn = text => toast(text, 6000);

  // A page can queue before its game has opened the Play menu (the menu that owns the console tables). If a command
  // misses, send the same Enter a player would use to open Play; the command retry then finds the tables.
  let nudgedAt = 0;
  function nudgeMenu() {
    if (Date.now() - nudgedAt < 5000) return;
    nudgedAt = Date.now();
    const canvas = document.getElementById("canvas");
    if (!canvas) return;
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

  /* ---- the game's log: when it is at the menus, and what the commands did ---- */
  function watchLog() {
    if (typeof Module === "undefined" || Module.__uewLogWatched) return;
    Module.__uewLogWatched = true;
    const print = Module.print, printErr = Module.printErr;
    Module.print = line => { if (print) print(line); onLog(String(line)); };
    Module.printErr = line => { if (printErr) printErr(line); onLog(String(line)); };
  }
  function onLog(line) {
    // a playlist tile in the game's Play menu (scripts/patch-play-tiles.py runs "Qmm <tile>", e.g. "Qmm OnesCasual")
    const tile = /\bQmm\s+(\w+)/.exec(line);       // the engine logs "Command not recognized: Qmm  OnesCasual"
    if (tile) { if (tile[1] === "Cancel") searchCancelled(); else tileClicked(tile[1]); }
    // the game's "Create Party" / "Invite Players" (scripts/patch-create-party.py runs "Qparty"): the players panel
    if (/\bQparty\b/.test(line) && window.UEWLobby) window.UEWLobby.open();
    // the end of the match, from this player's own game: "ScriptLog: QmmS <blue> <orange>"
    const final = /\bQmmS (\d+) (\d+)/.exec(line);
    if (final) matchEnded(Number(final[1]), Number(final[2]));
    // back at the main menu after being in the arena (the match ended, or someone left it): this match is over, so the
    // next tile click queues again. A failed join ("MENU_Main_p?failed") is not this: that one is tried again below.
    if (/LoadMap: MENU_Main_p(?!\?failed)/i.test(line) && matched && inArena) { say("back at the menu: leaving the match room"); leaveMatch(); }
    // only the arena counts: the menus finish loading too, and the host must not tell the room it is up before its own
    // `open <arena>?listen` has run (that sent the others in before the listen server existed)
    const map = /LoadMap: ([^\s?]+)/.exec(line);
    if (map && matched) arenaLoading = map[1].toLowerCase().includes(((window.UEWOnline && UEWOnline.state.arena) || "").toLowerCase()) && !!UEWOnline.state.arena;
    if (/Finished loading level/.test(line) && matched && arenaLoading) { inArena = true; arenaLoading = false; }
    if (/OnLoaded LocalID/.test(line)) { menuReady = true; step(); }
    // a first-time player has no save, so "OnLoaded LocalID" only comes after the title screen and the license; the
    // commands run from the title screen too (the menu's player controller ticks there), so the end of the engine's
    // startup is enough. Every new visitor to a new address is a first-time player.
    if (/Breadcrumbs: Startup_Total/.test(line)) setTimeout(() => { if (!menuReady) { menuReady = true; step(); } }, 5000);
    if (/\[uecmd\] can't run "(?:open |Qmm )/.test(line) && Date.now() - commandSentAt > 4000) {
      commandSentAt = 0;
      if (matched) setTimeout(nudgeMenu, 400);
      step();
    }
    if (/Finished loading level/.test(line) && hostCommandAt && inArena) {
      // the host's arena is loaded and its listen server is up: the others can join. (This was LoadMap + 6 s, which on a
      // cold load, 20 s and more, sent the others in before the host was listening.)
      setTimeout(() => {
        if (!hostSaid && window.UEWOnline && window.UEWOnline.state.socket) {
          hostSaid = true;
          UEWOnline.roomCommand({ op: "listening" });
          say("The match is up: enter the arena in the game.");
        }
      }, 1000);
    }
    // a failed join is tried again. The usual cause: a first visit loading the arena cold takes longer than the 25 s the
    // host gives a joining player; by the next try its files are in the browser's cache. The game reports one failure
    // more than once: "HandleConnectionFailed" when it fails and again ~6 s later once the menu has reloaded, plus
    // "MENU_Main_p?failed". A retry sent between them was cancelled by the second report while it was connecting (the
    // host had already accepted it), so the retry waits until the reports have stopped for 6 s.
    if (/Connection failed|ConnectionFailed|Failed to connect|PendingNetGame failed|MENU_Main_p\?failed/i.test(line) &&
        matched && UEWOnline.state.joined && !UEWOnline.state.host && retried < 3) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(retryJoin, 6000);
    }
    if (/Welcomed by server/.test(line)) { welcomedAt = Date.now(); clearTimeout(retryTimer); }
  }
  let retryTimer = 0, welcomedAt = 0;
  function retryJoin() {
    if (!matched || retried >= 3) return;
    retried++; retryAt = Date.now();
    say("couldn't get into the match yet: trying again");
    sendCommand(joinCommand(), true);
    // nothing back from the host within 20 s: try again
    const at = retryAt;
    retryTimer = setTimeout(() => { if (welcomedAt < at) retryJoin(); }, 20000);
  }

  // a command can miss its tick (the game was between maps, or its player wasn't ticking yet): when no map load
  // follows, it is sent again, up to four times
  let lastCommand = "", resendTimer = 0, resends = 0;
  function sendCommand(command, again) {
    if (typeof Module === "undefined" || typeof Module.uewCommand !== "function") return false;
    if (again) commandSentAt = 0;
    if (command !== lastCommand) resends = 0;
    lastCommand = command;
    Module.uewCommand(command);
    commandSentAt = Date.now();
    console.log("[mm] " + command);
    clearTimeout(resendTimer);
    resendTimer = setTimeout(() => {
      // A menu load can log Browse after the command (the intro skip's open MENU_Main_p), so don't treat any Browse as
      // proof that this command worked: only the arena load / welcome it is waiting for stops the retry.
      if (resends < 12 && lastCommand === command && !inArena && !welcomedAt) { resends++; sendCommand(command); }
    }, 10000);
    return true;
  }

  /* ---- the travel URLs: the matchmaker's teams and player count go to the game (scripts/patch-matchmade-rules.py) ---- */
  // the Worker numbers slots team + 2 * i (host = slot 0, team 0), so a player's team is the slot's parity
  const myTeam = () => {
    const s = window.UEWOnline ? UEWOnline.state : null;
    const me = s && (s.players || []).find(p => p.slot === s.slot);
    return me && (me.team === 0 || me.team === 1) ? me.team : ((s && s.slot) | 0) % 2;
  };
  const rosterSize = () => {
    const s = window.UEWOnline ? UEWOnline.state : null;
    const n = (s && s.players && s.players.length) || (room && room.players && room.players.length) || 2;
    return Math.max(2, Math.min(8, n | 0));
  };
  const joinCommand = () => "open " + UEWOnline.hostAddress + ":7777?Lan?Team=" + myTeam();

  /* ---- the point where the game is ready and the room's side has to move ---- */
  function step() {
    if (!matched || !menuReady) return;
    const online = window.UEWOnline;
    if (!online || !online.state.socket) return;
    // which side this page is (host or player) comes with the room's "joined": from a tile the game is already at its
    // menus when the match forms, so this can run before it arrives
    if (!online.state.joined) return;
    if (!myReadySent) { myReadySent = true; online.state.readySent = true; online.roomCommand({ op: "ready" }); }
    const s = online.state;
    if (s.host) {
      // the host starts the listen server as soon as its own game is up; the others join when it is loaded
      if (!hostCommandAt) {
        hostCommandAt = Date.now();
        sendCommand("open " + (s.arena || "EuroStadium_P") + "?listen?Lan?Team=0?Q=" + rosterSize() + (s.options || ""));
        setTimeout(() => {
          // never announce a listen server that has not loaded: the clients would connect to nothing
          if (!hostSaid && online.state.socket && inArena) { hostSaid = true; online.roomCommand({ op: "listening" }); }
        }, 30000);
      }
    } else if (connectAt && !commandSentAt) {
      sendCommand(joinCommand());
    }
  }

  function onEvent(type, data) {
    const online = window.UEWOnline;
    if (type === "queued") {
      say(`Searching ${data.label || labelOf(data.mode)}  ·  ${data.waiting || 1} of ${data.need || "?"}  ·  ${data.region || "?"} ${data.rtt || 0} ms`);
    } else if (type === "rtt") {
      say(`ping ${data.rtt || 0} ms${data.region ? " · " + data.region.colo + "/" + data.region.country : ""}`);
    } else if (type === "matched") {
      matched = true; room = data;
      say(`Match found: ${data.label || labelOf(data.mode)} in ${data.arena} (${data.players ? data.players.length : "?"} players)`);
      warmArena(data.arena);
      // The old code ran ShowAccountPicker here to close the search bar. It opens a modal that stops the menu player
      // tick, so the host's `open <arena>?listen` queued behind it never ran. The bar closes on the map load instead.
      startGame();
    } else if (type === "joined") {
      step();
    } else if (type === "connect") {
      connectAt = Date.now();
      say("Joining the match…");
      setTimeout(step, 3500);
    } else if (type === "result") {
      const r = data.players || [];
      say(`result recorded: ${data.home} - ${data.away}` + (data.rated && r.length
        ? "  ·  " + r.map(p => `${p.name} ${p.rating}${p.delta ? " (" + (p.delta > 0 ? "+" : "") + p.delta + ")" : ""}`).join(", ") : ""));
    } else if (type === "result-ack") {
      if (!data.ok && !data.pending && !data.already) say("result not recorded: " + (data.error || data.message || "rejected"));
    } else if (type === "disputed") {
      say("result not recorded: " + (data.message || "the games reported different scores"));
    } else if (type === "expired") {
      // the others never got going: the game's bar is still searching, so queue again for the same mode
      const mode = tileMode;
      say("The match did not start: searching again");
      reset();
      if (mode) setTimeout(() => requeue(mode), 800);
    } else if (type === "host-left") {
      // the game itself says the connection is gone (and is already on its way back to the menu); the search starts
      // again without a page label over it
      const mode = tileMode;
      if (typeof Module !== "undefined" && typeof Module.uewCommand === "function") Module.uewCommand("open MENU_Main_p");
      if (online) online.leave();
      reset();
      if (mode) setTimeout(() => requeue(mode), 4000);
    } else if (type === "reconnecting") {
      say("lost the match room: reconnecting…");
    } else if (type === "reconnected") {
      say("match room reconnected");
      step();
    } else if (type === "queue-retry") {
      say(`search connection lost: retrying (${data.attempt})`);
    } else if (type === "closed") {
      if (matched) warn("Lost the match room. Reload the page to play online again.");
      reset();
    } else if (type === "error") {
      warn("Online play: " + (data && data.message ? data.message : "matchmaking failed") + ". Cancel the search and try again.");
      reset();
    } else if (type === "peer-ready") {
      say(`player ready: ${data.pid}`);
    }
  }

  function reset() {
    if (window.UEWLobby) window.UEWLobby.matchOver();   // a party's players can be invited again
    tileMode = "";
    matched = false; controller = null; menuReady = false; myReadySent = false; connectAt = 0;
    hostCommandAt = 0; hostSaid = false; commandSentAt = 0; retried = 0;
    clearTimeout(resendTimer); lastCommand = ""; resends = 0;
    clearTimeout(retryTimer); welcomedAt = 0; inArena = false; arenaLoading = false; reported = false;
  }

  /* ---- the arena, into the browser's cache while the match is being set up ---- */
  // A first load of an arena downloaded ~87 MB in 700+ requests and took 25-30 s (the host gives a joining player 25).
  // As soon as the match forms, the arena's package and the match screens' packages are fetched the way the game reads
  // them (1 MB blocks, cache-sw.js keeps them), so the load that follows comes mostly from disk.
  const MATCH_PACKAGES = ["GameInfo_Soccar_SF", "GFX_Hud_SF", "GFX_HudMatchInfo_SF", "GFX_MidGameMenu_SF", "GFX_MidGameScoreboard_SF",
    "GFX_EndGameMenu_SF", "GFX_WinnerMenu_SF", "GFx_XPProgressMenu_SF", "GFxSounds_XP_SF"];
  async function warmArena(arena) {
    const F = typeof Module !== "undefined" && Module.uewFiles, base = typeof Module !== "undefined" && Module.uewDataUrl;
    if (!F || !F.lookup || !F.part || !base || !arena) return;
    const MB = 1 << 20, jobs = [];
    for (const name of [arena, ...MATCH_PACKAGES]) {
      const f = F.lookup(`/game/TAGame/CookedPCConsole/${name}.upk`);
      if (!f || f.dir || f.z || f.stub) continue;
      for (let off = 0; off < f.size; off += MB) {
        const part = Math.floor(off / F.part), at = off % F.part, len = Math.min(MB, f.size - off);
        jobs.push([`${base}${f.id}${part ? "." + part : ""}`, at, at + len - 1]);
      }
    }
    const t0 = performance.now();
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const [url, from, to] = jobs[next++];
        try { await (await fetch(url, { headers: { Range: `bytes=${from}-${to}` } })).arrayBuffer(); } catch (e) {}
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    say(`arena ${arena}: ${jobs.length} MB in the browser's cache (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  }

  /* ---- the end of the match ---- */
  let inArena = false, arenaLoading = false, reported = false;
  function matchEnded(home, away) {
    if (!matched || reported || !window.UEWOnline) return;
    reported = true;
    say(`final score from this game: ${home} - ${away}`);
    UEWOnline.reportScore(home, away).then(ok => { if (!ok) say("couldn't send the result"); }).catch(() => say("couldn't send the result"));
  }
  function leaveMatch() {
    if (window.UEWOnline) UEWOnline.leave();
    reset();
  }

  /* ---- the game's own playlist tiles: queue from inside the running game ---- */
  let tileMode = "", tileAt = 0, toastEl = null, toastTimer = 0;
  function toast(text, ms) {
    if (!toastEl) {
      toastEl = document.createElement("div");
      toastEl.style.cssText = "position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:50;max-width:calc(100% - 32px);" +
        "padding:10px 16px;border-radius:8px;background:rgba(10,16,32,.88);color:#fff;font:600 15px system-ui,sans-serif;" +
        "pointer-events:none;text-align:center";
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.hidden = !text;
    clearTimeout(toastTimer);
    if (ms) toastTimer = setTimeout(() => { toastEl.hidden = true; }, ms);
  }
  function tileClicked(tile) {
    const mode = TILES[tile];
    if (!mode) { warn(tile.replace(/([a-z])([A-Z])/g, "$1 $2") + " isn't online yet: pick one of the 1v1-4v4, Hoops, Dropshot, Snow Day or Arcade tiles."); return; }
    const info = serverModes && serverModes[mode];
    if (info ? info.available === false : UNAVAILABLE[mode]) {
      warn(labelOf(mode) + " isn't available online yet: " + ((info && info.reason) || UNAVAILABLE[mode]) + ".");
      return;
    }
    if (matched) return;                                       // already in a match
    if (controller && tileMode === mode) return;               // already searching for this one
    if (Date.now() - tileAt < 1500) return;
    tileAt = Date.now();
    if (controller) controller.cancel();
    requeue(mode);
  }
  function requeue(mode) {
    const name = (load(NAME_KEY) || nameInput.value || "").trim();
    if (!validName(name) || !window.UEWOnline) { warn("Online play didn't load. Reload the page."); return; }
    tileMode = mode;
    gameRunning = true; menuReady = true;                      // the game is up: it is at its menus
    say("searching for " + labelOf(mode));
    controller = UEWOnline.findMatch({ mode, name, pid: playerId(), onEvent });
  }
  // the search bar's Cancel: leave the queue (a match already formed goes ahead)
  function searchCancelled() {
    if (matched || !controller) return;
    controller.cancel();
    say("search cancelled");
    reset();
  }
  let gameRunning = false;

  /* the start screen's own start path (account.js): same name and ID, offline or in a match */
  function startGame() {
    if (gameRunning) { watchLog(); step(); return; }         // queued from a tile: the game is already running
    gameRunning = true;
    const name = (nameInput.value || "").trim();
    if (!validName(name)) return;
    save(NAME_KEY, name);
    const online = window.UEWOnline;
    if (online) online.attach();
    watchLog();
    if (typeof window.uewStartGame === "function") window.uewStartGame(name, playerId());
    else console.log("[mm] the start screen is not ready");
    // the game's first frame is ~45 s in; the log watcher takes it from there
    setTimeout(() => { if (!menuReady) say("Waiting for the game to load…"); }, 30000);
  }

  // a private match from a party (pages/lobby.js): the Worker already formed the room, so it goes straight to the same
  // "matched" handling the queue uses
  window.UEWPartyMatch = data => {
    if (matched || !window.UEWOnline) return false;
    const name = (load(NAME_KEY) || nameInput.value || "").trim();
    if (!validName(name)) { warn("Online play: pick a name first."); return false; }
    if (controller) controller.cancel();
    controller = null; tileMode = "";
    UEWOnline.startMatch(data);
    return true;
  };

  // the tiles can be clicked whichever way the game was started
  watchLog();
  if (window.UEWOnline) UEWOnline.on(onEvent);
  if (window.UEWOnline && UEWOnline.modes) {
    UEWOnline.modes().then(m => { if (m && m.modes) serverModes = m.modes; }).catch(() => {});
  }

  window.addEventListener("beforeunload", () => { if (window.UEWOnline) UEWOnline.leave(); });
})();

