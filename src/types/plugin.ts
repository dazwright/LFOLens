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

export type LfoDirection = 'forward' | 'reverse' | 'pingpong';

export interface ControlPoint {
  x: number; // 0..1
  y: number; // -1..1
}

export interface SavedWaveShape {
  waveform: WaveformType;
  customNodes: ControlPoint[];
  warpNodes: ControlPoint[];
}

export interface LfoSeqStep {
  waveform: WaveformType;
  duration: number; // Relative rhythmic duration weight: 0.5 | 1 | 2 | 4
  morph: number; // 0..1 smooth morph transition into the next step's waveform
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
  // Playback direction: Forward, Reverse, or Ping Pong
  direction: LfoDirection;
  // Serum 2-style Delay & Rise fade-in envelope (normalized 0..1 -> 0ms..4000ms)
  delay: number; // 0..1 -> 0ms..4000ms hold before modulation starts
  rise: number; // 0..1 -> 0ms..4000ms smooth ramp up to 100% depth
  envRetrig: boolean;
  // Optional Internal Function assignment (Filter / Gate / Pan)
  internalFunction: InternalFunctionType;
  // Modulation Target ID (external strip parameter or internal LFO morph/xfade)
  targetParamId: string | null;
  // Deliberate adjustable pointer nodes for Custom mode (Shape A)
  customNodes: ControlPoint[];
  // Non-destructive sculpt pointers layered over standard waveforms (Shape A)
  warpNodes: ControlPoint[];
  // Saved secondary waveform shape (Shape B) & 0..1 crossfade morph amount
  morphTarget: SavedWaveShape;
  morph: number; // 0 = 100% Shape A, 1 = 100% Shape B
  // Discrete stepped sample-and-hold quantization for LFO shapes
  quantize: boolean;
  quantizeSteps: number; // 4 | 8 | 12 | 16 steps per cycle
  // Analog humanize jitter on rate & depth
  humanize: boolean;
  // Lock LFO phase strictly to global DAW transport position for repeatable playback starts
  phaseLock: boolean;
  // Crossfade blending with a secondary LFO channel (1..6, excluding self)
  crossfadeSourceId: number | null;
  crossfadeAmount: number; // 0 = 100% primary LFO, 1 = 100% secondary LFO
  // Step Sequencer mode: chain up to 16 distinct waveform shapes into a loopable rhythmic sequence
  stepSeqEnabled: boolean;
  stepSeqLength: number; // 2..16 active steps
  stepSeqSteps: LfoSeqStep[]; // 16 step slots
  // Freeze mode: locks instantaneous wave output & holds modulation state until manually released
  frozen: boolean;
  // Last seed used by Randomise LFO shape generator
  randomSeed?: number;
  accentHex: string;
}

export type CrossModTarget = 'rate' | 'depth' | 'both';

export interface CrossModRouting {
  enabled: boolean;
  sourceLfoId: number; // 1..6 (default 1 = LFO 01)
  targetLfoId: number; // 1..6 (default 2 = LFO 02)
  targetParam: CrossModTarget; // 'rate' | 'depth' | 'both'
  rateAmount: number; // -1..1 bipolar exponential FM depth
  depthAmount: number; // -1..1 bipolar AM depth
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
  lfoCycles: Record<number, number>; // integer cycle counter per LFO
  lfoEnvLevels: Record<number, number>; // 0..1
  lfoHumanizeDepthFactor: Record<number, number>; // ~0.89..1.11 when humanize active
  lfoHumanizeRateFactor: Record<number, number>; // ~0.93..1.07 when humanize active
  lfoCrossModRateFactor: Record<number, number>; // 0.125..8.0 instantaneous FM rate multiplier
  lfoCrossModDepthFactor: Record<number, number>; // 0..2.0 instantaneous AM depth multiplier
  effectiveParams: Record<string, number>; // 0..1
  vuLeft: number;
  vuRight: number;
  peakLeft: boolean;
  peakRight: boolean;
  activeChordName: string;
  isPlaying: boolean;
}

export type StripTargetKind = 'external' | 'internal';

export interface StripCcTarget {
  id: string;
  kind: StripTargetKind; // 'external' = outgoing MIDI CC, 'internal' = LFO Lens parameter
  name: string;
  channel: number; // 1..16 (used for external MIDI CC targets)
  cc: number; // 1..119 (used for external MIDI CC targets)
  internalParamId?: string; // Target internal param ID when kind === 'internal'
  defaultValue: number; // 0..1
}
