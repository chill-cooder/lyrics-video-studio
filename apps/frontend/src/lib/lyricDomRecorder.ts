import type { RowSpring } from './lyricMotion';

export const LYRIC_SETTLE_VERSION = 'dom-settle-v2';
export function lyricDebugEnabled() {
  return typeof window !== 'undefined' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)
    && new URLSearchParams(location.search).has('lyricDebug');
}
export function createLyricDomRecorder(root: HTMLElement, onChange: (ab: { disableHighlightScale: boolean }) => void) {
  const ab = { disableSway: false, disableHighlightScale: false, disableBlurChanges: false, oldSettle: false };
  const records: Array<Record<string, unknown>> = [];
  const transforms = new Map<number, string>();
  const steps = new Map<number, { timestamp: number; y: number; settled: boolean; sequence: number }>();
  let change = 0, changedAt = -Infinity, raf = 0, sequence = 0;
  let tracked: number[] = [], starts: number[] = [], heights: number[] = [];
  const panel = document.createElement('div');
  panel.dataset.lyricDebugPanel = 'true';
  Object.assign(panel.style, { position: 'fixed', bottom: '12px', right: '12px', zIndex: '2147483647', background: '#101827', color: 'white', padding: '12px', font: '12px sans-serif', pointerEvents: 'auto' });
  panel.textContent = `Lyric DOM recorder: ${LYRIC_SETTLE_VERSION}`;
  for (const [key, text] of Object.entries({ disableSway: 'Disable sway (no sway in current path)', disableHighlightScale: 'Disable highlight scale', disableBlurChanges: 'Disable blur changes', oldSettle: 'Use old settle (before the fix)' })) {
    const label = document.createElement('label'), input = document.createElement('input');
    label.style.display = 'block'; input.type = 'checkbox'; input.dataset.lyricToggle = key;
    input.onchange = () => { ab[key as keyof typeof ab] = input.checked; onChange(ab); };
    label.append(input, text); panel.append(label);
  }
  const download = document.createElement('button'); download.textContent = 'Download full DOM log';
  download.onclick = () => { const url = URL.createObjectURL(new Blob([JSON.stringify(records)], { type: 'application/json' })); const a = document.createElement('a'); a.href = url; a.download = 'lyric-dom.json'; a.click(); URL.revokeObjectURL(url); };
  panel.append(download); document.body.append(panel);
  const api = {
    version: LYRIC_SETTLE_VERSION, ab, records,
    change(active: number, springs: RowSpring[], timestamp: number) {
      change++; changedAt = timestamp;
      tracked = Array.from({ length: 5 }, (_, j) => Math.max(0, active - 2) + j).filter(i => !!root.querySelector(`[data-lyric-row="${i}"]`));
      starts = tracked.map(i => springs[i].t0 * 1000);
      heights = tracked.map(i => (root.querySelector(`[data-lyric-row="${i}"]`) as HTMLElement).offsetHeight);
      records.push({ type: 'change', change, active, timestamp, rows: tracked, starts, heights, springs: tracked.map(i => ({ ...springs[i], previous: undefined })) });
    },
    step(row: number, timestamp: number, y: number, settled: boolean) { steps.set(row, { timestamp, y, settled, sequence: ++sequence }); },
    write(row: number, key: string, value: string, timestamp: number, alreadySettled: boolean) {
      if (key === "scroll") transforms.set(row, value);
      if (timestamp - changedAt <= 1500) records.push({ type: 'write', change, row, key, value, timestamp, afterEnd: alreadySettled });
    },
    measure(reason: string) { records.push({ type: 'measure', change, timestamp: performance.now(), afterChangeMs: performance.now() - changedAt, reason }); },
    dispose() { cancelAnimationFrame(raf); panel.remove(); if ((window as unknown as { __lyricDOM: unknown }).__lyricDOM === api) delete (window as unknown as { __lyricDOM?: unknown }).__lyricDOM; },
  };
  const sample = (timestamp: number) => {
    if (timestamp - changedAt <= 1500) {
      const rows = tracked.map((i, j) => {
        const element = root.querySelector(`[data-lyric-row="${i}"]`) as HTMLElement;
        const rect = element.getBoundingClientRect(), visual = element.querySelector('[data-lyric-visual]')!.getBoundingClientRect();
        return { row: i, top: rect.top, height: rect.height, boxHeight: element.offsetHeight, initialHeight: heights[j], visualTop: visual.top, transform: transforms.get(i) ?? element.style.transform, cssTransform: element.style.transform, start: starts[j], step: steps.get(i) };
      });
      records.push({ type: 'frame', change, timestamp, rows });
    }
    raf = requestAnimationFrame(sample);
  };
  raf = requestAnimationFrame(sample);
  Object.assign(window, { __lyricDOM: api });
  return api;
}
export type LyricDomRecorder = ReturnType<typeof createLyricDomRecorder>;
