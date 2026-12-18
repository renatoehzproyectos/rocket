#!/usr/bin/env node
// Integration smoke test with the REAL payload (user-provided in resources/wasm): serves it with the dev server,
// streams it through the production loader, checks size + sha256 against the manifest, and asks V8 to validate the module.
// Usage: node --experimental-wasm-memory64 scripts/smoke-wasm.mjs [dir]
import { readFileSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const { createWasmLoader } = require("../src/loader/wasm-loader.js");
const manifest = JSON.parse(readFileSync(join(root, "config/resources.manifest.json"), "utf8"));
const dir = resolve(process.argv.find((a, i) => i > 1 && !a.startsWith("-")) || join(root, "resources/wasm"));
if (!existsSync(dir)) { console.log(`SKIP: ${dir} not present`); process.exit(0); }
const srv = createServer((req, res) => { const f = join(dir, req.url.slice(1)); try { const s = statSync(f); res.writeHead(200, { "Content-Type": "application/gzip", "Content-Length": s.size }); createReadStream(f).pipe(res); } catch { res.writeHead(404); res.end(); } });
await new Promise((r) => srv.listen(0, r));
const base = `http://127.0.0.1:${srv.address().port}`;
const loader = createWasmLoader({ parts: manifest.parts.map((p) => `${base}/${p.file}`) });
const hash = createHash("sha256"), chunks = [];
let total = 0;
const reader = loader.stream.getReader();
for (;;) { const { done, value } = await reader.read(); if (done) break; hash.update(value); total += value.length; chunks.push(Buffer.from(value)); }
srv.close();
const ok = total === manifest.rawBytesTotal && hash.digest("hex") === manifest.rawSha256Total;
console.log(`loader stream: ${total} bytes, sha256 ${ok ? "MATCHES" : "DIFFERS FROM"} manifest`);
if (!ok) process.exit(1);
try {
  const valid = WebAssembly.validate(Buffer.concat(chunks));
  console.log(`WebAssembly.validate: ${valid}`);
  if (!valid) console.log("(false is expected on runtimes without memory64/JSPI/threads support: run with --experimental-wasm-memory64 or a current Chrome)");
} catch (e) { console.log("WebAssembly.validate threw:", e.message); }
