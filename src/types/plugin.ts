export type WaveformType =
  | 'sine'
  | 'triangle'
  | 'sawUp'
  | 'sawDown'
  | 'square'
  | 'pulse'
  | 'sampleHold'
  | 'smoothRandom'
  | 'expRise'
  | 'expFall'
  | 'staircase'
  | 'custom';

export type SyncDivision =
  | '4/1'
  | '2/1'
  | '1/1'
  | '1/2'
  | '1/2.'
  | '1/4'
  | '1/4.'
  | '1/4T'
  | '1/8'
  | '1/8.'
  | '1/8T'
  | '1/16'
  | '1/16T'
  | '1/32';

export type FilterMode = 'lowpass' | 'bandpass' | 'highpass';

export type PlayPattern = 'chords' | 'arp' | 'drone' | 'manual';

export type InternalFunctionType = 'none' | 'filter' | 'gate' | 'pan';

export interface ControlPoint {
  x: number; // 0..1
  y: number; // -1..1
}

export interface LfoSlot {
  id: number; // 1..6
  label: string;
  enabled: boolean;
  waveform: WaveformType;
  rateHz: number; // 0.05..20
  syncMode: boolean;
  syncDivision: SyncDivision;
  depth: number; // -1..1
  phase: number; // 0..360 deg
  smooth: number; // 0..1
  bipolar: boolean;
  // ADS Envelope Shaping (normalized 0..1)
  attack: number; // 0..1 -> 0ms..2400ms
  decay: number; // 0..1 -> 30ms..3000ms
  sustain: number; // 0..1 -> 0%..100%
  envRetrig: boolean;
  // Optional Internal Function assignment (Filter / Gate / Pan)
  internalFunction: InternalFunctionType;
  // Modulation Target ID (internal or external strip parameter)
  targetParamId: string | null;
  // Deliberate adjustable pointer nodes for Custom mode
  customNodes: ControlPoint[];
  accentHex: string;
}

export type PluginCategory = 'builtin' | 'instrument' | 'effect';

export interface ParamMeta {
  id: string;
  pluginId: string;
  pluginName: string;
  name: string;
  shortName: string;
  defaultValue: number; // normalized 0..1
  unit: string;
  formatValue: (norm: number) => string;
}

export interface PluginUnit {
  id: string;
  slotIndex: number;
  name: string;
  modelCode: string;
  category: PluginCategory;
  format: 'VST3' | 'AU' | 'Internal';
  installed: boolean;
  bypassed: boolean;
  description: string;
  params: ParamMeta[];
}

export interface FactoryPreset {
  id: string;
  name: string;
  category: string;
  bpm: number;
  filterMode: FilterMode;
  pattern: PlayPattern;
  params: Record<string, number>;
  lfos: Array<
    Partial<Omit<LfoSlot, 'id' | 'label' | 'accentHex'>> & { id: number }
  >;
}

export interface DragModState {
  lfoId: number;
  accentHex: string;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  hoveredParamId: string | null;
}

export interface LiveTelemetry {
  lfoOutputs: Record<number, number>; // -1..1 (after ADS envelope)
  lfoPhases: Record<number, number>; // 0..1
  lfoEnvLevels: Record<number, number>; // 0..1
  effectiveParams: Record<string, number>; // 0..1
  vuLeft: number;
  vuRight: number;
  peakLeft: boolean;
  peakRight: boolean;
  activeChordName: string;
  isPlaying: boolean;
}
