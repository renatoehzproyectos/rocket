const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const { resolve } = require("../src/core/config.js");
const { makeParts, fakeFetch } = require("./helpers.cjs");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

function env(search = "", extra = {}) {
  const status = { textContent: "" }, canvas = { width: 1280, height: 720, style: {} };
  const win = { ...extra, UEWWasmLoader: require("../src/loader/wasm-loader.js"), console: { log() {}, warn() {}, error() {} } };
  win.UEWConfig = resolve(search, {}, { innerWidth: 1600, innerHeight: 900, devicePixelRatio: 1 });
  Object.assign(win, { window: win, self: { crossOriginIsolated: true }, document: { getElementById: (id) => ({ status, canvas }[id]) },
    WebAssembly: { validate: () => true, instantiateStreaming: extra.instantiateStreaming || (() => new Promise(() => {})) },
    Response, console: win.console });
  win.self = win; win.crossOriginIsolated = true;
  return { win, status, canvas, run: () => vm.runInNewContext(read("src/bootstrap/boot.js"), win, { filename: "boot.js" }) };
}

test("boot creates Module with the expected game arguments and sizes the canvas", () => {
  const { win, canvas, run } = env("?res=1600x900&arg=-foo");
  run();
  const M = win.Module;
  assert.deepEqual([...M.arguments.slice(0, 8)], ["--image", "/image.bin", "--root", "/game", "--save", "/save/RocketLeague", "--exe", "Binaries/Win64/RocketLeague.exe"]);
  assert.ok(M.arguments.includes("-ResX=1600") && M.arguments.includes("-ResY=900") && M.arguments.includes("-foo"));
  assert.equal(canvas.width, 1600);
  assert.equal(M.uewCacheMB, 160); assert.equal(M.uewGuestMB, 2304); assert.equal(M.uewGpuMB, 384);
  assert.deepEqual({ ...M.uewWisp }, {});
  assert.equal(typeof M.instantiateWasm, "function");
});

test("?online=1 enables the WISP client with the gateway URL", () => {
  const { win, run } = env("?online=1"); run();
  assert.equal(win.Module.uewWisp.url, "wss://rl-gw-k7q2x9.tenneymauzy.workers.dev/");
});

test("booting twice does not replace Module (initialisation guard)", () => {
  const { win, run } = env(); run();
  const first = win.Module; first.marker = 1;
  vm.runInNewContext(read("src/bootstrap/boot.js"), win);
  assert.equal(win.Module, first);
});

test("instantiateWasm surfaces the part's own error instead of the generic stream error", async () => {
  let rejectWith;
  const { win, status, run } = env("?wasmbase=http://h/w", {
    instantiateStreaming: (resp) => { const p = new Promise((_, rej) => (rejectWith = rej)); resp.body.getReader().read().catch((e) => rejectWith(e)); return p; } });
  win.fetch = fakeFetch({});       // every part 404s
  win.DecompressionStream = DecompressionStream;
  const orig = globalThis.fetch; globalThis.fetch = win.fetch;
  try { run(); win.Module.instantiateWasm({}, () => assert.fail("must not instantiate")); await new Promise((r) => setTimeout(r, 1500)); }
  finally { globalThis.fetch = orig; }
  assert.match(status.textContent, /^Failed to load: HTTP 404 for http:\/\/h\/w\/game\.wasm\.\d+\.gz/);
});

test("missing prerequisites fail loudly, not silently", () => {
  const { win } = env(); delete win.UEWWasmLoader;
  assert.throws(() => vm.runInNewContext(read("src/bootstrap/boot.js"), win), /missing UEWConfig, UEWWasmLoader/);
});

test("platform check: no memory64 -> message the splash screen recognises as failure", () => {
  const { win, status } = env(); win.WebAssembly.validate = () => false;
  vm.runInNewContext(read("src/bootstrap/boot.js"), win);
  assert.match(status.textContent, /needs 64-bit WebAssembly memory/);
  assert.match(status.textContent, /^Failed|needs|must send/i);
});
