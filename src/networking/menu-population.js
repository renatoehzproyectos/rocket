/* The live online count in the game's own Play menu header ("PLAYERS ONLINE" / "IN PLAYLIST").

   The menu reads GFxData_Matchmaking_TA's TotalPopulation. scripts/patch-menu-population.py makes its
   UpdatePopulation copy the class default, and this file writes that default from the Presence count population.js
   receives. It cannot use a console command to do it: the game's `set` (and `setnopec`) marks the session as having
   used cheats, and the engine then refuses to create the listen server for an online match with "Console commands
   were used which are disallowed in netplay. You must restart the game to create a match."

   Instead the runtime's console bridge (runtime_fast/hle_uecon.c) is asked for one harmless unknown command
   ("Qpop"); while finding the engine's tables it logs their addresses and the object layout (`[uecmd] names at ...`,
   `[uecmd] objects at ...`, `[uecmd] ready: name +N, class +N, outer +N`). With those this file walks the game's
   object table, finds the GFxData_Matchmaking_TA class and its TotalPopulation property, and writes the int on the
   class default and every live instance - exactly what the engine's own `set` would have written, without the cheat
   flag. An unknown command does not set that flag (the tile commands in scripts/patch-play-tiles.py already use one).

   No number is invented: without a count from the gateway nothing is written, and the game keeps its own zero. */
(() => {
  "use strict";

  const CLASS = "GFxData_Matchmaking_TA", PROPERTY = "TotalPopulation", IMAGE = 0x400000;
  const u8 = () => (window.Module && Module.HEAPU8) || null;
  const rawU32 = (h, a) => (h[a] | (h[a + 1] << 8) | (h[a + 2] << 16) | (h[a + 3] << 24)) >>> 0;
  let base = -1;
  function findBase(h) {
    if (!h) return -1;
    const isImage = at => at >= 0 && at + IMAGE + 0x1008 < h.length &&
      h[at + IMAGE] === 0x4d && h[at + IMAGE + 1] === 0x5a &&
      rawU32(h, at + IMAGE + 0x1000) === 0xf9488d4d && rawU32(h, at + IMAGE + 0x1004) === 0x49d18b4c;
    if (base >= 0 && isImage(base)) return base;
    base = -1;
    for (const guess of [39048400, 38431344, 39735144]) {
      if (isImage(guess)) { base = guess; return base; }
    }
    for (let at = 0; at < Math.min(h.length, 1 << 30) - IMAGE; at += 8) {
      if (isImage(at)) { base = at; return base; }
    }
    return -1;
  }
  const u32 = a => {
    const h = u8();
    if (!h || base < 0) return 0;
    const off = base + a;
    if (off < 0 || off + 4 > h.length) return 0;
    return rawU32(h, off);
  };
  // 64-bit pointer as a JS number: guest addresses are below 4 GB, so the high half is 0
  const ptr = a => {
    const lo = u32(a), hi = u32(a + 4);
    return hi ? hi * 4294967296 + lo : lo;
  };
  const w32 = (a, v) => {
    const h = u8();
    if (!h || base < 0) return;
    const off = base + a;
    if (off < 0 || off + 4 > h.length) return;
    h[off] = v & 255; h[off + 1] = (v >>> 8) & 255; h[off + 2] = (v >>> 16) & 255; h[off + 3] = (v >>> 24) & 255;
  };

  let layout = null;     // names/objects table addresses and the object field offsets, from the runtime's log
  let className = -1, propName = -1, classObj = 0, propOff = -1;
  let wanted = null, written = null, writtenAt = 0, lastAsk = 0, gameReady = false;
  const cache = new Map();

  function readName(id) {
    if (!layout || id < 0 || id >= layout.nnames) return "";
    const hit = cache.get(id);
    if (hit !== undefined) return hit;
    const data = ptr(layout.names);
    const e = data ? ptr(data + 8 * id) : 0;
    let s = "";
    if (e) {
      const h = u8();
      for (let i = 0; i < 96; i++) {
        const at = base + e + layout.strOff + (layout.wide ? 2 * i : i);
        if (at < 0 || at + 1 >= h.length) break;
        const ch = layout.wide ? (h[at] | (h[at + 1] << 8)) : h[at];
        if (!ch) break;
        s += String.fromCharCode(ch);
      }
    }
    cache.set(id, s);
    return s;
  }

  function nameId(name) {
    if (!layout) return -1;
    for (let id = 0; id < layout.nnames; id++) if (readName(id) === name) return id;
    return -1;
  }

  function objName(o) { return readName(u32(o + layout.nameOff)); }
  function objClass(o) { return ptr(o + layout.classOff); }
  function objOuter(o) { return ptr(o + layout.outerOff); }

  function findClassAndProperty() {
    if (!layout || !layout.objs) return false;
    const h = u8();
    if (!h || findBase(h) < 0) return false;
    // the menu loads its matchmaking class after the first tables are found: use the live array counts, not the
    // counts from the first log line
    const liveNames = u32(layout.names + 8);
    if (liveNames && liveNames !== layout.nnames) { layout.nnames = liveNames; cache.clear(); }
    layout.nobjs = u32(layout.objs + 8) || layout.nobjs;
    if (className < 0) className = nameId(CLASS);
    if (propName < 0) propName = nameId(PROPERTY);
    if (className < 0 || propName < 0) return false;
    const data = ptr(layout.objs);
    if (!data) return false;
    const n = layout.nobjs;
    if (!classObj) {
      const classClass = nameId("Class");
      if (classClass < 0) return false;
      for (let i = 0; i < n; i++) {
        const o = ptr(data + 8 * i);
        if (!o || u32(o + layout.nameOff) !== className) continue;
        const c = objClass(o);
        if (c && u32(c + layout.nameOff) === classClass) { classObj = o; break; }
      }
    }
    if (!classObj) return false;
    if (propOff < 0) {
      for (let i = 0; i < n; i++) {
        const o = ptr(data + 8 * i);
        if (!o || u32(o + layout.nameOff) !== propName || objOuter(o) !== classObj) continue;
        // Rocket League 64-bit UE3 UProperty: ArrayDim=1 (+0x70) and ElementSize=4 (+0x74) sit 0x28 and 0x24 before Offset_Internal (+0x98)
        for (let at = 0x80; at <= 0xb0; at += 4) {
          if (u32(o + at - 0x28) === 1 && u32(o + at - 0x24) === 4) {
            const off = u32(o + at);
            if (off >= 0x20 && off < 0x4000 && !(off & 3)) { propOff = off; break; }
          }
        }
        if (propOff < 0) {
          for (let at = 0x40; at <= 0x60; at += 4) {
            if (u32(o + at - 0x14) === 1 && u32(o + at - 0x10) === 4) {
              const off = u32(o + at);
              if (off >= 0x20 && off < 0x4000 && !(off & 3)) { propOff = off; break; }
            }
          }
        }
        if (propOff >= 0) break;
      }
    }
    return classObj !== 0 && propOff >= 0;
  }

  // write the class default and every live GFxData_Matchmaking_TA (the menu's data object reads it)
  function writeValue(value) {
    if (!findClassAndProperty()) return false;
    const data = ptr(layout.objs);
    const n = u32(layout.objs + 8);
    let count = 0;
    for (let i = 0; i < n; i++) {
      const o = ptr(data + 8 * i);
      if (!o) continue;
      if (objClass(o) === classObj) { w32(o + propOff, value); count++; }
    }
    if (count) { written = value; writtenAt = performance.now(); }
    return count > 0;
  }

  function onLog(line) {
    if (!gameReady && /LoadMap:|Startup_CreateViewport|OnLoaded LocalID/.test(line)) gameReady = true;
    let m = /\[uecmd\] names at [0-9a-f]+ \(array at ([0-9a-f]+)\): (\d+), characters at \+(\d+), (wide|narrow)/.exec(line);
    if (m) {
      const names = parseInt(m[1], 16), n = Number(m[2]);
      if (layout && layout.names === names && layout.nnames === n) return;
      if (!layout || layout.names !== names) {
        layout = Object.assign(layout || {}, { names, nnames: n, strOff: Number(m[3]), wide: m[4] === "wide" });
        cache.clear();
      } else layout.nnames = n;
      // the object layout is stable for this engine; the runtime's ready line refines it when it arrives
      if (!layout.nameOff) { layout.nameOff = 72; layout.classOff = 80; layout.outerOff = 64; }
      classObj = 0; propOff = -1; className = -1; propName = -1;
      return;
    }
    m = /\[uecmd\] objects at [0-9a-f]+ \(array at ([0-9a-f]+)\): (\d+), index at \+(\d+)/.exec(line);
    if (m) {
      if (!layout) layout = {};
      const objs = parseInt(m[1], 16), n = Number(m[2]);
      if (layout.objs === objs && layout.nobjs === n) return;
      layout.objs = objs; layout.nobjs = n; layout.idxOff = Number(m[3]);
      if (!layout.nameOff) { layout.nameOff = 72; layout.classOff = 80; layout.outerOff = 64; }
      classObj = 0; propOff = -1;
      return;
    }
    m = /\[uecmd\] ready: name \+(\d+), class \+(\d+), outer \+(\d+), Script \+(\d+)/.exec(line);
    if (m) {
      if (!layout) layout = {};
      layout.nameOff = Number(m[1]); layout.classOff = Number(m[2]); layout.outerOff = Number(m[3]);
      classObj = 0; propOff = -1;
      return;
    }
    m = /\[uecmd\] name offset not found|\[uecmd\] class\/outer offsets not found/.exec(line);
    if (m) {
      // the tables did not fit together yet (the menu loads more names later): retry when the next command runs
      classObj = 0; propOff = -1;
    }
  }

  function hook() {
    const M = window.Module;
    if (!M) return;
    // Module.print and printErr are assigned at different times, and splash.js/online.js wrap them later: wrap each one
    // when it appears and again if something replaces it, so the runtime's stderr lines are still seen. The game's own
    // stderr goes through printErr; do not wrap console here, or every game line is attributed to this file.
    for (const key of ["print", "printErr"]) {
      const prev = M[key];
      if (typeof prev !== "function" || prev.__uewPopHook) continue;
      const wrap = line => {
        try { onLog(String(line)); } catch (e) {}
        prev(line);
      };
      wrap.__uewPopHook = true;
      M[key] = wrap;
    }
  }

  function ask() {
    // the console bridge logs its table addresses only after its first command; an unknown command is harmless
    if (layout && layout.names && layout.objs && layout.nameOff) return;
    if (!gameReady && !((window.Module && Module.uewPresents) | 0)) return;
    const now = performance.now();
    if (now - lastAsk < 3000) return;
    if (typeof Module === "undefined" || typeof Module.uewCommand !== "function") return;
    lastAsk = now;
    try { Module.uewCommand("Qpop"); } catch (e) {}
  }

  function set(count) {
    const online = count && Number(count.online);
    if (!Number.isFinite(online) || online < 0) return;
    wanted = Math.min(999999, Math.floor(online));
  }

  // hook now before game.js caches Module.print/printErr, and re-check in case another script wraps them
  hook();
  // the menu data only needs the value when it changes; write it again slowly so a menu that opened before the first
  // count still gets it (and so the class default survives a menu refresh)
  setInterval(() => {
    hook();
    if (wanted === null) return;
    const now = performance.now();
    if (wanted === written && now - writtenAt < 10000) return;
    if (!writeValue(wanted)) ask();
  }, 1000);

  window.UEWMenuPopulation = {
    set,
    shown: () => ({ online: written, at: writtenAt }),
    // for the probes and the console
    layout: () => (layout ? { ...layout, base, classObj, propOff, written } : null),
    read: () => {
      const h = u8();
      if (!h || findBase(h) < 0 || !layout || !layout.objs || !classObj || propOff < 0) return null;
      const data = ptr(layout.objs);
      const n = u32(layout.objs + 8) || layout.nobjs;
      for (let i = 0; i < n; i++) {
        const o = ptr(data + 8 * i);
        if (o && objClass(o) === classObj) return u32(o + propOff);
      }
      return null;
    },
    debug: () => {
      const out = { className, propName, classObj, propOff, names: null, objs: null };
      if (!layout || !layout.nameOff) return out;
      layout.nnames = u32(layout.names + 8) || layout.nnames;
      out.nnames = layout.nnames;
      out.names = [0, 1, 2, className, propName].map(id => id >= 0 ? readName(id) : null);
      const data = ptr(layout.objs);
      out.objs = [0, 1, 2, 3].map(i => { const o = ptr(data + 8 * i); return o ? { o, name: objName(o), cls: objClass(o) } : null; });
      return out;
    },
  };
})();

