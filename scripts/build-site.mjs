#!/usr/bin/env node
// Produces dist/ = exactly what a static host must serve: index.html, src/, build/game.js (nothing else).
// Used by Vercel (vercel.json) and any other static host. Run: npm run build:site
import { rmSync, mkdirSync, cpSync, existsSync, readdirSync, statSync } from "node:fs";
import { join, dirname, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
execFileSync(process.execPath, [join(root, "scripts/build-game.mjs"), "--verify"], { stdio: "inherit" });
const dist = join(root, "dist");
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "build"), { recursive: true });
cpSync(join(root, "index.html"), join(dist, "index.html"));
cpSync(join(root, "src"), join(dist, "src"), { recursive: true });
cpSync(join(root, "build/game.js"), join(dist, "build/game.js"));

// safety net: never ship payload-like files
const FORBIDDEN = new Set([".wasm", ".gz", ".bin", ".exe", ".dll"]);
const walk = (d) => readdirSync(d).flatMap((n) => { const f = join(d, n); return statSync(f).isDirectory() ? walk(f) : [f]; });
const files = walk(dist);
const bad = files.filter((f) => FORBIDDEN.has(extname(f)));
if (bad.length || !existsSync(join(dist, "index.html"))) { console.error("dist/ invalid:", bad); process.exit(1); }
console.log(`dist/ ready: ${files.length} files`);
