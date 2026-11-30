import type {
  FactoryPreset,
  InternalFunctionType,
  LfoSlot,
  ParamMeta,
  PluginUnit,
} from '../types/plugin';
import {
  createDefaultMorphTarget,
  createDefaultSeqSteps,
  DEFAULT_CUSTOM_NODES,
} from '../engine/waveforms';
import {
  formatHzLabel,
  normToChorusRateHz,
  normToEchoDelaySec,
  normToEchoToneHz,
  normToFilterCutoffHz,
  normToReverbToneHz,
  normToSynthToneHz,
} from '../engine/dspCurves';

const fmtPercent = (n: number) => `${Math.round(n * 100)}%`;
const fmtCutoff = (n: number) => formatHzLabel(normToFilterCutoffHz(n));
const fmtSynthTone = (n: number) => formatHzLabel(normToSynthToneHz(n));
const fmtEchoTone = (n: number) => formatHzLabel(normToEchoToneHz(n));
const fmtReverbTone = (n: number) => formatHzLabel(normToReverbToneHz(n));
const fmtEchoTime = (n: number) => `${Math.round(normToEchoDelaySec(n) * 1000)} ms`;
const fmtChorusRate = (n: number) => `${normToChorusRateHz(n).toFixed(2)} Hz`;
const fmtPan = (n: number) => {
  const p = Math.round((n - 0.5) * 200);
  if (Math.abs(p) < 3) return 'Center';
  return p < 0 ? `${Math.abs(p)}L` : `${p}R`;
};
const fmtMs = (min: number, max: number) => (n: number) =>
  `${Math.round(min + n * (max - min))} ms`;

export const INTERNAL_FUNCTION_DEFAULT_PARAM: Record<
  Exclude<InternalFunctionType, 'none'>,
  string
> = {
  filter: 'lens.filter.cutoff',
  gate: 'lens.gate.depth',
  pan: 'lens.pan.position',
};

export const INTERNAL_FUNCTION_PARAMS: Record<
  Exclude<InternalFunctionType, 'none'>,
  string[]
> = {
  filter: ['lens.filter.cutoff', 'lens.filter.resonance', 'lens.filter.drive'],
  gate: ['lens.gate.depth', 'lens.gate.floor', 'lens.gate.smooth'],
  pan: ['lens.pan.position', 'lens.pan.width'],
};

export function inferInternalFunctionFromParam(paramId: string | null): InternalFunctionType {
  if (!paramId) return 'none';
  if (paramId.startsWith('lens.filter.')) return 'filter';
  if (paramId.startsWith('lens.gate.')) return 'gate';
  if (paramId.startsWith('lens.pan.')) return 'pan';
  return 'none';
}

export const INITIAL_PLUGINS: PluginUnit[] = [
  {
    id: 'lfo-lens-fx',
    slotIndex: 2,
    name: 'LFO Lens Internal Modules',
    modelCode: 'LL-74',
    category: 'builtin',
    format: 'Internal',
    installed: true,
    bypassed: false,
    description: 'Additional internal Analog Filter, Rhythmic Gate, and Stereo Pan functions assignable per LFO.',
    params: [
      {
        id: 'lens.filter.cutoff',
        pluginId: 'lfo-lens-fx',
        pluginName: 'Internal Filter',
        name: 'Filter Cutoff',
        shortName: 'Cutoff',
        defaultValue: 0.62,
        unit: 'Hz',
        formatValue: fmtCutoff,
      },
      {
        id: 'lens.filter.resonance',
        pluginId: 'lfo-lens-fx',
        pluginName: 'Internal Filter',
        name: 'Filter Resonance',
        shortName: 'Resonance',
        defaultValue: 0.28,
        unit: '%',
        formatValue: fmtPercent,
      },
      {
        id: 'lens.filter.drive',
        pluginId: 'lfo-lens-fx',
        pluginName: 'Internal Filter',
        name: 'Analog Drive',
        shortName: 'Drive',
        defaultValue: 0.2,
        unit: '%',
        formatValue: fmtPercent,
      },
      {
        id: 'lens.gate.depth',
        pluginId: 'lfo-lens-fx',
        pluginName: 'Internal Gate',
        name: 'Gate Level',
        shortName: 'Level',
        defaultValue: 0.92,
        unit: '%',
        formatValue: fmtPercent,
      },
      {
        id: 'lens.gate.floor',
        pluginId: 'lfo-lens-fx',
        pluginName: 'Internal Gate',
        name: 'Gate Floor',
        shortName: 'Floor',
        defaultValue: 0.16,
        unit: '%',
        formatValue: fmtPercent,
      },
      {
        id: 'lens.gate.smooth',
        pluginId: 'lfo-lens-fx',
        pluginName: 'Internal Gate',
        name: 'Gate Slew',
        shortName: 'Slew',
        defaultValue: 0.22,
        unit: 'ms',
        formatValue: fmtMs(2, 85),
      },
      {
        id: 'lens.pan.position',
        pluginId: 'lfo-lens-fx',
        pluginName: 'Internal Pan',
        name: 'Stereo Pan',
        shortName: 'Pan',
        defaultValue: 0.5,
        unit: 'L/R',
        formatValue: fmtPan,
      },
      {
        id: 'lens.pan.width',
        pluginId: 'lfo-lens-fx',
        pluginName: 'Internal Pan',
        name: 'Stereo Width',
        shortName: 'Width',
        defaultValue: 0.82,
        unit: '%',
        formatValue: fmtPercent,
      },
    ],
  },
  {
    id: 'model-74-synth',
    slotIndex: 1,
    name: 'Model 74 Poly Synth',
    modelCode: 'M-74',
    category: 'instrument',
    format: 'AU',
    installed: true,
    bypassed: false,
    description: 'Dual-oscillator warm 1974 analog polyphonic synthesizer on Instrument Slot 1.',
    params: [
      {
        id: 'synth.tone',
        pluginId: 'model-74-synth',
        pluginName: 'Model 74 Synth',
        name: 'Oscillator Tone',
        shortName: 'Tone',
        defaultValue: 0.64,
        unit: 'Hz',
        formatValue: fmtSynthTone,
      },
      {
        id: 'synth.detune',
        pluginId: 'model-74-synth',
        pluginName: 'Model 74 Synth',
        name: 'Analog Detune',
        shortName: 'Detune',
        defaultValue: 0.26,
        unit: 'ct',
        formatValue: (n) => `${Math.round(n * 38)} ct`,
      },
      {
        id: 'synth.sub',
        pluginId: 'model-74-synth',
        pluginName: 'Model 74 Synth',
        name: 'Sub Oscillator',
        shortName: 'Sub',
        defaultValue: 0.35,
        unit: '%',
        formatValue: fmtPercent,
      },
      {
        id: 'synth.vibrato',
        pluginId: 'model-74-synth',
        pluginName: 'Model 74 Synth',
        name: 'Pitch Drift',
        shortName: 'Pitch',
        defaultValue: 0.5,
        unit: 'st',
        formatValue: (n) => {
          const st = (n - 0.5) * 4;
          return `${st >= 0 ? '+' : ''}${st.toFixed(1)} st`;
        },
      },
      {
        id: 'synth.decay',
        pluginId: 'model-74-synth',
        pluginName: 'Model 74 Synth',
        name: 'Amp Release',
        shortName: 'Release',
        defaultValue: 0.58,
        unit: 's',
        formatValue: (n) => `${(0.15 + n * 1.9).toFixed(2)} s`,
      },
    ],
  },
  {
    id: 're-77-echo',
    slotIndex: 3,
    name: 'RE-77 Tape Echo',
    modelCode: 'RE-77',
    category: 'effect',
    format: 'VST3',
    installed: true,
    bypassed: false,
    description: 'Magnetic tape head delay unit with feedback saturation and motor wow/flutter.',
    params: [
      {
        id: 'echo.time',
        pluginId: 're-77-echo',
        pluginName: 'RE-77 Tape Echo',
        name: 'Tape Time',
        shortName: 'Time',
        defaultValue: 0.42,
        unit: 'ms',
        formatValue: fmtEchoTime,
      },
      {
        id: 'echo.feedback',
        pluginId: 're-77-echo',
        pluginName: 'RE-77 Tape Echo',
        name: 'Intensity / Fdbk',
        shortName: 'Feedback',
        defaultValue: 0.38,
        unit: '%',
        formatValue: fmtPercent,
      },
      {
        id: 'echo.tone',
        pluginId: 're-77-echo',
        pluginName: 'RE-77 Tape Echo',
        name: 'Tape Head Tone',
        shortName: 'Tone',
        defaultValue: 0.55,
        unit: 'Hz',
        formatValue: fmtEchoTone,
      },
      {
        id: 'echo.mix',
        pluginId: 're-77-echo',
        pluginName: 'RE-77 Tape Echo',
        name: 'Echo Wet Mix',
        shortName: 'Mix',
        defaultValue: 0.32,
        unit: '%',
        formatValue: fmtPercent,
      },
    ],
  },
  {
    id: 'sr-72-space',
    slotIndex: 4,
    name: 'SR-72 Chorus & Reverb',
    modelCode: 'SR-72',
    category: 'effect',
    format: 'AU',
    installed: true,
    bypassed: false,
    description: 'Bucket-brigade stereo chorus coupled with a dual-spring chamber reverb.',
    params: [
      {
        id: 'space.chorusRate',
        pluginId: 'sr-72-space',
        pluginName: 'SR-72 Space',
        name: 'Chorus Rate',
        shortName: 'Ch. Rate',
        defaultValue: 0.25,
        unit: 'Hz',
        formatValue: fmtChorusRate,
      },
      {
        id: 'space.chorusDepth',
        pluginId: 'sr-72-space',
        pluginName: 'SR-72 Space',
        name: 'Chorus Depth',
        shortName: 'Ch. Depth',
        defaultValue: 0.36,
        unit: '%',
        formatValue: fmtPercent,
      },
      {
        id: 'space.reverbTone',
        pluginId: 'sr-72-space',
        pluginName: 'SR-72 Space',
        name: 'Spring Damping',
        shortName: 'Damp',
        defaultValue: 0.62,
        unit: 'Hz',
        formatValue: fmtReverbTone,
      },
      {
        id: 'space.reverbMix',
        pluginId: 'sr-72-space',
        pluginName: 'SR-72 Space',
        name: 'Reverb Mix',
        shortName: 'Verb Mix',
        defaultValue: 0.28,
        unit: '%',
        formatValue: fmtPercent,
      },
    ],
  },
  {
    id: 'ph-76-preamp',
    slotIndex: 5,
    name: 'PH-76 Solid-State Preamp',
    modelCode: 'PH-76',
    category: 'effect',
    format: 'VST3',
    installed: false,
    bypassed: false,
    description: 'Discrete Class-A hi-fi tone preamp with harmonic saturation and tilt EQ.',
    params: [
      {
        id: 'preamp.gain',
        pluginId: 'ph-76-preamp',
        pluginName: 'PH-76 Preamp',
        name: 'Preamp Saturation',
        shortName: 'Sat',
        defaultValue: 0.28,
        unit: '%',
        formatValue: fmtPercent,
      },
      {
        id: 'preamp.tilt',
        pluginId: 'ph-76-preamp',
        pluginName: 'PH-76 Preamp',
        name: 'Tilt EQ',
        shortName: 'Tilt',
        defaultValue: 0.52,
        unit: 'dB',
        formatValue: (n) => {
          const db = (n - 0.5) * 12;
          return `${db >= 0 ? '+' : ''}${db.toFixed(1)} dB`;
        },
      },
      {
        id: 'preamp.output',
        pluginId: 'ph-76-preamp',
        pluginName: 'PH-76 Preamp',
        name: 'Trim Output',
        shortName: 'Trim',
        defaultValue: 0.78,
        unit: '%',
        formatValue: fmtPercent,
      },
    ],
  },
];

export const ALL_PARAMS_MAP: Record<string, ParamMeta> = {};
INITIAL_PLUGINS.forEach((p) => {
  p.params.forEach((param) => {
    ALL_PARAMS_MAP[param.id] = param;
  });
});

// Register per-LFO Morph & Channel Crossfade dials as automatable / cross-modulatable parameters
for (let i = 1; i <= 6; i++) {
  const pid = `lfo.${i}.morph`;
  ALL_PARAMS_MAP[pid] = {
    id: pid,
    pluginId: 'lfo-lens-fx',
    pluginName: `LFO 0${i}`,
    name: 'Shape Morph',
    shortName: `LFO${i} Morph`,
    defaultValue: 0,
    unit: '%',
    formatValue: (n) => {
      const pct = Math.round(n * 100);
      if (pct <= 0) return '100% A';
      if (pct >= 100) return '100% B';
      return `${pct}% B`;
    },
  };

  const xfadeId = `lfo.${i}.xfade`;
  ALL_PARAMS_MAP[xfadeId] = {
    id: xfadeId,
    pluginId: 'lfo-lens-fx',
    pluginName: `LFO 0${i}`,
    name: 'Channel Crossfade',
    shortName: `LFO${i} XFade`,
    defaultValue: 0,
    unit: '%',
    formatValue: (n) => {
      const pct = Math.round(n * 100);
      return `${100 - pct}/${pct}`;
    },
  };
}

const dynamicHostedParamIds = new Set<string>();

export function clearDynamicHostedParams(): void {
  for (const id of dynamicHostedParamIds) {
    delete ALL_PARAMS_MAP[id];
  }
  dynamicHostedParamIds.clear();
}

export function registerDynamicHostedParams(metas: ParamMeta[]): void {
  clearDynamicHostedParams();
  for (const meta of metas) {
    ALL_PARAMS_MAP[meta.id] = meta;
    dynamicHostedParamIds.add(meta.id);
  }
}

export function createDefaultParams(): Record<string, number> {
  const map: Record<string, number> = {};
  Object.values(ALL_PARAMS_MAP).forEach((p) => {
    map[p.id] = p.defaultValue;
  });
  return map;
}

export const LFO_ACCENTS: Record<number, string> = {
  1: '#F2A93B', // Warm Tungsten Amber
  2: '#6BD4A8', // Vintage CRT Phosphor Mint
  3: '#E07A5F', // Hi-Fi Terracotta
  4: '#8BB8D6', // Cool Brushed Meter Blue
  5: '#D8C27A', // Champagne Brass
  6: '#C792CB', // Soft Studio Violet
};

export function createInitialLfos(isNativeHost = false): LfoSlot[] {
  return [
    {
      id: 1,
      label: 'LFO 1',
      enabled: true,
      waveform: 'sine',
      rateHz: 0.55,
      syncMode: true,
      syncDivision: '1/2',
      depth: 0.52,
      phase: 0,
      smooth: 0.08,
      bipolar: true,
      attack: 0.14,
      decay: 0.32,
      sustain: 0.85,
      envRetrig: true,
      internalFunction: isNativeHost ? 'filter' : 'none',
      targetParamId: isNativeHost ? 'lens.filter.cutoff' : 'synth.tone',
      customNodes: DEFAULT_CUSTOM_NODES.map((p) => ({ ...p })),
      warpNodes: [],
      morphTarget: createDefaultMorphTarget(1),
      morph: 0,
      quantize: false,
      quantizeSteps: 8,
      humanize: false,
      phaseLock: true,
      crossfadeSourceId: null,
      crossfadeAmount: 0,
      stepSeqEnabled: false,
      stepSeqLength: 8,
      stepSeqSteps: createDefaultSeqSteps(1),
      frozen: false,
      accentHex: LFO_ACCENTS[1],
    },
    {
      id: 2,
      label: 'LFO 2',
      enabled: !isNativeHost,
      waveform: 'triangle',
      rateHz: 0.4,
      syncMode: true,
      syncDivision: '1/1',
      depth: 0.42,
      phase: 90,
      smooth: 0.1,
      bipolar: true,
      attack: 0.08,
      decay: 0.4,
      sustain: 0.9,
      envRetrig: true,
      internalFunction: 'none',
      targetParamId: isNativeHost ? null : 'echo.mix',
      customNodes: DEFAULT_CUSTOM_NODES.map((p) => ({ ...p })),
      warpNodes: [],
      morphTarget: createDefaultMorphTarget(2),
      morph: 0,
      quantize: false,
      quantizeSteps: 8,
      humanize: false,
      phaseLock: true,
      crossfadeSourceId: null,
      crossfadeAmount: 0,
      stepSeqEnabled: false,
      stepSeqLength: 8,
      stepSeqSteps: createDefaultSeqSteps(2),
      frozen: false,
      accentHex: LFO_ACCENTS[2],
    },
    {
      id: 3,
      label: 'LFO 3',
      enabled: false,
      waveform: 'square',
      rateHz: 4.0,
      syncMode: true,
      syncDivision: '1/8',
      depth: 0.55,
      phase: 0,
      smooth: 0.18,
      bipolar: false,
      attack: 0.04,
      decay: 0.25,
      sustain: 1.0,
      envRetrig: true,
      internalFunction: 'none',
      targetParamId: null,
      customNodes: DEFAULT_CUSTOM_NODES.map((p) => ({ ...p })),
      warpNodes: [],
      morphTarget: createDefaultMorphTarget(3),
      morph: 0,
      quantize: false,
      quantizeSteps: 8,
      humanize: false,
      phaseLock: true,
      crossfadeSourceId: null,
      crossfadeAmount: 0,
      stepSeqEnabled: false,
      stepSeqLength: 8,
      stepSeqSteps: createDefaultSeqSteps(3),
      frozen: false,
      accentHex: LFO_ACCENTS[3],
    },
    {
      id: 4,
      label: 'LFO 4',
      enabled: false,
      waveform: 'smoothRandom',
      rateHz: 0.42,
      syncMode: false,
      syncDivision: '1/2',
      depth: 0.35,
      phase: 0,
      smooth: 0.35,
      bipolar: true,
      attack: 0.2,
      decay: 0.45,
      sustain: 0.8,
      envRetrig: false,
      internalFunction: 'none',
      targetParamId: null,
      customNodes: DEFAULT_CUSTOM_NODES.map((p) => ({ ...p })),
      warpNodes: [],
      morphTarget: createDefaultMorphTarget(4),
      morph: 0,
      quantize: false,
      quantizeSteps: 8,
      humanize: false,
      phaseLock: false,
      crossfadeSourceId: null,
      crossfadeAmount: 0,
      stepSeqEnabled: false,
      stepSeqLength: 8,
      stepSeqSteps: createDefaultSeqSteps(4),
      frozen: false,
      accentHex: LFO_ACCENTS[4],
    },
    {
      id: 5,
      label: 'LFO 5',
      enabled: false,
      waveform: 'sampleHold',
      rateHz: 2.2,
      syncMode: true,
      syncDivision: '1/8.',
      depth: 0.38,
      phase: 45,
      smooth: 0.12,
      bipolar: true,
      attack: 0.05,
      decay: 0.3,
      sustain: 0.9,
      envRetrig: true,
      internalFunction: 'none',
      targetParamId: null,
      customNodes: DEFAULT_CUSTOM_NODES.map((p) => ({ ...p })),
      warpNodes: [],
      morphTarget: createDefaultMorphTarget(5),
      morph: 0,
      quantize: false,
      quantizeSteps: 8,
      humanize: false,
      phaseLock: true,
      crossfadeSourceId: null,
      crossfadeAmount: 0,
      stepSeqEnabled: false,
      stepSeqLength: 8,
      stepSeqSteps: createDefaultSeqSteps(5),
      frozen: false,
      accentHex: LFO_ACCENTS[5],
    },
    {
      id: 6,
      label: 'LFO 6',
      enabled: false,
      waveform: 'custom',
      rateHz: 1.0,
      syncMode: true,
      syncDivision: '1/4',
      depth: 0.45,
      phase: 0,
      smooth: 0.1,
      bipolar: true,
      attack: 0.12,
      decay: 0.35,
      sustain: 0.85,
      envRetrig: true,
      internalFunction: 'none',
      targetParamId: null,
      customNodes: DEFAULT_CUSTOM_NODES.map((p) => ({ ...p })),
      warpNodes: [],
      morphTarget: createDefaultMorphTarget(6),
      morph: 0,
      quantize: false,
      quantizeSteps: 8,
      humanize: false,
      phaseLock: true,
      crossfadeSourceId: null,
      crossfadeAmount: 0,
      stepSeqEnabled: false,
      stepSeqLength: 8,
      stepSeqSteps: createDefaultSeqSteps(6),
      frozen: false,
      accentHex: LFO_ACCENTS[6],
    },
  ];
}

export const FACTORY_PRESETS: FactoryPreset[] = [
  {
    id: 'strip-mod-default',
    name: '1974 Strip Modulator (Synth + Echo)',
    category: 'Signature',
    bpm: 108,
    filterMode: 'lowpass',
    pattern: 'chords',
    params: {
      'synth.tone': 0.58,
      'echo.mix': 0.34,
      'echo.feedback': 0.42,
      'space.reverbMix': 0.3,
    },
    lfos: [
      { id: 1, enabled: true, waveform: 'sine', syncMode: true, syncDivision: '1/2', depth: 0.52, attack: 0.14, decay: 0.32, sustain: 0.85, internalFunction: 'none', targetParamId: 'synth.tone', bipolar: true },
      { id: 2, enabled: true, waveform: 'triangle', syncMode: true, syncDivision: '1/1', depth: 0.42, attack: 0.08, decay: 0.4, sustain: 0.9, internalFunction: 'none', targetParamId: 'echo.mix', bipolar: true },
      { id: 3, enabled: false, internalFunction: 'none', targetParamId: null },
      { id: 4, enabled: false, internalFunction: 'none', targetParamId: null },
      { id: 5, enabled: false, internalFunction: 'none', targetParamId: null },
      { id: 6, enabled: false, internalFunction: 'none', targetParamId: null },
    ],
  },
  {
    id: 'internal-trio-filter-gate-pan',
    name: 'Internal Trio — Filter, Gate & Pan',
    category: 'Internal FX',
    bpm: 118,
    filterMode: 'lowpass',
    pattern: 'drone',
    params: {
      'lens.filter.cutoff': 0.54,
      'lens.filter.resonance': 0.46,
      'lens.filter.drive': 0.28,
      'lens.gate.depth': 0.55,
      'lens.gate.floor': 0.1,
      'lens.pan.position': 0.5,
      'echo.mix': 0.36,
      'space.reverbMix': 0.32,
    },
    lfos: [
      { id: 1, enabled: true, waveform: 'sine', syncMode: true, syncDivision: '1/2', depth: 0.58, attack: 0.22, decay: 0.35, sustain: 0.85, internalFunction: 'filter', targetParamId: 'lens.filter.cutoff', bipolar: true },
      { id: 2, enabled: true, waveform: 'square', syncMode: true, syncDivision: '1/16', depth: 0.85, smooth: 0.14, attack: 0.02, decay: 0.2, sustain: 1.0, internalFunction: 'gate', targetParamId: 'lens.gate.depth', bipolar: false },
      { id: 3, enabled: true, waveform: 'triangle', syncMode: true, syncDivision: '1/1', depth: 0.78, attack: 0.05, decay: 0.25, sustain: 1.0, internalFunction: 'pan', targetParamId: 'lens.pan.position', bipolar: true },
      { id: 4, enabled: false, internalFunction: 'none', targetParamId: null },
      { id: 5, enabled: false, internalFunction: 'none', targetParamId: null },
      { id: 6, enabled: false, internalFunction: 'none', targetParamId: null },
    ],
  },
  {
    id: 'dub-tape-drift',
    name: 'Analog Tape Echo Drift',
    category: 'Psychedelic',
    bpm: 94,
    filterMode: 'bandpass',
    pattern: 'arp',
    params: {
      'lens.filter.cutoff': 0.54,
      'lens.filter.resonance': 0.44,
      'lens.filter.drive': 0.32,
      'echo.time': 0.48,
      'echo.feedback': 0.64,
      'echo.tone': 0.42,
      'echo.mix': 0.54,
      'space.reverbMix': 0.44,
    },
    lfos: [
      { id: 1, enabled: true, waveform: 'smoothRandom', syncMode: false, rateHz: 0.28, depth: 0.55, smooth: 0.5, attack: 0.3, decay: 0.5, sustain: 0.78, internalFunction: 'filter', targetParamId: 'lens.filter.cutoff', bipolar: true, phaseLock: false },
      { id: 2, enabled: true, waveform: 'sine', syncMode: false, rateHz: 0.18, depth: 0.22, smooth: 0.6, attack: 0.1, decay: 0.3, sustain: 1.0, internalFunction: 'none', targetParamId: 'echo.time', bipolar: true, phaseLock: false },
      { id: 3, enabled: true, waveform: 'triangle', syncMode: true, syncDivision: '1/2.', depth: 0.62, attack: 0.08, decay: 0.3, sustain: 0.95, internalFunction: 'pan', targetParamId: 'lens.pan.position', bipolar: true, phaseLock: true },
      { id: 4, enabled: true, waveform: 'expRise', syncMode: true, syncDivision: '2/1', depth: 0.45, attack: 0.18, decay: 0.4, sustain: 0.8, internalFunction: 'none', targetParamId: 'echo.feedback', bipolar: true, phaseLock: true },
      { id: 5, enabled: true, waveform: 'sine', syncMode: false, rateHz: 3.2, depth: 0.16, attack: 0.4, decay: 0.3, sustain: 0.7, internalFunction: 'none', targetParamId: 'synth.vibrato', bipolar: true, phaseLock: false },
      { id: 6, enabled: false, internalFunction: 'none', targetParamId: null },
    ],
  },
  {
    id: 'init-clean',
    name: 'Init — Clean Pass-Through',
    category: 'Utility',
    bpm: 110,
    filterMode: 'lowpass',
    pattern: 'chords',
    params: createDefaultParams(),
    lfos: [
      { id: 1, enabled: false, waveform: 'sine', internalFunction: 'none', targetParamId: null, depth: 0.5, attack: 0.05, decay: 0.3, sustain: 1.0 },
      { id: 2, enabled: false, waveform: 'triangle', internalFunction: 'none', targetParamId: null, depth: 0.5, attack: 0.05, decay: 0.3, sustain: 1.0 },
      { id: 3, enabled: false, waveform: 'square', internalFunction: 'none', targetParamId: null, depth: 0.5, attack: 0.05, decay: 0.3, sustain: 1.0 },
      { id: 4, enabled: false, waveform: 'sawUp', internalFunction: 'none', targetParamId: null, depth: 0.5, attack: 0.05, decay: 0.3, sustain: 1.0 },
      { id: 5, enabled: false, waveform: 'sampleHold', internalFunction: 'none', targetParamId: null, depth: 0.5, attack: 0.05, decay: 0.3, sustain: 1.0 },
      { id: 6, enabled: false, waveform: 'custom', internalFunction: 'none', targetParamId: null, depth: 0.5, attack: 0.05, decay: 0.3, sustain: 1.0 },
    ],
  },
];
