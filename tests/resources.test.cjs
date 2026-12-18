const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), crypto = require("node:crypto"), zlib = require("node:zlib");
const { makeParts } = require("./helpers.cjs");
const root = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "config/resources.manifest.json"), "utf8"));

test("manifest is well-formed: 14 contiguous indices, wasm magic, standard 24 MiB parts except the last", () => {
  assert.equal(manifest.parts.length, manifest.partCount);
  manifest.parts.forEach((p, i) => {
    assert.equal(p.index, i); assert.equal(p.file, `game.wasm.${i}.gz`);
    assert.match(p.gzSha256, /^[0-9a-f]{64}$/);
    if (i < manifest.partCount - 1) assert.equal(p.rawBytes, manifest.fullPartSize);
  });
  assert.equal(manifest.parts.reduce((n, p) => n + p.rawBytes, 0), manifest.rawBytesTotal);
  assert.equal(manifest.magicFirstPart, "0061736d01000000");
});

test("manifest part list matches the URLs the config generates", () => {
  const { resolve } = require("../src/core/config.js");
  const c = resolve("", {}, {});
  c.wasm.parts.forEach((u, i) => { assert.ok(u.endsWith(manifest.parts[i].file)); assert.ok(u.includes("@" + manifest.parts[i].publishedTag + "/")); });
});

async function verifyFixture(mutate) {
  const { verify } = await import("../scripts/verify-resources.mjs");
  const { gz, raws } = makeParts(3, 500);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rlw-"));
  const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
  const m = { magicFirstPart: "0061736d01000000", rawSha256Total: sha(Buffer.concat(raws)),
    parts: gz.map((b, i) => ({ index: i, file: `game.wasm.${i}.gz`, gzBytes: b.length, gzSha256: sha(b), rawBytes: raws[i].length })) };
  gz.forEach((b, i) => fs.writeFileSync(path.join(dir, `game.wasm.${i}.gz`), b));
  if (mutate) mutate(dir, m);
  return verify(dir, m);
}
test("verify(): accepts a consistent set", async () => { assert.equal((await verifyFixture()).ok, true); });
test("verify(): detects a missing part", async () => { const r = await verifyFixture((d) => fs.unlinkSync(path.join(d, "game.wasm.1.gz"))); assert.match(r.problems.join(), /missing game.wasm.1.gz/); });
test("verify(): detects corruption", async () => { const r = await verifyFixture((d) => fs.appendFileSync(path.join(d, "game.wasm.2.gz"), "x")); assert.equal(r.ok, false); });
test("verify(): detects wrong order/hash of the whole payload", async () => { const r = await verifyFixture((d, m) => { m.rawSha256Total = "0".repeat(64); }); assert.match(r.problems.join(), /hash mismatch/); });
test("verify(): rejects non-gzip data", async () => { const r = await verifyFixture((d) => fs.writeFileSync(path.join(d, "game.wasm.0.gz"), "plain")); assert.match(r.problems.join(), /not valid gzip/); });

test("real payload, when the user has provided it in resources/wasm, matches the manifest", { skip: !fs.existsSync(path.join(root, "resources/wasm")) && "resources/wasm not present (payloads are user-provided)" }, async () => {
  const { verify } = await import("../scripts/verify-resources.mjs");
  const r = verify(path.join(root, "resources/wasm"), manifest);
  assert.deepEqual(r.problems, []);
});
