export interface VisualizerSettings {
  enabled: boolean;
  intensity: number;
  opacity: number;
  width: number;
  height: number;
  positionX: number;
  positionY: number;
}

export interface VisualizerPaletteColor {
  r: number;
  g: number;
  b: number;
}

export interface VisualizerSignals {
  bands: [number, number, number, number, number, number];
  transients: [number, number, number, number, number, number];
  overallEnergy: number;
  transient: number;
}
