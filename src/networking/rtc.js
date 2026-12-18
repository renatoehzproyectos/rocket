/* Direct connections for online matches: WebRTC data channels between each client's page and the host's page, so the
   game's UDP goes browser to browser instead of through the match room (net.js). The room still carries everything
   else, the setup messages ({op: "rtc", to, ...}, passed on by the Room in mm/worker.js) and every datagram for a peer
   whose channel isn't usable: a pair that can't connect directly (some networks block it) just stays on the relay.
   The channel is unordered with no retransmits, like UDP: the game handles loss and order itself.

   A channel can also stall mid-match (seen in testing: nothing more arrived from one side, and WebRTC itself only
   called the connection failed ~30 s later, which is exactly when Rocket League gives up on a player). So each peer's
   channel is watched: once the game is talking (it sends many packets a second), 1.5 s with nothing received from that
   peer while still sending to it puts that peer on the relay at once, and a failed, closed or long-disconnected
   connection is rebuilt in the background (the client offers again); the peer goes back to direct when something
   arrives on the new channel. For 500 ms after a channel opens, the relay keeps the traffic: a channel that opens and
   immediately fails again would otherwise flap the game's packets between two paths.

   Used by net.js: UEWRtc.start(slot, signal, deliver, iceServers) when the room is joined, UEWRtc.onSignal(message) for
   "rtc" messages, UEWRtc.send(slot, bytes) -> true when the datagram went direct, UEWRtc.close() when leaving.
   ?rtc=0 forces the relay (a real fallback test); ?rtc=1 refuses the relay for payload (a direct-only test). */
(() => {
  "use strict";

  const query = new URLSearchParams(location.search);
  const FORCE_RELAY = query.get("rtc") === "0";
  const NO_RELAY = query.get("rtc") === "1";
  const STUN = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
  const OPEN_TIMEOUT_MS = 8000;      // no channel by then: that peer stays on the relay (and the client tries again)
  const STALL_MS = 1500;             // nothing received for this long while sending: use the relay
  const RETRY_MS = 5000;             // a client offers a new channel this long after its last one failed
  const DISCONNECT_MS = 3000;        // "disconnected" for this long: rebuild rather than wait for "failed"
  const RELAY_GRACE_MS = 500;        // a newly opened channel gets its traffic from the relay for this long
  const MAX_BUFFERED = 256 * 1024;   // a channel this far behind drops to the relay for the moment instead of queueing

  let me = -1, signal = null, deliver = null, closing = false;
  let iceServers = STUN;
  const peers = new Map();           // slot -> { pc, dc, open, timer, lastIn, lastOut, stalled, openAt, disconnectTimer }
  const pendingCandidates = new Map();   // slot -> candidates that arrived before the peer was made
  const pendingSignals = [];             // "rtc" signals that arrived while start() was waiting on /v1/ice
  const stats = { direct: 0, relayed: 0, peersDirect: 0, stalls: 0, rebuilt: 0, opened: 0 };
  let retryDelay = RETRY_MS;

  const log = text => console.log("[rtc] " + text);
  const now = () => performance.now();

  function setIce(servers) {
    if (Array.isArray(servers) && servers.length) iceServers = servers;
  }

  function flushCandidates(slot, p) {
    const list = pendingCandidates.get(slot);
    if (!list) return;
    pendingCandidates.delete(slot);
    for (const candidate of list) p.pc.addIceCandidate(candidate).catch(() => {});
  }

  function peer(slot) {
    let p = peers.get(slot);
    if (p) return p;
    const pc = new RTCPeerConnection({ iceServers });
    p = { pc, dc: null, open: false, timer: 0, lastIn: 0, lastOut: 0, stalled: false, openAt: 0, disconnectTimer: 0, remoteSet: false };
    peers.set(slot, p);
    pc.onicecandidate = e => { if (e.candidate) signal({ op: "rtc", to: slot, cand: e.candidate.toJSON() }); };
    pc.onconnectionstatechange = () => {
      if (peers.get(slot) !== p) return;
      const state = pc.connectionState;
      if (state === "failed" || state === "closed") {
        drop(slot, "connection " + state, true);
      } else if (state === "disconnected") {
        clearTimeout(p.disconnectTimer);
        p.disconnectTimer = setTimeout(() => {
          if (peers.get(slot) === p && pc.connectionState !== "connected") drop(slot, "connection disconnected", true);
        }, DISCONNECT_MS);
      } else if (state === "connected") {
        clearTimeout(p.disconnectTimer);
      }
    };
    pc.ondatachannel = e => wire(slot, p, e.channel);
    p.timer = setTimeout(() => {
      if (peers.get(slot) === p && !p.open) drop(slot, `no direct connection after ${OPEN_TIMEOUT_MS / 1000} s, using the relay`, true);
    }, OPEN_TIMEOUT_MS);
    return p;
  }

  function setOpen(p, open) {
    if (p.open === open) return;
    p.open = open;
    stats.peersDirect += open ? 1 : -1;
  }

  function wire(slot, p, dc) {
    p.dc = dc;
    dc.binaryType = "arraybuffer";
    dc.onopen = () => {
      if (peers.get(slot) !== p) return;
      clearTimeout(p.timer);
      p.lastIn = p.lastOut = 0; p.stalled = false;
      p.openAt = now();
      setOpen(p, true);
      stats.opened++;
      retryDelay = RETRY_MS;
      log(`direct channel to slot ${slot} open`);
    };
    dc.onclose = () => { if (peers.get(slot) === p && p.open) { setOpen(p, false); drop(slot, "channel closed", true); } };
    dc.onmessage = e => {
      p.lastIn = now();
      if (p.stalled) { p.stalled = false; log(`slot ${slot}: direct again`); }
      stats.direct++;
      if (deliver) deliver(slot, new Uint8Array(e.data));
    };
  }

  function drop(slot, why, retry, keepCandidates = false) {
    const p = peers.get(slot);
    if (!p) return;
    peers.delete(slot);
    clearTimeout(p.timer);
    clearTimeout(p.disconnectTimer);
    setOpen(p, false);
    try { p.pc.close(); } catch (e) {}
    // A new offer can arrive while its ICE candidates are already here. Keep those candidates for the replacement
    // peer; only a real close (leaving the room) throws them away.
    if (!keepCandidates) pendingCandidates.delete(slot);
    log(`slot ${slot}: ${why}`);
    // the client side starts a new channel; the host just answers the next offer. Back off so a network that blocks
    // direct connections is not offered a new channel every few seconds for the whole match.
    if (retry && !closing && me > 0 && slot === 0) {
      const delay = retryDelay;
      retryDelay = Math.min(30000, retryDelay * 2);
      setTimeout(() => { if (!closing && me > 0 && !peers.has(0)) { stats.rebuilt++; offer(); } }, delay);
    }
  }

  async function offer() {
    try {
      const p = peer(0);
      wire(0, p, p.pc.createDataChannel("udp", { ordered: false, maxRetransmits: 0 }));
      await p.pc.setLocalDescription(await p.pc.createOffer());
      signal({ op: "rtc", to: 0, sdp: p.pc.localDescription.toJSON() });
    } catch (e) { drop(0, "offer failed: " + (e.message || e), true); }
  }

  async function start(slot, signalFn, deliverFn, ice) {
    close();
    closing = false;
    retryDelay = RETRY_MS;
    me = slot; signal = signalFn; deliver = deliverFn;
    setIce(ice);
    if (FORCE_RELAY) { pendingSignals.length = 0; log("forced to the relay (?rtc=0)"); return; }
    if (typeof RTCPeerConnection !== "function") { pendingSignals.length = 0; log("no WebRTC in this browser: everything goes through the relay"); return; }
    for (const m of pendingSignals.splice(0)) onSignal(m);
    if (me !== 0) offer();                   // the host answers the clients' offers
  }

  async function onSignal(m) {
    if (FORCE_RELAY || typeof RTCPeerConnection !== "function") return;
    if (me < 0) {
      if (!closing && pendingSignals.length < 64) pendingSignals.push(m);
      return;
    }
    try {
      if (m.sdp) {
        if (m.sdp.type === "offer" && me !== 0) return;          // only the host takes offers
        if (m.sdp.type === "offer") drop(m.from, "new offer", false, true);
        const p = m.sdp.type === "offer" ? peer(m.from) : peers.get(m.from);
        if (!p) return;
        await p.pc.setRemoteDescription(m.sdp);
        p.remoteSet = true;
        flushCandidates(m.from, p);
        if (m.sdp.type === "offer") {
          await p.pc.setLocalDescription(await p.pc.createAnswer());
          signal({ op: "rtc", to: m.from, sdp: p.pc.localDescription.toJSON() });
        }
      } else if (m.cand) {
        const p = peers.get(m.from);
        if (p && p.remoteSet) await p.pc.addIceCandidate(m.cand);
        else {
          // the offer/answer can be in flight while candidates arrive: keep them for the peer that is about to exist
          const list = pendingCandidates.get(m.from) || [];
          list.push(m.cand);
          if (list.length > 32) list.shift();
          pendingCandidates.set(m.from, list);
        }
      }
    } catch (e) { log(`slot ${m.from}: ${e.message || e}`); }
  }

  function send(slot, payload) {
    if (FORCE_RELAY) { stats.relayed++; return false; }
    const p = peers.get(slot);
    if (!p || !p.open || !p.dc || p.dc.readyState !== "open" || p.dc.bufferedAmount > MAX_BUFFERED) { stats.relayed++; return false; }
    const t = now();
    if (p.openAt && t - p.openAt < RELAY_GRACE_MS) { stats.relayed++; return false; }
    // stalled: we keep sending but nothing has come back for a while. The relay takes over at once; the channel keeps
    // getting a copy, so the first thing that arrives on it again puts the peer back on direct
    if (p.lastIn && p.lastOut && t - p.lastIn > STALL_MS) {
      if (!p.stalled) { p.stalled = true; stats.stalls++; log(`slot ${slot}: nothing received for ${((t - p.lastIn) / 1000).toFixed(1)} s, using the relay`); }
      try { p.dc.send(payload); } catch (e) {}
      p.lastOut = t;
      stats.relayed++;
      return false;
    }
    try { p.dc.send(payload); } catch (e) { stats.relayed++; return false; }
    if (!p.lastIn) p.lastIn = t;            // the watch starts with the first packet sent
    p.lastOut = t;
    stats.direct++;
    return true;
  }

  function close() {
    closing = true;
    for (const slot of [...peers.keys()]) drop(slot, "left the room", false);
    pendingCandidates.clear();
    pendingSignals.length = 0;
    me = -1;
  }

  window.UEWRtc = {
    start, onSignal, send, close, stats, peers, setIce,
    forceRelay: FORCE_RELAY, noRelay: NO_RELAY, ice: () => iceServers,
  };
})();

