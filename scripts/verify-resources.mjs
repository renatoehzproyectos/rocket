#!/usr/bin/env node
// Verifies user-provided payloads in resources/wasm against config/resources.manifest.json.
// Usage: node scripts/verify-resources.mjs [dir]   (default: resources/wasm)   Exit 1 on any problem; 0 and "SKIP" if dir absent with --optional.
import { readFileSync, existsSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export function verify(dir, manifest) {
  const problems = [], whole = createHash("sha256");
  let total = 0;
  const sorted = [...manifest.parts].sort((a, b) => a.index - b.index);   // ORDER IS LOAD-BEARING
  for (const p of sorted) {
    const f = join(dir, p.file);
    if (!existsSync(f)) { problems.push(`missing ${p.file}`); continue; }
    const raw = readFileSync(f);
    if (raw.length !== p.gzBytes) problems.push(`${p.file}: size ${raw.length} != ${p.gzBytes}`);
    if (createHash("sha256").update(raw).digest("hex") !== p.gzSha256) problems.push(`${p.file}: sha256 mismatch`);
    let dec;
    try { dec = gunzipSync(raw); } catch (e) { problems.push(`${p.file}: not valid gzip (${e.message})`); continue; }
    if (dec.length !== p.rawBytes) problems.push(`${p.file}: decompressed ${dec.length} != ${p.rawBytes}`);
    if (p.index === 0 && dec.subarray(0, 8).toString("hex") !== manifest.magicFirstPart) problems.push("part 0 does not start with the wasm magic+version");
    whole.update(dec); total += dec.length;
  }
  if (!problems.length && whole.digest("hex") !== manifest.rawSha256Total) problems.push("concatenated payload hash mismatch");
  return { ok: problems.length === 0, problems, total };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = join(dirname(fileURLToPath(import.meta.url)), "..");
  const dir = process.argv.find((a, i) => i > 1 && !a.startsWith("--")) || join(root, "resources/wasm");
  const manifest = JSON.parse(readFileSync(join(root, "config/resources.manifest.json"), "utf8"));
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    if (process.argv.includes("--optional")) { console.log(`SKIP: ${dir} not present (payloads are user-provided)`); process.exit(0); }
    console.error(`${dir} not found. Place game.wasm.0.gz ... game.wasm.13.gz there (see docs/LEGAL.md).`); process.exit(1);
  }
  const r = verify(dir, manifest);
  if (r.ok) console.log(`OK: ${manifest.partCount} parts, ${r.total} bytes decompressed, hash matches`);
  else { console.error("FAILED:\n  " + r.problems.join("\n  ")); process.exit(1); }
}
