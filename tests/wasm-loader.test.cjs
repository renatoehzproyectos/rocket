const test = require("node:test"), assert = require("node:assert/strict");
const { createWasmLoader, backoffMs } = require("../src/loader/wasm-loader.js");
const { makeParts, fakeFetch, drain } = require("./helpers.cjs");
const noSleep = () => Promise.resolve();
const urls = (n) => Array.from({ length: n }, (_, i) => `https://h/game.wasm.${i}.gz`);
const routesFor = (u, gz) => Object.fromEntries(u.map((x, i) => [x, [gz[i]]]));

test("concatenates decompressed parts strictly in index order", async () => {
  const { gz, expected } = makeParts(5), u = urls(5);
  // make later parts arrive FIRST: order must not depend on download completion order
  const routes = routesFor(u, gz);
  const f = fakeFetch(routes);
  const slow = async (url) => { const i = u.indexOf(url); await new Promise((r) => setTimeout(r, (5 - i) * 15)); return f(url); };
  const loader = createWasmLoader({ parts: u, fetch: slow, sleep: noSleep });
  const out = await drain(loader.stream);
  assert.equal(Buffer.compare(out, expected), 0);
  assert.equal(out.subarray(0, 8).toString("hex"), "0061736d01000000");
});

test("reports progress in compressed bytes and phase 'compiling' at the end", async () => {
  const { gz } = makeParts(3), u = urls(3);
  let last = null, phase = null;
  const loader = createWasmLoader({ parts: u, fetch: fakeFetch(routesFor(u, gz)), onProgress: (r, e) => (last = [r, e]), onPhase: (p) => (phase = p) });
  await drain(loader.stream);
  const total = gz.reduce((n, b) => n + b.length, 0);
  assert.deepEqual(last, [total, total]);
  assert.equal(phase, "compiling");
});

test("retries 5xx and network errors, then succeeds; failed attempt bytes are rolled back", async () => {
  const { gz, expected } = makeParts(2), u = urls(2);
  const routes = routesFor(u, gz);
  routes[u[0]] = [{ status: 503, body: Buffer.from("busy") }, new TypeError("network down"), gz[0]];
  const log = []; let last;
  const loader = createWasmLoader({ parts: u, fetch: fakeFetch(routes, log), sleep: noSleep, onProgress: (r) => (last = r) });
  assert.equal(Buffer.compare(await drain(loader.stream), expected), 0);
  assert.equal(log.filter((x) => x === u[0]).length, 3);
  assert.equal(last, gz[0].length + gz[1].length);
});

test("a truncated download (short read) is re-fetched from the start", async () => {
  const { gz, expected } = makeParts(1), u = urls(1);
  const routes = { [u[0]]: [{ body: gz[0], truncate: 50 }, gz[0]] };
  const loader = createWasmLoader({ parts: u, fetch: fakeFetch(routes), sleep: noSleep });
  assert.equal(Buffer.compare(await drain(loader.stream), expected), 0);
});

test("odd attempts use the mirror URL", async () => {
  const { gz, expected } = makeParts(1), u = ["https://primary/game.wasm.0.gz"], m = "https://mirror/game.wasm.0.gz";
  const log = [];
  const routes = { [u[0]]: [{ status: 502, body: Buffer.from("x") }], [m]: [gz[0]] };
  const loader = createWasmLoader({ parts: u, fetch: fakeFetch(routes, log), sleep: noSleep, mirror: () => m });
  assert.equal(Buffer.compare(await drain(loader.stream), expected), 0);
  assert.deepEqual(log, [u[0], m]);
});

test("gives up after maxAttempts and exposes the part's own error", async () => {
  const u = urls(1), log = [];
  const loader = createWasmLoader({ parts: u, fetch: fakeFetch({ [u[0]]: [{ status: 500, body: Buffer.from("x") }] }, log), sleep: noSleep, maxAttempts: 4 });
  await assert.rejects(drain(loader.stream), /HTTP 500/);
  assert.equal(log.length, 4);
  assert.match(loader.failure().message, /HTTP 500 for https:\/\/h\/game\.wasm\.0\.gz/);
});

test("HTML reply (quota page) is fatal immediately, not retried", async () => {
  const u = urls(1), log = [];
  const routes = { [u[0]]: [{ body: Buffer.from("<html>"), headers: { "Content-Type": "text/html" } }] };
  const loader = createWasmLoader({ parts: u, fetch: fakeFetch(routes, log), sleep: noSleep });
  await assert.rejects(drain(loader.stream), /web page instead of the game code/);
  assert.equal(log.length, 1);
});

test("definitive 404 on both origins is fatal after two tries (improvement over the original ~30 s of retries)", async () => {
  const u = urls(1), log = [];
  const loader = createWasmLoader({ parts: u, fetch: fakeFetch({}, log), sleep: noSleep });
  await assert.rejects(drain(loader.stream), /HTTP 404/);
  assert.equal(log.length, 2);
});

test("429 stays retryable", async () => {
  const { gz, expected } = makeParts(1), u = urls(1);
  const routes = { [u[0]]: [{ status: 429, body: Buffer.from("slow down") }, { status: 429, body: Buffer.from("x") }, gz[0]] };
  const loader = createWasmLoader({ parts: u, fetch: fakeFetch(routes), sleep: noSleep });
  assert.equal(Buffer.compare(await drain(loader.stream), expected), 0);
});

test("maxConcurrent bounds simultaneous downloads", async () => {
  const { gz, expected } = makeParts(6), u = urls(6);
  let cur = 0, peak = 0;
  const inner = fakeFetch(routesFor(u, gz));
  const f = async (url) => { cur++; peak = Math.max(peak, cur); await new Promise((r) => setTimeout(r, 10)); const res = await inner(url); cur--; return res; };
  const loader = createWasmLoader({ parts: u, fetch: f, maxConcurrent: 2 });
  assert.equal(Buffer.compare(await drain(loader.stream), expected), 0);
  assert.ok(peak <= 2, `peak ${peak}`);
});

test("abort stops the stream and in-flight work", async () => {
  const u = urls(2);
  const f = (url, { signal }) => new Promise((_, rej) => signal.addEventListener("abort", () => rej(new Error("aborted"))));
  const loader = createWasmLoader({ parts: u, fetch: f, sleep: noSleep });
  const reading = drain(loader.stream);
  loader.abort();
  await assert.rejects(reading, /aborted/);
});

test("input validation", () => {
  assert.throws(() => createWasmLoader({}), /non-empty array/);
  assert.throws(() => createWasmLoader({ parts: [] }), /non-empty array/);
  assert.throws(() => createWasmLoader({ parts: [""], fetch() {} }), /non-empty string/);
});

test("backoff schedule matches the original (500 << attempt, capped at 8000)", () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(backoffMs), [500, 1000, 2000, 4000, 8000, 8000]);
});
