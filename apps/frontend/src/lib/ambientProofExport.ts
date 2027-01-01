import { createAppleAmbientRenderer, type AppleAmbientFrameParams } from './appleAmbient';
import { exportBeatTime } from './exportTiming';

/** Background-frame export. Audio-output latency and preview lookahead are excluded. */
export async function renderAmbientExportFrame(sourceUrl: string, width: number, height: number,
  params: AppleAmbientFrameParams, frameIndex: number, fps: 30 | 60 = 60) {
  const canvas = document.createElement('canvas');
  const renderer = await createAppleAmbientRenderer(canvas, sourceUrl);
  if (!renderer) throw Error('Export renderer unavailable');
  try {
    renderer.setSize(width, height, 1);
    const time = exportBeatTime(frameIndex, fps, 0);
    renderer.render({ ...params, t: time, driftPhase: time });
    // Offline frames must complete before their independent renderer releases
    // GPU resources. This synchronization never enters preview rendering.
    canvas.getContext('webgl2')!.finish();
    return canvas;
  } finally { renderer.dispose(); }
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob); const link = document.createElement('a');
  link.href = url; link.download = name;
  // Embedded browsers may not expose a download path. A DOM-backed local
  // export also lets the proof harness read the exact bytes without fetching
  // hidden app state or changing the renderer through browser evaluation.
  if (window.location.pathname === '/ambient-proof' || window.location.pathname === '/dev/ambient-lab') {
    const reader=new FileReader();
    reader.onload=()=>{
      document.getElementById('ambient-proof-export-container')?.remove();
      link.id='ambient-proof-export';link.textContent=`Proof export ready: ${name}`;
      const data=String(reader.result).split(',')[1],size=1024*1024,count=Math.ceil(data.length/size);
      const box=document.createElement('div');box.id='ambient-proof-export-container';
      box.style.cssText='position:fixed;bottom:8px;left:8px;z-index:9999;padding:8px;background:#111;color:white;font:12px sans-serif';
      const index=document.createElement('input');index.type='number';index.min='0';index.max=String(count-1);index.value='0';index.setAttribute('aria-label','Proof export chunk');index.style.cssText='width:70px;color:black';
      const show=()=>{const i=Math.max(0,Math.min(count-1,Number(index.value)||0));link.setAttribute('data-export-bytes',data.slice(i*size,(i+1)*size));link.setAttribute('data-chunk-index',String(i));};
      link.setAttribute('data-total-chunks',String(count));index.addEventListener('input',show);show();
      box.append(link,document.createTextNode(` · ${count} chunks · `),index);document.body.appendChild(box);
    };
    reader.readAsDataURL(blob);
  }
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
export async function saveBackgroundStill(canvas: HTMLCanvasElement) {
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value =>
    value ? resolve(value) : reject(new Error('Background PNG capture failed')), 'image/png'));
  downloadBlob(blob, 'ambient-background.png');
  console.info('[ambient-still]',JSON.stringify({width:canvas.width,height:canvas.height,format:'PNG',lyrics:false}));
  return `${canvas.width} × ${canvas.height} PNG saved`;
}
