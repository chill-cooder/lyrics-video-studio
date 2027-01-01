// Runs inside the export page. Each frame is drawn, composed and converted to the
// encoder's own pixel layout on the GPU, then read back while later frames are drawn.
// Lyrics are the real page elements, drawn into a canvas by Chromium itself.
window.__createEngine = async ({renderer = 0, renderers = 1, readbacks = 4, slots = 6, marker, post}) => {
  const job = window.__job, {width: w, height: h, depth} = job, now = window.__clock.realNow;
  const scene = window.__composition, ambient = window.__appleRenderer, {gl} = ambient.debugTexture();
  const frameBytes = w * h * (depth === 10 ? 3 : 1.5);
  const times = {stepMs: 0, lyricsMs: 0, drawMs: 0, readMs: 0, writeMs: 0, waitGpuMs: 0, waitEncoderMs: 0, lyricFrames: 0, frames: 0};
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  // A real task turn: fences, observers and React's own queue only advance between tasks.
  const channel = new MessageChannel(), turns = [];
  channel.port1.onmessage = () => turns.shift()();
  const turn = () => new Promise(resolve => { turns.push(resolve); channel.port2.postMessage(0); });
  const pool = items => {
    const free = [...items], waiting = [];
    return {take: () => free.length ? free.shift() : new Promise(resolve => waiting.push(resolve)),
      give: item => { const next = waiting.shift(); if (next) next(item); else free.push(item); }};
  };

  // The preview draws these layers itself; the export composes them below instead.
  const viz = Array.from(document.querySelectorAll('canvas')).find(c => String(c.parentElement.className).includes('z-[5]'));
  if (!viz) throw Error('Visualizer layer missing');
  viz.setAttribute('data-export-viz', '');
  const style = document.createElement('style');
  style.textContent = `[class*="z-[210]"]{display:none!important}
    html,body,#root,[class*="z-[200]"],[class*="shadow-2xl"]{background:transparent!important}
    /* Nobody sees the page itself, so Chrome need not show the canvas again. */
    #stage{clip-path:inset(0 100% 100% 0)}
    [data-ambient-renderer],[data-export-viz]{visibility:hidden!important}
    [data-lyrics-surface] *{will-change:auto!important;backface-visibility:visible!important}`;
  document.head.append(style);
  const drawAmbient = ambient.render.bind(ambient);
  ambient.render = () => {};

  // ---- Lyrics: page elements straight into a GPU canvas, with no screenshot or PNG.
  const stage = document.getElementById('stage'), content = window.__exportStage, ink = stage.getContext('2d');
  if (typeof ink.drawElementImage !== 'function' || typeof stage.requestPaint !== 'function') throw Error('This browser cannot draw page elements on the GPU');
  const tilt = 7e-4;
  let painted = null, dirty = true;
  stage.addEventListener('paint', () => {
    if (!painted) return;
    ink.setTransform(1, 0, 0, 1, 0, 0); ink.clearRect(0, 0, w, h);
    // Chromium locks level text to whole pixels vertically, so a word rising 4 pixels
    // moved in 4 visible jumps. This slope (0.04 degrees, invisible) turns that off.
    ink.setTransform(1, tilt, 0, 1, 0, -tilt * w / 4);
    ink.drawElementImage(content, 0, 0, w, h);
    painted(); painted = null;
  });
  const observer = new MutationObserver(() => { dirty = true; });
  observer.observe(content, {subtree: true, childList: true, attributes: true, characterData: true});
  observer.observe(document.documentElement, {attributes: true});
  const captureLyrics = () => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('The browser stopped painting lyrics')), 30000);
    painted = () => { clearTimeout(timer); resolve(); };
    stage.requestPaint();
  });

  // ---- Colour path: float compositing, static dither, BT.709 limited range 4:2:0.
  if (!gl.getExtension('EXT_color_buffer_float')) throw Error('Export needs float render targets on this graphics driver');
  if (depth === 10 && ambient.debugTexture().format !== 'RGBA16F') throw Error('10-bit export needs the float background');
  const settings = job.ambientSettings;
  // Strength is set in visible 8-bit steps; one 10-bit code is a quarter of that.
  const dither = (settings?.appleDitherOff ? 0 : Math.max(0, Math.min(1.5, settings?.appleDitherStrength ?? .6))) * 2 ** (depth - 8);
  const float = value => Number.isInteger(value) ? value.toFixed(1) : String(value);
  const texture = (filter = gl.LINEAR) => {
    const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  const layer = () => { const t = texture(); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h); return t; };
  const target = (format, tw, th) => {
    const t = texture(gl.NEAREST), fbo = gl.createFramebuffer();
    gl.texStorage2D(gl.TEXTURE_2D, 1, format, tw, th); gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('Export render target is incomplete');
    return {texture: t, fbo, width: tw, height: th};
  };
  const link = (vertex, fragment) => {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
      const shader = gl.createShader(type); gl.shaderSource(shader, source); gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    const cache = {};
    return {program, at: name => name in cache ? cache[name] : cache[name] = gl.getUniformLocation(program, name)};
  };
  const intro = job.introDuration ? window.__artworkIntro : null, grain = window.__backgroundGrain;
  if (job.introDuration && !intro) throw Error('Export intro is not initialized');
  const screen = `#version 300 es
  void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.-1.,0,1);}`;
  // Canvas layers arrive premultiplied, exactly as the page itself blends them.
  const compose = link(screen, `#version 300 es
  precision highp float;uniform sampler2D src,overlay,viz;out vec4 outColor;
  ${scene ? 'uniform sampler2D sideArt,particles;uniform float artVisible,dustVisible,brighten;' : ''}
  ${grain?.glsl || 'vec3 backgroundGrain(vec3 color,vec2 pixel){return color;}'}
  ${intro ? `uniform float introWeight,introLyrics;vec3 introBackground(vec2 p){return texture(src,vec2(p.x,1.-p.y)).rgb;}${intro.glsl}` : ''}
  vec3 over(vec3 c,vec4 a){return c*(1.-a.a)+a.rgb;}
  void main(){
    vec2 pixel=gl_FragCoord.xy,uv=pixel/vec2(${w}.,${h}.);
    vec3 c=texture(src,vec2(uv.x,1.-uv.y)).rgb;
    c=over(backgroundGrain(c,vec2(pixel.x,${h}.-pixel.y)),texture(viz,uv));
    ${intro ? 'if(introWeight>0.)c=mix(c,artworkIntro(uv),introWeight);' : ''}
    ${scene ? `c=mix(c,vec3(1.),brighten);
    if(dustVisible>0.){vec4 p=texture(particles,uv);c=${scene.additive ? 'c+(1.-c)*p.rgb' : 'over(c,p)'};}
    if(artVisible>0.)c=over(c,texture(sideArt,uv));` : ''}
    c=over(c,texture(overlay,${intro ? 'uv-vec2(0.,(1.-introLyrics)*10./1080.)' : 'uv'})${intro ? '*introLyrics' : ''});
    outColor=vec4(clamp(c,0.,1.),1.);
  }`);
  // One pass writes the whole NV12 (8-bit) or P010 (10-bit) frame: luma rows, then
  // interleaved chroma rows. Dither is added in code values just before the only
  // rounding, and depends on the pixel alone, never on time.
  const [low, luma, chroma] = depth === 10 ? [64, 876, 896] : [16, 219, 224];
  const pack = link(screen, `#version 300 es
  precision highp float;precision highp int;precision highp sampler2D;uniform sampler2D composed;out vec4 outColor;
  float ign(vec2 p){return fract(52.9829189*fract(.06711056*p.x+.00583715*p.y));}
  float noise(ivec2 at,float plane){
    vec2 p=vec2(at)+vec2(plane*113.,plane*79.),cell=floor(p*.5);
    float mag=abs(ign(cell)+ign(cell+vec2(31.,17.))-1.),s=mod(floor(p.x)+floor(p.y),2.)<.5?-1.:1.;
    return mix(ign(p)+ign(p+vec2(47.,23.))-1.,mag*s,.7)*${float(dither)};
  }
  const vec3 weights=vec3(.2126,.7152,.0722);
  float luma(ivec2 p){return clamp(floor(${low}.+dot(texelFetch(composed,p,0).rgb,weights)*${luma}.+noise(p,0.)+.5),${low}.,${low + luma}.);}
  vec2 chroma(ivec2 p){
    ivec2 q=p*2;
    vec3 c=(texelFetch(composed,q,0).rgb+texelFetch(composed,q+ivec2(1,0),0).rgb+texelFetch(composed,q+ivec2(0,1),0).rgb+texelFetch(composed,q+ivec2(1,1),0).rgb)*.25;
    float y=dot(c,weights);vec2 v=vec2((c.b-y)/1.8556,(c.r-y)/1.5748);
    return clamp(floor(${low + chroma / 2}.+v*${chroma}.+vec2(noise(p,1.),noise(p,2.))+.5),${low}.,${low + chroma}.);
  }
  void main(){
    ivec2 o=ivec2(gl_FragCoord.xy);
    ${depth === 10 ? `vec2 v=o.y<${h}?vec2(luma(ivec2(o.x*2,o.y)),luma(ivec2(o.x*2+1,o.y))):chroma(ivec2(o.x,o.y-${h}));
    outColor=vec4(mod(v.x,4.)*64.,floor(v.x/4.),mod(v.y,4.)*64.,floor(v.y/4.))/255.;` :
    `int x=o.x*4;
    outColor=(o.y<${h}?vec4(luma(ivec2(x,o.y)),luma(ivec2(x+1,o.y)),luma(ivec2(x+2,o.y)),luma(ivec2(x+3,o.y))):
      vec4(chroma(ivec2(o.x*2,o.y-${h})),chroma(ivec2(o.x*2+1,o.y-${h}))))/255.;`}
  }`);
  const composed = target(gl.RGBA32F, w, h);
  const vao = gl.createVertexArray(), lyricLayer = layer(), vizLayer = layer(), artLayer = scene ? layer() : null, dustLayer = scene ? layer() : null;
  const grainLayer = grain ? texture(gl.NEAREST) : null;
  if (grain) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, grain.size, grain.size, 0, gl.RGBA, gl.UNSIGNED_BYTE, grain.pixels);
  // Finished frames wait here until the GPU is done with them, then are read directly.
  // Pixel buffers look like the obvious choice, but Chrome discards its fast copy of
  // them on this driver: 45 ms for a 4K frame, against 12 ms this way.
  const pages = pool(Array.from({length: readbacks}, () => target(gl.RGBA8, depth === 10 ? w / 2 : w / 4, h * 1.5)));
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindTexture(gl.TEXTURE_2D, null);
  if (gl.getError()) throw Error('Export graphics setup failed');
  const bind = (program, unit, name, tex, source) => {
    gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tex);
    if (program) gl.uniform1i(program.at(name), unit);
    if (source) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
  };
  function draw(time, newLyrics, packed) {
    const absolute = job.trimStart + time, proof = window.__ambientProof;
    drawAmbient({...proof.params, ...proof.sample(absolute), t: absolute, driftPhase: absolute});
    gl.disable(gl.BLEND); gl.disable(gl.DITHER); gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(vao); gl.useProgram(compose.program);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    bind(compose, 0, 'src', ambient.debugTexture().texture);
    bind(compose, 1, 'overlay', lyricLayer, newLyrics ? stage : null);
    bind(compose, 2, 'viz', vizLayer, viz);
    if (grain) bind(compose, 3, 'uBackgroundGrain', grainLayer);
    if (scene) {
      const state = window.__compositionFrame, dust = state.count > 0;
      bind(compose, 6, 'sideArt', artLayer, state.visible ? scene.artwork : null);
      bind(compose, 7, 'particles', dustLayer, dust ? scene.particles : null);
      gl.uniform1f(compose.at('artVisible'), state.visible ? 1 : 0); gl.uniform1f(compose.at('dustVisible'), dust ? 1 : 0);
      gl.uniform1f(compose.at('brighten'), state.brighten);
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    intro?.bind(gl, compose.program);
    gl.bindFramebuffer(gl.FRAMEBUFFER, composed.fbo); gl.viewport(0, 0, w, h); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.useProgram(pack.program); bind(pack, 9, 'composed', composed.texture);
    gl.bindFramebuffer(gl.FRAMEBUFFER, packed.fbo); gl.viewport(0, 0, packed.width, packed.height); gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
  function fence() {
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindVertexArray(null); gl.flush();
    return sync;
  }

  // ---- Finished frames go to a ring of slots in one shared file, read by the encoder.
  const worker = new Worker(URL.createObjectURL(new Blob([`(${frameWriter})()`], {type: 'text/javascript'})));
  const ring = pool(Array.from({length: slots}, (_, i) => i)), memory = pool(Array.from({length: 2}, () => new ArrayBuffer(frameBytes)));
  let fail; const failed = new Promise((_, reject) => { fail = reject; }); failed.catch(() => {});
  let written = 0, allWritten; const everythingWritten = new Promise(resolve => { allWritten = resolve; });
  await new Promise((resolve, reject) => {
    worker.onerror = event => { reject(Error(event.message)); fail(Error(event.message)); };
    worker.onmessage = ({data}) => {
      if (data.error) { reject(Error(data.error)); fail(Error(data.error)); return; }
      if (data.open) return resolve();
      memory.give(data.buffer); times.writeMs += data.ms; written++;
      // A posted frame is already with the encoder; a stored one waits in its slot.
      if (post) ring.give(data.slot); else window.__frameReady(JSON.stringify({renderer, frame: data.frame, slot: data.slot}));
      if (written === expected) allWritten();
    };
    worker.postMessage({open: {bytes: frameBytes, slots, marker, post: post && new URL(post, location.href).href}});
  });
  window.__releaseSlot = slot => ring.give(slot);
  const queue = []; let expected = Infinity, wake = null, drawing = true;
  async function drain() {
    for (;;) {
      while (!queue.length) { if (!drawing) return; await new Promise(resolve => { wake = resolve; }); }
      const item = queue[0]; let t = now();
      while (gl.getSyncParameter(item.sync, gl.SYNC_STATUS) !== gl.SIGNALED) { if (gl.isContextLost()) throw Error('The graphics context was lost'); await sleep(1); }
      times.waitGpuMs += now() - t; t = now();
      const slot = await ring.take(), buffer = await memory.take();
      times.waitEncoderMs += now() - t; t = now();
      gl.bindFramebuffer(gl.FRAMEBUFFER, item.page.fbo); gl.readPixels(0, 0, item.page.width, item.page.height, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(buffer)); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.deleteSync(item.sync); queue.shift(); pages.give(item.page); times.readMs += now() - t;
      worker.postMessage({frame: item.frame, slot, buffer}, [buffer]);
    }
  }
  async function render(from = 0, to = job.frames) {
    const draining = drain(); draining.catch(fail);
    expected = 0; for (let n = from; n < to; n++) if (n % renderers === renderer) expected++;
    if (!expected) allWritten();
    for (let n = from; n < to; n++) {
      const time = job.start + n / job.fps; let t = now();
      // Springs and the visualizer carry history, so every renderer steps every frame.
      window.__scene.step(time); times.stepMs += now() - t;
      if (n % renderers !== renderer) continue;
      t = now();
      const fresh = observer.takeRecords().length > 0 || dirty;
      if (fresh) { dirty = false; await captureLyrics(); times.lyricFrames++; } else await turn();
      times.lyricsMs += now() - t;
      const page = await pages.take(); t = now();
      draw(time, fresh, page);
      queue.push({frame: n, page, sync: fence()}); wake?.(); wake = null;
      times.drawMs += now() - t; times.frames++;
      if (times.frames % 240 === 0 && gl.getError()) throw Error('Export graphics commands failed');
    }
    drawing = false; wake?.();
    await draining; await everythingWritten;
    if (gl.getError() || gl.isContextLost()) throw Error('Export graphics commands failed');
    return times;
  }
  return {frameBytes, slots, times, gpu: ambient.debugGpu(), render: (from, to) => Promise.race([render(from, to), failed]),
    // Used by the cloud parity check only.
    debug: {gl, draw, captureLyrics, composed, stage}};

  // Runs in a worker thread: one synchronous copy into the shared file per frame,
  // or one request per frame, in order, on a computer without a shared file.
  function frameWriter() {
    let handle, bytes, post, last = Promise.resolve();
    self.onmessage = message => { last = last.then(() => receive(message)); };
    const receive = async ({data}) => {
      try {
        if (data.open) {
          bytes = data.open.bytes; post = data.open.post;
          if (post) return self.postMessage({open: true});
          const folder = await navigator.storage.getDirectory();
          handle = await (await folder.getFileHandle('frames', {create: true})).createSyncAccessHandle();
          const size = bytes * data.open.slots, tail = new TextEncoder().encode(data.open.marker);
          handle.truncate(size + tail.length); handle.write(tail, {at: size}); handle.flush();
          return self.postMessage({open: true});
        }
        const t = performance.now(), view = new Uint8Array(data.buffer);
        if (post) { const sent = await fetch(post + data.frame, {method: 'POST', body: view}); if (!sent.ok) throw Error('The encoder stopped accepting frames'); }
        else if (handle.write(view, {at: data.slot * bytes}) !== bytes) throw Error('The frame could not be stored');
        self.postMessage({frame: data.frame, slot: data.slot, buffer: data.buffer, ms: performance.now() - t}, [data.buffer]);
      } catch (error) { self.postMessage({error: error.message}); }
    };
  }
};
