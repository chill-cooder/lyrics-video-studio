/**
 * Phase-1 measurement driver for the ambient background (dev-only, zero deps).
 *
 * Drives a headless Chrome over CDP against the running Next dev server,
 * loads /dev/ambient-lab with per-config query params, screenshots the
 * frozen background, decodes the PNG locally, and computes OKLab stats
 * (mean L, mean chroma, chroma-weighted mean hue, mean hex, 3x3 grid of
 * mean L/C). Also converts the brief's reference hexes to OKLab.
 *
 * Usage: node scripts/measure-ambient.mjs [--out dir] [--base url]
 *          [--suite legacy|apple|all|custom] [--q "sat=1.75&res=256"]
 *          [--cfg "name|query"]...
 * --q appends extra params to every suite query; --cfg adds an explicit
 * single-config run (repeatable; use --suite custom to run only those).
 * Assumes the dev server is already serving `--base`.
 */

import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const argOf = (flag, fallback) => {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const allOf = (flag) => {
  const out = [];
  for (let i = 0; i < process.argv.length - 1; i++) {
    if (process.argv[i] === flag) out.push(process.argv[i + 1]);
  }
  return out;
};
const OUT_DIR = path.resolve(argOf("--out", path.join(__dirname, "ambient-lab-out")));
const SUITE = argOf("--suite", "all"); // legacy | apple | all | custom
const EXTRA_Q = argOf("--q", "");
const CUSTOM = allOf("--cfg").map((c) => {
  const sep = c.indexOf("|");
  return { poster: c.slice(0, sep), name: c.slice(0, sep), query: c.slice(sep + 1) };
});
const BASE = argOf("--base", "http://localhost:3000/dev/ambient-lab");
const CHROME =
  process.env.CHROME_PATH ??
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const DEBUG_PORT = 9223;
const READY_TIMEOUT_MS = 120000;

// ---------------------------------------------------------------------------
// OKLab (same math as the app) for the reference hexes.
// ---------------------------------------------------------------------------

const srgbToLinear = (c) =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);

function hexToOklab(hex) {
  const v = hex.replace("#", "");
  const r = srgbToLinear(parseInt(v.slice(0, 2), 16) / 255);
  const g = srgbToLinear(parseInt(v.slice(2, 4), 16) / 255);
  const b = srgbToLinear(parseInt(v.slice(4, 6), 16) / 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { L, C: Math.hypot(A, B), hueDeg: ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360 };
}

const REFERENCES = {
  poster1: {
    apple: { hex: "#1c1a18", ...hexToOklab("#1c1a18") },
    mine: { hex: "#551c10", ...hexToOklab("#551c10") },
  },
  poster2: {
    appleTop: { hex: "#94480a", ...hexToOklab("#94480a") },
    appleBottom: { hex: "#1c1a18", ...hexToOklab("#1c1a18") },
    mine: { hex: "#b56a18", ...hexToOklab("#b56a18") },
  },
  poster3: {
    appleTopLeft: { hex: "#4a1c1a", ...hexToOklab("#4a1c1a") },
    appleLower: { hex: "#201410", ...hexToOklab("#201410") },
    mineCenter: { hex: "#8f2018", ...hexToOklab("#8f2018") },
    mineTopRight: { hex: "#93350f", ...hexToOklab("#93350f") },
  },
};

// ---------------------------------------------------------------------------
// Minimal PNG decoder (enough for Chrome screenshots: 8-bit, color type 2 or
// 6, non-interlaced).
// ---------------------------------------------------------------------------

function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error("not a PNG");
  let off = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("ascii", off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (bitDepth !== 8) throw new Error(`unsupported bit depth ${bitDepth}`);
      if (data[12] !== 0) throw new Error("interlaced PNG unsupported");
    } else if (type === "IDAT") {
      idat.push(data);
    } else if (type === "IEND") {
      break;
    }
    off += 12 + len;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : null;
  if (!channels) throw new Error(`unsupported color type ${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(width * height * channels);
  let pos = 0;
  const paeth = (a, b, c) => {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
  };
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    for (let x = 0; x < stride; x++) {
      const i = y * stride + x;
      const left = x >= channels ? out[i - channels] : 0;
      const up = y > 0 ? out[i - stride] : 0;
      const ul = y > 0 && x >= channels ? out[i - stride - channels] : 0;
      let v = raw[pos++];
      switch (filter) {
        case 0: break;
        case 1: v += left; break;
        case 2: v += up; break;
        case 3: v += (left + up) >> 1; break;
        case 4: v += paeth(left, up, ul); break;
        default: throw new Error(`bad filter ${filter}`);
      }
      out[i] = v & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

// ---------------------------------------------------------------------------
// OKLab stats over decoded pixels.
// ---------------------------------------------------------------------------

function computeStats({ width: w, height: h, channels, data }) {
  const bpp = channels;
  const n = w * h;
  let sumL = 0, sumA = 0, sumB = 0, sumC = 0, sumR = 0, sumG = 0, sumBc = 0;
  const gridL = new Float64Array(9);
  const gridC = new Float64Array(9);
  const gridN = new Float64Array(9);
  const lin = new Float64Array(256);
  for (let i = 0; i < 256; i++) lin[i] = srgbToLinear(i / 255);

  for (let y = 0; y < h; y++) {
    const gy = Math.min(2, Math.floor((y / h) * 3));
    const rowOff = y * w * bpp;
    for (let x = 0; x < w; x++) {
      const i = rowOff + x * bpp;
      const r8 = data[i], g8 = data[i + 1], b8 = data[i + 2];
      sumR += r8; sumG += g8; sumBc += b8;
      const lr = lin[r8], lg = lin[g8], lb = lin[b8];
      const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
      const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
      const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
      const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
      const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
      const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
      const C = Math.hypot(A, B);
      sumL += L; sumA += A; sumB += B; sumC += C;
      const gx = Math.min(2, Math.floor((x / w) * 3));
      const cell = gy * 3 + gx;
      gridL[cell] += L;
      gridC[cell] += C;
      gridN[cell] += 1;
    }
  }
  const hex2 = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, "0");
  return {
    meanL: sumL / n,
    meanChroma: sumC / n,
    meanHueDeg: ((Math.atan2(sumB, sumA) * 180) / Math.PI + 360) % 360,
    meanHex: `#${hex2(sumR / n)}${hex2(sumG / n)}${hex2(sumBc / n)}`,
    gridL: Array.from(gridL, (v, i) => v / gridN[i]),
    gridC: Array.from(gridC, (v, i) => v / gridN[i]),
  };
}

// ---------------------------------------------------------------------------
// CDP client over WebSocket (Node >=22 built-in WebSocket).
// ---------------------------------------------------------------------------

class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = [];
    ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.data ?? ""})`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.listeners) fn(msg);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  waitEvent(method, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.listeners = this.listeners.filter((f) => f !== fn);
        reject(new Error(`timeout waiting for ${method}`));
      }, timeoutMs);
      const fn = (msg) => {
        if (msg.method !== method) return;
        clearTimeout(timer);
        this.listeners = this.listeners.filter((f) => f !== fn);
        resolve(msg.params);
      };
      this.listeners.push(fn);
    });
  }
  async evaluate(expression, { awaitPromise = false } = {}) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise,
    });
    if (res.exceptionDetails) {
      throw new Error(`page eval failed: ${JSON.stringify(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text)}`);
    }
    return res.result.value;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, tries = 50) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      /* chrome not up yet */
    }
    await sleep(200);
  }
  throw new Error(`could not reach ${url}`);
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const posters = ["1", "2", "3"];
  const configs = [];
  if (SUITE === "legacy" || SUITE === "all") {
    for (const p of posters) {
      configs.push({ poster: p, name: `poster${p}-all`, query: `poster=${p}&layers=all` });
      configs.push({ poster: p, name: `poster${p}-wash`, query: `poster=${p}&layers=wash` });
      configs.push({ poster: p, name: `poster${p}-field`, query: `poster=${p}&layers=field` });
      configs.push({ poster: p, name: `poster${p}-wash-noexposure`, query: `poster=${p}&layers=wash&exposure=0` });
      configs.push({ poster: p, name: `poster${p}-wash-nochroma`, query: `poster=${p}&layers=wash&chroma=0` });
    }
  }
  if (SUITE === "apple" || SUITE === "all") {
    for (const p of posters) {
      configs.push({ poster: p, name: `poster${p}-apple`, query: `poster=${p}&renderer=apple` });
      // Tuning fallback: if the default 2.75x saturation reads neon, the
      // lower-sat numbers tell us where the reference chroma sits.
      configs.push({ poster: p, name: `poster${p}-apple-sat150`, query: `poster=${p}&renderer=apple&sat=1.5` });
      configs.push({ poster: p, name: `poster${p}-apple-sat100`, query: `poster=${p}&renderer=apple&sat=1` });
    }
  }
  if (SUITE === "custom") {
    configs.push(...CUSTOM);
  }
  if (EXTRA_Q) {
    for (const c of configs) c.query += `&${EXTRA_Q}`;
  }

  console.log("launching headless chrome…");
  const chrome = spawn(
    CHROME,
    [
      "--headless=new",
      `--remote-debugging-port=${DEBUG_PORT}`,
      `--user-data-dir=${path.join(OUT_DIR, "chrome-profile")}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--force-color-profile=srgb",
      "--force-device-scale-factor=1",
      "--hide-scrollbars",
      `--window-size=1280,720`,
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  try {
    const targets = await fetchJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
    const page = targets.find((t) => t.type === "page");
    if (!page) throw new Error("no page target");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });
    const cdp = new Cdp(ws);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    // Force an exact 16:9 content viewport: --window-size includes window
    // chrome in headless=new, so the raw window came out 1264x625.
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });

    const results = { generatedAt: new Date().toISOString(), viewport: "1280x720", references: REFERENCES, runs: [], rawPosters: {} };
    const seenPosters = new Set();

    for (const cfg of configs) {
      const url = `${BASE}?${cfg.query}`;
      process.stdout.write(`[${cfg.name}] loading ${url} … `);
      await cdp.send("Page.navigate", { url });
      await cdp.waitEvent("Page.loadEventFired", 60000);

      const start = Date.now();
      for (;;) {
        const ready = await cdp.evaluate("!!window.__labReady");
        if (ready) break;
        if (Date.now() - start > READY_TIMEOUT_MS) throw new Error(`[${cfg.name}] lab never became ready`);
        await sleep(400);
      }
      const waited = ((Date.now() - start) / 1000).toFixed(1);
      await sleep(250); // let the final field render + compositing settle

      const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
      const png = Buffer.from(shot.data, "base64");
      writeFileSync(path.join(OUT_DIR, `${cfg.name}.png`), png);
      const stats = computeStats(decodePng(png));

      const info = await cdp.evaluate("window.__labInfo()");
      if (!seenPosters.has(cfg.poster)) {
        seenPosters.add(cfg.poster);
        results.rawPosters[cfg.poster] = await cdp.evaluate("window.__labRawStats()");
      }

      results.runs.push({ config: cfg, info, stats });
      console.log(
        `ready in ${waited}s | L=${stats.meanL.toFixed(3)} C=${stats.meanChroma.toFixed(3)} hue=${stats.meanHueDeg.toFixed(0)}° ${stats.meanHex}`
      );
    }

    writeFileSync(path.join(OUT_DIR, "results.json"), JSON.stringify(results, null, 2));
    console.log(`\nwrote ${OUT_DIR}\\results.json`);
  } finally {
    chrome.kill();
    await sleep(500);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
