#!/usr/bin/env node
// Zero-dependency static dev server. The game needs a cross-origin-isolated page (SharedArrayBuffer/threads),
// so every response carries COOP/COEP headers. Serves the repo root; resources/ holds user-provided payloads.
// Usage: node scripts/dev-server.mjs [port]     Then open http://localhost:8080/?wasmbase=/resources/wasm
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { join, normalize, extname, dirname, sep } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".json": "application/json", ".css": "text/css",
  ".png": "image/png", ".mp4": "video/mp4", ".woff2": "font/woff2", ".ico": "image/x-icon", ".gz": "application/gzip", ".wasm": "application/wasm" };
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

export function resolvePath(urlPath) {          // returns an absolute path inside root, or null (path traversal / bad encoding)
  let p;
  try { p = decodeURIComponent(urlPath.split("?")[0]); } catch { return null; }
  if (p.includes("\0")) return null;
  const abs = normalize(join(root, p === "/" ? "index.html" : p));
  return abs === root || abs.startsWith(root + sep) ? abs : null;
}

export function createDevServer() {
  return createServer((req, res) => {
    const file = resolvePath(req.url || "/");
    const headers = { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "Cross-Origin-Resource-Policy": "cross-origin", "Access-Control-Allow-Origin": "*" };
    let st; try { st = file && statSync(file); } catch { st = null; }
    if (!st || !st.isFile()) { res.writeHead(404, headers); return res.end("not found"); }
    res.writeHead(200, { ...headers, "Content-Type": TYPES[extname(file)] || "application/octet-stream", "Content-Length": st.size, "Cache-Control": "no-store" });
    createReadStream(file).on("error", () => res.destroy()).pipe(res);
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.argv[2]) || 8080;
  createDevServer().listen(port, () => console.log(`http://localhost:${port}/  (run 'npm run build' first; payloads in resources/)`));
}
