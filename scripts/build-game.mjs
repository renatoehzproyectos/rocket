#!/usr/bin/env node
// Assembles build/game.js (the Emscripten glue) = vendor head + src/host/*.js (the runtime's --pre-js files) + vendor tail.
// The order is the one the original build used. With --verify the output hash must equal config/provenance.json's glue hash.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

export const GLUE_PARTS = [
  "vendor/emscripten/game-head.js", "src/host/uew_files.js", "src/host/uew_save.js",
  "src/host/uew_debug.js", "src/host/uew_wisp.js", "vendor/emscripten/game-tail.js",
];
export function assemble(root) { return GLUE_PARTS.map((p) => readFileSync(join(root, p))).reduce((a, b) => Buffer.concat([a, b])); }
export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const glue = assemble(root);
  const expected = JSON.parse(readFileSync(join(root, "config/provenance.json"), "utf8")).glueSha256;
  if (expected && sha256(glue) !== expected) { console.error(`glue differs from the recorded original (${sha256(glue)} != ${expected}); edit config/provenance.json if intentional`); if (process.argv.includes("--verify")) process.exit(1); }
  mkdirSync(join(root, "build"), { recursive: true });
  writeFileSync(join(root, "build/game.js"), glue);
  console.log(`build/game.js ${glue.length} bytes sha256 ${sha256(glue)}`);
}
