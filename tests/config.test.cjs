const test = require("node:test"), assert = require("node:assert/strict");
const { resolve, resolveResolution, DEFAULTS } = require("../src/core/config.js");
const vp = { innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1 };

test("defaults reproduce the original endpoints", () => {
  const c = resolve("", {}, vp);
  assert.equal(c.assetBase, "https://pub-b14bfbc58a3a4e4cadd0d6491f2db5dd.r2.dev");
  assert.equal(c.asset("data/"), c.assetBase + "/data/");
  assert.equal(c.asset("https://x/y"), "https://x/y");
  assert.equal(c.asset("./y"), "./y");
  assert.equal(c.urls.matchmaking, "https://rl-gw-k7q2x9.tenneymauzy.workers.dev/mm");
  assert.equal(c.urls.wisp, "wss://rl-gw-k7q2x9.tenneymauzy.workers.dev/");
  assert.equal(c.lazyShaders, true);
  assert.equal(c.memory.guestMB, 2304);
  assert.equal(resolve("?sclazy=0", {}, vp).memory.guestMB, 0);
  assert.equal(c.online, false);
  assert.equal(resolve("?online=1", {}, vp).online, true);
});

test("14 wasm parts, in order, with the a/b tag split at part 7", () => {
  const p = resolve("", {}, vp).wasm.parts;
  assert.equal(p.length, 14);
  p.forEach((u, i) => {
    assert.ok(u.endsWith(`/r2-gz-c21/game.wasm.${i}.gz`), u);
    assert.ok(u.includes(i < 7 ? "@coop-c21-a/" : "@coop-c21-b/"), u);
  });
});

test("mirror rewrites only jsDelivr part URLs", () => {
  const c = resolve("", {}, vp);
  assert.equal(c.wasm.mirror(c.wasm.parts[8]), "https://raw.githubusercontent.com/squidward5/rl-webport/coop-c21-b/r2-gz-c21/game.wasm.8.gz");
  assert.equal(c.wasm.mirror("http://localhost/x.gz"), "http://localhost/x.gz");
});

test("wasmbase override and validation", () => {
  const c = resolve("?wasmbase=/resources/wasm/", {}, vp);
  assert.equal(c.wasm.parts[13], "/resources/wasm/game.wasm.13.gz");
  const bad = resolve("?wasmbase=javascript:alert(1)&assets=ftp://x&mm=data:text/html,x", {}, vp);
  assert.equal(bad.wasm.parts[0].startsWith("https://cdn.jsdelivr.net/"), true);
  assert.equal(bad.assetBase, DEFAULTS.assetBase);
  assert.equal(bad.urls.matchmaking.endsWith("/mm"), true);
  assert.equal(bad.warnings.filter((w) => w.includes("ignored")).length, 3);
});

test("override precedence: query beats window globals; non-default origins warn", () => {
  const c = resolve("?assets=https://a.example/", { UEW_ASSET_BASE: "https://b.example" }, vp);
  assert.equal(c.assetBase, "https://a.example");
  assert.ok(c.warnings.some((w) => w.includes("non-default")));
  assert.equal(resolve("", { UEW_MM_URL: "https://mm.example/" }, vp).urls.matchmaking, "https://mm.example");
  assert.equal(resolve("", { UEW_GATEWAY_URL: "http://localhost:8787" }, vp).urls.wisp, "ws://localhost:8787/");
});

test("resolution: native scales down to 4K, multiple of 8; explicit WxH; garbage ignored", () => {
  assert.deepEqual(resolveResolution("native", { innerWidth: 1920, innerHeight: 1080, devicePixelRatio: 1 }, DEFAULTS), { width: 1920, height: 1080, applied: true });
  const big = resolveResolution("native", { innerWidth: 3000, innerHeight: 2000, devicePixelRatio: 3 }, DEFAULTS);
  assert.ok(big.width <= 3840 && big.height <= 2160 && big.width % 8 === 0 && big.height % 8 === 0);
  assert.deepEqual(resolveResolution("1280x720", {}, DEFAULTS), { width: 1280, height: 720, applied: true });
  assert.equal(resolveResolution("100x100", {}, DEFAULTS).applied, false);
  assert.equal(resolveResolution("abc", {}, DEFAULTS).applied, false);
});

test("extra game arguments pass through ?arg=", () => {
  assert.deepEqual(resolve("?arg=-foo&arg=-bar", {}, vp).extraArgs, ["-foo", "-bar"]);
});

test("config object is frozen and each resolve() call has its own warnings", () => {
  const a = resolve("?mm=nope", {}, vp), b = resolve("", {}, vp);
  assert.ok(Object.isFrozen(a));
  assert.equal(b.warnings.length, 0);
});
