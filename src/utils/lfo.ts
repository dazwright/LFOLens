import type {
  ControlPoint,
  LfoDirection,
  LfoSlot,
  SavedWaveShape,
  SyncDivision,
} from '../types/plugin';
import type { AssignedLfoBadge } from '../components/RotaryKnob';
import { SYNC_DIVISIONS } from '../engine/waveforms';
import { clamp, wrap01 } from './math';

export type CopyableLfoSettings = Omit<
  LfoSlot,
  'id' | 'label' | 'accentHex' | 'enabled' | 'internalFunction' | 'targetParamId'
>;

/**
 * Transforms a linear 0..1 cycle phase according to LFO playback direction:
 * - forward: 0 -> 1
 * - reverse: 1 -> 0
 * - pingpong: 0 -> 1 on even cycles, 1 -> 0 on odd cycles
 */
export function applyLfoDirection(
  rawPhase01: number,
  cycleIdx: number,
  direction: LfoDirection
): number {
  const p = wrap01(rawPhase01);
  if (direction === 'reverse') {
    return p <= 0 ? 1 : 1 - p;
  }
  if (direction === 'pingpong') {
    const isReverseLeg = (Math.abs(Math.floor(cycleIdx)) % 2) === 1;
    return isReverseLeg ? 1 - p : p;
  }
  return p;
}

export function getLfoSeed(lfoId: number): number {
  return lfoId * 17;
}

export function getLfoMorphSeed(lfoId: number): number {
  return lfoId * 31 + 7;
}

export function getSeqStepSeed(lfoId: number, stepIndex: number): number {
  return lfoId * 17 + stepIndex * 13;
}

export function cloneControlPoints(pts: ControlPoint[]): ControlPoint[] {
  return pts.map((pt) => ({ x: pt.x, y: pt.y }));
}

export function cloneWaveShape(shape: SavedWaveShape): SavedWaveShape {
  return {
    waveform: shape.waveform,
    customNodes: cloneControlPoints(shape.customNodes),
    warpNodes: cloneControlPoints(shape.warpNodes),
  };
}

export function cloneLfoSlot(slot: LfoSlot): LfoSlot {
  return {
    ...slot,
    customNodes: cloneControlPoints(slot.customNodes),
    warpNodes: cloneControlPoints(slot.warpNodes),
    stepSeqSteps: slot.stepSeqSteps.map((st) => ({ ...st })),
    morphTarget: cloneWaveShape(slot.morphTarget),
  };
}

/** Extracts all per-LFO copyable calibration, timing, and waveform parameters. */
export function extractCopyableLfoSettings(slot: LfoSlot): CopyableLfoSettings {
  return {
    waveform: slot.waveform,
    rateHz: slot.rateHz,
    syncMode: slot.syncMode,
    syncDivision: slot.syncDivision,
    depth: slot.depth,
    phase: slot.phase,
    smooth: slot.smooth,
    bipolar: slot.bipolar,
    direction: slot.direction,
    delay: slot.delay,
    rise: slot.rise,
    envRetrig: slot.envRetrig,
    customNodes: cloneControlPoints(slot.customNodes),
    warpNodes: cloneControlPoints(slot.warpNodes),
    morphTarget: cloneWaveShape(slot.morphTarget),
    morph: slot.morph,
    quantize: slot.quantize,
    quantizeSteps: slot.quantizeSteps,
    humanize: slot.humanize,
    phaseLock: slot.phaseLock,
    crossfadeSourceId: slot.crossfadeSourceId,
    crossfadeAmount: slot.crossfadeAmount,
    stepSeqEnabled: slot.stepSeqEnabled,
    stepSeqLength: slot.stepSeqLength,
    stepSeqSteps: slot.stepSeqSteps.map((st) => ({ ...st })),
    frozen: slot.frozen,
    randomSeed: slot.randomSeed,
  };
}

export function buildPasteLfoPatch(
  settings: CopyableLfoSettings,
  targetLfoId: number
): Partial<LfoSlot> {
  // Prevent an LFO from crossfading with itself when pasting into its own crossfade source
  const safeCrossfadeSourceId =
    settings.crossfadeSourceId === targetLfoId ? null : settings.crossfadeSourceId;
  const safeCrossfadeAmount = safeCrossfadeSourceId === null ? 0 : settings.crossfadeAmount;

  return {
    ...extractCopyableLfoSettings({
      ...settings,
      id: targetLfoId,
      label: '',
      accentHex: '',
      enabled: false,
      internalFunction: 'none',
      targetParamId: null,
    }),
    crossfadeSourceId: safeCrossfadeSourceId,
    crossfadeAmount: safeCrossfadeAmount,
  };
}

export function pointsEqual(a: ControlPoint[], b: ControlPoint[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].x !== b[i].x || a[i].y !== b[i].y) return false;
  }
  return true;
}

export function getLfoBadgesForParam(lfos: LfoSlot[], paramId: string): AssignedLfoBadge[] {
  const badges: AssignedLfoBadge[] = [];
  for (let i = 0; i < lfos.length; i++) {
    const l = lfos[i];
    if (l.targetParamId === paramId) {
      badges.push({ lfoId: l.id, accentHex: l.accentHex, enabled: l.enabled });
    }
  }
  return badges;
}

export function normToFreeRateHz(norm: number): number {
  return Number((0.05 * Math.pow(400, clamp(norm, 0, 1))).toFixed(2));
}

export function freeRateHzToNorm(rateHz: number): number {
  return clamp(Math.log(Math.max(0.05, rateHz) / 0.05) / Math.log(400), 0, 1);
}

export function normToSyncDivision(norm: number): SyncDivision {
  const idx = Math.round(clamp(norm, 0, 1) * (SYNC_DIVISIONS.length - 1));
  return SYNC_DIVISIONS[idx].id;
}

export function syncDivisionToNorm(division: SyncDivision): number {
  const idx = SYNC_DIVISIONS.findIndex((d) => d.id === division);
  return Math.max(0, idx) / (SYNC_DIVISIONS.length - 1);
}
