/**
 * Beat analysis, entirely on this device: mono 44.1 kHz samples in, kick / mid /
 * snare / hats hits and envelopes plus a tempo out. Pure maths with no browser
 * APIs, so the worker and the Node tests run the same code.
 *
 * The thresholds, windows and frame grids are tuned values. Changing one moves
 * every hit in every song, so compare results on real music before doing it.
 */
import type { BeatAnalysis, BeatBand, BeatHit } from "../hooks/useBeatSync";

export const SAMPLE_RATE = 44100;
const TEMPO_RATE = 22050;
const TEMPO_HOP = 512;
const TEMPO_FFT = 2048;
const MELS = 128;
// Songs are processed in windows with context on both sides, which bounds memory.
const WINDOW = 30 * SAMPLE_RATE;
const GUARD = 2 * SAMPLE_RATE;
const RISE_RATE = 200;

type Section = readonly [b0: number, b1: number, b2: number, a1: number, a2: number, z0: number, z1: number];
interface Peaks { preMax: number; postMax: number; preAvg: number; postAvg: number; delta: number; wait: number }
interface BandSpec { name: keyof BeatAnalysis["bands"]; rate: number; hop: number; fft: number; peaks: Peaks | null; sections: readonly Section[] }

// Each filter is a 4th-order Butterworth bandpass as second-order sections,
// followed by the section's steady-state start values.
const BANDS: readonly BandSpec[] = [
  { name: "kick", rate: 8000, hop: 46, fft: 372, // 40–150 Hz
    peaks: { preMax: 17, postMax: 17, preAvg: 17, postAvg: 28, delta: 0.15, wait: 26 },
    sections: [
      [3.1178174853659024e-06, 6.235634970731805e-06, 3.1178174853659024e-06, -1.8924544206858027, 0.8993907353353605, 0.0017948499177670536, -0.0016139577060325606],
      [1, 2, 1, -1.945853837381006, 0.9476806110177873, 3.935127109463163, -3.7291495949553917],
      [1, -2, 1, -1.9371141123437208, 0.9498398687764275, -3.9369250771984152, 3.9369250771984152],
      [1, -2, 1, -1.984462515162973, 0.9855032293071293, 0, 0],
    ] },
  { name: "mid", rate: 16000, hop: 93, fft: 743, peaks: null, // 120–2000 Hz
    sections: [
      [0.008309982691127602, 0.016619965382255204, 0.008309982691127602, -0.9484485738798909, 0.25628310901016993, 0.09966987977116207, -0.01936343217119854],
      [1, 2, 1, -1.1496260679976469, 0.610217763700228, 0.8297692413080551, -0.464251298552343],
      [1, -2, 1, -1.9073689878581281, 0.9099741290109066, -0.9377491037703446, 0.9377491037703446],
      [1, -2, 1, -1.9652666957100668, 0.9675121260470934, 0, 0],
    ] },
  { name: "snare", rate: 16000, hop: 93, fft: 743, // 150–4000 Hz
    peaks: { preMax: 3, postMax: 3, preAvg: 3, postAvg: 5, delta: 0.12, wait: 12 },
    sections: [
      [0.08335050932345967, 0.16670101864691933, 0.08335050932345967, -0.05424231773744955, 0.04529393813320283, 0.25306187367703664, 0.06811306766059184],
      [1, 2, 1, -0.011517551090805628, 0.4668688278662585, 0.5882094271946835, -0.09526471774490541],
      [1, -2, 1, -1.8890316761436468, 0.8926732944450642, -0.9246218101951799, 0.9246218101951799],
      [1, -2, 1, -1.9543301881240949, 0.957779437844658, 0, 0],
    ] },
  { name: "hats", rate: 44100, hop: 128, fft: 1024, // 4–16 kHz
    peaks: { preMax: 1, postMax: 1, preAvg: 3, postAvg: 3, delta: 0.05, wait: 3 },
    sections: [
      [0.12270262522778105, 0.2454052504555621, 0.12270262522778105, 0.559331070855129, 0.1536970230559295, 0.16381369207939292, 0.07866592020072033],
      [1, -2, 1, -0.9707019326574226, 0.2888634898988936, -0.2865163173071739, 0.2865163173071739],
      [1, 2, 1, 1.0352274196004037, 0.6268063190336608, 0, 0],
      [1, -2, 1, -1.4341358998776406, 0.7184507165033879, 0, 0],
    ] },
];

// A kick needs real low-frequency energy, and the kick band must dominate the
// full spectrum during its attack. This rejects breaths, vocals and bass notes.
const KICK_MIN_RMS = 0.03;
const KICK_MIN_SHARE = 0.65;
const KICK_SHARE_FRAMES = 7;

/* ---------------------------------- FFT ---------------------------------- */

type Transform = (re: Float64Array, im: Float64Array) => void;

/** In-place forward FFT for power-of-two sizes of 4 and up. */
function radix2(size: number): Transform {
  const cos = new Float64Array(size / 2), sin = new Float64Array(size / 2), swap = new Uint32Array(size);
  for (let i = 0; i < size / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / size); sin[i] = -Math.sin(2 * Math.PI * i / size); }
  for (let i = 1, j = 0; i < size; i++) {
    let bit = size >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit; swap[i] = j;
  }
  return (re, im) => {
    for (let i = 1; i < size; i++) {
      const j = swap[i]!;
      if (i < j) { const r = re[i]!, m = im[i]!; re[i] = re[j]!; im[i] = im[j]!; re[j] = r; im[j] = m; }
    }
    // The first two stages need no multiplications.
    for (let i = 0; i < size; i += 4) {
      const r0 = re[i]! + re[i + 1]!, r1 = re[i]! - re[i + 1]!, r2 = re[i + 2]! + re[i + 3]!, r3 = re[i + 2]! - re[i + 3]!;
      const m0 = im[i]! + im[i + 1]!, m1 = im[i]! - im[i + 1]!, m2 = im[i + 2]! + im[i + 3]!, m3 = im[i + 2]! - im[i + 3]!;
      re[i] = r0 + r2; im[i] = m0 + m2; re[i + 2] = r0 - r2; im[i + 2] = m0 - m2;
      re[i + 1] = r1 + m3; im[i + 1] = m1 - r3; re[i + 3] = r1 - m3; im[i + 3] = m1 + r3;
    }
    for (let half = 4, step = size >> 3; half < size; half <<= 1, step >>= 1) {
      for (let start = 0; start < size; start += half << 1) {
        for (let k = 0, t = 0; k < half; k++, t += step) {
          const a = start + k, b = a + half, c = cos[t]!, s = sin[t]!;
          const r = re[b]! * c - im[b]! * s, m = re[b]! * s + im[b]! * c;
          re[b] = re[a]! - r; im[b] = im[a]! - m; re[a] = re[a]! + r; im[a] = im[a]! + m;
        }
      }
    }
  };
}

/** Forward FFT for any size; other sizes use Bluestein's algorithm. */
export function createFft(size: number): Transform {
  if ((size & (size - 1)) === 0) return radix2(size);
  let padded = 1; while (padded < 2 * size - 1) padded <<= 1;
  const fft = radix2(padded), wr = new Float64Array(size), wi = new Float64Array(size);
  const br = new Float64Array(padded), bi = new Float64Array(padded), ar = new Float64Array(padded), ai = new Float64Array(padded);
  for (let i = 0; i < size; i++) {
    const angle = Math.PI * ((i * i) % (2 * size)) / size;
    wr[i] = Math.cos(angle); wi[i] = -Math.sin(angle);
    br[i] = wr[i]!; bi[i] = -wi[i]!;
    if (i) { br[padded - i] = wr[i]!; bi[padded - i] = -wi[i]!; }
  }
  fft(br, bi);
  return (re, im) => {
    ar.fill(0); ai.fill(0);
    for (let i = 0; i < size; i++) { ar[i] = re[i]! * wr[i]! - im[i]! * wi[i]!; ai[i] = re[i]! * wi[i]! + im[i]! * wr[i]!; }
    fft(ar, ai);
    // Swapping real and imaginary parts turns the forward transform into the inverse.
    for (let i = 0; i < padded; i++) {
      const r = ar[i]! * br[i]! - ai[i]! * bi[i]!, m = ar[i]! * bi[i]! + ai[i]! * br[i]!;
      ar[i] = m; ai[i] = r;
    }
    fft(ar, ai);
    for (let i = 0; i < size; i++) {
      const r = ai[i]! / padded, m = ar[i]! / padded;
      re[i] = r * wr[i]! - m * wi[i]!; im[i] = r * wi[i]! + m * wr[i]!;
    }
  };
}

function hann(size: number): Float64Array {
  return Float64Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size));
}

/* ------------------------------- Resampling ------------------------------- */

const resamplers = new Map<number, { up: number; down: number; taps: number; table: Float32Array }>();

function bessel0(x: number): number {
  let sum = 1, term = 1;
  for (let k = 1; k < 40; k++) { term *= (x / (2 * k)) ** 2; sum += term; }
  return sum;
}

/** Windowed-sinc conversion from 44.1 kHz down to `rate`. */
function resample(y: Float32Array, rate: number): Float32Array {
  if (rate === SAMPLE_RATE) return y;
  let plan = resamplers.get(rate);
  if (!plan) {
    let a = SAMPLE_RATE, b = rate; while (b) [a, b] = [b, a % b];
    const up = rate / a, down = SAMPLE_RATE / a, ratio = SAMPLE_RATE / rate;
    const half = Math.ceil(34 * ratio), taps = 2 * half, cutoff = 0.925 / ratio, beta = 8;
    const table = new Float32Array(up * taps);
    for (let phase = 0; phase < up; phase++) {
      let sum = 0;
      for (let k = 0; k < taps; k++) {
        const x = k - half + 1 - phase / up, edge = x / half;
        const sinc = x === 0 ? 1 : Math.sin(Math.PI * cutoff * x) / (Math.PI * cutoff * x);
        const value = Math.abs(edge) >= 1 ? 0 : sinc * bessel0(beta * Math.sqrt(1 - edge * edge));
        table[phase * taps + k] = value; sum += value;
      }
      for (let k = 0; k < taps; k++) table[phase * taps + k]! /= sum;
    }
    plan = { up, down, taps, table };
    resamplers.set(rate, plan);
  }
  const { up, down, taps, table } = plan, out = new Float32Array(Math.ceil(y.length * rate / SAMPLE_RATE));
  for (let i = 0; i < out.length; i++) {
    const position = i * down, base = Math.floor(position / up) - taps / 2 + 1, row = (position % up) * taps;
    let sum = 0;
    for (let k = Math.max(0, -base), end = Math.min(taps, y.length - base); k < end; k++) sum += y[base + k]! * table[row + k]!;
    out[i] = sum;
  }
  return out;
}

/* -------------------------------- Filtering ------------------------------- */

/** Zero-phase bandpass: forward, then backward, with odd edge extension. */
function bandpass(y: Float32Array, sections: readonly Section[]): Float32Array {
  const edge = 27, n = y.length;
  if (n <= edge) return new Float32Array(n);
  const x = new Float64Array(n + 2 * edge);
  x.set(y, edge);
  for (let i = 0; i < edge; i++) {
    x[i] = 2 * y[0]! - y[edge - i]!;
    x[n + edge + i] = 2 * y[n - 1]! - y[n - 2 - i]!;
  }
  for (let pass = 0; pass < 2; pass++) {
    const scale = x[0]!;
    for (const [b0, b1, b2, a1, a2, s0, s1] of sections) {
      let z0 = s0 * scale, z1 = s1 * scale;
      for (let i = 0; i < x.length; i++) {
        const input = x[i]!, output = b0 * input + z0;
        z0 = b1 * input - a1 * output + z1; z1 = b2 * input - a2 * output;
        x[i] = output;
      }
    }
    x.reverse();
  }
  return Float32Array.from(x.subarray(edge, edge + n));
}

/* ----------------------------- Frame features ----------------------------- */

const hzToMel = (hz: number) => hz < 1000 ? hz * 3 / 200 : 15 + Math.log(hz / 1000) * 27 / Math.log(6.4);
const melToHz = (mel: number) => mel < 15 ? mel * 200 / 3 : 1000 * Math.exp((mel - 15) * Math.log(6.4) / 27);

function melFilters(rate: number, size: number): { first: number; weights: Float64Array }[] {
  const top = hzToMel(rate / 2), bins = 1 + (size >> 1);
  const edges = Array.from({ length: MELS + 2 }, (_, i) => melToHz(top * i / (MELS + 1)));
  return Array.from({ length: MELS }, (_, m) => {
    const [low, centre, high] = [edges[m]!, edges[m + 1]!, edges[m + 2]!], weights: number[] = [];
    let first = 0;
    for (let bin = 0; bin < bins; bin++) {
      const hz = bin * rate / size, value = Math.min((hz - low) / (centre - low), (high - hz) / (high - centre));
      if (value <= 0) { if (weights.length) break; continue; }
      if (!weights.length) first = bin;
      weights.push(value * 2 / (high - low));
    }
    return { first, weights: Float64Array.from(weights) };
  });
}

/** How much the mel spectrum rises at each frame: the onset envelope. */
function createOnset(rate: number, size: number, hop: number, median: boolean): (y: Float32Array) => Float32Array {
  const fft = createFft(size), window = hann(size), filters = melFilters(rate, size), bins = 1 + (size >> 1);
  const re = new Float64Array(size), im = new Float64Array(size), pa = new Float64Array(bins), pb = new Float64Array(bins);
  const rises = new Float32Array(MELS);
  return y => {
    const frames = 1 + Math.floor(y.length / hop), db = new Float32Array(frames * MELS);
    let peak = -Infinity;
    const load = (target: Float64Array, frame: number) => {
      const base = frame * hop - (size >> 1);
      for (let i = 0; i < size; i++) target[i] = (y[base + i] ?? 0) * window[i]!;
    };
    const store = (power: Float64Array, frame: number) => {
      for (let m = 0; m < MELS; m++) {
        const { first, weights } = filters[m]!;
        let sum = 0;
        for (let i = 0; i < weights.length; i++) sum += weights[i]! * power[first + i]!;
        const value = 10 * Math.log10(Math.max(1e-10, sum));
        db[frame * MELS + m] = value; if (value > peak) peak = value;
      }
    };
    // Two real frames share one complex transform.
    for (let frame = 0; frame < frames; frame += 2) {
      load(re, frame);
      if (frame + 1 < frames) load(im, frame + 1); else im.fill(0);
      fft(re, im);
      for (let k = 0; k < bins; k++) {
        const j = k ? size - k : 0, r = re[k]!, i = im[k]!, rj = re[j]!, ij = im[j]!;
        pa[k] = ((r + rj) ** 2 + (i - ij) ** 2) / 4; pb[k] = ((i + ij) ** 2 + (rj - r) ** 2) / 4;
      }
      store(pa, frame);
      if (frame + 1 < frames) store(pb, frame + 1);
    }
    const floor = peak - 80, out = new Float32Array(frames), shift = Math.floor(size / (2 * hop));
    for (let frame = 1; frame + shift < frames; frame++) {
      let sum = 0;
      for (let m = 0, now = frame * MELS, before = now - MELS; m < MELS; m++) {
        const rise = Math.max(0, Math.max(floor, db[now + m]!) - Math.max(floor, db[before + m]!));
        rises[m] = rise; sum += rise;
      }
      if (median) { rises.sort(); out[frame + shift] = (rises[MELS / 2 - 1]! + rises[MELS / 2]!) / 2; }
      else out[frame + shift] = sum / MELS;
    }
    return out;
  };
}

function squares(y: Float32Array): Float64Array {
  const total = new Float64Array(y.length + 1);
  for (let i = 0; i < y.length; i++) total[i + 1] = total[i]! + y[i]! * y[i]!;
  return total;
}

function frameRms(y: Float32Array, size: number, hop: number): Float32Array {
  const total = squares(y), out = new Float32Array(1 + Math.floor(y.length / hop));
  for (let i = 0; i < out.length; i++) {
    const start = i * hop - (size >> 1);
    out[i] = Math.sqrt(Math.max(0, total[Math.min(y.length, start + size)]! - total[Math.max(0, start)]!) / size);
  }
  return out;
}

/** 10 ms loudness of the kick band at 200 Hz, used only to place each onset. */
function riseEnvelope(y: Float32Array, rate: number): Float32Array {
  const total = squares(y), radius = Math.round(rate * 0.005), out = new Float32Array(1 + Math.floor(y.length / rate * RISE_RATE));
  for (let i = 0; i < out.length; i++) {
    const centre = Math.round(i * rate / RISE_RATE), left = Math.max(0, centre - radius), right = Math.min(y.length, centre + radius + 1);
    out[i] = Math.sqrt(Math.max(0, total[right]! - total[left]!) / Math.max(1, right - left));
  }
  return out;
}

/* ------------------------------ Hit detection ------------------------------ */

/** Scale to 0–1 against the 98th percentile, so one loud peak cannot flatten a song. */
function normalize(values: Float32Array): Float32Array {
  const sorted = Float32Array.from(values).sort(), at = (sorted.length - 1) * 0.98, low = Math.floor(at);
  const ceiling = sorted[low]! + (sorted[Math.min(sorted.length - 1, low + 1)]! - sorted[low]!) * (at - low);
  const scale = Math.max(ceiling, 1e-6);
  return values.map(v => Math.max(0, Math.min(1, v / scale)));
}

export function pickPeaks(x: Float32Array, { preMax, postMax, preAvg, postAvg, delta, wait }: Peaks): number[] {
  const peaks: number[] = [];
  for (let n = 0; n < x.length; n++) {
    const value = x[n]!;
    let isPeak = true;
    for (let i = Math.max(0, n - preMax), end = Math.min(x.length, n + postMax); i < end; i++) if (x[i]! > value) { isPeak = false; break; }
    if (!isPeak) continue;
    const start = Math.max(0, n - preAvg), end = Math.min(x.length, n + postAvg);
    let sum = 0;
    for (let i = start; i < end; i++) sum += x[i]!;
    if (value < sum / (end - start) + delta) continue;
    peaks.push(n); n += wait;
  }
  return peaks;
}

/** Positive slope of an envelope. */
function slope(values: Float32Array): Float32Array {
  const last = values.length - 1;
  if (last < 1) return values;
  return values.map((_, i) => Math.max(0, i === 0 ? values[1]! - values[0]! : i === last ? values[last]! - values[last - 1]! : (values[i + 1]! - values[i - 1]!) / 2));
}

/** Move each accepted kick onto the steepest part of its own attack. */
function placeKicks(hits: BeatHit[], rises: Float32Array): BeatHit[] {
  const placed: BeatHit[] = [];
  for (const hit of hits) {
    const from = Math.max(0, Math.floor((hit.time - 0.08) * RISE_RATE)), to = Math.min(rises.length, Math.ceil((hit.time + 0.02) * RISE_RATE) + 1);
    let best = -1;
    for (let i = from; i < to; i++) if (rises[i]! > (best < 0 ? 0 : rises[best]!)) best = i;
    if (best < 0) { placed.push(hit); continue; }
    const moved = { time: best / RISE_RATE, strength: hit.strength }, previous = placed[placed.length - 1];
    if (previous && moved.time - previous.time < 0.09) { if (moved.strength > previous.strength) placed[placed.length - 1] = moved; }
    else placed.push(moved);
  }
  return placed;
}

function pool(values: Float32Array, factor: number, mode: "max" | "mean"): number[] {
  if (factor <= 1 || values.length < factor) return Array.from(values);
  return Array.from({ length: Math.floor(values.length / factor) }, (_, i) => {
    let result = mode === "max" ? -Infinity : 0;
    for (let k = i * factor; k < (i + 1) * factor; k++) result = mode === "max" ? Math.max(result, values[k]!) : result + values[k]!;
    return mode === "max" ? result : result / factor;
  });
}

interface Envelopes { onset: Float32Array; rms: Float32Array; broad: Float32Array | null; rise: Float32Array | null }

function finishBand({ rate, hop, peaks }: BandSpec, { onset, rms, broad, rise }: Envelopes): BeatBand {
  const strength = normalize(onset), frameRate = rate / hop;
  let hits: BeatHit[] = [];
  if (peaks) {
    let frames = pickPeaks(strength, peaks);
    if (!frames.length) frames = pickPeaks(strength, { ...peaks, delta: Math.max(0.03, peaks.delta / 2) });
    if (broad) frames = frames.filter(frame => {
      if (rms[frame]! < KICK_MIN_RMS) return false;
      for (let i = frame; i < Math.min(rms.length, frame + KICK_SHARE_FRAMES); i++) if (rms[i]! / Math.max(broad[i]!, 1e-9) >= KICK_MIN_SHARE) return true;
      return false;
    });
    hits = frames.map(frame => ({ time: frame / frameRate, strength: strength[frame]! }));
  }
  // Fast attack, slow release: the glow lands on the beat, then breathes out.
  const smooth = normalize(rms), attack = 1 - Math.exp(-1 / (frameRate * 0.01)), release = 1 - Math.exp(-1 / (frameRate * 0.15));
  let level = smooth[0] ?? 0;
  for (let i = 0; i < smooth.length; i++) { level += (smooth[i]! - level) * (smooth[i]! > level ? attack : release); smooth[i] = level; }
  const factor = Math.max(1, Math.round(frameRate / 60)), fps = frameRate / factor, rises = rise && slope(rise);
  return {
    hits: rises ? placeKicks(hits, rises) : hits,
    pulse_envelope: rises ? { fps: RISE_RATE, values: Array.from(normalize(rises)) } : { fps, values: pool(strength, factor, "max") },
    ambient_envelope: { fps, values: pool(smooth, factor, "mean") },
  };
}

/** Strongest repeating period of the onset envelope, leaning toward 120 BPM. */
function estimateTempo(onset: Float32Array): number {
  const length = 384, half = length / 2, size = 1024, fft = createFft(size), window = hann(length);
  const first = onset[0] ?? 0, last = onset[onset.length - 1] ?? 0;
  const at = (i: number) => i < 0 ? first * (i + half) / half : i < onset.length ? onset[i]! : last * (half - 1 - (i - onset.length)) / half;
  const mean = new Float64Array(length), re = new Float64Array(size), im = new Float64Array(size);
  for (let frame = 0; frame < onset.length; frame += 2) {
    const pair = frame + 1 < onset.length;
    re.fill(0); im.fill(0);
    for (let i = 0; i < length; i++) { re[i] = at(frame - half + i) * window[i]!; if (pair) im[i] = at(frame + 1 - half + i) * window[i]!; }
    fft(re, im);
    // Each frame's power spectrum is real and even, so one more transform
    // returns both autocorrelations at once.
    const powers = Array.from({ length: size }, (_, k) => {
      const j = (size - k) % size;
      return [((re[k]! + re[j]!) ** 2 + (im[k]! - im[j]!) ** 2) / 4, ((im[k]! + im[j]!) ** 2 + (re[j]! - re[k]!) ** 2) / 4] as const;
    });
    powers.forEach(([a, b], k) => { re[k] = a; im[k] = b; });
    fft(re, im);
    for (const part of pair ? [re, im] : [re]) {
      const scale = part[0]! / size > 1e-12 ? part[0]! : size;
      for (let lag = 0; lag < length; lag++) mean[lag]! += part[lag]! / scale / onset.length;
    }
  }
  let best = 120, score = -Infinity;
  for (let lag = 1; lag < length; lag++) {
    const bpm = 60 * TEMPO_RATE / (TEMPO_HOP * lag);
    if (bpm >= 320) continue;
    const value = Math.log1p(1e6 * Math.max(0, mean[lag]!)) - 0.5 * Math.log2(bpm / 120) ** 2;
    if (value > score) { score = value; best = bpm; }
  }
  return best;
}

/* ---------------------------------- Song ---------------------------------- */

/** Analyze a whole song. `samples` is mono 44.1 kHz audio; any loudness works. */
export function analyzeBeats(samples: Float32Array, onProgress?: (fraction: number) => void): BeatAnalysis {
  const total = samples.length, duration = total / SAMPLE_RATE;
  if (!total) throw new Error("This audio file has no sound in it.");
  let peak = 0;
  for (let i = 0; i < total; i++) { const value = Math.abs(samples[i]!); if (value > peak) peak = value; }
  const gain = peak > 0 ? 1 / peak : 1;
  const count = (rate: number, hop: number) => 1 + Math.floor(Math.round(duration * rate) / hop);

  const bands = BANDS.map(spec => {
    const frames = count(spec.rate, spec.hop), kick = spec.name === "kick";
    const envelopes: Envelopes = {
      onset: new Float32Array(frames), rms: new Float32Array(frames),
      broad: kick ? new Float32Array(frames) : null, rise: kick ? new Float32Array(1 + Math.floor(duration * RISE_RATE)) : null,
    };
    return { spec, envelopes, onsetOf: createOnset(spec.rate, spec.fft, spec.hop, false) };
  });
  const tempo = new Float32Array(count(TEMPO_RATE, TEMPO_HOP)), tempoOnset = createOnset(TEMPO_RATE, TEMPO_FFT, TEMPO_HOP, true);

  for (let start = 0; start < total; start += WINDOW) {
    const end = Math.min(start + WINDOW, total), from = Math.max(0, start - GUARD), isLast = end >= total;
    const block = samples.slice(from, Math.min(total, end + GUARD));
    for (let i = 0; i < block.length; i++) block[i]! *= gain;
    const byRate = new Map<number, Float32Array>();
    const at = (rate: number) => { let y = byRate.get(rate); if (!y) byRate.set(rate, y = resample(block, rate)); return y; };
    // Trim each block onto the whole song's frame grid, then copy only the
    // frames centred inside this window. Every frame is written exactly once.
    const grid = (rate: number, hop: number, frames: number) => {
      const origin = Math.round(from * rate / SAMPLE_RATE), trim = (hop - origin % hop) % hop, base = (origin + trim) / hop;
      const first = Math.ceil(Math.round(start * rate / SAMPLE_RATE) / hop), stop = isLast ? frames : Math.ceil(Math.round(end * rate / SAMPLE_RATE) / hop);
      return { origin, trim, copy: (source: Float32Array, target: Float32Array) => {
        const head = Math.max(0, first - base), tail = Math.min(source.length, stop - base);
        if (tail > head) target.set(source.subarray(head, tail), base + head);
      } };
    };
    for (const { spec, envelopes, onsetOf } of bands) {
      const { origin, trim, copy } = grid(spec.rate, spec.hop, envelopes.onset.length);
      const raw = at(spec.rate), y = bandpass(raw, spec.sections).subarray(trim);
      copy(onsetOf(y), envelopes.onset);
      copy(frameRms(y, spec.fft, spec.hop), envelopes.rms);
      if (envelopes.broad) copy(frameRms(raw.subarray(trim), spec.fft, spec.hop), envelopes.broad);
      if (envelopes.rise) {
        const local = riseEnvelope(y, spec.rate), offset = (origin + trim) / spec.rate;
        const stop = Math.min(envelopes.rise.length, Math.ceil(end / SAMPLE_RATE * RISE_RATE) + (isLast ? 1 : 0));
        for (let i = Math.ceil(start / SAMPLE_RATE * RISE_RATE); i < stop; i++) {
          const x = Math.max(0, Math.min(local.length - 1, (i / RISE_RATE - offset) * RISE_RATE)), low = Math.floor(x);
          envelopes.rise[i] = local[low]! + ((local[low + 1] ?? local[low]!) - local[low]!) * (x - low);
        }
      }
    }
    const { trim, copy } = grid(TEMPO_RATE, TEMPO_HOP, tempo.length);
    copy(tempoOnset(at(TEMPO_RATE).subarray(trim)), tempo);
    onProgress?.(end / total);
  }

  const result = Object.fromEntries(bands.map(({ spec, envelopes }) => [spec.name, finishBand(spec, envelopes)]));
  return { duration_seconds: duration, bpm: estimateTempo(tempo), bands: result as unknown as BeatAnalysis["bands"] };
}
