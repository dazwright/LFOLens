import type { LfoSlot, ParamMeta } from '../types/plugin';
import {
  createDefaultMorphTarget,
  createDefaultSeqSteps,
  DEFAULT_CUSTOM_NODES,
} from '../engine/waveforms';
import { formatHzLabel, normToSynthToneHz } from '../engine/dspCurves';

const fmtPercent = (n: number) => `${Math.round(n * 100)}%`;
const fmtSynthTone = (n: number) => formatHzLabel(normToSynthToneHz(n));

/** Parameter metadata for the browser-preview Example Target Synth controls. */
const DEMO_SYNTH_PARAMS: ParamMeta[] = [
  {
    id: 'synth.tone',
    pluginId: 'demo-synth',
    pluginName: 'Example Synth',
    name: 'Filter Cutoff',
    shortName: 'Cutoff',
    defaultValue: 0.64,
    unit: 'Hz',
    formatValue: fmtSynthTone,
  },
  {
    id: 'synth.detune',
    pluginId: 'demo-synth',
    pluginName: 'Example Synth',
    name: 'Osc Detune',
    shortName: 'Detune',
    defaultValue: 0.26,
    unit: 'ct',
    formatValue: (n) => `${Math.round(n * 38)} ct`,
  },
  {
    id: 'synth.sub',
    pluginId: 'demo-synth',
    pluginName: 'Example Synth',
    name: 'Sub Level',
    shortName: 'Sub',
    defaultValue: 0.35,
    unit: '%',
    formatValue: fmtPercent,
  },
  {
    id: 'echo.mix',
    pluginId: 'demo-synth',
    pluginName: 'Example Synth',
    name: 'Echo Mix',
    shortName: 'Echo Mix',
    defaultValue: 0.32,
    unit: '%',
    formatValue: fmtPercent,
  },
];

export const ALL_PARAMS_MAP: Record<string, ParamMeta> = {};
DEMO_SYNTH_PARAMS.forEach((param) => {
  ALL_PARAMS_MAP[param.id] = param;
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

/** Removes previously registered dynamic external MIDI CC strip target metadata. */
export function clearDynamicHostedParams(): void {
  for (const id of dynamicHostedParamIds) {
    delete ALL_PARAMS_MAP[id];
  }
  dynamicHostedParamIds.clear();
}

/** Registers active external MIDI CC strip target metadata into ALL_PARAMS_MAP. */
export function registerDynamicHostedParams(metas: ParamMeta[]): void {
  clearDynamicHostedParams();
  for (const meta of metas) {
    ALL_PARAMS_MAP[meta.id] = meta;
    dynamicHostedParamIds.add(meta.id);
  }
}

/** Builds the initial normalized parameter map for preview demo controls and LFO morph/xfade dials. */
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

/** Creates clean, unassigned MIDI FX default state for all 6 independent LFO channels. */
export function createInitialLfos(): LfoSlot[] {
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
      direction: 'forward',
      delay: 0,
      rise: 0,
      envRetrig: true,
      targetParamId: null,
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
      enabled: false,
      waveform: 'triangle',
      rateHz: 0.4,
      syncMode: true,
      syncDivision: '1/1',
      depth: 0.42,
      phase: 90,
      smooth: 0.1,
      bipolar: true,
      direction: 'forward',
      delay: 0,
      rise: 0,
      envRetrig: true,
      targetParamId: null,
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
      direction: 'forward',
      delay: 0,
      rise: 0,
      envRetrig: true,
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
      direction: 'forward',
      delay: 0,
      rise: 0,
      envRetrig: false,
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
      direction: 'forward',
      delay: 0,
      rise: 0,
      envRetrig: true,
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
      direction: 'forward',
      delay: 0,
      rise: 0,
      envRetrig: true,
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
