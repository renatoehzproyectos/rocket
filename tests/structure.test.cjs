const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm"), crypto = require("node:crypto");
const root = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const order = JSON.parse(read("config/script-order.json")).scripts;

test("index.html loads exactly config/script-order.json, in order, and every file exists", () => {
  const tags = [...read("index.html").matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
  assert.deepEqual(tags, order);
  for (const p of order) assert.ok(fs.existsSync(path.join(root, p)), "missing " + p);
});

test("every page script parses as a classic script", () => {
  for (const p of order) assert.doesNotThrow(() => new vm.Script(read(p), { filename: p }), p);
});

test("config.js loads first; boot dependencies precede boot.js; account.js is last (it starts the game)", () => {
  assert.equal(order[0], "src/core/config.js");
  const idx = (n) => order.findIndex((p) => p.endsWith(n));
  for (const dep of ["wasm-loader.js", "gpu-detect.js", "lazy-shaders.js", "frame-pump.js"]) assert.ok(idx(dep) < idx("boot.js"), dep);
  assert.ok(idx("splash.js") > idx("boot.js"), "splash hooks Module.print after Module exists");
  assert.equal(order[order.length - 1], "src/bootstrap/account.js");
});

test("DOM ids the scripts rely on exist in index.html", () => {
  const html = read("index.html");
  for (const id of ["canvas", "status", "fps", "account", "player-name", "skip-intro"]) assert.match(html, new RegExp(`id="${id}"`), id);
});

test("the Emscripten glue reassembles byte-identically to the original and parses", () => {
  const prov = JSON.parse(read("config/provenance.json"));
  const parts = ["vendor/emscripten/game-head.js", "src/host/uew_files.js", "src/host/uew_save.js", "src/host/uew_debug.js", "src/host/uew_wisp.js", "vendor/emscripten/game-tail.js"];
  const buf = Buffer.concat(parts.map((p) => fs.readFileSync(path.join(root, p))));
  assert.equal(crypto.createHash("sha256").update(buf).digest("hex"), prov.glueSha256);
  assert.doesNotThrow(() => new vm.Script(buf.toString("utf8"), { filename: "game.js" }));
});

test("no remaining hard-coded gateway/portfolio endpoints outside config.js", () => {
  for (const p of order.filter((x) => !x.endsWith("config.js"))) {
    const t = read(p);
    assert.ok(!t.includes("workers.dev"), p + " hard-codes the gateway");
    assert.ok(!t.includes("zays-portfolio"), p + " hard-codes the portfolio URL");
  }
});

test("no network-facing script mutates the DOM id contract of another via document.write/eval", () => {
  for (const p of order) assert.ok(!/\beval\(|document\.write\(/.test(read(p)), p);
});
