/* Online count, from the matchmaker's Presence Durable Object (mm/worker.js, /v1/population). Idle menus only read the
   count over plain HTTP every 5 minutes while the tab is visible and in use; a socket to the Presence object is opened only while the
   player is queueing or in a match (the page tells it which), and closed again on return to the menu. A socket per open
   tab, all day, used up the free plan's Durable Object time. Only the WISP gateway is used.
   (the matchmaker Worker is not public).

   The count is shown inside the game, not on the page: the game's own Play menu draws its population from PsyNet, which
   this port doesn't run. scripts/patch-menu-population.py makes GFxData_Matchmaking_TA.UpdatePopulation copy its class
   default, and pages/menu-population.js writes that default with the real count. It does not use the game's `set`
   console command: that command marks the game as having used cheats, and the engine then refuses to create the
   listen server for an online match ("Console commands were used which are disallowed in netplay"). Nothing here
   invents a number: no count message, no number, and a missing count leaves the game's own zero. */
(() => {
  "use strict";

  const GATEWAY = UEWConfig.urls.matchmaking;
  const override = (new URLSearchParams(location.search).get("mm") || window.UEW_MM_URL || "").replace(/\/+$/, "");
  const bases = [override || GATEWAY];   // the matchmaker has no public address; only the gateway reaches it
  let baseIndex = 0;
  const cid = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2)).replace(/[^A-Za-z0-9_-]/g, "");
  // Every poll is two Worker invocations (gateway + matchmaker) against the free plan's 100,000 a day, so it is slow, only
  // while the tab is visible and the player has touched the page in the last IDLE_MS, and never while a socket is open
  const POLL_MS = 5 * 60000;
  const IDLE_MS = 10 * 60000;
  let lastActive = Date.now(), lastFetch = 0;
  const touch = () => { lastActive = Date.now(); };
  for (const type of ["pointerdown", "keydown", "wheel", "touchstart"]) window.addEventListener(type, touch, { passive: true, capture: true });
  let ws = null, opened = false, closedByUs = false, tries = 0, timer = 0, heartbeat = 0, pollTimer = 0;
  let count = null, stateName = "menu", stateMode = "";

  const region = () => {
    try { return window.UEWOnline && window.UEWOnline.region ? UEWOnline.region() : null; } catch (e) { return null; }
  };
  const ping = () => {
    try { return window.UEWOnline && window.UEWOnline.rtt ? UEWOnline.rtt() : 0; } catch (e) { return 0; }
  };

  // the game's Play menu header reads the class default (the package patch copies it into the menu's data row);
  // menu-population.js writes it without the game's `set` console command (see that file for why)
  function render() {
    if (window.UEWMenuPopulation) window.UEWMenuPopulation.set(count);
  }

  function send(data) {
    try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(data)); } catch (e) {}
  }

  // the count over HTTP: the Worker answers from memory for 30 s, so this costs the Durable Object nothing
  async function poll() {
    clearTimeout(pollTimer);
    if (!document.hidden && Date.now() - lastActive < IDLE_MS && !(ws && ws.readyState === 1)) {
      lastFetch = Date.now();
      try {
        const response = await fetch(bases[baseIndex % bases.length] + "/v1/population", { cache: "no-store" });
        if (response.ok) { count = await response.json(); render(); }
        else if (response.status !== 429) baseIndex++;
      } catch (e) { baseIndex++; }
    }
    pollTimer = setTimeout(poll, POLL_MS);
  }

  function disconnect() {
    clearTimeout(timer);
    clearInterval(heartbeat);
    closedByUs = true;
    try { ws && ws.close(); } catch (e) {}
    ws = null;
  }

  function connect() {
    clearTimeout(timer);
    const index = baseIndex % bases.length;
    const base = bases[index];
    closedByUs = false;
    opened = false;
    try {
      ws = new WebSocket(base.replace(/^http/i, "ws") + "/v1/population?cid=" + encodeURIComponent(cid));
    } catch (e) {
      schedule(1000);
      return;
    }
    ws.onopen = () => {
      opened = true; tries = 0;
      baseIndex = index;
      send({ op: "state", s: stateName, mode: stateMode });
      clearInterval(heartbeat);
      heartbeat = setInterval(() => send({ op: "ping" }), 60000);
    };
    ws.onmessage = event => {
      if (typeof event.data !== "string") return;
      let data = null;
      try { data = JSON.parse(event.data); } catch (e) { return; }
      if (data.op === "count") { count = data; render(); }
    };
    ws.onerror = () => {};
    ws.onclose = () => {
      clearInterval(heartbeat);
      if (closedByUs) return;
      if (!opened) baseIndex = index + 1;
      if (stateName === "menu" || tries > 6) return;
      schedule(Math.min(60000, 1000 * Math.pow(2, Math.min(5, tries++))));
    };
  }

  function schedule(ms) {
    clearTimeout(timer);
    timer = setTimeout(connect, ms);
  }

  window.UEWPopulation = {
    setState(name, mode) {
      if (["menu", "queue", "match"].includes(name)) stateName = name;
      stateMode = typeof mode === "string" ? mode : "";
      if (stateName === "menu") disconnect();
      else if (ws && ws.readyState === 1) send({ op: "state", s: stateName, mode: stateMode });
      else if (!ws || ws.readyState > 1) { tries = 0; connect(); }
      render();
    },
    get count() { return count; },
    get online() { return count ? count.online : null; },
    api: () => bases[baseIndex % bases.length],
    // what the game's menu shows, for the probes and the console
    shown: () => (window.UEWMenuPopulation ? window.UEWMenuPopulation.shown() : { online: null, at: 0 }),
    region, ping,
  };

  render();
  poll();
  // the count can arrive before the game's menu data exists; retry at a slow rate so the menu gets the current value
  setInterval(render, 5000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - lastFetch > POLL_MS) poll(); });
  window.addEventListener("beforeunload", () => { clearTimeout(pollTimer); disconnect(); });
})();

