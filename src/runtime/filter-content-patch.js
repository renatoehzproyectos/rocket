/* Offline garage unlock: clears the game's FilterContent feature flag in guest memory.
   Verbatim from the original boot script. Guarded by build-specific constants (IMAGE, FEATURES, NAMES, OBJECTS)
   and by checks on the live guest image; if anything differs it leaves memory untouched (see AGENTS.md: SENSITIVE).
   Uses the global `wasmMemory` from the Emscripten glue. Does nothing unless the game has started. */
(() => {
  "use strict";
  // Show every item in the garage. At startup ProductDatabase_TA::UpdateAvailableProducts (native) drops ~1,000 items
  // (49 bodies, 167 wheels, 400 decals, goal explosions...) because Psyonix's FilterContent feature is on: with it on,
  // an item is only kept if the content filter that PsyNet sends lists it, and offline that never arrives. The feature
  // set is compiled into the game, so the flag is cleared here, in the FeatureSystem object, as soon as it exists
  // (about 1 s in; the product list is built about 20 s in). Everything is checked against this build first (the guest
  // image, the global's class name, the property's offset and bit) and nothing is touched if any of it differs.
  const disableFilterContent = () => {
    const IMAGE = 0x400000, FEATURES = 0x27d20c8, NAMES = 0x28f1f18, OBJECTS = 0x28f1f60;
    let base = -1, tries = 0, searched = false;
    const timer = setInterval(() => {
      if (typeof wasmMemory === "undefined" || !wasmMemory) return;   // the game hasn't started yet
      if (++tries > 3000) { clearInterval(timer); return; }            // 60 s after it started
      const bytes = new Uint8Array(wasmMemory.buffer), view = new DataView(wasmMemory.buffer);
      const isImage = at => at >= 0 && at + IMAGE + 0x1008 < bytes.length && bytes[at + IMAGE] === 0x4d && bytes[at + IMAGE + 1] === 0x5a &&
        view.getUint32(at + IMAGE + 0x1000, true) === 0xf9488d4d && view.getUint32(at + IMAGE + 0x1004, true) === 0x49d18b4c;
      if (base < 0) {
        // where guest memory starts inside the wasm memory: the same place every run so far, searched once if not
        if (isImage(38431344)) base = 38431344;
        else if (isImage(39735144)) base = 39735144;   // the cooperative-thread build (WebGL version, single files)
        else if (!searched && tries > 100) {   // give the image 2 s to load before searching
          searched = true;
          for (let at = 0; at < Math.min(bytes.length, 1 << 30) - IMAGE; at += 8) if (isImage(at)) { base = at; break; }   // 8: not always 16-aligned
        }
        if (base < 0) return;
      }
      const ptr = a => Number(view.getBigUint64(base + a, true));
      const names = ptr(NAMES), nameCount = view.getInt32(base + NAMES + 8, true);
      const name = obj => {
        const i = view.getInt32(base + obj + 0x48, true);
        const entry = i >= 0 && i < nameCount ? ptr(names + i * 8) : 0;
        let s = "";
        for (let k = 0; entry && k < 32; k++) { const ch = view.getUint16(base + entry + 0x18 + k * 2, true); if (!ch) break; s += String.fromCharCode(ch); }
        return s;
      };
      const features = ptr(FEATURES);
      if (!features || !names) return;
      const cls = ptr(features + 0x50), clsName = cls ? name(cls) : "";
      if (!clsName) return;   // not set up yet
      const stop = why => { clearInterval(timer); if (why) console.warn(`[items] ${why}; left as is`); };
      if (clsName !== "FeatureSystem") return stop("FeatureSystem isn't where this build keeps it");
      // the FilterContent property: a field of FeatureSystem at 0x6c, bit 0x1000
      const objects = ptr(OBJECTS), objectCount = view.getInt32(base + OBJECTS + 8, true);
      let prop = 0;
      for (let i = 0; i < objectCount && !prop; i++) {
        const o = ptr(objects + i * 8);
        if (o && ptr(o + 0x40) === cls && name(o) === "FilterContent") prop = o;
      }
      if (!prop) return;      // not registered yet
      if (view.getUint32(base + prop + 0x98, true) !== 0x6c || view.getUint32(base + prop + 0xc8, true) !== 0x1000)
        return stop("FilterContent property differs in this build");
      stop();
      const flags = view.getUint32(base + features + 0x6c, true);
      view.setUint32(base + features + 0x6c, flags & ~0x1000, true);
      console.log("[items] FilterContent feature off: every item is listed");
    }, 20);
  };
  disableFilterContent();
})();
