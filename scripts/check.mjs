#!/usr/bin/env node
// Static repository validation (no network, no payloads needed). Exit 1 on any problem.
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join, dirname, relative, sep, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { assemble, sha256 } from "./build-game.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const problems = [];
const bad = (m) => problems.push(m);
const read = (p) => readFileSync(join(root, p), "utf8");

// 1. script order / index.html / files / syntax
const order = JSON.parse(read("config/script-order.json")).scripts;
const tags = [...read("index.html").matchAll(/<script src="([^"]+)"><\/script>/g)].map((m) => m[1]);
if (JSON.stringify(tags) !== JSON.stringify(order)) bad("index.html <script> list differs from config/script-order.json");
for (const p of order) {
  if (!existsSync(join(root, p))) { bad(`missing script ${p}`); continue; }
  try { new Script(read(p), { filename: p }); } catch (e) { bad(`syntax error in ${p}: ${e.message}`); }
}

// 2. glue
const glue = assemble(root);
if (sha256(glue) !== JSON.parse(read("config/provenance.json")).glueSha256) bad("assembled glue hash differs from provenance.json");
try { new Script(glue.toString("utf8"), { filename: "game.js" }); } catch (e) { bad("assembled game.js has a syntax error: " + e.message); }

// 3. markdown links resolve
const walk = (d, acc = []) => { for (const n of readdirSync(d)) { if (["node_modules", ".git", "build", "dist", "resources"].includes(n)) continue; const f = join(d, n); statSync(f).isDirectory() ? walk(f, acc) : acc.push(f); } return acc; };
const files = walk(root);
for (const f of files.filter((x) => x.endsWith(".md"))) {
  for (const m of readFileSync(f, "utf8").matchAll(/\]\(((?!https?:|#|mailto:)[^)\s]+)\)/g)) {
    const target = join(dirname(f), m[1].split("#")[0]);
    if (m[1].split("#")[0] && !existsSync(target)) bad(`${relative(root, f)}: broken link ${m[1]}`);
  }
}

// 4. no proprietary payloads / large binaries committed
const FORBIDDEN = new Set([".wasm", ".gz", ".bin", ".exe", ".dll", ".upk", ".pak", ".mp4", ".woff2"]);
for (const f of files) {
  const r = relative(root, f).split(sep).join("/");
  if (FORBIDDEN.has(extname(f)) || statSync(f).size > 2_000_000) bad(`payload-like file in the repository tree: ${r} (belongs in resources/, which is git-ignored)`);
}

// 5. manifest <-> config
const manifest = JSON.parse(read("config/resources.manifest.json"));
if (manifest.parts.some((p, i) => p.index !== i)) bad("manifest part indices are not contiguous from 0");

if (problems.length) { console.error("check FAILED:\n - " + problems.join("\n - ")); process.exit(1); }
console.log(`check OK: ${order.length} page scripts, glue ${glue.length} bytes, ${files.length} files scanned`);
