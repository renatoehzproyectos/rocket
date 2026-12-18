const zlib = require("node:zlib");
/** Build N fake "wasm fragments": gzip parts whose decompressed concatenation is known. */
function makeParts(n, size = 1000) {
  const raws = [], gz = [];
  for (let i = 0; i < n; i++) {
    const raw = Buffer.alloc(size + i, i + 1);
    if (i === 0) Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]).copy(raw);
    raws.push(raw); gz.push(zlib.gzipSync(raw));
  }
  return { raws, gz, expected: Buffer.concat(raws) };
}
/** A fake fetch. routes: url -> array of per-call behaviours (last repeats). behaviour: Buffer | {status, body, headers, truncate} | Error */
function fakeFetch(routes, log = []) {
  const calls = {};
  const f = async (url) => {
    log.push(url);
    const list = routes[url]; if (!list) return new Response("nope", { status: 404 });
    const i = calls[url] = (calls[url] || 0) + 1;
    const b = list[Math.min(i, list.length) - 1];
    if (b instanceof Error) throw b;
    const spec = Buffer.isBuffer(b) ? { body: b } : b;
    const body = spec.truncate ? spec.body.subarray(0, spec.truncate) : spec.body;
    const headers = { "Content-Type": "application/gzip", ...(spec.headers || {}) };
    if (spec.body && !("Content-Length" in headers)) headers["Content-Length"] = String(spec.body.length);
    return new Response(body, { status: spec.status || 200, headers });
  };
  return f;
}
async function drain(stream) {
  const chunks = []; const r = stream.getReader();
  for (;;) { const { done, value } = await r.read(); if (done) break; chunks.push(Buffer.from(value)); }
  return Buffer.concat(chunks);
}
module.exports = { makeParts, fakeFetch, drain };
