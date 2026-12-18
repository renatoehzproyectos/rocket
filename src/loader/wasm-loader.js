/* Multi-part gzip WASM loader.
 *
 * The game code is ONE .wasm file (~333 MB) split into N consecutive 24 MiB pieces, each gzip-compressed
 * (game.wasm.0.gz ... game.wasm.13.gz). The pieces are NOT independent modules: only their in-order
 * concatenation, decompressed, is a valid module. This loader:
 *   1. starts downloading all parts side by side (bounded by `maxConcurrent`), each held in memory as gzip,
 *   2. exposes ONE ReadableStream that decompresses part i only when the consumer (the WebAssembly compiler) pulls it,
 *      so peak memory is ~compressed total (~61 MB) instead of ~333 MB,
 *   3. re-downloads a whole part (never resumes mid-stream) on failure or short read, up to `maxAttempts` tries
 *      with exponential backoff, alternating between the primary URL and an optional mirror on odd attempts.
 *
 * Semantics are those of the original inline code in index.html (Module.instantiateWasm). Differences, all additive:
 *   - `maxConcurrent` (default: all parts, as the original) and `signal` (abort) were added;
 *   - a definitive 4xx (not 408/429) seen on BOTH origins is fatal at once instead of after ~30 s of useless retries.
 *
 * API:  const loader = createWasmLoader({ parts, fetch, DecompressionStream, onProgress, onPhase, mirror, ... })
 *       loader.stream            ReadableStream<Uint8Array> of the decompressed concatenation
 *       loader.failure()         first part error, or null (more informative than the compiler's generic stream error)
 *       loader.progress()        { received, expected }  compressed bytes
 *       loader.abort()           cancel downloads and the stream
 */
(function (root, factory) {
  "use strict";
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.UEWWasmLoader = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const HTML_REPLY = "the file server sent a web page instead of the game code (its daily request limit may be used up; it resets at 00:00 UTC)";
  const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const backoffMs = (attempt) => Math.min(8000, 500 << attempt);

  function createWasmLoader(opts) {
    if (!opts || !Array.isArray(opts.parts) || opts.parts.length === 0) throw new TypeError("createWasmLoader: `parts` must be a non-empty array of URLs");
    for (const p of opts.parts) if (typeof p !== "string" || !p) throw new TypeError("createWasmLoader: every part must be a non-empty string URL");
    const fetchFn = opts.fetch || (typeof fetch === "function" ? fetch.bind(globalThis) : null);
    const DS = opts.DecompressionStream || (typeof DecompressionStream === "function" ? DecompressionStream : null);
    if (!fetchFn) throw new Error("createWasmLoader: no fetch available");
    if (!DS) throw new Error("createWasmLoader: DecompressionStream('gzip') is not available in this browser");

    const maxAttempts = opts.maxAttempts || 6;
    const sleep = opts.sleep || defaultSleep;
    const mirror = opts.mirror || ((u) => u);
    const onProgress = opts.onProgress || (() => {});
    const onPhase = opts.onPhase || (() => {});
    const maxConcurrent = Math.max(1, opts.maxConcurrent || opts.parts.length);
    const abortController = new AbortController();
    if (opts.signal) opts.signal.addEventListener("abort", () => abortController.abort(), { once: true });

    let received = 0, expected = 0;
    const state = { received: () => received };

    const parts = opts.parts.map((name) => ({ name, buf: null, counted: false, done: false, error: null, wake: null }));
    const notify = (part) => { const w = part.wake; part.wake = null; if (w) w(); };

    async function loadPart(part) {
      for (let attempt = 0; ; attempt++) {
        let got = 0;                                   // counted into `received` this try; rolled back if it fails
        try {
          if (abortController.signal.aborted) throw Object.assign(new Error("aborted"), { fatal: true });
          const url = attempt % 2 ? mirror(part.name) : part.name;
          const response = await fetchFn(url, { signal: abortController.signal });
          if (!response.ok) {
            const retryable = response.status >= 500 || response.status === 408 || response.status === 429;
            if ((!retryable && attempt >= 1) || attempt >= maxAttempts - 1) {
              throw Object.assign(new Error(`HTTP ${response.status} for ${part.name}`), { fatal: !retryable && attempt >= 1 });
            }
            throw new Error("server error, retrying");
          }
          const type = (response.headers.get("Content-Type") || "");
          if (type.startsWith("text/html")) throw Object.assign(new Error(HTML_REPLY), { fatal: true });
          const len = Number(response.headers.get("Content-Length")) || 0;
          if (!part.counted) { part.counted = true; expected += len; }
          const reader = response.body.getReader();
          const chunks = [];
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            got += value.length; received += value.length; onProgress(received, expected);
            chunks.push(value);
          }
          if (len && got !== len) throw new Error(`short read for ${part.name} (${got} of ${len})`);
          const buf = new Uint8Array(got);
          let o = 0;
          for (const c of chunks) { buf.set(c, o); o += c.length; }
          part.buf = buf;
          return;
        } catch (error) {
          received -= got;                              // don't leave this failed try's bytes in the total
          if (error.fatal || attempt >= maxAttempts - 1 || abortController.signal.aborted) { part.error = error; return; }
          await sleep(backoffMs(attempt));
        }
      }
    }

    // bounded-concurrency start: at most maxConcurrent downloads in flight; the rest start as slots free up
    let nextToStart = 0, inFlight = 0;
    const pump = () => {
      while (inFlight < maxConcurrent && nextToStart < parts.length) {
        const part = parts[nextToStart++];
        inFlight++;
        loadPart(part).finally(() => { part.done = true; inFlight--; notify(part); pump(); });
      }
    };
    pump();

    const compressed = (part) => new ReadableStream({
      async pull(controller) {
        while (!part.done) await new Promise((resolve) => { part.wake = resolve; });
        if (part.error) throw part.error;
        const buf = part.buf; part.buf = null;           // release our reference once handed to the decompressor
        controller.enqueue(buf);
        controller.close();
      },
    }, { highWaterMark: 0 });

    let index = 0, current = null;
    const stream = new ReadableStream({
      async pull(controller) {
        try {
          for (;;) {
            if (!current) {
              if (index >= parts.length) { onPhase("compiling"); controller.close(); return; }
              current = compressed(parts[index++]).pipeThrough(new DS("gzip")).getReader();
            }
            const { done, value } = await current.read();
            if (!done) { controller.enqueue(value); return; }
            current = null;
          }
        } catch (error) { controller.error(error); }
      },
      cancel() { abortController.abort(); },
    }, { highWaterMark: 0 });

    return {
      stream,
      parts,
      failure: () => { const p = parts.find((x) => x.error); return p ? p.error : null; },
      progress: () => ({ received, expected }),
      abort: () => abortController.abort(),
    };
  }

  return { createWasmLoader, backoffMs, HTML_REPLY };
});
