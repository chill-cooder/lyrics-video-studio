/** Browser/output latency and preview calibration never enter export. */
export const DEFAULT_EXPORT_SETTINGS = { fps: 60 as 30 | 60, exportLeadFrames: 0 };
export function exportBeatTime(frameIndex: number, fps: 30 | 60 = 60, exportLeadFrames = 0) {
  return (frameIndex + exportLeadFrames) / fps;
}
