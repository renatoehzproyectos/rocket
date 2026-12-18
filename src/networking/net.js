/* RocketWASM online: the page's matchmaking client and the socket bridge the game's UDP uses (Module.uewNet).
   Identity is the name and player ID the start screen already keeps; there is no sign-in. The Worker in mm/ forms the
   match and relays datagrams: this side turns the game's UDP into WebSocket frames and back.

   The multiplayer origin is the WISP Worker's /mm gateway (wisp/worker.js routes it to the rocket-league-mm Worker).
   If the gateway can't be reached, the same requests go straight to the matchmaker Worker and that origin is kept for
   the rest of the session. window.UEW_MM_URL or ?mm=<url> overrides both.

   The game's listen server binds UDP 7777 and the clients send UDP to it. Neither can leave the page, so:
     - the host's page opens the room socket and a listener: every datagram a client sends arrives with the slot it came
       from, and goes to the game from 10.77.0.<slot + 1> (so the server sees each client at its own address);
     - a client's page opens a channel to the room and the game is told the server is 10.77.0.1;
     - a datagram the game sends to one of those addresses is posted to the Room, which hands it to the peer it names.
   runtime_fast/web/uew_host.js calls open/claim/claimIp/listen from the page's socket layer (runtime_fast/hle_net.c).
   ?rtc=0 forces the relay; ?rtc=1 refuses relay payload (direct only), for testing. */
(() => {
  "use strict";

  const query = new URLSearchParams(location.search);
  const GATEWAY = UEWConfig.urls.matchmaking;
  const DIRECT = "";   // the matchmaker Worker has no public address any more (workers_dev off); only the gateway reaches it
  const override = (query.get("mm") || window.UEW_MM_URL || "").replace(/\/+$/, "");
  let API = (override || GATEWAY).replace(/\/+$/, "");
  let FALLBACK = override ? "" : DIRECT;
  const HOST_ADDRESS = "10.77.0.1";     // the clients' view of the listen server
  const MAX_DATAGRAM = 4096;
  const GAME_PORT = 7777;
  const NO_RELAY = query.get("rtc") === "1";
  /* Every game datagram carries a 4-byte header: source port, destination port (big-endian). A player's game opens
     more than one socket while it joins (the first attempt is cancelled at once): without ports the host saw them all
     as 10.77.0.N:7777 and the cancelled socket's close packet closed the real connection, and every reply went into
     every socket. Each socket a player's game opens to the host gets its own port (50001 and up); the host sees it as
     10.77.0.N:<that port> and answers it there, and the player's page gives the answer to that socket only. */
  let nextPort = 50001;
  const wrap = (src, dst, data) => {
    const out = new Uint8Array(4 + data.length);
    out[0] = src >> 8; out[1] = src & 255; out[2] = dst >> 8; out[3] = dst & 255;
    out.set(data, 4);
    return out;
  };

  const state = {
    api: API, gateway: GATEWAY, direct: DIRECT, token: "", tokenExpires: 0, player: null, region: null, rtt: 0,
    room: null, ws: null, socket: null, queueSocket: null, host: true, slot: 0, port: 7777, arena: "", options: "",
    mode: "", label: "", rated: false, peers: [], started: false, joined: false, readySent: false, hostLeft: false,
    listener: null, channels: [], closed: false, generation: 0, reconnecting: false, noRelay: NO_RELAY,
  };
  const listeners = new Set();
  const emit = (type, data) => { for (const fn of [...listeners]) { try { fn(type, data); } catch (e) { console.log("[mm] " + e); } } };

  const bytes = data => (data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  function useFallback() {
    if (!FALLBACK) return false;
    console.log(`[mm] ${API} did not answer; using ${FALLBACK}`);
    API = FALLBACK;
    FALLBACK = "";
    state.api = API;
    return true;
  }

  async function apiFetch(path, init) {
    const bases = [API, ...(FALLBACK ? [FALLBACK] : [])];
    let last = null;
    for (let i = 0; i < bases.length; i++) {
      try {
        const response = await fetch(bases[i] + path, init);
        if (response.status >= 500 && i < bases.length - 1) { last = new Error("HTTP " + response.status); continue; }
        if (i > 0) { API = bases[i]; FALLBACK = ""; state.api = API; console.log(`[mm] using ${API}`); }
        return response;
      } catch (error) { last = error; }
    }
    throw last || new Error("network");
  }

  /* ---- the Worker ---- */
  async function hello(name, pid) {
    if (state.token && state.player && state.player.name === name && Number(state.player.pid) === Number(pid) &&
        state.tokenExpires > Date.now() + 60 * 1000) return state.player;
    const response = await apiFetch("/v1/hello", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, pid }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || "HTTP " + response.status);
    state.token = data.token;
    state.player = data.player;
    state.region = data.region || null;
    state.tokenExpires = Date.now() + 23 * 3600 * 1000;
    return data.player;
  }
  async function leaderboard(mode) {
    const response = await apiFetch("/v1/leaderboard?mode=" + encodeURIComponent(mode));
    return response.ok ? (await response.json()).top || [] : [];
  }
  async function modes() {
    const response = await apiFetch("/v1/modes");
    return response.ok ? await response.json() : null;
  }
  async function measureRtt() {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      const at = performance.now();
      try {
        const response = await apiFetch("/v1/ping", { cache: "no-store" });
        if (response.ok) { await response.json(); samples.push(performance.now() - at); }
      } catch (e) {}
    }
    state.rtt = samples.length ? Math.round(Math.min(...samples)) : 0;
    return state.rtt;
  }
  let iceCache = null;
  async function iceServers() {
    if (iceCache) return iceCache;
    try {
      const response = await apiFetch("/v1/ice");
      const data = await response.json();
      iceCache = Array.isArray(data.iceServers) ? data.iceServers : null;
    } catch (e) {}
    return iceCache;
  }

  /* ---- sockets: gateway first, direct matchmaker on failure; messages buffered until a handler is set ---- */
  function socket(path) {
    const box = { ws: null, opened: false, closed: false, queue: [], onmessage: null, onclose: null, onerror: null, onopen: null };
    const deliver = event => { if (box.onmessage) box.onmessage(event); else box.queue.push(event); };
    const attempt = (base, allowFallback) => {
      const ws = new WebSocket(base.replace(/^http/i, "ws") + path);
      ws.binaryType = "arraybuffer";
      box.ws = ws;
      let open = false, failed = false;
      const fail = () => {
        if (open || failed) return;
        failed = true;
        box.closed = true;
        if (allowFallback && useFallback()) {
          // the first socket's error is followed by its close event: both must not report one failure twice
          try { ws.close(); } catch (e) {}
          box.closed = false;
          attempt(API, false);
          return;
        }
        if (box.onerror) box.onerror(new Error("socket error"));
      };
      ws.onopen = () => {
        open = true; box.opened = true; box.closed = false;
        if (base !== API) { API = base; FALLBACK = ""; state.api = API; }
        if (box.onopen) box.onopen();
        for (const event of box.queue.splice(0)) if (box.onmessage) box.onmessage(event);
      };
      ws.onmessage = event => { if (open) deliver(event); else box.queue.push(event); };
      ws.onerror = fail;
      ws.onclose = event => {
        if (!open) { fail(); return; }
        box.closed = true;
        // A gateway can go away after the socket opened (deploy, or an edge problem). Remember the direct matchmaker
        // for the caller's reconnect instead of retrying a dead gateway forever; the room/queue close handling below
        // still runs exactly once for this socket.
        if (base !== DIRECT && FALLBACK && !box.closedByUs) useFallback();
        if (box.onclose) box.onclose(event);
      };
    };
    attempt(API, !!FALLBACK);
    return box;
  }
  const sendJson = (box, data) => { try { if (box && box.ws && box.ws.readyState === 1) box.ws.send(JSON.stringify(data)); } catch (e) {} };
  const closeBox = box => { if (box) { box.closedByUs = true; try { if (box.ws) box.ws.close(); } catch (e) {} } };

  /* ---- the room socket: datagrams both ways, events to the page ---- */
  function openRoom(roomId, generation) {
    return new Promise((resolve, reject) => {
      if (generation !== state.generation) { reject(new Error("left the match")); return; }
      const box = socket(`/v1/room/${encodeURIComponent(roomId)}?t=${encodeURIComponent(state.token)}`);
      state.socket = box;
      state.ws = box.ws;
      box.onmessage = event => {
        if (typeof event.data !== "string") { if (event.data) receive(bytes(event.data)); return; }
        let data = null;
        try { data = JSON.parse(event.data); } catch (e) { return; }
        onRoomEvent(data);
      };
      box.onopen = () => resolve(box.ws);
      box.onclose = () => {
        if (state.socket === box) { state.socket = null; state.ws = null; }
        if (generation !== state.generation) return;
        if (state.room === roomId) reconnectRoom(roomId, generation);
      };
      box.onerror = () => {};
      setTimeout(() => {
        if (!box.opened && generation === state.generation) {
          closeBox(box);
          if (state.socket === box) { state.socket = null; state.ws = null; }
          reject(new Error("can't reach the match room"));
        }
      }, 12000);
    });
  }

  async function reconnectRoom(roomId, generation) {
    if (state.reconnecting || generation !== state.generation) return;
    state.reconnecting = true;
    emit("reconnecting", { room: roomId });
    for (let attempt = 1; attempt <= 6 && generation === state.generation; attempt++) {
      await sleep(Math.min(8000, 400 * Math.pow(2, attempt)));
      if (generation !== state.generation) break;
      try {
        await openRoom(roomId, generation);
        state.reconnecting = false;
        emit("reconnected", { room: roomId });
        if (state.readySent) roomCommand({ op: "ready" });
        return;
      } catch (e) {}
    }
    state.reconnecting = false;
    if (generation === state.generation) emit("closed", { room: roomId });
  }

  function onRoomEvent(data) {
    if (data.op === "joined") {
      state.slot = data.slot; state.host = data.slot === 0; state.port = data.port || 7777; state.joined = true;
      state.arena = data.arena; state.mode = data.mode; state.rated = !!data.rated; state.label = data.label || "";
      state.options = data.options || ""; state.players = data.players || []; state.readySent = false; state.hostLeft = false;
      const generation = state.generation;
      window.UEWPopulation?.setState("match", data.mode);
      // direct browser-to-browser channels (rtc.js); the room stays the fallback for every datagram
      iceServers().then(ice => { if (window.UEWRtc && state.generation === generation) window.UEWRtc.start(state.slot, roomCommand, deliver, ice); });
    } else if (data.op === "rtc") {
      if (window.UEWRtc) window.UEWRtc.onSignal(data);
      return;
    } else if (data.op === "ready") {
      state.started = false;
    } else if (data.op === "state") {
      state.peers = data.players || [];
      state.started = !!data.started;
    } else if (data.op === "connect") {
      state.address = data.address;
    } else if (data.op === "host-left") {
      state.hostLeft = true;
    }
    emit(data.op, data);
  }

  function sendDatagram(to, payload) {
    if (!payload || !payload.length || payload.length > MAX_DATAGRAM + 4) return;
    if (window.UEWRtc && window.UEWRtc.send(to, payload)) return;     // went direct (rtc.js)
    if (NO_RELAY) return;                                            // direct-only test
    const box = state.socket;
    if (!box || !box.ws || box.ws.readyState !== 1) return;
    const frame = new Uint8Array(2 + payload.length);
    frame[0] = 1; frame[1] = to & 0xff;
    frame.set(payload, 2);
    try { box.ws.send(frame.buffer); } catch (e) {}
  }

  function receive(frame) {
    if (frame.length < 3 || frame[0] !== 1) return;
    deliver(frame[1], frame.subarray(2).slice());
  }

  // a datagram from slot `from` (relayed by the room, or direct from rtc.js) to the game
  function deliver(from, framed) {
    if (framed.length < 5) return;
    const src = framed[0] << 8 | framed[1], dst = framed[2] << 8 | framed[3], payload = framed.subarray(4);
    if (state.host) {
      // the game's listen socket: each client at its own virtual address
      const listener = state.listener;
      if (!listener) { if (!state.warnedListener) { state.warnedListener = true; console.log("[mm] datagram from a client, but the game isn't listening yet"); } return; }
      if (!state.seen) { state.seen = true; console.log(`[mm] first client datagram (slot ${from}, ${payload.length} bytes)`); }
      // the slot in the low byte, the player's socket port above it (hle_net.c: 10.77.0.<slot + 1>:<port>)
      listener.q.push({ from: from | src << 8, data: payload });
      listener.qlen += payload.length;
      if (listener.q.length > 512) { listener.qlen -= listener.q.shift().data.length; }
    } else {
      // the player's socket this answer is for
      for (const channel of state.channels) {
        if (channel.closed || channel.port !== dst) continue;
        channel.q.push(payload);
        channel.qlen += payload.length;
        if (channel.q.length > 512) channel.qlen -= channel.q.shift().length;
      }
    }
  }

  /* Keep-alive. The host drops a player it hears nothing from for 25 s while that player loads the arena (30 s in a
     match), and a game sends nothing while it is busy: a first load of an arena took 25-30 s, so the join timed out
     ("Connection timed out after 25.0 seconds", then "Your connection to the game timed out (Error: 71)"). While a
     match socket has been quiet for 2 s, its last datagram goes out again once a second (UDP games take duplicates in
     their stride; it counts as hearing from that side). In play a game sends dozens a second, so this only acts while
     one is stalled: loading, or briefly frozen. It gives up after 3 minutes of silence. */
  const live = new Set();
  setInterval(() => {
    if (!state.socket) return;
    const t = performance.now();
    for (const channel of live) {
      if (channel.closed || !channel.last) continue;
      const quiet = t - channel.lastAt;
      if (quiet < 2000) { channel.silentSince = 0; continue; }
      if (!channel.silentSince) channel.silentSince = channel.lastAt;
      if (t - channel.silentSince > 180000) continue;
      sendDatagram(channel.slotTo, channel.last);
      state.keepAlives = (state.keepAlives || 0) + 1;
    }
  }, 1000);

  /* ---- Module.uewNet: the runtime's window into the room (runtime_fast/web/uew_host.js) ---- */
  function attach() {
    if (typeof Module === "undefined") return;
    const net = (Module.uewNet = Module.uewNet || {});
    net.claimIp = ip => /^10\.77\.0\.\d{1,3}$/.test(ip);
    net.claim = name => name === HOST_ADDRESS;
    net.open = (name, port) => {
      // 10.77.0.1 is the host: a channel to it is this page's game connecting out (the page is the client), and it
      // needs a port of its own (50001 and up). 10.77.0.2 and up are the host's view of a player: this page is the
      // host, answering that player on its own game port (7777). The same address is never both.
      const toHost = name === HOST_ADDRESS;
      const toClient = /^10\.77\.0\.(\d{1,3})$/.exec(name);
      if (!toHost && (!toClient || Number(toClient[1]) < 2)) return null;
      console.log(`[mm] socket to ${name}:${port || "?"}`);
      const local = toHost ? nextPort++ : GAME_PORT, remote = port || GAME_PORT;
      const to = toHost ? 0 : Number(toClient[1]) - 1;
      const channel = {
        q: [], qlen: 0, closed: false, port: local, slotTo: to, last: null, lastAt: 0, silentSince: 0,
        // a datagram aimed at 10.77.0.N goes to slot N-1; anything else goes to the host
        send: data => {
          channel.last = wrap(local, remote, data); channel.lastAt = performance.now();
          sendDatagram(to, channel.last);
        },
        close: () => { channel.closed = true; live.delete(channel); const at = state.channels.indexOf(channel); if (at >= 0) state.channels.splice(at, 1); },
      };
      if (toHost) state.channels.push(channel);          // a client's outgoing sockets: the host's answers come back here
      live.add(channel);
      return channel;
    };
    net.listen = port => {
      if (!state.host || !state.socket || state.socket.ws.readyState !== 1) return null;
      if (state.listener) return state.listener;
      if (port && port !== state.port) return null;   // only the net driver's port carries the match
      state.listener = { q: [], qlen: 0, closed: false, send: () => {} };
      console.log(`[mm] listen server on UDP ${port || state.port}`);
      return state.listener;
    };
    net.leave = () => leave();
  }

  /* ---- matchmaking ---- */
  function findMatch({ mode, name, pid, onEvent }) {
    listeners.add(onEvent);
    leave();
    const generation = state.generation;
    const controller = { cancelled: false, matched: false, room: null, socket: null };
    // The Queue drops a silent entry after five minutes; a 20 s heartbeat keeps a searching player counted even
    // while the game window is busy loading or the page is hidden.
    const heartbeat = setInterval(() => {
      if (!controller.cancelled && !controller.matched && controller.socket && controller.socket.ws &&
          controller.socket.ws.readyState === 1) sendJson(controller.socket, { op: "ping" });
    }, 20000);
    controller.cancel = () => {
      controller.cancelled = true;
      clearInterval(heartbeat);
      sendJson(controller.socket, { op: "cancel" });
      closeBox(controller.socket);
      window.UEWPopulation?.setState("menu");
    };
    (async () => {
      try {
        iceServers();
        const player = await hello(name, pid);
        if (generation !== state.generation) return;
        emit("identity", player);
        const rtt = await measureRtt();
        if (generation !== state.generation) return;
        emit("rtt", { rtt, region: state.region });
        window.UEWPopulation?.setState("queue", mode);
        let attempt = 0;
        while (!controller.cancelled && !controller.matched && generation === state.generation) {
          const box = socket(`/v1/queue?mode=${encodeURIComponent(mode)}&t=${encodeURIComponent(state.token)}&rtt=${rtt}`);
          controller.socket = box;
          state.queueSocket = box;
          box.onmessage = event => {
            if (typeof event.data !== "string") return;
            let data = null;
            try { data = JSON.parse(event.data); } catch (e) { return; }
            if (data.op === "matched") {
              controller.matched = true;
              clearInterval(heartbeat);
              closeBox(box);
              state.room = data.room;
              openRoom(data.room, generation).then(() => {
                controller.room = state.room;
                emit("matched", data);
              }).catch(error => emit("error", { message: String(error.message || error) }));
              return;
            }
            emit(data.op || "queue", data);
          };
          await new Promise(resolve => {
            box.onclose = () => {
              box.closed = true;
              if (!controller.matched && !controller.cancelled && generation === state.generation) emit("queue-closed", {});
              resolve();
            };
            box.onerror = () => {
              box.closed = true;
              if (!controller.matched && !controller.cancelled && generation === state.generation) emit("queue-closed", {});
              resolve();
            };
            const check = setInterval(() => {
              if (box.closed || controller.cancelled || controller.matched || generation !== state.generation) {
                clearInterval(check);
                resolve();
              }
            }, 250);
          });
          if (controller.cancelled || controller.matched || generation !== state.generation) break;
          attempt++;
          emit("queue-retry", { attempt });
          await sleep(Math.min(8000, 500 * Math.pow(2, attempt)));
        }
      } catch (error) {
        emit("error", { message: String(error.message || error) });
      } finally {
        clearInterval(heartbeat);
      }
    })();
    return controller;
  }

  /* A match that formed outside the queue (a party's private match, pages/lobby.js): the same steps findMatch takes on
     "matched" (join the room, then tell the page), for a message that already names the room. hello() has run. */
  function startMatch(data) {
    leave();
    const generation = state.generation;
    state.room = data.room;
    return openRoom(data.room, generation)
      .then(() => { emit("matched", data); return true; })
      .catch(error => { emit("error", { message: String(error.message || error) }); return false; });
  }

  function roomCommand(op) {
    sendJson(state.socket, op);
  }

  function leave() {
    state.generation++;
    state.reconnecting = false;
    closeBox(state.queueSocket);
    closeBox(state.socket);
    if (window.UEWRtc) window.UEWRtc.close();
    window.UEWPopulation?.setState("menu");
    state.queueSocket = null; state.socket = null; state.ws = null;
    state.room = null; state.listener = null; state.channels = []; state.joined = false;
    state.hostLeft = false; state.readySent = false; state.started = false;
    live.clear();
  }

  /* The game logs the final score once, and the page leaves the room right after (the map changes to the menu), so the
     report is sent a few times if the network or the Worker is having a moment. A 4xx answer is final (the room already
     has the result, the players disagreed, or the match was too short): retrying would only repeat it. */
  async function reportScore(home, away) {
    const room = state.room, token = state.token;
    if (!room || !token) return false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const response = await apiFetch("/v1/result", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
          body: JSON.stringify({ room, home, away }),
        });
        if (response.ok) return true;
        if (response.status < 500) return false;
      } catch (e) {}
      if (attempt < 3) await sleep(700 * (attempt + 1));
    }
    return false;
  }

  window.UEWOnline = {
    api: () => API, gateway: GATEWAY, direct: DIRECT, hostAddress: HOST_ADDRESS, state,
    hello, findMatch, startMatch, leave, attach, reportScore, leaderboard, modes, roomCommand, measureRtt, iceServers,
    send: (to, data) => sendDatagram(to, data),
    on: fn => { listeners.add(fn); return () => listeners.delete(fn); },
    rtt: () => state.rtt, region: () => state.region,
  };
  attach();
})();

