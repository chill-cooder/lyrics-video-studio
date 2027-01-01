/** Shared by the preview, the legacy CSS background and offline composition. */
export const BACKGROUND_GRAIN_SIZE = 256;
export const BACKGROUND_GRAIN_OPACITY = 0.10;
export const BACKGROUND_BLUR_SPREAD = 1.5;

// Smooth falloff: eases alpha so there is no visible edge (no Mach band).
export function softStops(color: [number, number, number], peak: number, steps = 12): string {
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = i / steps;
    const a = peak * Math.pow(1 - t * t * (3 - 2 * t), 2);
    return `rgba(${color.join(",")},${a.toFixed(4)}) ${(t * 100).toFixed(1)}%`;
  }).join(", ");
}

/** A vignette is the same flat-ended falloff, reversed outside its clear center. */
export function softVignetteStops(peak: number, start: number): string {
  const stops = softStops([0, 0, 0], peak).split(", ").reverse();
  return stops.map((stop, i) => stop.replace(/[\d.]+%$/, `${(start + (100 - start) * i / (stops.length - 1)).toFixed(1)}%`)).join(", ");
}

const tiles = new Map<number, Uint8ClampedArray>();
const urls = new Map<number, string>();
/** A fixed seed gives separate preview/export processes exactly the same tile.
 * Math.random() here would make identical exports acquire different noise. */
export function backgroundGrainPixels(size = BACKGROUND_GRAIN_SIZE): Uint8ClampedArray {
  const cached = tiles.get(size);
  if (cached) return cached;
  const pixels = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const random = (sample: number) => {
      let n = (i * 4 + sample + 0x6d2b79f5) >>> 0;
      n = Math.imul(n ^ (n >>> 16), 0x7feb352d);
      n = Math.imul(n ^ (n >>> 15), 0x846ca68b);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };
    // Same four-sample Gaussian approximation as the CSS PNG, with a fixed
    // seed so the live and exported tile remain identical and static.
    const gauss = (random(0) + random(1) + random(2) + random(3) - 2) * 1.732;
    const v = Math.max(0, Math.min(255, Math.round(128 + gauss * 14)));
    pixels[i * 4] = pixels[i * 4 + 1] = pixels[i * 4 + 2] = v;
    pixels[i * 4 + 3] = 255;
  }
  tiles.set(size, pixels);
  return pixels;
}

/** Generated once per tile size, never regenerated on an animation frame. */
export function makeGrainDataUrl(size = BACKGROUND_GRAIN_SIZE): string {
  const cached = urls.get(size);
  if (cached) return cached;
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  const img = ctx.createImageData(size, size);
  img.data.set(backgroundGrainPixels(size));
  ctx.putImageData(img, 0, 0);
  const url = c.toDataURL("image/png");
  urls.set(size, url);
  return url;
}

/** Overlay is applied to background RGB before text/visualizer compositing.
 * Integer texel fetch avoids filtering noise into visible larger clumps. */
export const BACKGROUND_GRAIN_GLSL = `
uniform sampler2D uBackgroundGrain;
vec3 backgroundGrain(vec3 color, vec2 pixel) {
  ivec2 tile = ivec2(mod(floor(pixel), ${BACKGROUND_GRAIN_SIZE}.0));
  float n = texelFetch(uBackgroundGrain, tile, 0).r;
  vec3 overlay = mix(2.0 * color * n, 1.0 - 2.0 * (1.0 - color) * (1.0 - n), step(vec3(0.5), color));
  return mix(color, overlay, ${BACKGROUND_GRAIN_OPACITY});
}`;
