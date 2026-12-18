const test = require("node:test"), assert = require("node:assert/strict");
test("resolvePath blocks traversal and bad encodings; maps / to index.html", async () => {
  const { resolvePath } = await import("../scripts/dev-server.mjs");
  assert.match(resolvePath("/"), /index\.html$/);
  assert.equal(resolvePath("/../etc/passwd"), null);
  assert.equal(resolvePath("/%2e%2e/%2e%2e/etc/passwd"), null);
  assert.equal(resolvePath("/%zz"), null);
  assert.equal(resolvePath("/a%00b"), null);
  assert.match(resolvePath("/src/core/config.js?x=1"), /src[\\/]core[\\/]config\.js$/);
});
test("serves with cross-origin-isolation headers; 404 for missing", async () => {
  const { createDevServer } = await import("../scripts/dev-server.mjs");
  const s = createDevServer(); await new Promise((r) => s.listen(0, r));
  const base = `http://127.0.0.1:${s.address().port}`;
  const ok = await fetch(base + "/index.html");
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal(ok.headers.get("cross-origin-embedder-policy"), "require-corp");
  assert.equal((await fetch(base + "/nope.js")).status, 404);
  assert.equal((await fetch(base + "/..%2f..%2fetc/passwd")).status, 404);
  s.close();
});
