// Runs the REAL src/host/uew_files.js (the game's on-demand file layer) in a sandbox with a mocked network/DOM.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const SRC = fs.readFileSync(path.join(__dirname, "../src/host/uew_files.js"), "utf8");
const BLOCK = 1 << 20;

function boot({ cacheMB = 2, files, failFirst = {}, failStatus = 503 }) {
  // files: [{path, size}] -> served as data/<id> (single part), content byte = (id*31 + blockIndex) & 255
  const log = [];
  const index = "uewasm-files 1 " + (16 << 20) + "\n" + files.map((f) => [f.size, 0, 0, f.path, ""].join("\t")).join("\n") + "\n";
  const heap = new Uint8Array(8 * BLOCK);
  const content = (id, off, len) => Uint8Array.from({ length: len }, (_, i) => (id * 31 + Math.floor((off + i) / BLOCK)) & 255);
  const calls = {};
  const mockFetch = async (url, init = {}) => {
    log.push([url, init.headers && init.headers.Range]);
    const u = new URL(url);
    if (u.pathname.endsWith("/index.txt")) return new Response(index, { headers: { "Content-Type": "text/plain" } });
    const id = Number(u.pathname.split("/").pop());
    const k = url + (init.headers ? init.headers.Range : ""); calls[k] = (calls[k] || 0) + 1;
    if (failFirst[id] && calls[k] <= failFirst[id]) return new Response("x", { status: failStatus });
    const m = /bytes=(\d+)-(\d+)/.exec((init.headers || {}).Range || "");
    const size = files[id].size, from = m ? +m[1] : 0, to = m ? +m[2] + 1 : size;
    return new Response(content(id, from, to - from), { status: m ? 206 : 200, headers: { "Content-Type": "application/octet-stream" } });
  };
  const errors = [];
  const sandbox = {
    Module: { uewDataUrl: "http://t/data/", uewCacheMB: cacheMB, uewPresents: 0 }, HEAPU8: heap,
    window: { uewStats: false }, location: { search: "", pathname: "/" }, navigator: { onLine: true },
    performance, URLSearchParams, Response, Blob, DecompressionStream, console: { log() {}, error() {}, warn() {} },
    fetch: mockFetch, localStorage: { getItem: () => "", setItem() {} }, err: (m) => errors.push(m),
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, Promise, Map, Set, Uint8Array, Math, Number, Error, JSON,
  };
  sandbox.window = sandbox; sandbox.self = sandbox;
  vm.runInNewContext(SRC, sandbox, { filename: "uew_files.js" });
  return { F: sandbox.Module.uewFiles, heap, log, errors, content };
}
const ready = async (F) => { for (let i = 0; i < 200 && !F.files.length; i++) await new Promise((r) => setTimeout(r, 5)); };

test("index.txt is parsed, paths are case-insensitive, listings keep their case", async () => {
  const { F } = boot({ files: [{ path: "/game/TAGame/A.upk", size: 100 }, { path: "/game/TAGame/Sub/B.bin", size: 5 }] });
  await ready(F);
  assert.equal(F.files.length, 2);
  assert.equal(F.lookup("/GAME/tagame/a.UPK").size, 100);
  assert.equal(F.lookup("/game/TAGame").dir, true);
  assert.equal(F.lookup("/missing"), null);
  assert.match(F.list("/game/TAGame"), /^A\.upk\t0\t100\t0\nSub\t1\t0\t0\n$/);
  assert.throws(() => F.load("garbage\n"), /bad data\/index.txt/);
});

test("read() returns the right bytes across a block boundary", async () => {
  const { F, heap, content } = boot({ files: [{ path: "/f", size: 3 * BLOCK }] });
  await ready(F);
  const n = await F.read(0, BLOCK - 4, 8, 0);
  assert.equal(n, 8);
  assert.deepEqual([...heap.subarray(0, 8)], [...content(0, BLOCK - 4, 8)]);
});

test("LRU: cache never exceeds cacheMB, oldest unused block is evicted, re-fetch is counted", async () => {
  const { F, log } = boot({ cacheMB: 2, files: [{ path: "/f", size: 6 * BLOCK }] });
  await ready(F);
  assert.equal(F.cacheMax, 2 * BLOCK);
  for (const b of [0, 1, 2, 3]) await F.read(0, b * BLOCK, 16, 0);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(F.cacheBytes <= F.cacheMax, `cacheBytes ${F.cacheBytes}`);
  assert.equal(F.refetched, 0);
  await F.read(0, 0, 16, 0);                       // block 0 was evicted: downloaded again
  assert.ok(F.refetched >= BLOCK, "refetch of an evicted block must be counted");
});

test("a recently used block survives eviction (true LRU, not FIFO)", async () => {
  const { F } = boot({ cacheMB: 2, files: [{ path: "/f", size: 6 * BLOCK }] });
  await ready(F);
  await F.read(0, 0, 16, 0); await F.read(0, BLOCK, 16, 0);
  await F.read(0, 0, 16, 0);                       // touch block 0
  await F.read(0, 2 * BLOCK, 16, 0);               // forces one eviction: block 1 must go, not 0
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(F.readCached(0, 0, 16, 0) >= 0, "block 0 should still be cached");
});

test("transient 503 on a block is retried and the read still succeeds", async () => {
  const { F, heap, content } = boot({ files: [{ path: "/f", size: 2 * BLOCK }], failFirst: { 0: 2 } });
  await ready(F);
  const n = await F.read(0, 0, 4, 0);
  assert.equal(n, 4);
  assert.deepEqual([...heap.subarray(0, 4)], [...content(0, 0, 4)]);
});

test("a permanently failing block (404; a 5xx is retried for ~2 min by design) returns -1 and logs, it never throws", async () => {
  const { F, errors } = boot({ files: [{ path: "/f", size: 2 * BLOCK }], failFirst: { 0: 999 }, failStatus: 404 });
  await ready(F);
  assert.equal(await F.read(0, 0, 4, 0), -1);
  assert.ok(errors.some((e) => e.startsWith("[files]")));
});

test("duplicate concurrent reads of one block share a single download", async () => {
  const { F, log } = boot({ files: [{ path: "/f", size: 2 * BLOCK }] });
  await ready(F);
  const before = log.length;
  await Promise.all([F.read(0, 0, 8, 0), F.read(0, 100, 8, 0), F.read(0, 200, 8, 0)]);
  const dl = log.slice(before).filter(([u]) => !u.endsWith("index.txt"));
  assert.ok(dl.length <= 2, `expected shared download(s), got ${dl.length}`);
});
