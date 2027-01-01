import { ARTWORK_INTRO_GLSL } from './artworkIntroGpu';
import { artworkIntroFrame, introEase, type IntroDuration } from './introSettings';
import { rippleState } from './artworkIntroRipple';
import { paintUnfinished, sampleArtwork } from './artworkIntroVisuals';

/** Offline adapter: absolute project time, shared shader, native float background.
 * Never reads a wall clock or advances a spring by accumulated frame deltas. */
export async function prepareExportArtworkIntro(duration: IntroDuration, width: number, height: number) {
  const image = new Image(); image.src = './poster';
  try { await image.decode(); } catch { throw Error('Export intro artwork failed to load.'); }
  const colors = sampleArtwork(image), field = document.createElement('canvas');
  let frame = artworkIntroFrame(0, duration, width, height);
  let time = 0, fieldTime = NaN;
  const textures = new WeakMap<WebGL2RenderingContext, WebGLTexture[]>();
  return {
    glsl: ARTWORK_INTRO_GLSL,
    step(projectTime: number) {
      time = projectTime;
      frame = artworkIntroFrame(projectTime, duration, width, height);
    },
    bind(gl: WebGL2RenderingContext, program: WebGLProgram) {
      const weight = 1 - introEase(.70, .75, frame.progress);
      gl.uniform1f(gl.getUniformLocation(program, 'introWeight'), weight);
      gl.uniform1f(gl.getUniformLocation(program, 'introLyrics'), introEase(.75, 1, frame.progress));
      if (!weight) return;
      let pair = textures.get(gl);
      if (!pair) {
        pair = [gl.createTexture()!, gl.createTexture()!]; textures.set(gl, pair);
        pair.forEach((texture, i) => {
          gl.activeTexture(gl.TEXTURE4 + i); gl.bindTexture(gl.TEXTURE_2D, texture);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, i ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        });
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D);
      }
      gl.activeTexture(gl.TEXTURE4); gl.bindTexture(gl.TEXTURE_2D, pair[0]);
      if (fieldTime !== time) { paintUnfinished(field, width, height, time, frame.progress, colors); fieldTime = time; }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, field);
      gl.activeTexture(gl.TEXTURE5); gl.bindTexture(gl.TEXTURE_2D, pair[1]);
      gl.uniform1i(gl.getUniformLocation(program, 'fieldTex'), 4);
      gl.uniform1i(gl.getUniformLocation(program, 'artTex'), 5);
      gl.uniform2f(gl.getUniformLocation(program, 'size'), width, height);
      gl.uniform2f(gl.getUniformLocation(program, 'artSize'), frame.artWidth * frame.scale, frame.artHeight * frame.scale);
      const ripple = rippleState(frame.progress);
      gl.uniform2f(gl.getUniformLocation(program, 'artOffset'), 0, 0);
      for (const [name, value] of Object.entries({ progress: frame.progress, blurAmount: frame.blur,
        artOpacity: frame.opacity, appear: frame.appear,
        front: ripple.front, envelope: ripple.envelope, drop: ripple.drop })) gl.uniform1f(gl.getUniformLocation(program, name), value);
    },
  };
}
