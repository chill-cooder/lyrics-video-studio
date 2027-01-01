/**
 * Kick-pulse luminance-swing check (dev-only, zero deps) — the permanent
 * regression gate for the "motion never changes brightness" rule.
 *
 * Renders the real Apple-style ambient pipeline (headless Chrome over CDP,
 * see measure-ambient.mjs) along a REAL song's
 * precomputed beat tracks (fixture from analyze-song.mjs, loaded via
 * /dev/ambient-lab?beats=...), sampling frame-average luminance at 60 fps.
 *
 * IMPORTANT — what is measured and why:
 *
 * The rotating-square design has an ORGANIC brightness floor: the copies
 * sweep the artwork's large dark regions across the frame as they rotate,
 * so frame-mean luminance wobbles by PERCENT SCALE with no beat reaction at
 * all (measured on one song: ~6% worst 250ms window with reaction=0).
 * An absolute "under 1%" bar is therefore not achievable by any kick-reaction
 * fix — the bar would be set by the base motion, not by the pulse. Instead
 * this check is a DIFFERENTIAL gate: every sampled frame is rendered TWICE
 * at the same t (kick pulse ON vs pulse OFF — everything else identical) and
 * the metric is the swing of the DIFFERENCE series d(t) = luma_on - luma_off,
 * i.e. exactly the brightness the kick pulse itself injects on top of
 * organic motion. That is the "disco light" component, in isolation.
 *
 * Assertions:
 *   1. PULSE contribution: worst 250ms-window swing of d(t) over kick spans
 *      must stay under --threshold (default 1%).
 *   2. VOCALS-ONLY span (kick-free intro): pulse contribution must be
 *      near-zero (default bar 0.2%) — proves no kick-correlated flicker can
 *      fire where the (v6-gated) analysis says there are no kicks.
 *   3. ORGANIC floor (pulse-off series): reported, and fails only above a
 *      deliberately loose --organic-threshold (default 10%) to catch gross
 *      base-motion regressions. It is poster-dependent by nature.
 *
 * The fast in-page luminance probe (canvas -> 128x72 -> Rec.709 gamma-
 * encoded luma) is cross-validated each run against full-viewport PNG
 * screenshots decoded in Node, so numbers stay comparable to frame-by-frame
 * analyses of real recordings.
 *
 * Run this after EVERY change to kick reaction (see AGENTS.md).
 *
 * Usage: node scripts/check-kick-luminance.mjs [--label name]
 *        [--pulse <n>]            kickPulseAmount override (default: shipped)
 *        [--reaction <n>]          reaction override (0 isolates pure motion)
 *        [--threshold <pct>]       pulse-contribution fail bar (default 1)
 *        [--vocals-threshold <pct>] vocals bar (default 0.2)
 *        [--organic-threshold <pct>] organic-floor guard (default 10)
 *        [--vocals <t0:t1>]       vocals-only span (default 0:13.5)
 *        [--vocals-only]           skip kick spans (floor diagnostics)
 *        [--section <t0:t1>]       restrict kick spans to hits inside [t0,t1]
 *        [--owner <0-3>]           further restrict to hits owned by copy
 *                                  <i> (sticky round-robin over the
 *                                  time-sorted valid hits — the same
 *                                  ownership rule as ambientBeatTracks).
 *                                  Use with --pulse to test each copy's
 *                                  turn as owner individually.
 *        [--out <dir>]             results dir (default scripts/kick-luminance-check)
 *        [--no-assert]             measure only, always exit 0 (for sweeps)
 *        [--dump-series]           include full sample series in the JSON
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

const OUT_DIR = path.resolve(argOf("--out", path.join(__dirname, "kick-luminance-check")));
const LABEL = argOf("--label", "run");
const BASE = "http://localhost:3000/dev/ambient-lab";
const BEATS_URL = argOf("--beats", "/dev-beats/song.json");
const LAB_URL =
  `${BASE}?posterFile=/dev-posters/poster3.jpg&renderer=apple&paused=1&beats=${encodeURIComponent(BEATS_URL)}`;
const CHROME =
  process.env.CHROME_PATH ??
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const DEBUG_PORT = 9229;
const READY_TIMEOUT_MS = 120000;

// Sampling grid. 60 fps matches AMBIENT_TRACK_FPS and the real app's rAF
// cadence, well above the 4 fps minimum the rule needs.
const FPS = 60;
const SPAN_SEC = 2.0;
const NUM_SPANS = 8;
// ~250ms metric window (15 frames at 60 fps), sliding by 1 frame.
const WINDOW_SEC = 0.25;

const PULSE_OVERRIDE = argOf("--pulse", null);
const REACTION_OVERRIDE = argOf("--reaction", null);
const VOCALS_ONLY = process.argv.includes("--vocals-only");
const DUMP_SERIES = process.argv.includes("--dump-series");
const ORGANIC_THRESHOLD_PCT = Number(argOf("--organic-threshold", 10));
const THRESHOLD_PCT = Number(argOf("--threshold", 1));
const VOCALS_THRESHOLD_PCT = Number(argOf("--vocals-threshold", 0.2));
const NO_ASSERT = process.argv.includes("--no-assert");
const parseRange = (s, fallback) => {
  if (!s) return fallback;
  const [a, b] = s.split(":").map(Number);
  if (!isFinite(a) || !isFinite(b) || b <= a) throw new Error(`bad range "${s}"`);
  return [a, b];
};
const VOCALS_RANGE = parseRange(argOf("--vocals", null), [0, 13.5]);
const SECTION = parseRange(argOf("--section", null), null);
const OWNER_ARG = argOf("--owner", null);
const OWNER =
  OWNER_ARG !== null && /^[0-3]$/.test(OWNER_ARG) ? Number(OWNER_ARG) : null;
if (OWNER_ARG !== null && OWNER === null) {
  throw new Error(`bad --owner "${OWNER_ARG}" — must be 0, 1, 2 or 3`);
}

// ---------------------------------------------------------------------------
// PNG decode + luma stats (screenshot cross-validation path).
// ---------------------------------------------------------------------------

const srgbToLinear = (c) =>
  c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);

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

/** Frame stats of a decoded screenshot. luma709 = Rec.709 gamma-encoded
 * luma (what frame-luminance analysis tools measure); oklabL for reference. */
function frameStats({ width: w, height: h, channels, data }) {
  const n = w * h;
  let lumaSum = 0;
  let okLSum = 0;
  const lin = new Float64Array(256);
  for (let i = 0; i < 256; i++) lin[i] = srgbToLinear(i / 255);
  for (let y = 0; y < h; y++) {
    const rowOff = y * w * channels;
    // Full-resolution luma is overkill for a mean; sample every pixel but
    // skip the OKLab path cost by computing it on a 4x-subgrid.
    for (let x = 0; x < w; x++) {
      const i = rowOff + x * channels;
      const r8 = data[i], g8 = data[i + 1], b8 = data[i + 2];
      lumaSum += 0.2126 * r8 + 0.7152 * g8 + 0.0722 * b8;
      if ((x & 3) === 0 && (y & 3) === 0) {
        const lr = lin[r8], lg = lin[g8], lb = lin[b8];
        const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
        const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
        const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
        okLSum += 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
      }
    }
  }
  const sub = Math.ceil(w / 4) * Math.ceil(h / 4);
  return {
    luma709: lumaSum / (n * 255),
    oklabL: okLSum / sub,
  };
}

// ---------------------------------------------------------------------------
// CDP client.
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

async function fetchJson(url, tries = 60) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch {
      /* chrome not up yet */
    }
    await sleep(250);
  }
  throw new Error(`could not reach ${url}`);
}

// ---------------------------------------------------------------------------
// Metric: per-window peak-to-peak swing of the frame-mean luminance.
//
// Absolute swing uses the rendered series (organic motion + pulse). The
// differential swing uses d(t) = luma_pulseOn - luma_pulseOff at identical
// t — the pulse's OWN brightness contribution, immune to the organic floor —
// expressed relative to the window's mean frame luminance.
// ---------------------------------------------------------------------------

function worstWindowSwing(samples, windowSec, key = "luma") {
  const w = Math.max(2, Math.round(windowSec * FPS));
  let worst = null;
  for (let i = 0; i + w <= samples.length; i++) {
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    for (let j = i; j < i + w; j++) {
      const v = samples[j][key];
      if (v < min) min = v;
      if (v > max) max = v;
      sum += v;
    }
    const mean = sum / w;
    const swing = mean > 0 ? (max - min) / mean : 0;
    if (!worst || swing > worst.swingPct / 100) {
      worst = {
        swingPct: swing * 100,
        t: samples[i].t,
        lumaMin: min,
        lumaMax: max,
        lumaMean: mean,
      };
    }
  }
  return worst;
}

function worstWindowDiff(samples, windowSec) {
  const w = Math.max(2, Math.round(windowSec * FPS));
  let worst = null;
  for (let i = 0; i + w <= samples.length; i++) {
    let dMin = Infinity;
    let dMax = -Infinity;
    let dSum = 0;
    let meanSum = 0;
    for (let j = i; j < i + w; j++) {
      const d = samples[j].luma - samples[j].luma0;
      if (d < dMin) dMin = d;
      if (d > dMax) dMax = d;
      dSum += d;
      meanSum += samples[j].luma;
    }
    const meanLuma = meanSum / w;
    const swing = meanLuma > 0 ? (dMax - dMin) / meanLuma : 0;
    if (!worst || swing > worst.swingPct / 100) {
      worst = {
        swingPct: swing * 100,
        t: samples[i].t,
        dMin,
        dMax,
        dMean: dSum / w,
        lumaMean: meanLuma,
      };
    }
  }
  return worst;
}

// ---------------------------------------------------------------------------
// Main.
// ---------------------------------------------------------------------------

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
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
      "--window-size=1280,720",
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  try {
    const targets = await fetchJson(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
    const page = targets.find((t) => t.type === "page");
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve);
      ws.addEventListener("error", reject);
    });
    const cdp = new Cdp(ws);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });

    console.log(`loading ${LAB_URL}`);
    await cdp.send("Page.navigate", { url: LAB_URL });
    await cdp.waitEvent("Page.loadEventFired", 60000);
    const start = Date.now();
    for (;;) {
      const ready = await cdp.evaluate(
        "!!window.__labReady && !!window.__appleRenderer && !!window.__beatTracks"
      );
      if (ready) break;
      if (Date.now() - start > READY_TIMEOUT_MS) {
        throw new Error(
          "lab never became ready (needs __labReady, __appleRenderer AND __beatTracks — was the beats fixture generated via analyze-song.mjs?)"
        );
      }
      await sleep(400);
    }
    await sleep(600);

    // Shipped look/reaction params from the page itself (settings memo over
    // DEFAULT_AMBIENT_SETTINGS) — the check always measures shipped values.
    const info = await cdp.evaluate("window.__labInfo()");
    const beatsMeta = await cdp.evaluate(
      "({ duration: window.__beatTracks.duration, kickHits: window.__beatTracks.kickHits.length })"
    );
    const kickPulseAmount = PULSE_OVERRIDE !== null ? Number(PULSE_OVERRIDE) : info.kickPulseAmount;
    const reaction = REACTION_OVERRIDE !== null ? Number(REACTION_OVERRIDE) : info.reaction;
    console.log(
      `beats: ${beatsMeta.kickHits} kick hits over ${beatsMeta.duration.toFixed(1)}s; ` +
        `shipped params: sat=${info.sat} dark=${info.dark} hue=${info.hue} twist=${info.twistA} ` +
        `res=${info.res} iters=${info.iters ?? 6} reaction=${info.reaction} pulse=${info.kickPulseAmount}` +
        (PULSE_OVERRIDE !== null ? ` (pulse OVERRIDDEN to ${kickPulseAmount})` : "") +
        (REACTION_OVERRIDE !== null ? ` (reaction OVERRIDDEN to ${reaction})` : "")
    );

    const renderParams = {
      saturation: info.sat,
      darkness: info.dark,
      hueShift: info.hue,
      twistAngle: info.twistA,
      twistRadius: info.twistR,
      resolutionLongEdge: info.res,
      blurIterations: info.iters ?? 6,
      blobScale: info.blob,
      motionSpeed: info.speed,
      reaction,
      kickPulseAmount,
      lookaheadMs: info.lookaheadMs ?? 50,
    };

    // In-page probe: for each t, render the frame TWICE — once with the
    // kick pulse amount under test, once with pulse 0 — sampling the beat
    // tracks at t + lookahead exactly like the live app's frame loop, then
    // read frame-mean luma off the WebGL canvas before compositing. The
    // pair {luma, luma0} at identical t isolates the pulse's contribution
    // from the organic motion floor.
    const samplerExpr = `
      (function () {
        const P = ${JSON.stringify(renderParams)};
        const cv = document.createElement("canvas");
        cv.width = 128; cv.height = 72;
        const ctx = cv.getContext("2d", { willReadFrequently: true });
        const src = document.querySelector('[data-ambient-renderer="apple"] canvas');
        const sample = window.__beatTracks.sample;
        const renderer = window.__appleRenderer;
        const probe = function () {
          ctx.drawImage(src, 0, 0, 128, 72);
          const d = ctx.getImageData(0, 0, 128, 72).data;
          let sum = 0;
          const n = 128 * 72;
          for (let i = 0; i < d.length; i += 4) {
            sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
          }
          return sum / (n * 255);
        };
        const render = function (t, pulse) {
          const s = sample(t + P.lookaheadMs / 1000);
          renderer.render({
            t: t,
            kickPhaseByOwner: s.kickPhaseByOwner,
            driftPhase: s.driftPhase,
            rms: s.rms,
            hat: s.hat,
            kickPulseByOwner: s.kickPulseByOwner,
            kickPulseAmount: pulse,
            reaction: P.reaction,
            saturation: P.saturation,
            darkness: P.darkness,
            hueShift: P.hueShift,
            twistAngle: P.twistAngle,
            twistRadius: P.twistRadius,
            resolutionLongEdge: P.resolutionLongEdge,
            blurIterations: P.blurIterations,
            blobScale: P.blobScale,
            motionSpeed: P.motionSpeed,
          });
        };
        return function (t0, t1) {
          const step = 1 / ${FPS};
          const n = Math.max(1, Math.round((t1 - t0) / step));
          const out = new Array(n);
          for (let k = 0; k < n; k++) {
            const t = t0 + k * step;
            render(t, P.kickPulseAmount);
            const luma = probe();
            const onPixels = ctx.getImageData(0, 0, 128, 72).data;
            render(t, 0);
            const luma0 = probe();
            const offPixels = ctx.getImageData(0, 0, 128, 72).data;
            let pixelDeltaMax = 0;
            for (let j = 0; j < onPixels.length; j++) pixelDeltaMax = Math.max(pixelDeltaMax, Math.abs(onPixels[j] - offPixels[j]));
            out[k] = { t: t, luma: luma, luma0: luma0, pixelDeltaMax };
          }
          return out;
        };
      })()`;
    await cdp.evaluate(`window.__sampler = ${samplerExpr}`);
    const sampleRange = async (t0, t1) => {
      // Chunk long ranges so a single evaluate can't stall the protocol.
      const out = [];
      const CHUNK = 4; // seconds
      for (let a = t0; a < t1; a += CHUNK) {
        const b = Math.min(t1, a + CHUNK);
        const part = await cdp.evaluate(`window.__sampler(${a}, ${b})`);
        out.push(...part);
      }
      return out;
    };

    // Kick spans: 8 x 2s, spread evenly across the (section/owner-filtered)
    // kick hits, each starting 0.5s before its anchor hit. Ownership uses
    // the SAME sticky round-robin as ambientBeatTracks: keep the previous
    // hit's owner while it is inside the pulse settle window (attack 0.04s
    // + decay 0.18s), then advance (owner + 1) % 4.
    const kickHits = await cdp.evaluate(
      "window.__beatTracks.kickHits.map(function (h) { return { time: h.time, strength: h.strength }; })"
    );
    const validHits = kickHits
      .filter((h) => isFinite(h.time) && h.time >= 0)
      .sort((a, b) => a.time - b.time);
    const PULSE_SETTLE_S = 0.22;
    const ownerByHit = new Array(validHits.length);
    {
      let owner = 3;
      const lastHitTimeByOwner = [-Infinity, -Infinity, -Infinity, -Infinity];
      for (let i = 0; i < validHits.length; i++) {
        const t = validHits[i].time;
        if (!(t - lastHitTimeByOwner[owner] < PULSE_SETTLE_S)) {
          owner = (owner + 1) % 4;
        }
        ownerByHit[i] = owner;
        lastHitTimeByOwner[owner] = t;
      }
    }
    const inSection = (h) =>
      !SECTION || (h.time >= SECTION[0] && h.time <= SECTION[1]);
    const hits = validHits.filter(
      (h, idx) => inSection(h) && (OWNER === null || ownerByHit[idx] === OWNER)
    );
    if (!hits.length && !VOCALS_ONLY) {
      throw new Error(
        OWNER === null
          ? "no kick hits in the selected section"
          : `no kick hits owned by copy ${OWNER} in the selected section`
      );
    }
    const spans = [];
    for (let i = 0; i < (VOCALS_ONLY ? 0 : NUM_SPANS); i++) {
      const anchor = hits[Math.min(hits.length - 1, Math.floor(((i + 0.5) / NUM_SPANS) * hits.length))];
      spans.push([Math.max(0, anchor.time - 0.5), Math.min(beatsMeta.duration, anchor.time - 0.5 + SPAN_SEC)]);
    }
    const [vocalsT0, vocalsT1] = VOCALS_RANGE;

    const results = {
      label: LABEL,
      generatedAt: new Date().toISOString(),
      params: {
        ...renderParams,
        pulseThresholdPct: THRESHOLD_PCT,
        vocalsThresholdPct: VOCALS_THRESHOLD_PCT,
        organicThresholdPct: ORGANIC_THRESHOLD_PCT,
        fps: FPS,
        windowSec: WINDOW_SEC,
        vocalsRange: VOCALS_RANGE,
        section: SECTION,
        owner: OWNER,
        kickHits: beatsMeta.kickHits,
        durationSec: beatsMeta.duration,
      },
      spans: [],
    };

    // 1) kick spans (skipped in --vocals-only floor diagnostics)
    let worstKick = { swingPct: 0, t: 0, lumaMin: 0, lumaMax: 0, lumaMean: 0 };
    let worstKickDiff = { swingPct: 0, t: 0 };
    let worstOrganic = { swingPct: 0, t: 0 };
    if (!VOCALS_ONLY) {
    for (const [a, b] of spans) {
      const samples = await sampleRange(a, b);
      const abs = worstWindowSwing(samples, WINDOW_SEC, "luma");
      const diff = worstWindowDiff(samples, WINDOW_SEC);
      const org = worstWindowSwing(samples, WINDOW_SEC, "luma0");
      if (DUMP_SERIES) results.spans.push({ t0: a, t1: b, abs, diff, organic: org, series: samples });
      else results.spans.push({ t0: a, t1: b, abs, diff, organic: org });
      if (abs.swingPct > worstKick.swingPct) worstKick = abs;
      if (diff.swingPct > worstKickDiff.swingPct) worstKickDiff = diff;
      if (org.swingPct > worstOrganic.swingPct) worstOrganic = org;
      console.log(
        `kick span ${a.toFixed(1)}-${b.toFixed(1)}s: pulse contribution ${diff.swingPct.toFixed(2)}% (d ${diff.dMin.toFixed(4)} -> ${diff.dMax.toFixed(4)})  ` +
          `absolute ${abs.swingPct.toFixed(2)}%  pulse-off floor ${org.swingPct.toFixed(2)}%`
      );
    }
    console.log(
      `WORST PULSE CONTRIBUTION: ${worstKickDiff.swingPct.toFixed(2)}% (at t=${worstKickDiff.t.toFixed(2)}s) — bar ${THRESHOLD_PCT}%`
    );
    console.log(
      `worst absolute (pulse on): ${worstKick.swingPct.toFixed(2)}%   worst organic floor (pulse off): ${worstOrganic.swingPct.toFixed(2)}% — guard ${ORGANIC_THRESHOLD_PCT}%`
    );
    }

    // 2) vocals-only span: the pulse contribution must be near-zero where
    //    the gated analysis reports no kicks; the organic floor is reported.
    const vocalsSamples = await sampleRange(vocalsT0, vocalsT1);
    const worstVocalsDiff = worstWindowDiff(vocalsSamples, WINDOW_SEC);
    const worstVocalsOrganic = worstWindowSwing(vocalsSamples, WINDOW_SEC, "luma0");
    if (DUMP_SERIES) results.vocalsSeries = vocalsSamples;
    results.vocals = {
      t0: vocalsT0,
      t1: vocalsT1,
      diff: worstVocalsDiff,
      organic: worstVocalsOrganic,
    };
    console.log(
      `vocals-only ${vocalsT0}-${vocalsT1}s: pulse contribution ${worstVocalsDiff.swingPct.toFixed(3)}% (bar ${VOCALS_THRESHOLD_PCT}%)  organic floor ${worstVocalsOrganic.swingPct.toFixed(2)}%`
    );

    // 3) cross-validate the in-page probe against full-viewport screenshots
    //    at the worst kick window center, a random kick point, and mid-vocals.
    const crossPoints = VOCALS_ONLY
      ? [vocalsT0 + 0.3 * (vocalsT1 - vocalsT0), vocalsT0 + 0.7 * (vocalsT1 - vocalsT0)]
      : [
          worstKick.t + WINDOW_SEC / 2,
          spans[3][0] + 0.7,
          vocalsT0 + 0.5 * (vocalsT1 - vocalsT0),
        ];
    results.crossValidation = [];
    for (const t of crossPoints) {
      const pair = (await cdp.evaluate(
        `window.__sampler(${t}, ${t + 1 / FPS})`
      ))[0];
      // The sampler's last render at this t is the pulse-off frame, which is
      // what the canvas (and therefore the screenshot) now holds.
      const probeLuma = pair.luma0;
      const shot = await cdp.send("Page.captureScreenshot", { format: "png" });
      const png = Buffer.from(shot.data, "base64");
      const stats = frameStats(decodePng(png));
      const relDiff = Math.abs(stats.luma709 - probeLuma) / stats.luma709;
      results.crossValidation.push({ t, probeLuma, screenshotLuma709: stats.luma709, oklabL: stats.oklabL, relDiff });
      console.log(
        `cross-check t=${t.toFixed(2)}s: probe ${probeLuma.toFixed(4)} vs screenshot ${stats.luma709.toFixed(4)} (OKLab L ${stats.oklabL.toFixed(4)}) — rel diff ${(relDiff * 100).toFixed(2)}%`
      );
      if (relDiff > 0.005) {
        throw new Error(
          `in-page probe disagrees with screenshot by ${(relDiff * 100).toFixed(2)}% (>0.5%) — fast path not faithful, aborting`
        );
      }
    }

    // 4) verdict
    const pulsePass = VOCALS_ONLY ? true : worstKickDiff.swingPct < THRESHOLD_PCT;
    const vocalsPass = worstVocalsDiff.swingPct < VOCALS_THRESHOLD_PCT;
    const organicPass =
      (VOCALS_ONLY ? worstVocalsOrganic.swingPct : worstOrganic.swingPct) < ORGANIC_THRESHOLD_PCT;
    results.verdict = {
      worstPulseContributionPct: worstKickDiff.swingPct,
      worstAbsolutePct: worstKick.swingPct,
      worstOrganicFloorPct: VOCALS_ONLY ? worstVocalsOrganic.swingPct : worstOrganic.swingPct,
      worstVocalsPulsePct: worstVocalsDiff.swingPct,
      worstVocalsOrganicPct: worstVocalsOrganic.swingPct,
      pulsePass,
      vocalsPass,
      organicPass,
      pass: pulsePass && vocalsPass && organicPass,
    };
    results.summary =
      `pulse=${kickPulseAmount} reaction=${reaction}  ` +
      `pulseContribution=${VOCALS_ONLY ? "skipped" : `${worstKickDiff.swingPct.toFixed(2)}% (bar ${THRESHOLD_PCT}%)`}  ` +
      `absolute=${VOCALS_ONLY ? "skipped" : `${worstKick.swingPct.toFixed(2)}%`}  ` +
      `organicFloor=${(VOCALS_ONLY ? worstVocalsOrganic.swingPct : worstOrganic.swingPct).toFixed(2)}% (guard ${ORGANIC_THRESHOLD_PCT}%)  ` +
      `vocalsPulse=${worstVocalsDiff.swingPct.toFixed(3)}% (bar ${VOCALS_THRESHOLD_PCT}%)`;

    writeFileSync(path.join(OUT_DIR, `${LABEL}.json`), JSON.stringify(results, null, 2));
    console.log(`\n[${LABEL}] ${results.verdict.pass ? "PASS" : "FAIL"} — ${results.summary}`);
    console.log(`wrote ${path.join(OUT_DIR, `${LABEL}.json`)}`);
    if (!NO_ASSERT && !results.verdict.pass) process.exitCode = 1;
  } finally {
    chrome.kill();
    await sleep(500);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
