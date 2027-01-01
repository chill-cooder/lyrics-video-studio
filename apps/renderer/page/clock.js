// Loaded before React or audio engines. Native time is retained for timing only.
(() => {
  const realNow = performance.now.bind(performance);
  let now = 0, id = 0;
  const callbacks = new Map();
  Object.defineProperty(performance, 'now', { value:()=>now });
  window.requestAnimationFrame = fn => { callbacks.set(++id, fn); return id; };
  window.cancelAnimationFrame = n => callbacks.delete(n);
  window.__clock = { realNow, step(ms) { now=ms; const rows=[...callbacks.values()]; callbacks.clear(); for (const fn of rows) fn(ms); } };
  window.__songtime = 0;
  for (const [key,get] of Object.entries({currentTime:()=>window.__songtime,paused:()=>false,seeking:()=>false,ended:()=>false,duration:()=>window.__job.audioDuration})) {
    Object.defineProperty(HTMLMediaElement.prototype, key, { configurable:true, get, set:()=>{} });
  }
  window.__freezeAmbientQuality = true;
})();
