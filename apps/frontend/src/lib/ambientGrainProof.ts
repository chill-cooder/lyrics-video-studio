/** Local diagnostic: measure the displayed WebGL background at device pixels. */
export async function measureAmbientGrain(canvas: HTMLCanvasElement) {
  const gl = canvas.getContext("webgl2");
  if (!gl) throw new Error("WebGL2 canvas unavailable");
  const sw = canvas.width, sh = canvas.height;
  const rect = canvas.getBoundingClientRect();
  const w = Math.round(rect.width * devicePixelRatio), h = Math.round(rect.height * devicePixelRatio);
  const read = () => {
    const pixels = new Uint8Array(sw * sh * 4);
    gl.readPixels(0, 0, sw, sh, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    return pixels;
  };
  const first = read();
  const red = new Float32Array(w * h);
  // Browser CSS linear upscale, reproduced at native device pixel positions.
  for (let y = 0; y < h; y++) {
    const sy = Math.max(0, Math.min(sh - 1, (y + 0.5) * sh / h - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(sh - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.max(0, Math.min(sw - 1, (x + 0.5) * sw / w - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(sw - 1, x0 + 1), fx = sx - x0;
      const a = first[(y0 * sw + x0) * 4]! * (1 - fx) + first[(y0 * sw + x1) * 4]! * fx;
      const b = first[(y1 * sw + x0) * 4]! * (1 - fx) + first[(y1 * sw + x1) * 4]! * fx;
      red[y * w + x] = a * (1 - fy) + b * fy;
    }
  }
  const radius = 36, sigma = 12, kernel = new Float32Array(radius * 2 + 1);
  let weight = 0;
  for (let i = -radius; i <= radius; i++) { const v = Math.exp(-i * i / (2 * sigma * sigma)); kernel[i + radius] = v; weight += v; }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= weight;
  const tmp = new Float32Array(red.length), blur = new Float32Array(red.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let i = -radius; i <= radius; i++) sum += red[y * w + Math.max(0, Math.min(w - 1, x + i))]! * kernel[i + radius]!;
    tmp[y * w + x] = sum;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let i = -radius; i <= radius; i++) sum += tmp[Math.max(0, Math.min(h - 1, y + i)) * w + x]! * kernel[i + radius]!;
    blur[y * w + x] = sum;
  }
  let sum = 0, sumSq = 0, pair = 0, rightSq = 0, count = 0;
  for (let y = radius; y < h - radius; y++) for (let x = radius; x < w - radius - 1; x++) {
    const a = red[y * w + x]! - blur[y * w + x]!;
    const b = red[y * w + x + 1]! - blur[y * w + x + 1]!;
    sum += a; sumSq += a * a; pair += a * b; rightSq += b * b; count++;
  }
  const mean = sum / count;
  const std = Math.sqrt(sumSq / count - mean * mean);
  const lag1 = (pair / count - mean * mean) / Math.sqrt((sumSq / count - mean * mean) * (rightSq / count - mean * mean));
  await new Promise(resolve => setTimeout(resolve, 1000));
  const second = read();
  let difference = 0;
  for (let i = 0; i < first.length; i++) difference = Math.max(difference, Math.abs(first[i]! - second[i]!));
  return { output: [w, h], canvas: [sw, sh], residualStd: std, lag1, maxPixelDifferenceAfter1s: difference };
}
