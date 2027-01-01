/**
 * Apple-style ambient background renderer (WebGL2).
 *
 * Default: normalized artwork texture masses following deterministic paths. The previous four rotating artwork copies, orbit and center
 * twist remain available via flowMode="drift". Both use the same approved
 * pre-blend reaction, high-precision grading and device-pixel dither.
 *
 * render(t, params) is a PURE function of time: every angle is omega × t
 * (plus precomputed beat-phase scalars), never accumulated per frame. Seek,
 * scrub, and offline MP4 export therefore all produce identical frames.
 */

import { sampleAmbientFlow, type AmbientFlowOptions } from "./ambientFlow";
import { allocatePreviewGpuSourceId, markPreviewGpu, markPreviewGpuSubmission, previewPerfEnabled, type PreviewGpuSubmission } from "./previewPerf";
import { prepareArtworkSource, artworkHueMapping, prepareCoverStatisticsSource, type CoverStatisticsSource } from "./ambientArtworkSource";
import { COVER_STATISTICS_MODEL, coverChromaLimit, halfFloatValue, measureCanonicalField, resolveCoverStatisticsColor, type CanonicalFieldStatistics, type CoverStatisticsModel } from "./ambientCoverStatistics";
import type { AmbientColorPipeline } from "./ambientSettings";
import { BACKGROUND_BLUR_SPREAD, BACKGROUND_GRAIN_GLSL, BACKGROUND_GRAIN_SIZE, backgroundGrainPixels } from "./backgroundSmoothing";

// Rotation speeds in rad/s, back-to-front copy order.
export const APPLE_ROTATION_SPEEDS = [0.09, -0.24, -0.18, 0.12];
// Copy sizes as a fraction of the frame's LONGER side.
export const APPLE_COPY_SCALES = [1.25, 0.8, 0.5, 0.25];
// The two small copies orbit the frame center on this radius (× longer side).
export const APPLE_ORBIT_RADIUS = 0.25;
// Orbit angle = this ratio × the copy's own rotation angle.
export const APPLE_ORBIT_RATIO = 0.75;
// Rest-phase offsets (radians) for the two orbiting copies' starting angles,
// back-to-front copy order (entries 0-1 unused: those copies never orbit).
// Motion dynamics (speeds, radii, direction) are untouched: a constant phase
// is exactly equivalent to starting each copy's orbit clock at a different
// time. Without this, both copies start stacked at +x (orbit angle 0) and
// the frozen t=0 composition — every paused/lab view — collapses into a
// single diagonal. Copy 2 starts top, copy 3 starts left (L-arrangement:
// asymmetric, sizes differ, and their counter-rotation separates them more).
export const APPLE_ORBIT_PHASE = [0, 0, Math.PI / 2, Math.PI];
// The smallest copy's orbit center is offset by this (× longer side) in x and y.
export const APPLE_SMALL_COPY_CENTER_OFFSET = 0.05;
export interface AppleAmbientFrameParams extends AmbientFlowOptions {
  /** Canonical timeline time in seconds. Angles = omega × driftPhase(t). */
  t: number;
  /** Compatibility fields; beat-driven motion is disabled. */
  kickPhaseByOwner: [number, number, number, number];
  driftPhase: number;
  rms: number;
  hat: number;
  reaction: number;
  // --- look constants (exposed via AmbientControls) ---
  saturation: number;
  darkness: number;
  /** OKLab hue rotation in radians. Positive rotates toward red
   *  (newHue = oldHue - hueShift); 0 is the poster's own hue. */
  hueShift: number;
  twistAngle: number;
  twistRadius: number;
  resolutionLongEdge: number;
  /** Artwork-copy size multiplier (× COPY_SCALES). 1.0 = authored sizes. */
  blobScale: number;
  /** Base rotation-speed multiplier. */
  motionSpeed: number;
  flowMode?: "flow" | "drift";
  colorPipeline?: AmbientColorPipeline;
  /** Proof-stage opt-in. Zero retains the accepted original flow. */
  appearanceStage?: number;
  smoothness?: number;
  vibrance?: number;
  palette?: string[];
  /** Kick envelope, applied per region before normalized mixing and blur. */
  kickPulseByOwner: [number, number, number, number];
  /** Master kick-pulse amount, 0 = no reaction (pure additive switch). */
  kickPulseAmount: number;
  reactionDarkness?: number;
  expansionAmount?: number;
  exaggerateBeat?: boolean;
  showReactionDifference?: boolean;
  ditherStrength?: number;
  ditherOff?: boolean;
  /** Dev-only override for the dual-Kawase chain depth (ambient-lab tuning). */
  blurIterations?: number;
  /** Dev-only: stop after this pipeline stage and blit it raw to the canvas. */
  debugStage?: "layers" | "twist" | "blur";
}

export interface AppleAmbientRenderer {
  render(params: AppleAmbientFrameParams): void;
  setSize(cssWidth: number, cssHeight: number, dpr: number): void;
  dispose(): void;
  readonly ok: boolean;
  debugPalette?(params: AppleAmbientFrameParams): string[];
  debugGpu?(): string;
  /** Proof-only: resolve available asynchronous timers without drawing or waiting on the GPU. */
  debugPollGpuTimers?(): { sourceId: number; timerSupported: boolean; pendingSubmissionIds: number[] };
  debugFlow?(params: AppleAmbientFrameParams): ReturnType<typeof sampleAmbientFlow>;
  /** Debug-only GPU readback of the shared per-source reaction, before blending. */
  debugRegionReaction?(darkness?: number): Record<string, unknown>;
  /** Dev-only: after a render, read back row-band means of each pipeline
   *  target {A: layers, B: twist, C: blurred}. Used by the ambient-lab
   *  harness to attribute brightness loss to a pass. */
  debugStats?(): Record<string, number[]> | null;
  /** Dev-only: draw the raw uploaded artwork texture straight to the canvas. */
  debugDrawTexture?(): void;
  /** Dev-only: blit an intermediate render target straight to the canvas. */
  debugDrawRt?(name: "A" | "B" | "C" | string): void;
  debugCoverStatistics?(): Record<string, unknown>;
  /** Explicit proof readback of the cached canonical float field only. */
  debugCanonicalField?(): { width: number; height: number; rgb: number[] } | null;
  debugSetCoverStatisticsModel?(model: CoverStatisticsModel): void;
}

const MAX_TEXTURE = 1024;
// Dual-Kawase chain depth. Each iteration halves the working resolution, so
// the effective blur radius roughly doubles per step; converted to a
// parameter below via AppleAmbientFrameParams.blurIterations (dev tuning).
// Exported so the mount-time debug log reports the same default the
// renderer actually uses (no duplicated magic number).
export const DEFAULT_BLUR_ITERATIONS = 5;
// The expansion control is the actual radius fraction, without hidden gain.
export const FLOW_EXPANSION_GAIN = 1;

// ---------------------------------------------------------------------------
// Shaders. #version 300 es must be the first byte, hence the leading "".
// ---------------------------------------------------------------------------

const VERT_FULLSCREEN = /* glsl */ `#version 300 es
layout(location=0) in vec2 aPos;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

// Layer pass: aPos is the unit quad [-1,1]^2; uniforms place one artwork
// copy in frame space (origin at frame center, y up, units = low-res px).
const VERT_LAYER = /* glsl */ `#version 300 es
layout(location=0) in vec2 aPos;
uniform vec2 uCenter;
uniform vec2 uSize;
uniform float uAngle;
uniform vec2 uFrame;
out vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  float s = sin(uAngle);
  float c = cos(uAngle);
  vec2 p = vec2(aPos.x * c - aPos.y * s, aPos.x * s + aPos.y * c) * (uSize * 0.5);
  vec2 clip = (uCenter + p) / (uFrame * 0.5) - 1.0;
  gl_Position = vec4(clip, 0.0, 1.0);
}`;

const FRAG_LAYER = /* glsl */ `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform float uRegionBreath;
uniform float uRegionDarkness;
uniform float uRegionWeight;
in vec2 vUv;
out vec4 frag;
vec3 srgb_to_linear(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 linear_to_srgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0/2.4)) - 0.055, step(0.0031308, c)); }
vec3 linear_to_oklab(vec3 c) {
  float l = 0.4122214708*c.r + 0.5363325363*c.g + 0.0514459929*c.b;
  float m = 0.2119034982*c.r + 0.6806995451*c.g + 0.1073969566*c.b;
  float s = 0.0883024619*c.r + 0.2817188376*c.g + 0.6299787005*c.b;
  float l_ = pow(max(l, 0.0), 1.0/3.0), m_ = pow(max(m, 0.0), 1.0/3.0), s_ = pow(max(s, 0.0), 1.0/3.0);
  return vec3(0.2104542553*l_ + 0.7936177850*m_ - 0.0040720468*s_,
    1.9779984951*l_ - 2.4285922050*m_ + 0.4505937099*s_,
    0.0259040371*l_ + 0.7827717662*m_ - 0.8086757660*s_);
}
vec3 oklab_to_linear(vec3 lab) {
  float l_ = lab.x + 0.3963377774*lab.y + 0.2158037573*lab.z;
  float m_ = lab.x - 0.1055613458*lab.y - 0.0638541728*lab.z;
  float s_ = lab.x - 0.0894841775*lab.y - 1.2914855480*lab.z;
  float l = l_*l_*l_, m = m_*m_*m_, s = s_*s_*s_;
  return vec3(4.0767416621*l - 3.3077115913*m + 0.2309699292*s,
    -1.2684380046*l + 2.6097574011*m - 0.3413193965*s,
    -0.0041960863*l - 0.7034186147*m + 1.7076147010*s);
}
void main() {
  vec3 c = texture(uTex, vUv).rgb;
  if (uRegionBreath > 0.0) {
    vec3 lab = linear_to_oklab(srgb_to_linear(c));
    // All copies react before normalized mixing. Constant-hue gamut map:
    // binary-search chroma at the requested L, never clip RGB channels.
    float originalL = lab.x;
    float chroma = length(lab.yz);
    // User-revised response: saturated midtones carry the dip, extremes
    // remain steady. Geometry still expands every region together.
    float midtone = smoothstep(0.25, 0.45, originalL) * (1.0 - smoothstep(0.65, 0.85, originalL));
    float colored = smoothstep(0.025, 0.10, chroma);
    float depth = min(0.08, uRegionDarkness * uRegionBreath * midtone * colored);
    lab.x = originalL * (1.0 - depth);
    float lo = 0.0, hi = 1.0;
    vec3 rgb = oklab_to_linear(lab);
    if (any(lessThan(rgb, vec3(0.0))) || any(greaterThan(rgb, vec3(1.0)))) {
      for (int j = 0; j < 14; j++) {
        float mid = (lo + hi) * 0.5;
        vec3 testRgb = oklab_to_linear(vec3(lab.x, lab.yz * mid));
        if (all(greaterThanEqual(testRgb, vec3(0.0))) && all(lessThanEqual(testRgb, vec3(1.0)))) lo = mid;
        else hi = mid;
      }
      lab.yz *= lo;
    }
    c = linear_to_srgb(oklab_to_linear(lab));
  }
  float edge = 1.0 - smoothstep(0.35, 0.50, max(abs(vUv.x - 0.5), abs(vUv.y - 0.5)));
  float weight = uRegionWeight * edge;
  frag = vec4(c * weight, weight);
}`;

// Reuse the approved reaction math verbatim in both geometry paths. The
// artwork-copy shader and its drift stay intact for the A/B switch.
const REGION_REACTION = FRAG_LAYER.slice(FRAG_LAYER.indexOf("vec3 srgb_to_linear"), FRAG_LAYER.indexOf("void main()"))
  + "vec3 reactColor(vec3 c, float uRegionBreath, float uRegionDarkness) {\n"
  + FRAG_LAYER.slice(FRAG_LAYER.indexOf("  if (uRegionBreath"), FRAG_LAYER.indexOf("  float edge"))
  + "return c;\n}\n";
// Flow already blends in OKLab. Keep that value through the intrinsic
// reaction instead of round-tripping through RGB, which perturbs even a
// neutral color when depth is zero. The gate and gamut map are extracted
// from the same layer math; the drift shader itself remains unchanged.
const FLOW_REACTION = FRAG_LAYER.slice(FRAG_LAYER.indexOf("vec3 srgb_to_linear"), FRAG_LAYER.indexOf("void main()"))
  + "vec3 reactLab(vec3 lab, float uRegionBreath, float uRegionDarkness) {\n"
  + "if (uRegionBreath <= 0.0) return lab;\n"
  + FRAG_LAYER.slice(FRAG_LAYER.indexOf("    float originalL"), FRAG_LAYER.indexOf("    c = linear_to_srgb"))
    .replace("    lab.x = originalL * (1.0 - depth);", "    if (depth <= 0.0) return lab;\n    lab.x = originalL * (1.0 - depth);")
  + "return lab;\n}\n";
const FLOW_PREPARE = /* glsl */ `
uniform float uAppearanceStage;
uniform vec3 uArtworkTone;
uniform float uSmoothness;
vec2 flowIntrinsicRatios(vec3 original, vec3 lab) {
      // Valid L/chroma ratios are nonnegative. A negative sentinel retains
      // the original false gates without carrying both source vectors.
      vec2 ratios = vec2(-1.0);
      if (uBreath > 0.0 && original.x > 0.000001) {
        ratios.x = lab.x / original.x;
        if (length(original.yz) > 0.000001) ratios.y = length(lab.yz) / length(original.yz);
      }
      return ratios;
}
vec3 prepareFlowLab(vec3 prepared, vec2 intrinsicRatios) {
      if (uAppearanceStage >= 2.0) {
        // Normalize before transferring the unchanged fractional reaction.
        float gain = uAppearanceStage >= 3.0 ? max(0.1, 1.0 - 2.0 * uSmoothness * uArtworkTone.z) : 1.0;
        prepared.x = max(0.0, uArtworkTone.x + (prepared.x - uArtworkTone.x) * gain) * uArtworkTone.y;
      }
      // Evaluate the unchanged intrinsic gate on the original artwork, then
      // transfer its fractional dip to the prepared source before blending.
      if (intrinsicRatios.x >= 0.0) {
        prepared.x *= intrinsicRatios.x;
        if (intrinsicRatios.y >= 0.0) prepared.yz *= intrinsicRatios.y;
      }
  return prepared;
}`;
// Compiled only on an explicit proof request. This embeds the exact flow
// reactLab function; output OKLab directly so quantization cannot hide it.
const FRAG_REACTION_PROOF = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform sampler2D uArtworkSource;
uniform float uBreath;
uniform float uDarkness;
uniform int uPrepared;
uniform int uProofMassIndex;
uniform vec4 uProofMass;
in vec2 vUv;
out vec4 frag;
${FLOW_REACTION}
${FLOW_PREPARE}
void main() {
  vec2 uv=vUv, preparedUv=vUv;
  if (uPrepared > 0) {
    int i=uProofMassIndex;
    vec2 delta=(vec2(vUv.x,1.0-vUv.y)-uProofMass.xy)/uProofMass.zw;
    float angle=i==0?0.9:i==1?-2.4:float(i)*1.2566370614;
    vec2 source=mat2(cos(angle),-sin(angle),sin(angle),cos(angle))*delta;
    uv=vec2(source.x,-source.y)*0.5+0.5;
    uv=1.0-abs(mod(uv,2.0)-1.0);
    preparedUv=i<2?(vec2(source.x,-source.y)+0.5):(vec2(source.x,-source.y)*0.5+0.5);
    preparedUv=1.0-abs(mod(preparedUv,2.0)-1.0);
  }
  vec3 original=linear_to_oklab(srgb_to_linear(texture(uTex,uv).rgb));
  vec3 reacted=reactLab(original,uBreath,uDarkness);
  vec2 intrinsicRatios=flowIntrinsicRatios(original,reacted);
  vec3 prepared=texture(uArtworkSource,preparedUv).rgb;
  prepared.x=mix(prepared.x,texture(uArtworkSource,uv).r,0.75);
  vec3 result=uPrepared==2?prepareFlowLab(prepared,intrinsicRatios):reacted;
  frag=vec4(result,1.0);
}`;
const FRAG_FLOW = /* glsl */ `#version 300 es
precision highp float;
uniform int uCount;
uniform sampler2D uTex;
uniform vec4 uMass[8];
uniform sampler2D uArtworkSource;
uniform vec4 uArtworkHueMapping;
uniform float uWeight[8];
uniform float uBreath;
uniform float uDarkness;
in vec2 vUv;
out vec4 frag;
${FLOW_REACTION}
${FLOW_PREPARE}
void main() {
  vec3 sum = vec3(0.0);
  float total = 0.0;
  float chromaSum = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= uCount) break;
    vec2 delta = (vec2(vUv.x, 1.0 - vUv.y) - uMass[i].xy) / uMass[i].zw;
    float angle = i == 0 ? 0.9 : i == 1 ? -2.4 : float(i) * 1.2566370614;
    vec2 source = mat2(cos(angle), -sin(angle), sin(angle), cos(angle)) * delta;
    // Historical color source: the unmodified, bilinear artwork texture.
    // Flow geometry and the normalized OKLab blend below are new.
    vec2 artworkUv = vec2(source.x, -source.y) * 0.5 + 0.5;
    artworkUv = 1.0 - abs(mod(artworkUv, 2.0) - 1.0);
    float weight = uWeight[i] * exp(-1.5 * dot(delta, delta));
    vec3 lab = vec3(0.0);
    vec2 intrinsicRatios = vec2(-1.0);
    if (uAppearanceStage < 1.0 || uBreath > 0.0) {
      vec3 c = texture(uTex, artworkUv).rgb;
      vec3 original = linear_to_oklab(srgb_to_linear(c));
      vec3 reacted = reactLab(original, uBreath, uDarkness);
      if (uAppearanceStage >= 1.0) intrinsicRatios = flowIntrinsicRatios(original, reacted);
      else lab = reacted;
    }
    if (uAppearanceStage >= 1.0) {
      // Cover the full artwork for the two enlarged masses. Keep the raw
      // reaction sampling above untouched, including its intrinsic gate.
      vec2 preparedUv = i < 2 ? (vec2(source.x, -source.y) + 0.5) : (vec2(source.x, -source.y) * 0.5 + 0.5);
      preparedUv = 1.0 - abs(mod(preparedUv, 2.0) - 1.0);
      vec3 prepared = texture(uArtworkSource, preparedUv).rgb;
      // Keep the lightness footprint aligned with the historical source.
      // Full-cover hue sampling still suppresses small colorful details;
      // using it for L as well weakened the visible geometric reaction.
      float historicalFootprintL=prepared.x;
      if (i < 2) historicalFootprintL=texture(uArtworkSource, artworkUv).r;
      prepared.x = mix(prepared.x, historicalFootprintL, 0.75);
      prepared = prepareFlowLab(prepared, intrinsicRatios);
      lab = prepared;
    }
    float localChroma = length(lab.yz);
    // Keep quiet artwork hues present in an overlap: raw vector averaging
    // otherwise lets a small saturated patch choose the entire region's hue.
    vec2 direction = uAppearanceStage >= 1.0 ? lab.yz / max(0.005, localChroma) : lab.yz / sqrt(max(0.005, localChroma));
    sum += vec3(lab.x, direction) * weight;
    chromaSum += localChroma * weight;
    total += weight;
  }
  // Normalized artwork coverage, with no average-color contribution.
  vec3 blended = sum / max(total, 0.000001);
  // Interpolate chroma as a scalar so overlap does not cancel color strength.
  // This never exceeds the weighted input chroma; no average-color fill.
  float chroma = chromaSum / max(total, 0.000001);
  blended.yz *= chroma / max(length(blended.yz), 0.000001);
  if (uAppearanceStage >= 1.0 && chroma > 0.000001) {
    float hue = atan(blended.z, blended.y);
    float distance = atan(sin(hue-uArtworkHueMapping.x),cos(hue-uArtworkHueMapping.x));
    // Recover hue variation lost to normalized overlap. Both centers come
    // from equal-area artwork votes; no reference or song-specific colors.
    hue = uArtworkHueMapping.y + uArtworkHueMapping.z * distance;
    vec2 direction = vec2(cos(hue),sin(hue));
    // A small, broad source direction steadies vivid artwork's hue balance
    // as moving masses overlap. Lightness, chroma, geometry and reaction
    // remain entirely on the moving field. Muted artwork needs no anchor.
    if (uArtworkHueMapping.w > 0.0) {
      vec2 sourceDirection = texture(uArtworkSource,vUv).yz;
      if (length(sourceDirection) > 0.005) {
      float sourceHue = atan(sourceDirection.y,sourceDirection.x);
      float sourceDistance = atan(sin(sourceHue-uArtworkHueMapping.x),cos(sourceHue-uArtworkHueMapping.x));
      sourceHue = uArtworkHueMapping.y + uArtworkHueMapping.z * sourceDistance;
      direction = normalize(mix(direction,vec2(cos(sourceHue),sin(sourceHue)),uArtworkHueMapping.w));
      }
    }
    blended.yz = chroma * direction;
  }
  frag = vec4(linear_to_srgb(max(oklab_to_linear(blended), 0.0)), 1.0);
}`;

// Stage four is a separate compiled program so legacy branches do not keep
// source vectors/registers live in the prepared path. Arithmetic is shared.
const FRAG_FLOW_PREPARED = FRAG_FLOW.replace('uniform float uAppearanceStage;', 'const float uAppearanceStage = 4.0;');

// Same geometry, source footprints and intrinsic reaction as Current. Only
// source preparation and color mixing differ: average complete Lab vectors.
const FRAG_FLOW_COVER = /* glsl */ `#version 300 es
precision highp float;
uniform int uCount;
uniform sampler2D uTex;
uniform sampler2D uArtworkSource;
uniform vec4 uMass[8];
uniform float uWeight[8];
uniform float uBreath;
uniform float uDarkness;
in vec2 vUv;
out vec4 frag;
${FLOW_REACTION}
${FLOW_PREPARE.replace('uniform float uAppearanceStage;', 'const float uAppearanceStage = 1.0;')}
void main() {
  vec3 sum = vec3(0.0); float total = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= uCount) break;
    vec2 delta = (vec2(vUv.x, 1.0-vUv.y)-uMass[i].xy)/uMass[i].zw;
    float angle = i==0 ? 0.9 : i==1 ? -2.4 : float(i)*1.2566370614;
    vec2 source = mat2(cos(angle),-sin(angle),sin(angle),cos(angle))*delta;
    vec2 artworkUv = vec2(source.x,-source.y)*0.5+0.5;
    artworkUv = 1.0-abs(mod(artworkUv,2.0)-1.0);
    vec2 preparedUv = i<2 ? vec2(source.x,-source.y)+0.5 : vec2(source.x,-source.y)*0.5+0.5;
    preparedUv = 1.0-abs(mod(preparedUv,2.0)-1.0);
    vec3 prepared = texture(uArtworkSource,preparedUv).rgb;
    if (i<2) prepared.x = mix(prepared.x,texture(uArtworkSource,artworkUv).r,0.75);
    vec2 intrinsicRatios = vec2(-1.0);
    if (uBreath>0.0) {
      vec3 original = linear_to_oklab(srgb_to_linear(texture(uTex,artworkUv).rgb));
      intrinsicRatios = flowIntrinsicRatios(original,reactLab(original,uBreath,uDarkness));
    }
    vec3 lab = prepareFlowLab(prepared,intrinsicRatios);
    float weight = uWeight[i]*exp(-1.5*dot(delta,delta));
    sum += lab*weight; total += weight;
  }
  vec3 lab = sum/max(total,0.000001);
  vec3 rgb = oklab_to_linear(lab);
  if (any(lessThan(rgb,vec3(0.0))) || any(greaterThan(rgb,vec3(1.0)))) {
    float lo=0.0, hi=1.0;
    for (int j=0;j<16;j++) {
      float mid=(lo+hi)*0.5;
      vec3 trial=oklab_to_linear(vec3(lab.x,lab.yz*mid));
      if (all(greaterThanEqual(trial,vec3(0.0))) && all(lessThanEqual(trial,vec3(1.0)))) lo=mid;
      else hi=mid;
    }
    lab.yz *= lo; rgb=oklab_to_linear(lab);
  }
  frag=vec4(linear_to_srgb(max(rgb,0.0)),1.0);
}`;

const FRAG_COVER_GRADE = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform vec3 uCoverGrade;
uniform float uCanonicalMean;
uniform float uVibrance;
uniform float uChromaLimit;
in vec2 vUv;
out vec4 frag;
${REGION_REACTION}
void main() {
  vec3 lab=linear_to_oklab(srgb_to_linear(texture(uTex,vUv).rgb));
  lab.x=clamp(uCoverGrade.x+uCoverGrade.y*(lab.x-uCanonicalMean),0.0,1.0);
  lab.yz *= uCoverGrade.z*uVibrance;
  // Fixed domain bounds, including manual Vibrance and moving fields. Scaling
  // the a/b vector preserves its angle; this path has no rotation uniform.
  lab.yz *= min(1.0,uChromaLimit/max(length(lab.yz),0.000001));
  vec3 rgb=oklab_to_linear(lab);
  if (any(lessThan(rgb,vec3(0.0))) || any(greaterThan(rgb,vec3(1.0)))) {
    float lo=0.0,hi=1.0;
    for (int j=0;j<12;j++) {
      float mid=(lo+hi)*0.5;
      vec3 trial=oklab_to_linear(vec3(lab.x,lab.yz*mid));
      if (all(greaterThanEqual(trial,vec3(0.0))) && all(lessThanEqual(trial,vec3(1.0)))) lo=mid;
      else hi=mid;
    }
    lab.yz*=lo;rgb=oklab_to_linear(lab);
  }
  // RGBA16F target. The existing device-resolution pass dithers before the
  // sole 8-bit display quantization; no PNG/readback participates in grading.
  frag=vec4(linear_to_srgb(max(rgb,0.0)),1.0);
}`;

const FRAG_FLOW_RESOLVE = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uAppearanceStage;
uniform vec3 uVibranceGrade;
uniform vec2 uVibranceShoulder;
uniform float uVibrancePeakCeiling;
in vec2 vUv;
out vec4 frag;
${REGION_REACTION}
void main() {
  vec3 lab = linear_to_oklab(srgb_to_linear(texture(uTex, vUv).rgb));
  // A continuous chroma shoulder redistributes contrast: quiet colors gain
  // definition while already vivid patches compress. Zero remains zero,
  // hue and lightness stay fixed, and the map is monotonic on a kick.
  float chroma = length(lab.yz);
  lab.yz *= 1.94 / (1.0 + 28.0 * chroma);
  // Perform the candidate gamut test at display lightness, before the
  // unchanged final grade. Otherwise that grade can clip channels and rotate
  // the hue. The scalar gain is independent of hue and never changes L.
  float preGradeL = lab.x;
  if (uAppearanceStage >= 4.0) {
    lab.yz *= uVibranceGrade.x;
    lab.x *= uVibranceGrade.y;
    lab.yz *= uVibranceGrade.z;
    float displayChroma=length(lab.yz);
    float excess=max(0.0,displayChroma-uVibranceShoulder.x);
    float gain=uVibranceShoulder.y,shoulderStrength=16.0;
    if (gain > 1.0) {
      shoulderStrength *= 1.0 + 2.0*(gain-1.0);
      gain *= 1.0 + 0.15*(gain-1.0);
    }
    float lifted=displayChroma+shoulderStrength*excess*excess/max(.000001,uVibranceShoulder.x);
    lab.yz *= gain*lifted/max(.000001,displayChroma);
    // Higher options favor colors with exceptional gamut headroom without
    // reducing existing vivid pixels. The peak
    // ceiling depends only on the artwork tone rule and the selected gain.
    if (uVibranceShoulder.y > 1.0 && displayChroma > .000001) {
      vec2 direction=normalize(lab.yz);
      float capLo=0.0,capHi=.5;
      for (int j=0;j<12;j++) {
        float mid=(capLo+capHi)*.5;
        vec3 testRgb=oklab_to_linear(vec3(lab.x,direction*mid));
        if (all(greaterThanEqual(testRgb,vec3(0.0))) && all(lessThanEqual(testRgb,vec3(1.0)))) capLo=mid;
        else capHi=mid;
      }
      float ceiling=uVibrancePeakCeiling;
      float toneCeiling=ceiling/(.28*uVibranceShoulder.y);
      float eligible=smoothstep(.34*toneCeiling,.44*toneCeiling,capLo);
      eligible*=eligible;
      float amount=clamp((uVibranceShoulder.y-1.0)/.15,0.0,1.0)*eligible;
      float requested=min(length(lab.yz),capLo);
      float result=mix(requested,max(requested,min(capLo,ceiling)),amount);
      lab.yz=direction*result;
    }
  }
  // Lower chroma at fixed hue if needed; the historical final grade follows.
  float lo = 0.0, hi = 1.0;
  vec3 rgb = oklab_to_linear(lab);
  if (any(lessThan(rgb, vec3(0.0))) || any(greaterThan(rgb, vec3(1.0)))) {
    for (int j = 0; j < 12; j++) {
      float mid = (lo + hi) * 0.5;
      vec3 testRgb = oklab_to_linear(vec3(lab.x, lab.yz * mid));
      if (all(greaterThanEqual(testRgb, vec3(0.0))) && all(lessThanEqual(testRgb, vec3(1.0)))) lo = mid;
      else hi = mid;
    }
    lab.yz *= lo;
  }
  if (uAppearanceStage >= 4.0) {
    lab.x = preGradeL;
    lab.yz /= max(.000001,uVibranceGrade.z);
  }
  frag = vec4(linear_to_srgb(max(oklab_to_linear(lab), 0.0)), 1.0);
}`;

const FRAG_TWIST = /* glsl */ `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uFrame;
uniform vec2 uCenter;
uniform float uAngle;
uniform float uRadius;
in vec2 vUv;
out vec4 frag;
vec2 twist(vec2 c, vec2 offset, float radius, float angle) {
  c -= offset;
  float d = length(c);
  if (d < radius) {
    float r = (radius - d) / radius;
    float a = r * r * angle;
    float s = sin(a);
    float co = cos(a);
    c = vec2(c.x * co - c.y * s, c.x * s + c.y * co);
  }
  return c + offset;
}
void main() {
  vec2 px = vUv * uFrame;
  px = twist(px, uCenter, uRadius, uAngle);
  vec4 mixed = texture(uTex, clamp(px / uFrame, 0.0, 1.0));
  // Resolve additive weights, including the artwork-average fallback.
  frag = vec4(mixed.rgb / max(mixed.a, 0.0001), 1.0);
}`;

// Dual-Kawase down: 13 taps, weights 4 (center) + 8×1.
const FRAG_DOWN = /* glsl */ `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 frag;
void main() {
  vec4 s = texture(uTex, vUv) * 4.0;
  s += texture(uTex, vUv + vec2(-1.0, -1.0) * uTexel);
  s += texture(uTex, vUv + vec2( 1.0, -1.0) * uTexel);
  s += texture(uTex, vUv + vec2(-1.0,  1.0) * uTexel);
  s += texture(uTex, vUv + vec2( 1.0,  1.0) * uTexel);
  s += texture(uTex, vUv + vec2(-2.0,  0.0) * uTexel);
  s += texture(uTex, vUv + vec2( 2.0,  0.0) * uTexel);
  s += texture(uTex, vUv + vec2( 0.0, -2.0) * uTexel);
  s += texture(uTex, vUv + vec2( 0.0,  2.0) * uTexel);
  frag = s / 12.0;
}`;

// Dual-Kawase up: weights 4×2 + 4×1 + 4 (center) = 16.
const FRAG_UP = /* glsl */ `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform vec2 uTexel;
in vec2 vUv;
out vec4 frag;
void main() {
  vec4 s = texture(uTex, vUv + vec2(-1.0, 0.0) * uTexel) * 2.0;
  s += texture(uTex, vUv + vec2( 1.0, 0.0) * uTexel) * 2.0;
  s += texture(uTex, vUv + vec2( 0.0,-1.0) * uTexel) * 2.0;
  s += texture(uTex, vUv + vec2( 0.0, 1.0) * uTexel) * 2.0;
  s += texture(uTex, vUv + vec2(-2.0,  2.0) * uTexel);
  s += texture(uTex, vUv + vec2( 2.0,  2.0) * uTexel);
  s += texture(uTex, vUv + vec2(-2.0, -2.0) * uTexel);
  s += texture(uTex, vUv + vec2( 2.0, -2.0) * uTexel);
  s += texture(uTex, vUv) * 4.0;
  frag = s / 16.0;
}`;

// High-precision grade: OKLab lightness and chroma stay decoupled. The
// following lightweight pass adds static dither at device resolution. Darkness scales only the L
// axis, saturation only the a/b axes — the two sliders never interact,
// unlike the old luma-mix + black-overlay chain. Out-of-gamut chroma at
// low lightness hard-clips at the final sRGB clamp (see investigation:
// if banding appears there, the fix is a gamut-aware soft-clip here).
const FRAG_FINAL = /* glsl */ `#version 300 es
precision mediump float;
uniform sampler2D uTex;
uniform float uSaturation;
uniform float uDarkness;
uniform float uHueShift;
in vec2 vUv;
out vec4 frag;
vec3 srgb_to_linear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 linear_to_srgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0/2.4)) - 0.055, step(0.0031308, c));
}
vec3 linear_to_oklab(vec3 c) {
  float l = 0.4122214708*c.r + 0.5363325363*c.g + 0.0514459929*c.b;
  float m = 0.2119034982*c.r + 0.6806995451*c.g + 0.1073969566*c.b;
  float s = 0.0883024619*c.r + 0.2817188376*c.g + 0.6299787005*c.b;
  float l_ = pow(max(l, 0.0), 1.0/3.0);
  float m_ = pow(max(m, 0.0), 1.0/3.0);
  float s_ = pow(max(s, 0.0), 1.0/3.0);
  return vec3(
    0.2104542553*l_ + 0.7936177850*m_ - 0.0040720468*s_,
    1.9779984951*l_ - 2.4285922050*m_ + 0.4505937099*s_,
    0.0259040371*l_ + 0.7827717662*m_ - 0.8086757660*s_
  );
}
vec3 oklab_to_linear(vec3 lab) {
  float l_ = lab.x + 0.3963377774*lab.y + 0.2158037573*lab.z;
  float m_ = lab.x - 0.1055613458*lab.y - 0.0638541728*lab.z;
  float s_ = lab.x - 0.0894841775*lab.y - 1.2914855480*lab.z;
  float l = l_*l_*l_;
  float m = m_*m_*m_;
  float s = s_*s_*s_;
  return vec3(
     4.0767416621*l - 3.3077115913*m + 0.2309699292*s,
    -1.2684380046*l + 2.6097574011*m - 0.3413193965*s,
    -0.0041960863*l - 0.7034186147*m + 1.7076147010*s
  );
}
void main() {
  vec3 c = texture(uTex, vUv).rgb;
  vec3 lab = linear_to_oklab(srgb_to_linear(c));
  lab.x *= (1.0 - clamp(uDarkness, 0.0, 0.95));   // lightness only
  lab.yz *= uSaturation;                          // chroma only, L untouched
  // Hue rotation in the a/b plane. mat2(ca,-sa,sa,ca) is column-major, so
  // the result angle is oldHue - hueShift: POSITIVE hueShift rotates toward
  // red (decreasing OKLab hue angle), negative toward yellow. Radius (C)
  // and L are preserved exactly — hue never fights the other two sliders.
  float hueShift = uHueShift;
  float ca = cos(hueShift), sa = sin(hueShift);
  lab.yz = mat2(ca, -sa, sa, ca) * lab.yz;
  // Kick color is already mixed and blurred. No post-blend reaction mask.
  c = linear_to_srgb(max(oklab_to_linear(lab), 0.0));
  frag = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

// Prepared stage four resolves gamut and grades the retained OKLab value in
// one low-res pass. Extract the historical grade body verbatim so manual hue,
// saturation, darkness and final clipping keep the same operation order.
// Original flow/drift still compile and draw FRAG_FINAL itself. The prepared
// path intentionally omits the intermediate sRGB conversion/half-float store
// and reverse conversion; its display metrics are validated independently.
function fuseFlowGradeShaders(resolve: string, grade: string): string {
  const resolveOutput = '  frag = vec4(linear_to_srgb(max(oklab_to_linear(lab), 0.0)), 1.0);';
  const gradeStart = grade.indexOf('  lab.x *=');
  const resolveEnd = resolve.lastIndexOf(resolveOutput);
  const uniformMarker = 'uniform vec3 uVibranceGrade;';
  if (gradeStart < 0 || resolveEnd < 0 || !resolve.includes(uniformMarker))
    throw new Error('Ambient fused grade source markers are missing');
  return resolve.slice(0, resolveEnd).replace(uniformMarker,
    uniformMarker + '\nuniform float uSaturation;\nuniform float uDarkness;\nuniform float uHueShift;')
    + '  vec3 c;\n' + grade.slice(gradeStart);
}
const FRAG_FLOW_FINAL = fuseFlowGradeShaders(FRAG_FLOW_RESOLVE, FRAG_FINAL);
// The selected gain is exactly one. Its capacity-tail branch is therefore
// compile-time dead; higher gains retain the separately resolved grade path.
const FRAG_FLOW_FINAL_APPLE = FRAG_FLOW_FINAL
  .replace('uniform float uAppearanceStage;', 'const float uAppearanceStage = 4.0;')
  .replaceAll('uVibranceShoulder.y', '1.0');

// Only this cheap pass runs at output device resolution. Its input is the
// high-precision graded field, so 8-bit quantization happens after dither.
const FRAG_DITHER = /* glsl */ `#version 300 es
precision highp float;
uniform sampler2D uTex;
uniform float uDitherStrength;
in vec2 vUv;
out vec4 frag;
float ign(vec2 p) {
  return fract(52.9829189 * fract(0.06711056 * p.x + 0.00583715 * p.y));
}
void main() {
  vec3 c = texture(uTex, vUv).rgb;
  vec2 cell = floor(gl_FragCoord.xy * 0.5);
  float magnitude = abs(ign(cell) + ign(cell + vec2(31.0, 17.0)) - 1.0);
  float sign = mod(floor(gl_FragCoord.x) + floor(gl_FragCoord.y), 2.0) < 0.5 ? -1.0 : 1.0;
  float white = ign(gl_FragCoord.xy) + ign(gl_FragCoord.xy + vec2(47.0, 23.0)) - 1.0;
  float n = mix(white, magnitude * sign, 0.7);
  frag = vec4(clamp(c + n * uDitherStrength / 255.0, 0.0, 1.0), 1.0);
}`;

// Keep the historical programs available for exact diagnostic comparisons.
// Production feathers artwork coverage over twice the width, with a flat end.
const FRAG_LAYER_SOFT = FRAG_LAYER
  .replace('precision mediump float;', 'precision highp float;')
  .replace('1.0 - smoothstep(0.35, 0.50, max(abs(vUv.x - 0.5), abs(vUv.y - 0.5)))',
    'pow(1.0 - smoothstep(0.20, 0.50, max(abs(vUv.x - 0.5), abs(vUv.y - 0.5))), 2.0)');
const FRAG_TWIST_SOFT = FRAG_TWIST
  .replace('precision mediump float;', 'precision highp float;')
  .replace('float a = r * r * angle;', 'float eased = r * r * (3.0 - 2.0 * r);\n    float a = eased * eased * angle;');
const FRAG_FINAL_PRECISE = FRAG_FINAL.replace('precision mediump float;', 'precision highp float;');
const FRAG_DITHER_GRAIN = FRAG_DITHER
  .replace('void main() {', BACKGROUND_GRAIN_GLSL + '\nvoid main() {')
  .replace('vec3 c = texture(uTex, vUv).rgb;', 'vec3 c = backgroundGrain(texture(uTex, vUv).rgb, gl_FragCoord.xy);');

// ---------------------------------------------------------------------------

type Rt = { tex: WebGLTexture; fbo: WebGLFramebuffer; w: number; h: number };

class Program {
  readonly prog: WebGLProgram;
  private locations = new Map<string, WebGLUniformLocation | null>();
  private scalarUniforms = new Map<string, number>();
  private tripleUniforms = new Map<string, [number, number, number]>();
  constructor(private gl: WebGL2RenderingContext, vert: string, frag: string) {
    const compile = (type: number, src: string) => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        throw new Error(`shader compile failed: ${gl.getShaderInfoLog(sh) ?? ""}`);
      }
      return sh;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vert));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, frag));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
      throw new Error(`program link failed: ${gl.getProgramInfoLog(p) ?? ""}`);
    }
    this.prog = p;
  }
  loc(name: string): WebGLUniformLocation | null {
    if (!this.locations.has(name)) {
      this.locations.set(name, this.gl.getUniformLocation(this.prog, name));
    }
    return this.locations.get(name) ?? null;
  }
  // Used only by prepared programs whose uniforms are owned here. Values
  // persist per linked program across texture/program switches; live control
  // changes still upload, including a signed-zero change.
  set1f(name: string, value: number) {
    if (this.scalarUniforms.has(name) && Object.is(this.scalarUniforms.get(name), value)) return;
    this.gl.uniform1f(this.loc(name), value);
    this.scalarUniforms.set(name, value);
  }
  set1i(name: string, value: number) {
    if (this.scalarUniforms.has(name) && Object.is(this.scalarUniforms.get(name), value)) return;
    this.gl.uniform1i(this.loc(name), value);
    this.scalarUniforms.set(name, value);
  }
  set3f(name: string, x: number, y: number, z: number) {
    const previous = this.tripleUniforms.get(name);
    if (previous && Object.is(previous[0], x) && Object.is(previous[1], y) && Object.is(previous[2], z)) return;
    this.gl.uniform3f(this.loc(name), x, y, z);
    this.tripleUniforms.set(name, [x, y, z]);
  }
}

async function loadImageEl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("could not decode image"));
    img.src = url;
  });
}

function drawSquareTexture(img: HTMLImageElement, size: number): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;
  // Apple Music's art is square, so their "square copy" spans the whole
  // artwork. Our posters are usually rectangular; stretch the FULL image
  // into the square so the whole composition (bright sky at top, dark base,
  // corner accents) survives the heavy blur chain. The blur is far wider
  // than any distortion this introduces.
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, 0, 0, size, size);
  return c;
}

export async function createAppleAmbientRenderer(
  canvas: HTMLCanvasElement,
  imageUrl: string
): Promise<AppleAmbientRenderer | null> {
  const gl = canvas.getContext("webgl2", {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    // Frames must survive until the compositor reads them: the reduced-motion
    // path renders a single static frame, and offline export/screenshots
    // sample the canvas after presentation.
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;
  const gpuTimer = gl.getExtension("EXT_disjoint_timer_query_webgl2") as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  let gpuName: string | undefined;
  const gpuSourceId = allocatePreviewGpuSourceId();
  let gpuSubmissionId = 0;
  const pendingTimers: Array<{ query: WebGLQuery; submission: PreviewGpuSubmission; disjoint: boolean }> = [];
  const pollTimers = () => {
    if (!gpuTimer) { markPreviewGpu(null,"GPU timer unsupported"); return; }
    const disjoint = Boolean(gl.getParameter(gpuTimer.GPU_DISJOINT_EXT));
    if (disjoint) for (const pending of pendingTimers) pending.disjoint = true;
    while (pendingTimers.length && gl.getQueryParameter(pendingTimers[0]!.query,gl.QUERY_RESULT_AVAILABLE)) {
      const pending = pendingTimers.shift()!;
      const ns = gl.getQueryParameter(pending.query,gl.QUERY_RESULT) as number;
      markPreviewGpu(pending.disjoint ? null : ns/1e6,pending.disjoint ? "Disjoint sample discarded" : "EXT_disjoint_timer_query_webgl2",pending.submission);
      gl.deleteQuery(pending.query);
    }
  };

  let img: HTMLImageElement;
  try {
    img = await loadImageEl(imageUrl);
  } catch {
    return null;
  }

  const halfFloatExt =
    // Dev-lab override: ?rtfmt=u8 forces 8-bit targets to bisect half-float.
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("rtfmt") === "u8"
      ? null
      : gl.getExtension("EXT_color_buffer_half_float") ??
        gl.getExtension("EXT_color_buffer_float");
  const rtInternalFormat = halfFloatExt ? gl.RGBA16F : gl.RGBA8;
  const rtType = halfFloatExt ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE;

  let programs: {
    layer: Program;
    flow: Program;
    flowPrepared: Program;
    flowResolve: Program;
    flowFinalApple: Program;
    twist: Program;
    down: Program;
    up: Program;
    final: Program;
    dither: Program;
  };
  try {
    programs = {
      layer: new Program(gl, VERT_LAYER, FRAG_LAYER_SOFT),
      flow: new Program(gl, VERT_FULLSCREEN, FRAG_FLOW),
      flowPrepared: new Program(gl, VERT_FULLSCREEN, FRAG_FLOW_PREPARED),
      flowResolve: new Program(gl, VERT_FULLSCREEN, FRAG_FLOW_RESOLVE),
      flowFinalApple: new Program(gl, VERT_FULLSCREEN, FRAG_FLOW_FINAL_APPLE),
      twist: new Program(gl, VERT_FULLSCREEN, FRAG_TWIST_SOFT),
      down: new Program(gl, VERT_FULLSCREEN, FRAG_DOWN),
      up: new Program(gl, VERT_FULLSCREEN, FRAG_UP),
      final: new Program(gl, VERT_FULLSCREEN, FRAG_FINAL_PRECISE),
      dither: new Program(gl, VERT_FULLSCREEN, FRAG_DITHER_GRAIN),
    };
  } catch (error) {
    console.error("[apple-ambient] shader initialization failed", error);
    return null;
  }

  // One immutable tile upload per renderer, shared in content with export/CSS.
  const grainTexture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, grainTexture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, BACKGROUND_GRAIN_SIZE, BACKGROUND_GRAIN_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, backgroundGrainPixels());

  const averageCanvas = document.createElement("canvas");
  averageCanvas.width = averageCanvas.height = 1;
  const averageContext = averageCanvas.getContext("2d")!;
  averageContext.drawImage(img, 0, 0, 1, 1);
  const average = [...averageContext.getImageData(0, 0, 1, 1).data].slice(0, 3).map(c => c / 255);

  // Separate float source for the new flow appearance. Historical texture,
  // artwork drift, source reaction gate, geometry and clocks remain intact.
  const artworkSource=prepareArtworkSource(img),artworkTex=gl.createTexture();
  const preparedHueMapping=artworkHueMapping(artworkSource);
  let sourceHash=2166136261;
  for(const byte of new Uint8Array(artworkSource.lab.buffer))sourceHash=Math.imul(sourceHash^byte,16777619);
  canvas.dataset.ambientSourceHash=String(sourceHash>>>0);
  gl.bindTexture(gl.TEXTURE_2D,artworkTex);
  const flipped=new Float32Array(artworkSource.lab.length);
  for(let y=0;y<artworkSource.size;y++)flipped.set(artworkSource.lab.subarray(y*artworkSource.size*4,(y+1)*artworkSource.size*4),(artworkSource.size-1-y)*artworkSource.size*4);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA16F,artworkSource.size,artworkSource.size,0,gl.RGBA,gl.FLOAT,flipped);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);

  // Artwork texture: square center crop, mipmapped, bilinear.
  const tex = gl.createTexture();
  const cropSize = Math.min(MAX_TEXTURE, Math.min(img.width, img.height));
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, drawSquareTexture(img, cropSize));
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

  // Cover uploads and generated mips finish once before either independent
  // preview or export context starts sampling them. No per-frame sync.
  gl.finish();

  // Unit quad strip shared by every pass.
  // Proof-only fingerprint of the historical upload and every generated mip.
  // Prepared-source hashes do not cover this texture used by the kick gate.
  const proofUrl = typeof window !== "undefined" &&
    ["localhost", "127.0.0.1", "::1", "[::1]"].includes(window.location.hostname) &&
    (window.location.pathname === "/ambient-proof" || new URLSearchParams(window.location.search).has("ambientDebug"));
  if (proofUrl) {
    const framebuffer = gl.createFramebuffer();
    const levels: Array<{ level: number; size: number; framebufferStatus: number; readError: number | null; hash: string | null }> = [];
    const preexistingError = gl.getError();
    if (framebuffer) {
      try {
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        for (let level = 0, size = cropSize; size >= 1; level++, size = Math.floor(size / 2)) {
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, level);
          const framebufferStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
          if (framebufferStatus !== gl.FRAMEBUFFER_COMPLETE) {
            levels.push({ level, size, framebufferStatus, readError: null, hash: null });
            continue;
          }
          const bytes = new Uint8Array(size * size * 4);
          gl.readPixels(0, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
          const readError = gl.getError();
          let hash = 2166136261;
          for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
          levels.push({ level, size, framebufferStatus, readError,
            hash: readError === gl.NO_ERROR ? String(hash >>> 0) : null });
        }
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.deleteFramebuffer(framebuffer);
      }
    }
    canvas.dataset.ambientRawTextureProof = JSON.stringify({ method: "GPU RGBA8 historical artwork and generated mip readback; FNV-1a", preexistingError, framebufferAvailable: Boolean(framebuffer), levels });
  }

  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const vbo = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.bindVertexArray(null);

  const makeRt = (w: number, h: number): Rt => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, rtInternalFormat, w, h, 0, gl.RGBA, rtType, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex: t, fbo, w, h };
  };
  const freeRt = (rt: Rt | null) => {
    if (!rt) return;
    gl.deleteTexture(rt.tex);
    gl.deleteFramebuffer(rt.fbo);
  };

  // Render target pool, rebuilt when sizes or blur depth change.
  const pool = {
    cssW: 0,
    cssH: 0,
    dpr: 1,
    lowLong: 0,
    iterations: 0,
    A: null as Rt | null,
    B: null as Rt | null,
    C: null as Rt | null,
    D: null as Rt | null,
    down: [] as Rt[],
    up: [] as Rt[],
  };

  const destroyPool = () => {
    freeRt(pool.A); freeRt(pool.B); freeRt(pool.C); freeRt(pool.D);
    pool.down.forEach(freeRt);
    pool.up.forEach(freeRt);
    pool.A = pool.B = pool.C = pool.D = null;
    pool.down = [];
    pool.up = [];
  };

  const ensurePool = (cssW: number, cssH: number, dpr: number, lowLong: number, iterations: number) => {
    const bw = Math.max(8, Math.round(cssW * dpr));
    const bh = Math.max(8, Math.round(cssH * dpr));
    // Low-res target keeps the frame aspect with the LONGER side = lowLong.
    const portrait = bh > bw;
    const lw = portrait ? Math.max(8, Math.round((lowLong * bw) / bh)) : lowLong;
    const lh = portrait ? lowLong : Math.max(8, Math.round((lowLong * bh) / bw));
    if (
      pool.A && pool.cssW === bw && pool.cssH === bh &&
      pool.lowLong === lowLong && pool.iterations === iterations
    ) return;
    destroyPool();
    pool.cssW = bw; pool.cssH = bh; pool.dpr = dpr;
    pool.lowLong = lowLong; pool.iterations = iterations;
    pool.A = makeRt(lw, lh);
    pool.B = makeRt(lw, lh);
    pool.C = makeRt(lw, lh);
    // Blur intermediates remain multiresolution; the final graded background
    // is native-size floating point, including the texture consumed by export.
    pool.D = makeRt(bw, bh);
    let dw = lw; let dh = lh;
    for (let i = 0; i < iterations; i++) {
      dw = Math.max(4, dw >> 1);
      dh = Math.max(4, dh >> 1);
      pool.down.push(makeRt(dw, dh));
    }
    for (let i = 0; i < iterations - 1; i++) {
      const target = pool.down[pool.down.length - 2 - i]!;
      pool.up.push(makeRt(target.w, target.h));
    }
  };

  const bindTarget = (rt: Rt | null, w: number, h: number) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt ? rt.fbo : null);
    gl.viewport(0, 0, w, h);
  };

  // Every pass below also fully covers its target with a fullscreen draw,
  // but an explicit clear guarantees no stale texel (previous frame,
  // previous poster, uninitialized pool memory) can ever survive into the
  // current frame, on any driver.
  const clearTarget = () => {
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
  };

  const drawFullscreen = (p: Program, sourceTex: WebGLTexture, preparedProgramAlreadyBound = false) => {
    if (!preparedProgramAlreadyBound) gl.useProgram(p.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    if (!preparedProgramAlreadyBound) gl.uniform1i(p.loc("uTex"), 0);
    gl.bindVertexArray(vao);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  };

  // These prepared uniforms depend on the cover or fixed sampler units, not
  // timeline time. Setting them once avoids repeated WebGL boundary calls;
  // every draw still binds the actual textures and uploads animated masses.
  const preparedToneGain = artworkSource.targetLightness / Math.max(1e-6,artworkSource.meanLightness) / .82;
  const preparedToneChroma = artworkSource.chromaP90 / Math.max(1e-6,artworkSource.meanLightness);
  const preparedVibranceGain = Math.min(1.35,Math.sqrt(artworkSource.meanLightness / Math.max(.000001,2.4*artworkSource.chromaP90)));
  const preparedShoulderChromatic = Math.max(0,Math.min(1,(artworkSource.chromaP90-.10)/.08));
  gl.useProgram(programs.flowPrepared.prog);
  programs.flowPrepared.set1i('uTex',0);
  programs.flowPrepared.set1i('uArtworkSource',1);
  gl.uniform4fv(programs.flowPrepared.loc('uArtworkHueMapping'),preparedHueMapping);
  gl.uniform3f(programs.flowPrepared.loc('uArtworkTone'),artworkSource.meanLightness,preparedToneGain,preparedToneChroma);
  gl.useProgram(programs.flowFinalApple.prog);
  programs.flowFinalApple.set1i('uTex',0);
  gl.uniform2f(programs.flowFinalApple.loc('uVibranceShoulder'),artworkSource.targetLightness*(.215+.04*preparedShoulderChromatic),1);

  // Rendering is deterministic. A paused timeline (or a missing beat track)
  // previously submitted the same multi-pass blur pipeline on every frame.
  // Reuse those pixels until an input that actually reaches a shader changes.
  let previousFrame: number[] = [];
  let lastDitherLog = "";
  let lastFlowLog = "";
  let reactionProofProgram: Program | null = null;
  let reactionProofTarget: Rt | null = null;
  let activeFlowProgram = programs.flow;
  let activeFlowAppearanceStage = 0;
  let lastDebugSearch: string | null = null;
  let ambientDebugEnabled = false;
  // Lazy: Current does not prepare a second source or calibrate anything.
  let coverSource: CoverStatisticsSource | null = null;
  let coverTex: WebGLTexture | null = null;
  let coverFlow: Program | null = null;
  let coverGrade: Program | null = null;
  let canonicalField: CanonicalFieldStatistics | null = null;
  let canonicalProof: { width: number; height: number; rgb: number[] } | null = null;
  let coverModel: CoverStatisticsModel = COVER_STATISTICS_MODEL;
  let calibratingCover = false;
  let calibrationCount = 0;
  const prepareCover = () => {
    if (coverSource) return;
    coverSource = prepareCoverStatisticsSource(img);
    coverFlow = new Program(gl, VERT_FULLSCREEN, FRAG_FLOW_COVER);
    coverGrade = new Program(gl, VERT_FULLSCREEN, FRAG_COVER_GRADE);
    coverTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, coverTex);
    const flippedCover = new Float32Array(coverSource.lab.length);
    for (let y = 0; y < coverSource.size; y++) flippedCover.set(coverSource.lab.subarray(y * coverSource.size * 4, (y + 1) * coverSource.size * 4), (coverSource.size - 1 - y) * coverSource.size * 4);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, coverSource.size, coverSource.size, 0, gl.RGBA, gl.FLOAT, flippedCover);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.useProgram(coverFlow.prog);
    coverFlow.set1i('uTex', 0); coverFlow.set1i('uArtworkSource', 1);
    gl.useProgram(coverGrade.prog); coverGrade.set1i('uTex', 0);
  };
  const readCanonicalField = () => {
    const rt = pool.C!, bits = new Uint16Array(rt.w * rt.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
    gl.readPixels(0, 0, rt.w, rt.h, gl.RGBA, gl.HALF_FLOAT, bits);
    if (gl.getError() !== gl.NO_ERROR) throw new Error('Canonical float readback failed');
    const rgb = new Float32Array(rt.w * rt.h * 3);
    for (let y = 0; y < rt.h; y++) for (let x = 0; x < rt.w; x++) for (let c = 0; c < 3; c++)
      rgb[(y * rt.w + x) * 3 + c] = halfFloatValue(bits[((rt.h - 1 - y) * rt.w + x) * 4 + c]);
    canonicalField = measureCanonicalField(rgb);
    if (proofUrl) canonicalProof = { width: rt.w, height: rt.h, rgb: Array.from(rgb) };
    calibrationCount++;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };
  const renderer: AppleAmbientRenderer = {
    ok: true,
    debugPalette: () => [], // Texture-backed field; there is no fixed background palette.
    debugCoverStatistics: () => ({ supported: Boolean(halfFloatExt), calibrationCount,
      source: coverSource?.statistics ?? null, canonicalField, model: coverModel,
      grade: coverSource && canonicalField ? resolveCoverStatisticsColor(coverSource.statistics, canonicalField, coverModel) : null,
      targetFormat: halfFloatExt ? 'RGBA16F' : 'unavailable; Current fallback', canonicalFrame: '480x333; t=0; rest; resolution=384; blurIterations=5',
      perFrameReadback: false }),
    debugCanonicalField: () => canonicalProof,
    debugSetCoverStatisticsModel(model) {
      if (!proofUrl) throw new Error('Model overrides require the local proof surface');
      if (!Object.entries(model).filter(([key]) => key !== 'chromaModel').every(([,value]) => Number.isFinite(value))) throw new Error('Non-finite proof model');
      if (!['origin','power','saturating','geometric'].includes(model.chromaModel)) throw new Error('Unknown proof chroma model');
      coverModel = { ...model }; previousFrame = [];
    },
    debugGpu: () => {
      // Read once: getParameter waits for the GPU, and proofs ask every frame.
      if (gpuName === undefined) {
        const ext=gl.getExtension('WEBGL_debug_renderer_info');
        gpuName = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      }
      return gpuName;
    },
    debugPollGpuTimers: () => {
      pollTimers();
      return { sourceId: gpuSourceId, timerSupported: Boolean(gpuTimer), pendingSubmissionIds: pendingTimers.map(pending => pending.submission.id) };
    },
    setSize(cssWidth: number, cssHeight: number, dpr: number) {
      const bw = Math.max(8, Math.round(cssWidth * dpr));
      const bh = Math.max(8, Math.round(cssHeight * dpr));
      if (canvas.width !== bw || canvas.height !== bh) {
        canvas.width = bw;
        canvas.height = bh;
      }
    },
    render(params: AppleAmbientFrameParams) {
      const cssW = canvas.width;
      const cssH = canvas.height;
      if (cssW < 8 || cssH < 8) return;
      const coverMode = params.flowMode !== 'drift' && params.colorPipeline === 'cover-statistics' && Boolean(halfFloatExt);
      const pipeline = coverMode ? 'cover-statistics' : 'current';
      if (canvas.dataset.ambientColorPipeline !== pipeline) canvas.dataset.ambientColorPipeline = pipeline;
      const supported = String(Boolean(halfFloatExt));
      if (canvas.dataset.ambientCoverStatisticsSupported !== supported) canvas.dataset.ambientCoverStatisticsSupported = supported;
      if (coverMode && !canonicalField && !calibratingCover) {
        prepareCover();
        calibratingCover = true;
        try {
          // Canonical geometry/quality are independent of preview size, user
          // motion controls and export context. This happens once per image.
          renderer.setSize(480, 333, 1);
          renderer.render({ ...params, t: 0, driftPhase: 0, flowMode: 'flow',
            resolutionLongEdge: 384, blurIterations: 5, blobScale: 1.05, motionSpeed: 1,
            flowSpeed: .52, massCount: 5, edgeEntryAmount: 1, breathingAmount: .1,
            kickPulseByOwner: [0,0,0,0], kickPulseAmount: 0, reaction: 0,
            exaggerateBeat: false, debugStage: undefined });
          readCanonicalField();
        } finally {
          calibratingCover = false;
          renderer.setSize(cssW, cssH, 1); previousFrame = [];
        }
      }
      // Dual-kawase depth; the heavy blur comes from the low-res target.
      // One fewer flow blur level retains regional artwork contrast.
      // The historical grade and device-pixel dither shaders are unchanged.
      const iters = Math.max(1, Math.round(params.blurIterations ?? DEFAULT_BLUR_ITERATIONS) - (params.flowMode === "drift" ? 0 : 1));
      const breath = Math.max(0, ...(params.kickPulseByOwner ?? [0]));
      const kickBreath = breath * Math.max(0, params.kickPulseAmount ?? 0) * Math.max(0, params.reaction ?? 1);
      const reactionDarkness = Math.max(0, params.reactionDarkness ?? 0.07) * (params.exaggerateBeat ? 5 : 1);
      const expansionAmount = Math.max(0, params.expansionAmount ?? 0.085) * (params.exaggerateBeat ? 5 : 1);
      const inputs = [cssW, cssH, iters, params.resolutionLongEdge,
        params.driftPhase, params.motionSpeed, params.blobScale,
        params.twistAngle, params.twistRadius, params.saturation,
        params.darkness, params.hueShift, kickBreath, reactionDarkness, expansionAmount,
        params.ditherOff ? 0 : params.ditherStrength ?? 0.6, params.showReactionDifference ? 1 : 0];
      inputs.push(params.flowMode === "drift" ? 0 : 1, params.flowSpeed ?? .52,
        params.massCount ?? 5, params.edgeEntryAmount ?? 1, params.breathingAmount ?? 0.1, params.appearanceStage ?? 0, params.smoothness ?? .9, params.vibrance ?? 1);
      inputs.push(coverMode ? 1 : 0);
      if (inputs.every((value, index) => value === previousFrame[index])) return;
      previousFrame = inputs;
      // Prepared flow has one explicit device-pixel dither pass. Suppress
      // implicit framebuffer dithering so independent export contexts agree.
      // Historical flow and drift retain their original WebGL state.
      if (coverMode || params.flowMode !== "drift" && (params.appearanceStage ?? 0) >= 1) gl.disable(gl.DITHER);
      else gl.enable(gl.DITHER);
      let frameQuery: WebGLQuery | null = null;
      let frameSubmission: PreviewGpuSubmission | null = null;
      if (previewPerfEnabled() && !params.debugStage && !calibratingCover) {
        pollTimers();
        if (gpuTimer && pendingTimers.length < 8) {
          frameQuery = gl.createQuery();
          if (frameQuery) gl.beginQuery(gpuTimer.TIME_ELAPSED_EXT,frameQuery);
        }
        frameSubmission = { sourceId: gpuSourceId, id: ++gpuSubmissionId, submittedAt: performance.now(), t: params.t, activeKick: kickBreath > 0 };
        markPreviewGpuSubmission(frameSubmission, frameQuery ? "query pending" : !gpuTimer ? "GPU timer unsupported" : pendingTimers.length >= 8 ? "GPU timer queue full" : "GPU timer allocation failed");
      }
      ensurePool(cssW, cssH, 1, Math.max(96, Math.round(params.resolutionLongEdge)), iters);
      const debugSearch = typeof window !== "undefined" ? window.location.search : '';
      if (debugSearch !== lastDebugSearch) {
        ambientDebugEnabled = new URLSearchParams(debugSearch).has('ambientDebug');
        lastDebugSearch = debugSearch;
      }
      if (ambientDebugEnabled) {
        const info = JSON.stringify({ finalCanvas: [cssW, cssH], gradedTarget: [pool.D!.w, pool.D!.h],
          targetFormat: rtInternalFormat === gl.RGBA16F ? "RGBA16F" : "RGBA8",
          ditherStrength: params.ditherOff ? 0 : params.ditherStrength ?? 0.6,
          ditherPass: "static device pixels" });
        if (info !== lastDitherLog) { console.info("[ambient-dither-path]", info); lastDitherLog = info; }
      }
      const lw = pool.A!.w;
      const lh = pool.A!.h;
      const long = Math.max(lw, lh);
      const cx = lw / 2;
      const cy = lh / 2;
      const driftT = params.driftPhase;

      const flowMode = params.flowMode !== "drift";
      const appearanceStage = params.appearanceStage ?? 0;
      activeFlowAppearanceStage = flowMode ? coverMode ? 1 : appearanceStage : 0;
      if (ambientDebugEnabled) {
      const flowPath = JSON.stringify({ path: flowMode ? "appleAmbient/artwork-flow-v2" : "appleAmbient/artwork-drift",
        massCount: flowMode ? params.massCount ?? 5 : 4, flowSpeed: params.flowSpeed ?? .52,
        edgeEntryAmount: params.edgeEntryAmount ?? 1, breathingAmount: params.breathingAmount ?? 0.1,
        colorSource: 'historical bilinear artwork texture and post-blur OKLab grade; no average fill', reaction: "all regions upstream of normalized blend", expansionAmount, reactionDarkness,
        flowExpansionGain: flowMode ? FLOW_EXPANSION_GAIN : 1,
        effectiveExpansionAmount: flowMode ? expansionAmount * FLOW_EXPANSION_GAIN : expansionAmount });
      if (flowPath !== lastFlowLog) {
        console.info("[ambient-flow-path]", flowPath); lastFlowLog = flowPath;
      }
      }

      // --- pass 1: four artwork copies, biggest at the back ---
      bindTarget(pool.A, lw, lh);
      if (flowMode) {
        clearTarget();
        const masses = sampleAmbientFlow(driftT, params);
        const flow = coverMode ? coverFlow! : appearanceStage === 4 ? programs.flowPrepared : programs.flow;
        activeFlowProgram = flow;
        gl.useProgram(flow.prog);
        if (coverMode || appearanceStage === 4) flow.set1i('uCount',masses.length);
        else gl.uniform1i(flow.loc("uCount"), masses.length);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        if (!coverMode && appearanceStage !== 4) gl.uniform1i(flow.loc("uTex"), 0);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D,coverMode ? coverTex : artworkTex);
        if (!coverMode && appearanceStage !== 4) gl.uniform1i(flow.loc("uArtworkSource"),1);
        if (!coverMode && appearanceStage !== 4) gl.uniform1f(flow.loc("uAppearanceStage"),appearanceStage);
        // A symmetric center avoids the earlier one-sided yellow bias.
        // Incoherent pale hues fade to an identity mapping.
        if (!coverMode && appearanceStage !== 4) {
        gl.uniform4fv(flow.loc("uArtworkHueMapping"),preparedHueMapping);
        gl.uniform3f(flow.loc("uArtworkTone"),artworkSource.meanLightness,
          artworkSource.targetLightness / Math.max(1e-6,artworkSource.meanLightness) / .82,
          artworkSource.chromaP90 / Math.max(1e-6,artworkSource.meanLightness));
        gl.uniform1f(flow.loc("uSmoothness"), Math.max(0,Math.min(1,params.smoothness ?? .9)));
        } else if (!coverMode) flow.set1f('uSmoothness',Math.max(0,Math.min(1,params.smoothness ?? .9)));
        // Radius settles a little sooner than source lightness, avoiding a
        // late geometry-only lift while retaining the exact peak fraction.
        const expansion = 1 + Math.min(params.exaggerateBeat ? 1 : 0.20,
          expansionAmount * FLOW_EXPANSION_GAIN * Math.pow(Math.min(1, kickBreath), 1.15));
        const geometry = new Float32Array(32), weights = new Float32Array(8);
        masses.forEach((mass, i) => {
          const center = i < 2 ? mass.center.map(v => .5 + .2 * (v - .5)) : mass.center;
          const radius = i < 2 ? mass.radius.map(v => v * 2) : mass.radius;
          geometry.set([...center, radius[0] * params.blobScale * expansion, radius[1] * params.blobScale * expansion], i * 4);
          weights[i] = mass.weight;
        });
        gl.uniform4fv(flow.loc("uMass[0]"), geometry);
        gl.uniform1fv(flow.loc("uWeight[0]"), weights);
        gl.uniform1f(flow.loc("uBreath"), Math.min(1, kickBreath));
        gl.uniform1f(flow.loc("uDarkness"), Math.min(0.30, reactionDarkness));
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      } else {
      // Positive coverage weight everywhere; derived from artwork only.
      gl.clearColor(average[0] * 0.12, average[1] * 0.12, average[2] * 0.12, 0.12);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      const layer = programs.layer;
      gl.useProgram(layer.prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(layer.loc("uTex"), 0);
      gl.uniform2f(layer.loc("uFrame"), lw, lh);
      gl.bindVertexArray(vao);
      for (let i = 0; i < 4; i++) {
        // All four copies react together, with fixed per-copy amplitudes.
        const variation = [1.0, 0.9, 0.8, 1.2][i]!;
        const regionBreath = Math.min(1, kickBreath) * variation;
        const angle = APPLE_ROTATION_SPEEDS[i]! * params.motionSpeed * driftT;
        let offX = 0;
        let offY = 0;
        if (i >= 2) {
          const orbitAngle = APPLE_ORBIT_RATIO * angle + (APPLE_ORBIT_PHASE[i] ?? 0);
          const orbitR = APPLE_ORBIT_RADIUS * long;
          offX = orbitR * Math.cos(orbitAngle);
          offY = orbitR * Math.sin(orbitAngle);
        }
        if (i === 3) {
          offX += APPLE_SMALL_COPY_CENTER_OFFSET * long;
          offY += APPLE_SMALL_COPY_CENTER_OFFSET * long;
        }
        const size = APPLE_COPY_SCALES[i]! * params.blobScale * long * (1 + Math.min(0.20, expansionAmount * Math.min(1, kickBreath)));
        gl.uniform2f(layer.loc("uCenter"), cx + offX, cy + offY);
        gl.uniform2f(layer.loc("uSize"), size, size);
        gl.uniform1f(layer.loc("uAngle"), angle);
        gl.uniform1f(layer.loc("uRegionBreath"), regionBreath);
        gl.uniform1f(layer.loc("uRegionDarkness"), Math.min(0.30, reactionDarkness));
        gl.uniform1f(layer.loc("uRegionWeight"), [1, 0.7, 0.5, 0.35][i]!);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      gl.disable(gl.BLEND);
      }

      // --- pass 2: twist at frame center (RMS wobble folded in) ---
      bindTarget(pool.B, lw, lh);
      clearTarget();
      const twist = programs.twist;
      gl.useProgram(twist.prog);
      gl.uniform2f(twist.loc("uFrame"), lw, lh);
      gl.uniform2f(twist.loc("uCenter"), cx, cy);
      gl.uniform1f(
        twist.loc("uAngle"),
        flowMode ? 0 : params.twistAngle
      );
      gl.uniform1f(twist.loc("uRadius"), params.twistRadius * long);
      drawFullscreen(twist, pool.A!.tex);

      // --- pass 3: dual-kawase blur chain on the low-res target ---
      const down = programs.down;
      const up = programs.up;
      let src: Rt = pool.B!;
      for (let i = 0; i < pool.down.length; i++) {
        const dst = pool.down[i]!;
        bindTarget(dst, dst.w, dst.h);
        clearTarget();
        gl.useProgram(down.prog);
        gl.uniform2f(down.loc("uTexel"), BACKGROUND_BLUR_SPREAD / src.w, BACKGROUND_BLUR_SPREAD / src.h);
        drawFullscreen(down, src.tex);
        src = dst;
      }
      for (let i = 0; i < pool.up.length; i++) {
        const dst = pool.up[i]!;
        bindTarget(dst, dst.w, dst.h);
        clearTarget();
        gl.useProgram(up.prog);
        gl.uniform2f(up.loc("uTexel"), BACKGROUND_BLUR_SPREAD / src.w, BACKGROUND_BLUR_SPREAD / src.h);
        drawFullscreen(up, src.tex);
        src = dst;
      }
      // Final up into C at full low-res (then bilinear-upscaled by the
      // final pass straight to the canvas).
      bindTarget(pool.C, lw, lh);
      clearTarget();
      gl.useProgram(up.prog);
      gl.uniform2f(up.loc("uTexel"), BACKGROUND_BLUR_SPREAD / src.w, BACKGROUND_BLUR_SPREAD / src.h);
      drawFullscreen(up, src.tex);

      if (calibratingCover) return;

      let gradedSource = pool.C!;
      const fusedFlowGrade = coverMode || flowMode && appearanceStage === 4 && (params.vibrance ?? 1) === 1;
      if (coverMode) {
        const grade = resolveCoverStatisticsColor(coverSource!.statistics, canonicalField!, coverModel);
        bindTarget(pool.D, pool.D!.w, pool.D!.h); clearTarget();
        const program = coverGrade!;
        gl.useProgram(program.prog);
        program.set3f('uCoverGrade', grade.targetLightness, grade.lightnessGain, grade.chromaGain);
        program.set1f('uCanonicalMean', canonicalField!.meanLightness);
        program.set1f('uVibrance', Math.max(0, Math.min(1.5, params.vibrance ?? 1)));
        program.set1f('uChromaLimit', coverChromaLimit(coverSource!.statistics.meanChroma));
        drawFullscreen(program, pool.C!.tex, true);
      } else if (flowMode) {
        const resolveTarget = fusedFlowGrade ? pool.D! : pool.B!;
        bindTarget(resolveTarget, resolveTarget.w, resolveTarget.h);
        clearTarget();
        const resolve = fusedFlowGrade ? programs.flowFinalApple : programs.flowResolve;
        gl.useProgram(resolve.prog);
        if (!fusedFlowGrade) {
        gl.uniform1f(resolve.loc("uAppearanceStage"),appearanceStage);
        const vibranceGain = Math.min(1.35,Math.sqrt(artworkSource.meanLightness / Math.max(.000001,2.4*artworkSource.chromaP90)));
        gl.uniform3f(resolve.loc("uVibranceGrade"),vibranceGain,
          1-Math.max(0,Math.min(.95,params.darkness)),params.saturation);
        const shoulderChromatic=Math.max(0,Math.min(1,(artworkSource.chromaP90-.10)/.08));
        gl.uniform2f(resolve.loc("uVibranceShoulder"),artworkSource.targetLightness*(.215+.04*shoulderChromatic),Math.max(0,Math.min(1.5,params.vibrance ?? 1)));
        gl.uniform1f(resolve.loc("uVibrancePeakCeiling"),artworkSource.targetLightness*.28*Math.max(0,Math.min(1.5,params.vibrance ?? 1)));
        } else {
          resolve.set3f('uVibranceGrade',preparedVibranceGain,1-Math.max(0,Math.min(.95,params.darkness)),params.saturation);
          resolve.set1f('uSaturation', params.saturation);
          resolve.set1f('uDarkness', params.darkness);
          resolve.set1f('uHueShift', params.hueShift);
        }
        drawFullscreen(resolve, pool.C!.tex, fusedFlowGrade);
        if (!fusedFlowGrade) gradedSource = pool.B!;
      }

      // --- pass 4: native-resolution high-precision OKLab grade ---
      // Stage four already wrote the fused resolve/grade into this target.
      if (!fusedFlowGrade) {
      bindTarget(pool.D, pool.D!.w, pool.D!.h);
      clearTarget();
      const fin = programs.final;
      gl.useProgram(fin.prog);
      gl.uniform1f(fin.loc("uSaturation"), params.saturation);
      gl.uniform1f(fin.loc("uDarkness"), params.darkness);
      gl.uniform1f(fin.loc("uHueShift"), params.hueShift);
      drawFullscreen(fin, gradedSource.tex);
      }
      // --- pass 5: static dither and sole 8-bit quantization at device pixels ---
      bindTarget(null, cssW, cssH);
      clearTarget();
      const dither = programs.dither;
      gl.useProgram(dither.prog);
      gl.activeTexture(gl.TEXTURE3);
      gl.bindTexture(gl.TEXTURE_2D, grainTexture);
      gl.uniform1i(dither.loc("uBackgroundGrain"), 3);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1f(dither.loc("uDitherStrength"), params.ditherOff ? 0 : Math.max(0, Math.min(1.5, params.ditherStrength ?? 0.6)));
      drawFullscreen(dither, pool.D!.tex);
      gl.bindVertexArray(null);
      if (frameQuery && gpuTimer && frameSubmission) { gl.endQuery(gpuTimer.TIME_ELAPSED_EXT); pendingTimers.push({ query: frameQuery, submission: frameSubmission, disjoint: false }); }
    },
    debugFlow(params) {
      const masses = sampleAmbientFlow(params.driftPhase, params);
      if (params.flowMode === "drift") return masses;
      // Read the geometry actually uploaded to the GPU, including all size
      // transforms and reaction. The proof compares same-time rest/peak.
      return masses.map((mass, i) => {
        const geometry = gl.getUniform(activeFlowProgram.prog, activeFlowProgram.loc(`uMass[${i}]`)) as Float32Array | null;
        return geometry ? { ...mass,
          center: [geometry[0]!, geometry[1]!] as [number, number],
          radius: [geometry[2]!, geometry[3]!] as [number, number],
        } : mass;
      });
    },
    debugRegionReaction(darkness = 0.07) {
      if (!gl.getExtension("EXT_color_buffer_float")) throw new Error("Internal reaction proof requires EXT_color_buffer_float and RGBA32F readback");
      const size = 256;
      const state = {
        drawFramebuffer: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null,
        readFramebuffer: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null,
        readBuffer: gl.getParameter(gl.READ_BUFFER) as number,
        viewport: gl.getParameter(gl.VIEWPORT) as Int32Array,
        program: gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null,
        vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null,
        activeTexture: gl.getParameter(gl.ACTIVE_TEXTURE) as number,
        blend: gl.isEnabled(gl.BLEND), scissor: gl.isEnabled(gl.SCISSOR_TEST), dither: gl.isEnabled(gl.DITHER),
        colorMask: gl.getParameter(gl.COLOR_WRITEMASK) as boolean[],
        packAlignment: gl.getParameter(gl.PACK_ALIGNMENT) as number,
        packRowLength: gl.getParameter(gl.PACK_ROW_LENGTH) as number,
        packSkipPixels: gl.getParameter(gl.PACK_SKIP_PIXELS) as number,
        packSkipRows: gl.getParameter(gl.PACK_SKIP_ROWS) as number,
        packBuffer: gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING) as WebGLBuffer | null,
      };
      gl.activeTexture(gl.TEXTURE0);
      const texture0 = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
      gl.activeTexture(gl.TEXTURE1);
      const texture1 = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
      gl.activeTexture(gl.TEXTURE0);
      const effectiveDarkness = Math.max(0, Math.min(0.30, Number.isFinite(darkness) ? darkness : 0.07));
      try {
        if (!reactionProofProgram) {
          reactionProofProgram = new Program(gl, VERT_FULLSCREEN, FRAG_REACTION_PROOF);
          // Program owns these debug-only attached shaders until disposal.
          for (const shader of gl.getAttachedShaders(reactionProofProgram.prog) ?? []) gl.deleteShader(shader);
        }
        if (!reactionProofTarget) {
          const proofTexture = gl.createTexture(), fbo = gl.createFramebuffer();
          if (!proofTexture || !fbo) {
            gl.deleteTexture(proofTexture); gl.deleteFramebuffer(fbo);
            throw new Error("Could not allocate internal reaction proof target");
          }
          reactionProofTarget = { tex: proofTexture, fbo, w: size, h: size };
          gl.bindTexture(gl.TEXTURE_2D, proofTexture);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, size, size, 0, gl.RGBA, gl.FLOAT, null);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, proofTexture, 0);
          if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            freeRt(reactionProofTarget); reactionProofTarget = null;
            throw new Error("RGBA32F internal reaction proof target is incomplete");
          }
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, reactionProofTarget.fbo);
        gl.readBuffer(gl.COLOR_ATTACHMENT0);
        gl.viewport(0, 0, size, size);
        gl.disable(gl.BLEND); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.DITHER);
        gl.colorMask(true, true, true, true);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.pixelStorei(gl.PACK_ALIGNMENT, 1);
        gl.pixelStorei(gl.PACK_ROW_LENGTH, 0); gl.pixelStorei(gl.PACK_SKIP_PIXELS, 0); gl.pixelStorei(gl.PACK_SKIP_ROWS, 0);
        const proofProgram = reactionProofProgram;
        gl.useProgram(proofProgram.prog);
        gl.uniform1f(proofProgram.loc("uDarkness"), effectiveDarkness);
        gl.uniform1i(proofProgram.loc("uPrepared"),0);
        const read = (breath: number) => {
          gl.uniform1f(proofProgram.loc("uBreath"), breath);
          drawFullscreen(proofProgram, tex);
          const pixels = new Float32Array(size * size * 4);
          gl.readPixels(0, 0, size, size, gl.RGBA, gl.FLOAT, pixels);
          if (pixels[3] !== 1 || !pixels.every(Number.isFinite)) throw new Error("Internal reaction float readback failed");
          return pixels;
        };
        const rest = read(0), peak = read(1);
        const classes = [
          { name: "all", accepts: (_L: number, _C: number) => true },
          { name: "strongColoredMidtones", accepts: (L: number, C: number) => L >= 0.45 && L <= 0.65 && C >= 0.085 },
          { name: "neutral", accepts: (_L: number, C: number) => C < 0.005 },
          { name: "luminanceExtremes", accepts: (L: number, _C: number) => L <= 0.25 || L >= 0.85 },
          { name: "unreactive", accepts: (L: number, C: number) => C <= 0.025 || L <= 0.25 || L >= 0.85 },
        ].map(({ name, accepts }) => {
          const dips: number[] = [];
          let chromaBefore = 0, chromaAfter = 0, maxChromaIncrease = 0, maxLIncrease = 0, maxHueErrorDegrees = 0;
          let exactlyChangedSamples = 0;
          for (let i = 0; i < rest.length; i += 4) {
            const L = rest[i]!, C = Math.hypot(rest[i + 1]!, rest[i + 2]!);
            if (!accepts(L, C)) continue;
            const nextC = Math.hypot(peak[i + 1]!, peak[i + 2]!);
            if (peak[i] !== rest[i] || peak[i + 1] !== rest[i + 1] || peak[i + 2] !== rest[i + 2]) exactlyChangedSamples++;
            dips.push(L > 1e-6 ? 100 * (L - peak[i]!) / L : 0);
            chromaBefore += C; chromaAfter += nextC;
            maxChromaIncrease = Math.max(maxChromaIncrease, nextC - C);
            maxLIncrease = Math.max(maxLIncrease, peak[i]! - L);
            if (C >= 0.005 && nextC >= 0.005) {
              const delta = Math.atan2(peak[i + 2]!, peak[i + 1]!) - Math.atan2(rest[i + 2]!, rest[i + 1]!);
              maxHueErrorDegrees = Math.max(maxHueErrorDegrees, Math.abs(Math.atan2(Math.sin(delta), Math.cos(delta))) * 180 / Math.PI);
            }
          }
          dips.sort((a, b) => a - b);
          const percentile = (q: number) => dips.length ? dips[Math.round((dips.length - 1) * q)] : null;
          return { name, count: dips.length, fraction: dips.length / (size * size), exactlyChangedSamples,
            minDipPercent: percentile(0), p5DipPercent: percentile(0.05), medianDipPercent: percentile(0.5), p95DipPercent: percentile(0.95), maxDipPercent: percentile(1),
            meanDipPercent: dips.length ? dips.reduce((sum, v) => sum + v, 0) / dips.length : null,
            meanChromaBefore: dips.length ? chromaBefore / dips.length : null, meanChromaAfter: dips.length ? chromaAfter / dips.length : null,
            maxChromaIncrease, maxLIncrease, maxHueErrorDegrees };
        });
        const all = classes[0]!, midtones = classes[1]!, unreactive = classes[4]!;
        const transferred=[];
        // The prepared program has a const stage, so retain its actual render
        // parameter rather than querying a nonexistent uniform location.
        const stage=activeFlowAppearanceStage;
        if(stage>=1) {
          gl.uniform1f(proofProgram.loc('uAppearanceStage'),stage);
          if (activeFlowProgram !== coverFlow) {
          gl.uniform3fv(proofProgram.loc('uArtworkTone'),gl.getUniform(activeFlowProgram.prog,activeFlowProgram.loc('uArtworkTone')) as Float32Array);
          gl.uniform1f(proofProgram.loc('uSmoothness'),Number(gl.getUniform(activeFlowProgram.prog,activeFlowProgram.loc('uSmoothness'))));
          }
          gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_2D,activeFlowProgram === coverFlow ? coverTex : artworkTex);
          gl.uniform1i(proofProgram.loc('uArtworkSource'),1);
          const count=Number(gl.getUniform(activeFlowProgram.prog,activeFlowProgram.loc('uCount')));
          for(let mass=0;mass<count;mass++) {
            gl.uniform1i(proofProgram.loc('uProofMassIndex'),mass);
            gl.uniform4fv(proofProgram.loc('uProofMass'),gl.getUniform(activeFlowProgram.prog,activeFlowProgram.loc(`uMass[${mass}]`)) as Float32Array);
            gl.uniform1i(proofProgram.loc('uPrepared'),1);
            const rawRest=read(0),rawPeak=read(1);
            gl.uniform1i(proofProgram.loc('uPrepared'),2);
            const preparedRest=read(0),preparedPeak=read(1);
            let maxDipErrorPercent=0,rawMeanDipPercent=0,preparedMeanDipPercent=0,samples=0;
            for(let i=0;i<rawRest.length;i+=4) {
              if(rawRest[i]<=1e-6 || preparedRest[i]<=1e-6)continue;
              const rawDip=100*(1-rawPeak[i]/rawRest[i]),preparedDip=100*(1-preparedPeak[i]/preparedRest[i]);
              maxDipErrorPercent=Math.max(maxDipErrorPercent,Math.abs(rawDip-preparedDip));
              rawMeanDipPercent+=rawDip;preparedMeanDipPercent+=preparedDip;samples++;
            }
            transferred.push({mass,samples,maxDipErrorPercent,rawMeanDipPercent:rawMeanDipPercent/Math.max(1,samples),preparedMeanDipPercent:preparedMeanDipPercent/Math.max(1,samples),pass:samples>0&&maxDipErrorPercent<.001});
          }
        }
        return {
          method: "GPU highp fragment embeds the same FLOW_REACTION reactLab function as the production flow shader; actual uploaded artwork texture sampled on a 256x256 grid; rest/peak OKLab written directly to RGBA32F and read as FLOAT",
          scope: "Per-source reaction before flow blending, expansion, chroma shoulder, blur, final grade and device dither; no displayed-frame invariance claim",
          width: size, height: size, targetFormat: "RGBA32F", breath: [0, 1], reactionDarkness: effectiveDarkness,
          colorPipeline: activeFlowProgram === coverFlow ? 'cover-statistics' : 'current',
          classes, transferred, transferScope:'Five actual uploaded mass geometries; shared production preparation function before blending; RGBA32F paired rest/peak at identical UVs', tolerances: { absoluteLAndChroma: 0.000002, hueDegrees: 0.01, dipPercent: 0.01 },
          checks: { LNeverRises: all.maxLIncrease <= 0.000002, chromaNeverRises: all.maxChromaIncrease <= 0.000002, huePreserved: all.maxHueErrorDegrees <= 0.01,
            coloredMidtonesDip6To7Percent: midtones.count > 0 && midtones.minDipPercent! >= 6 - 0.01 && midtones.maxDipPercent! <= 7 + 0.01,
            unreactiveSamplesExactlyUnchanged: unreactive.count > 0 && unreactive.exactlyChangedSamples === 0,
            nonuniformDip: all.maxDipPercent! - all.minDipPercent! > 1 },
        };
      } finally {
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, state.drawFramebuffer);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, state.readFramebuffer); gl.readBuffer(state.readBuffer);
        gl.viewport(state.viewport[0]!, state.viewport[1]!, state.viewport[2]!, state.viewport[3]!);
        gl.useProgram(state.program); gl.bindVertexArray(state.vao);
        gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, texture1);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, texture0); gl.activeTexture(state.activeTexture);
        for (const [cap, enabled] of [[gl.BLEND, state.blend], [gl.SCISSOR_TEST, state.scissor], [gl.DITHER, state.dither]] as const) enabled ? gl.enable(cap) : gl.disable(cap);
        gl.colorMask(state.colorMask[0]!, state.colorMask[1]!, state.colorMask[2]!, state.colorMask[3]!);
        gl.pixelStorei(gl.PACK_ALIGNMENT, state.packAlignment);
        gl.pixelStorei(gl.PACK_ROW_LENGTH, state.packRowLength); gl.pixelStorei(gl.PACK_SKIP_PIXELS, state.packSkipPixels); gl.pixelStorei(gl.PACK_SKIP_ROWS, state.packSkipRows);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, state.packBuffer);
      }
    },
    debugStats() {
      if (!pool.A) return null;      const bands = 6;
      const readRt = (rt: Rt): number[] => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, rt.fbo);
        let px: Float32Array;
        if (rtInternalFormat === gl.RGBA16F) {
          const raw = new Uint16Array(rt.w * rt.h * 4);
          gl.readPixels(0, 0, rt.w, rt.h, gl.RGBA, gl.HALF_FLOAT, raw);
          const toF = (u: number) => {
            const s = (u >> 15) & 1;
            const e = (u >> 10) & 0x1f;
            const m = u & 1023;
            if (e === 0) return (s ? -1 : 1) * m * 2 ** -24;
            if (e === 31) return m ? NaN : (s ? -1 : 1) * Infinity;
            return (s ? -1 : 1) * (1024 + m) * 2 ** (e - 25);
          };
          px = new Float32Array(raw.length);
          for (let i = 0; i < raw.length; i++) px[i] = toF(raw[i]!);
        } else {
          const u = new Uint8Array(rt.w * rt.h * 4);
          gl.readPixels(0, 0, rt.w, rt.h, gl.RGBA, gl.UNSIGNED_BYTE, u);
          px = new Float32Array(u.length);
          for (let i = 0; i < u.length; i++) px[i] = u[i]! / 255;
        }
        const out = new Array<number>(bands).fill(0);
        const counts = new Array<number>(bands).fill(0);
        for (let y = 0; y < rt.h; y++) {
          const band = Math.min(bands - 1, Math.floor((y / rt.h) * bands));
          for (let x = 0; x < rt.w; x++) {
            const i = (y * rt.w + x) * 4;
            out[band]! += (px[i]! + px[i + 1]! + px[i + 2]!) / 3;
            counts[band]!++;
          }
        }
        return out.map((v, i) => Math.round((v / Math.max(1, counts[i]!)) * 1000) / 1000);
      };
      const res: Record<string, number[]> = {
        A_layers: readRt(pool.A),
        B_twist: readRt(pool.B!),
        C_blur: readRt(pool.C!),
      };
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return res;
    },
    debugDrawTexture() {
      bindTarget(null, canvas.width, canvas.height);
      gl.disable(gl.BLEND);
      const fin = programs.final;
      gl.useProgram(fin.prog);
      gl.uniform1f(fin.loc("uSaturation"), 1);
      gl.uniform1f(fin.loc("uDarkness"), 0);
      gl.uniform1f(fin.loc("uHueShift"), 0);
      drawFullscreen(fin, tex);
      gl.bindVertexArray(null);
    },
    debugDrawRt(name: string) {
      const rt = name === "A" ? pool.A : name === "B" ? pool.B : name === "C" ? pool.C : null;
      if (!rt) return;
      bindTarget(null, canvas.width, canvas.height);
      gl.disable(gl.BLEND);
      const fin = programs.final;
      gl.useProgram(fin.prog);
      gl.uniform1f(fin.loc("uSaturation"), 1);
      gl.uniform1f(fin.loc("uDarkness"), 0);
      gl.uniform1f(fin.loc("uHueShift"), 0);
      drawFullscreen(fin, rt.tex);
      gl.bindVertexArray(null);
    },
    dispose() {
      pendingTimers.forEach(pending => {
        markPreviewGpu(null, "Renderer disposed before GPU query completed", pending.submission);
        gl.deleteQuery(pending.query);
      });
      destroyPool();
      freeRt(reactionProofTarget);
      if (reactionProofProgram) gl.deleteProgram(reactionProofProgram.prog);
      gl.deleteTexture(tex);
      gl.deleteTexture(artworkTex);
      gl.deleteTexture(grainTexture);
      gl.deleteTexture(coverTex);
      if (coverFlow) gl.deleteProgram(coverFlow.prog);
      if (coverGrade) gl.deleteProgram(coverGrade.prog);
      gl.deleteBuffer(vbo);
      gl.deleteVertexArray(vao);
      Object.values(programs).forEach((p) => gl.deleteProgram(p.prog));
    },
  };

  return renderer;
}
