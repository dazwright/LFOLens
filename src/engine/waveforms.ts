import type { ControlPoint, SyncDivision, WaveformType } from '../types/plugin';

export interface WaveformOption {
  id: WaveformType;
  label: string;
  shortLabel: string;
}

export const WAVEFORM_OPTIONS: WaveformOption[] = [
  { id: 'sine', label: 'Sine', shortLabel: 'SIN' },
  { id: 'triangle', label: 'Triangle', shortLabel: 'TRI' },
  { id: 'sawUp', label: 'Saw Up', shortLabel: 'SAW+' },
  { id: 'sawDown', label: 'Saw Down', shortLabel: 'SAW-' },
  { id: 'square', label: 'Square', shortLabel: 'SQR' },
  { id: 'pulse', label: 'Narrow Pulse', shortLabel: 'PLS' },
  { id: 'sampleHold', label: 'Sample & Hold', shortLabel: 'S&H' },
  { id: 'smoothRandom', label: 'Smooth Random', shortLabel: 'RND' },
  { id: 'expRise', label: 'Exp Rise', shortLabel: 'EXP+' },
  { id: 'expFall', label: 'Exp Fall', shortLabel: 'EXP-' },
  { id: 'staircase', label: 'Staircase', shortLabel: 'STEP' },
  { id: 'custom', label: 'Custom Pointers', shortLabel: 'PTS' },
];

export const SYNC_DIVISIONS: Array<{ id: SyncDivision; beats: number }> = [
  { id: '4/1', beats: 16 },
  { id: '2/1', beats: 8 },
  { id: '1/1', beats: 4 },
  { id: '1/2.', beats: 3 },
  { id: '1/2', beats: 2 },
  { id: '1/4.', beats: 1.5 },
  { id: '1/4', beats: 1 },
  { id: '1/4T', beats: 2 / 3 },
  { id: '1/8.', beats: 0.75 },
  { id: '1/8', beats: 0.5 },
  { id: '1/8T', beats: 1 / 3 },
  { id: '1/16', beats: 0.25 },
  { id: '1/16T', beats: 1 / 6 },
  { id: '1/32', beats: 0.125 },
];

export function divisionToHz(division: SyncDivision, bpm: number): number {
  const entry = SYNC_DIVISIONS.find((d) => d.id === division);
  const beats = entry ? entry.beats : 1;
  const secondsPerBeat = 60 / Math.max(40, Math.min(240, bpm));
  return 1 / (beats * secondsPerBeat);
}

export const DEFAULT_CUSTOM_NODES: ControlPoint[] = [
  { x: 0, y: 0 },
  { x: 0.22, y: 0.82 },
  { x: 0.48, y: -0.15 },
  { x: 0.74, y: -0.85 },
  { x: 1, y: 0 },
];

function hashStep(step: number, seed: number): number {
  const x = Math.sin(step * 127.1 + seed * 311.7) * 43758.5453123;
  return (x - Math.floor(x)) * 2 - 1;
}

function smoothStep(t: number): number {
  return t * t * (3 - 2 * t);
}

function evaluateCustomNodes(phase01: number, nodes?: ControlPoint[]): number {
  const pts =
    nodes && nodes.length >= 2
      ? [...nodes].sort((a, b) => a.x - b.x)
      : DEFAULT_CUSTOM_NODES;

  if (phase01 <= pts[0].x) return pts[0].y;
  if (phase01 >= pts[pts.length - 1].x) return pts[pts.length - 1].y;

  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (phase01 >= a.x && phase01 <= b.x) {
      const span = Math.max(0.0001, b.x - a.x);
      const t = (phase01 - a.x) / span;
      // Smooth cosine curve between adjustable pointer anchors
      const eased = (1 - Math.cos(t * Math.PI)) * 0.5;
      return a.y + (b.y - a.y) * eased;
    }
  }
  return 0;
}

/**
 * Evaluates a waveform at phase p in [0, 1). Returns a value in [-1, 1].
 */
export function evaluateWaveform(
  waveform: WaveformType,
  phase01: number,
  cycleIndex = 0,
  seed = 1,
  customNodes?: ControlPoint[]
): number {
  const p = ((phase01 % 1) + 1) % 1;

  switch (waveform) {
    case 'sine':
      return Math.sin(p * Math.PI * 2);

    case 'triangle':
      if (p < 0.25) return p * 4;
      if (p < 0.75) return 2 - p * 4;
      return p * 4 - 4;

    case 'sawUp':
      return p * 2 - 1;

    case 'sawDown':
      return 1 - p * 2;

    case 'square':
      return p < 0.5 ? 1 : -1;

    case 'pulse':
      return p < 0.22 ? 1 : -1;

    case 'expRise': {
      const shaped = (Math.exp(p * 3.4) - 1) / (Math.exp(3.4) - 1);
      return shaped * 2 - 1;
    }

    case 'expFall': {
      const shaped = Math.exp(-p * 3.6);
      return shaped * 2 - 1;
    }

    case 'staircase': {
      const steps = 6;
      const idx = Math.floor(p * steps);
      return (idx / (steps - 1)) * 2 - 1;
    }

    case 'sampleHold': {
      const subSteps = 4;
      const totalStep = cycleIndex * subSteps + Math.floor(p * subSteps);
      return hashStep(totalStep, seed);
    }

    case 'smoothRandom': {
      const subSteps = 4;
      const pos = p * subSteps;
      const localIdx = Math.floor(pos);
      const frac = pos - localIdx;
      const stepA = cycleIndex * subSteps + localIdx;
      const v0 = hashStep(stepA, seed);
      const v1 = hashStep(stepA + 1, seed);
      return v0 + (v1 - v0) * smoothStep(frac);
    }

    case 'custom':
      return evaluateCustomNodes(p, customNodes);

    default:
      return 0;
  }
}

/**
 * Samples any standard waveform into a clean set of adjustable pointer anchors.
 */
export function sampleWaveformToNodes(
  waveform: WaveformType,
  seed = 1,
  count = 6
): ControlPoint[] {
  const nodes: ControlPoint[] = [];
  for (let i = 0; i < count; i++) {
    const x = i / (count - 1);
    const y = evaluateWaveform(waveform, x === 1 ? 0.999 : x, 0, seed);
    nodes.push({
      x: Number(x.toFixed(3)),
      y: Number(Math.max(-1, Math.min(1, y)).toFixed(3)),
    });
  }
  return nodes;
}

/**
 * Generates an SVG polyline path string for compact waveform icons.
 */
export function buildWaveformSvgPath(
  waveform: WaveformType,
  width: number,
  height: number,
  phaseDeg = 0,
  customNodes?: ControlPoint[],
  samples = 48,
  seed = 1
): string {
  const padY = height * 0.16;
  const usableH = height - padY * 2;
  const phaseOffset = (((phaseDeg % 360) + 360) % 360) / 360;
  let d = '';

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const val = evaluateWaveform(waveform, t + phaseOffset, 0, seed, customNodes);
    const x = (t * width).toFixed(2);
    const y = (padY + ((1 - val) / 2) * usableH).toFixed(2);
    d += i === 0 ? `M ${x} ${y}` : ` L ${x} ${y}`;
  }
  return d;
}
