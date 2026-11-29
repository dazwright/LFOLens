import type {
  ControlPoint,
  LfoSeqStep,
  LfoSlot,
  SavedWaveShape,
  SyncDivision,
  WaveformType,
} from '../types/plugin';
import { clamp, normalizePhaseOffset, wrap01 } from '../utils/math';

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

export const WAVEFORM_OPTIONS_MAP: Record<WaveformType, WaveformOption> = WAVEFORM_OPTIONS.reduce(
  (acc, opt) => {
    acc[opt.id] = opt;
    return acc;
  },
  {} as Record<WaveformType, WaveformOption>
);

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

export const SYNC_DIVISIONS_MAP: Record<SyncDivision, number> = SYNC_DIVISIONS.reduce(
  (acc, entry) => {
    acc[entry.id] = entry.beats;
    return acc;
  },
  {} as Record<SyncDivision, number>
);

export function divisionToHz(division: SyncDivision, bpm: number): number {
  const beats = SYNC_DIVISIONS_MAP[division] ?? 1;
  const secondsPerBeat = 60 / clamp(bpm, 40, 240);
  return 1 / (beats * secondsPerBeat);
}

export const DEFAULT_CUSTOM_NODES: ControlPoint[] = [
  { x: 0, y: 0 },
  { x: 0.22, y: 0.82 },
  { x: 0.48, y: -0.15 },
  { x: 0.74, y: -0.85 },
  { x: 1, y: 0 },
];

const EXP_RISE_DENOM = Math.exp(3.4) - 1;

function hashStep(step: number, seed: number): number {
  const x = Math.sin(step * 127.1 + seed * 311.7) * 43758.5453123;
  return (x - Math.floor(x)) * 2 - 1;
}

function smoothStep(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * Precompiled, zero-allocation Fritsch-Carlson Monotone Cubic Hermite (PCHIP) spline table.
 * Stored in WeakMaps keyed by ControlPoint[] array identity so 60fps CRT/Audio evaluations
 * perform O(log N) binary search with zero per-sample allocations.
 */
interface CompiledPchip {
  n: number;
  xs: Float64Array;
  ys: Float64Array;
  h: Float64Array;
  m: Float64Array;
}

const pchipCache = new WeakMap<ControlPoint[], CompiledPchip>();
const warpPchipCache = new WeakMap<ControlPoint[], Map<string, CompiledPchip>>();

function compilePchip(pts: ControlPoint[]): CompiledPchip {
  const n = pts.length;
  if (n === 0) {
    return {
      n: 0,
      xs: new Float64Array(0),
      ys: new Float64Array(0),
      h: new Float64Array(0),
      m: new Float64Array(0),
    };
  }

  // Only copy/sort if points are not already sorted in ascending x order
  let sorted = pts;
  for (let i = 1; i < n; i++) {
    if (pts[i].x < pts[i - 1].x) {
      sorted = [...pts].sort((a, b) => a.x - b.x);
      break;
    }
  }

  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = sorted[i].x;
    ys[i] = sorted[i].y;
  }

  if (n === 1) {
    return { n: 1, xs, ys, h: new Float64Array(0), m: new Float64Array(1) };
  }

  const h = new Float64Array(n - 1);
  const sec = new Float64Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const hi = Math.max(0.0001, xs[i + 1] - xs[i]);
    h[i] = hi;
    sec[i] = (ys[i + 1] - ys[i]) / hi;
  }

  const m = new Float64Array(n);
  m[0] = sec[0];
  m[n - 1] = sec[n - 2];

  for (let i = 1; i < n - 1; i++) {
    if (sec[i - 1] * sec[i] <= 0) {
      m[i] = 0;
    } else {
      const w1 = 2 * h[i] + h[i - 1];
      const w2 = h[i] + 2 * h[i - 1];
      m[i] = (w1 + w2) / (w1 / sec[i - 1] + w2 / sec[i]);
    }
  }

  if (n >= 3) {
    if (m[0] * sec[0] <= 0) m[0] = 0;
    else if (Math.abs(m[0]) > 3 * Math.abs(sec[0])) m[0] = 3 * sec[0];

    if (m[n - 1] * sec[n - 2] <= 0) m[n - 1] = 0;
    else if (Math.abs(m[n - 1]) > 3 * Math.abs(sec[n - 2])) m[n - 1] = 3 * sec[n - 2];
  }

  return { n, xs, ys, h, m };
}

function getCompiledPchip(pts: ControlPoint[]): CompiledPchip {
  let compiled = pchipCache.get(pts);
  if (!compiled) {
    compiled = compilePchip(pts);
    pchipCache.set(pts, compiled);
  }
  return compiled;
}

function evalCompiledPchip(x: number, spline: CompiledPchip): number {
  const { n, xs, ys, h, m } = spline;
  if (n === 0) return 0;
  if (n === 1) return ys[0];
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];

  // Binary search for active interval xs[lo] <= x <= xs[lo + 1]
  let lo = 0;
  let hiIdx = n - 2;
  while (lo < hiIdx) {
    const mid = (lo + hiIdx + 1) >>> 1;
    if (xs[mid] <= x) {
      lo = mid;
    } else {
      hiIdx = mid - 1;
    }
  }

  const hi = h[lo];
  const t = (x - xs[lo]) / hi;
  const t2 = t * t;
  const t3 = t2 * t;

  const h00 = 2 * t3 - 3 * t2 + 1;
  const h10 = t3 - 2 * t2 + t;
  const h01 = -2 * t3 + 3 * t2;
  const h11 = t3 - t2;

  return h00 * ys[lo] + h10 * hi * m[lo] + h01 * ys[lo + 1] + h11 * hi * m[lo + 1];
}

/**
 * Fritsch-Carlson Monotone Cubic Hermite (PCHIP) interpolation.
 * Guarantees C1 smoothness with zero overshoot and preserves slopes when inserting pointers on the curve.
 */
export function evaluatePchip(x: number, sortedPts: ControlPoint[]): number {
  return evalCompiledPchip(x, getCompiledPchip(sortedPts));
}

function evaluateCustomNodes(phase01: number, nodes?: ControlPoint[]): number {
  const pts = nodes && nodes.length >= 2 ? nodes : DEFAULT_CUSTOM_NODES;
  return clamp(evalCompiledPchip(phase01, getCompiledPchip(pts)), -1, 1);
}

function getCompiledWarpSpline(
  waveform: WaveformType,
  seed: number,
  warpNodes: ControlPoint[]
): CompiledPchip {
  let byWave = warpPchipCache.get(warpNodes);
  if (!byWave) {
    byWave = new Map<string, CompiledPchip>();
    warpPchipCache.set(warpNodes, byWave);
  }
  const key = `${waveform}:${seed}`;
  let compiled = byWave.get(key);
  if (!compiled) {
    let sorted = warpNodes;
    for (let i = 1; i < warpNodes.length; i++) {
      if (warpNodes[i].x < warpNodes[i - 1].x) {
        sorted = [...warpNodes].sort((a, b) => a.x - b.x);
        break;
      }
    }
    const deltaAnchors: ControlPoint[] = new Array(sorted.length + 2);
    deltaAnchors[0] = { x: 0, y: 0 };
    for (let i = 0; i < sorted.length; i++) {
      const node = sorted[i];
      const baseAtNode = evaluateBaseWaveform(waveform, node.x, 0, seed);
      deltaAnchors[i + 1] = { x: node.x, y: node.y - baseAtNode };
    }
    deltaAnchors[sorted.length + 1] = { x: 1, y: 0 };
    compiled = compilePchip(deltaAnchors);
    byWave.set(key, compiled);
  }
  return compiled;
}

/**
 * Evaluates the pure, unwarped mathematical base waveform at phase p in [0, 1).
 */
export function evaluateBaseWaveform(
  waveform: WaveformType,
  phase01: number,
  cycleIndex = 0,
  seed = 1,
  customNodes?: ControlPoint[]
): number {
  const p = wrap01(phase01);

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
      const shaped = (Math.exp(p * 3.4) - 1) / EXP_RISE_DENOM;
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
 * Evaluates a waveform at phase p in [0, 1). Returns a value in [-1, 1].
 * When warpNodes are attached to any standard waveform, smooth PCHIP-interpolated deltas
 * bend the wave cleanly through each pointer without distorting the underlying waveform shape.
 */
export function evaluateWaveform(
  waveform: WaveformType,
  phase01: number,
  cycleIndex = 0,
  seed = 1,
  customNodes?: ControlPoint[],
  warpNodes?: ControlPoint[]
): number {
  const p = wrap01(phase01);
  const base = evaluateBaseWaveform(waveform, p, cycleIndex, seed, customNodes);

  if (waveform === 'custom' || !warpNodes || warpNodes.length === 0) {
    return base;
  }

  const warpSpline = getCompiledWarpSpline(waveform, seed, warpNodes);
  const delta = evalCompiledPchip(p, warpSpline);
  return clamp(base + delta, -1, 1);
}

const DEFAULT_MORPH_B_WAVEFORMS: Record<number, WaveformType> = {
  1: 'sawUp',
  2: 'square',
  3: 'expFall',
  4: 'sine',
  5: 'staircase',
  6: 'triangle',
};

export function createDefaultMorphTarget(lfoId: number): SavedWaveShape {
  return {
    waveform: DEFAULT_MORPH_B_WAVEFORMS[lfoId] ?? 'triangle',
    customNodes: DEFAULT_CUSTOM_NODES.map((p) => ({ ...p })),
    warpNodes: [],
  };
}

export const QUANTIZE_STEP_OPTIONS = [4, 8, 12, 16] as const;
export const SEQ_DURATION_OPTIONS = [0.5, 1, 2, 4] as const;

const DEFAULT_SEQ_PATTERNS: Record<number, Array<[WaveformType, number, number]>> = {
  1: [
    ['sine', 1, 0.25],
    ['expFall', 1, 0.15],
    ['triangle', 1, 0.35],
    ['sawDown', 0.5, 0.1],
    ['pulse', 0.5, 0.2],
    ['expRise', 1, 0.4],
    ['staircase', 1, 0.15],
    ['sine', 2, 0.3],
    ['sawUp', 1, 0.2],
    ['square', 0.5, 0.05],
    ['expFall', 0.5, 0.25],
    ['triangle', 1, 0.3],
    ['sampleHold', 1, 0.1],
    ['smoothRandom', 1, 0.4],
    ['expRise', 1, 0.2],
    ['sawDown', 1, 0.25],
  ],
  2: [
    ['triangle', 1, 0.3],
    ['sawUp', 1, 0.25],
    ['expFall', 0.5, 0.15],
    ['expFall', 0.5, 0.2],
    ['square', 1, 0.1],
    ['sine', 2, 0.45],
    ['staircase', 1, 0.2],
    ['pulse', 1, 0.15],
    ['smoothRandom', 1, 0.35],
    ['sawDown', 1, 0.2],
    ['expRise', 1, 0.3],
    ['triangle', 1, 0.2],
    ['sampleHold', 0.5, 0.1],
    ['pulse', 0.5, 0.2],
    ['sine', 1, 0.3],
    ['expFall', 1, 0.25],
  ],
};

export function createDefaultSeqSteps(lfoId: number): LfoSeqStep[] {
  const base = DEFAULT_SEQ_PATTERNS[lfoId % 2 === 1 ? 1 : 2];
  const shift = ((lfoId - 1) * 2) % base.length;
  const steps: LfoSeqStep[] = [];
  for (let i = 0; i < 16; i++) {
    const [waveform, duration, morph] = base[(i + shift) % base.length];
    steps.push({ waveform, duration, morph });
  }
  return steps;
}

const SEQ_RANDOM_WAVE_POOL: WaveformType[] = [
  'sine',
  'triangle',
  'sawUp',
  'sawDown',
  'square',
  'pulse',
  'sampleHold',
  'smoothRandom',
  'expRise',
  'expFall',
  'staircase',
];

export function generateRandomSeqSteps(seed: number): LfoSeqStep[] {
  const rng = createSeededRng(Math.max(1, seed) * 1664525);
  const durations = [0.5, 1, 1, 1, 2];
  const steps: LfoSeqStep[] = [];
  for (let i = 0; i < 16; i++) {
    const waveform = SEQ_RANDOM_WAVE_POOL[Math.floor(rng() * SEQ_RANDOM_WAVE_POOL.length)];
    const duration = durations[Math.floor(rng() * durations.length)];
    const morph = Number((rng() < 0.25 ? 0 : 0.15 + rng() * 0.65).toFixed(2));
    steps.push({ waveform, duration, morph });
  }
  return steps;
}

export interface SeqStepBound {
  index: number;
  start: number; // 0..1 normalized start in sequence loop
  end: number; // 0..1 normalized end in sequence loop
  step: LfoSeqStep;
}

const EMPTY_SEQ_BOUNDS: SeqStepBound[] = [];
const seqBoundsCache = new WeakMap<LfoSeqStep[], Map<number, SeqStepBound[]>>();

/**
 * Computes (and memoizes) normalized [0..1] phase boundaries for active Step Sequencer steps.
 * Zero per-frame allocations when stepSeqSteps array reference is unchanged.
 */
export function getSeqStepBounds(slot: LfoSlot): SeqStepBound[] {
  const stepsArr = slot.stepSeqSteps;
  if (!stepsArr || stepsArr.length === 0) return EMPTY_SEQ_BOUNDS;
  const len = Math.min(stepsArr.length, clamp(Math.round(slot.stepSeqLength || 8), 2, 16));

  let byLen = seqBoundsCache.get(stepsArr);
  if (!byLen) {
    byLen = new Map<number, SeqStepBound[]>();
    seqBoundsCache.set(stepsArr, byLen);
  }

  let cached = byLen.get(len);
  if (cached) return cached;

  let totalDur = 0;
  for (let i = 0; i < len; i++) {
    totalDur += Math.max(0.25, stepsArr[i].duration || 1);
  }
  if (totalDur <= 0) totalDur = len;

  cached = new Array(len);
  let acc = 0;
  for (let i = 0; i < len; i++) {
    const dur = Math.max(0.25, stepsArr[i].duration || 1);
    const start = acc / totalDur;
    acc += dur;
    const end = i === len - 1 ? 1 : acc / totalDur;
    cached[i] = { index: i, start, end, step: stepsArr[i] };
  }
  byLen.set(len, cached);
  return cached;
}

/**
 * Finds the active step index within cached step bounds for a normalized phase [0..1).
 */
export function findActiveSeqStep(bounds: SeqStepBound[], phase01: number): number {
  const len = bounds.length;
  if (len === 0) return -1;
  const p = wrap01(phase01);
  for (let i = 0; i < len; i++) {
    if (p >= bounds[i].start && p < bounds[i].end) {
      return i;
    }
  }
  return len - 1;
}

/**
 * Allocation-free scalar Step Sequencer evaluator used inside 60fps AudioEngine & CRT loops.
 */
export function evaluateStepSequenceValue(
  slot: LfoSlot,
  phase01: number,
  cycleIndex = 0
): number {
  const bounds = getSeqStepBounds(slot);
  if (bounds.length === 0) return 0;

  const p = wrap01(phase01);
  const activeIdx = findActiveSeqStep(bounds, p);
  const bound = bounds[activeIdx];
  const span = Math.max(0.0001, bound.end - bound.start);
  const localPhase = clamp((p - bound.start) / span, 0, 0.9999);
  const seedA = slot.id * 17 + activeIdx * 13;

  const valCurr = evaluateBaseWaveform(
    bound.step.waveform,
    localPhase,
    cycleIndex,
    seedA,
    slot.customNodes
  );

  const stepMorph = clamp(bound.step.morph || 0, 0, 1);
  if (stepMorph <= 0.004) {
    return valCurr;
  }

  const nextIdx = (activeIdx + 1) % bounds.length;
  const nextStep = bounds[nextIdx].step;
  const seedB = slot.id * 17 + nextIdx * 13;
  const valNext = evaluateBaseWaveform(
    nextStep.waveform,
    localPhase,
    cycleIndex,
    seedB,
    slot.customNodes
  );

  const glide = stepMorph * smoothStep(localPhase);
  return clamp(valCurr * (1 - glide) + valNext * glide, -1, 1);
}

/**
 * Evaluates a chained multi-step LFO sequence with per-step duration weights and per-step morphing.
 */
export function evaluateStepSequence(
  slot: LfoSlot,
  phase01: number,
  cycleIndex = 0
): { value: number; stepIndex: number; localPhase: number } {
  const bounds = getSeqStepBounds(slot);
  if (bounds.length === 0) {
    return { value: 0, stepIndex: 0, localPhase: 0 };
  }

  const p = wrap01(phase01);
  const activeIdx = findActiveSeqStep(bounds, p);
  const bound = bounds[activeIdx];
  const span = Math.max(0.0001, bound.end - bound.start);
  const localPhase = clamp((p - bound.start) / span, 0, 0.9999);
  const value = evaluateStepSequenceValue(slot, p, cycleIndex);
  return { value, stepIndex: activeIdx, localPhase };
}

/**
 * Snaps a continuous bipolar LFO value (-1..1) to discrete symmetric voltage levels.
 */
export function quantizeOutputValue(value: number, steps: number): number {
  const halfLevels = Math.max(2, Math.round(steps / 2));
  const snapped = Math.round(value * halfLevels) / halfLevels;
  return clamp(snapped, -1, 1);
}

/**
 * Evaluates an LFO slot's output waveform — either its Step Sequencer chain (when stepSeqEnabled)
 * or its crossfade morph (0..1) between saved Shape A and saved Shape B.
 * When `slot.quantize` is enabled, applies vintage sample-and-hold rhythmic clock stepping
 * and snaps the sampled output onto discrete voltage plateaus.
 */
export function evaluateMorphedWaveform(
  slot: LfoSlot,
  phase01: number,
  cycleIndex = 0,
  morphOverride?: number
): number {
  const qSteps = Math.max(2, Math.round(slot.quantizeSteps || 8));
  const wrappedPhase = wrap01(phase01);
  const evalPhase = slot.quantize
    ? Math.floor(wrappedPhase * qSteps) / qSteps
    : wrappedPhase;

  if (slot.stepSeqEnabled && slot.stepSeqSteps && slot.stepSeqSteps.length > 0) {
    const seqVal = evaluateStepSequenceValue(slot, evalPhase, cycleIndex);
    return slot.quantize ? quantizeOutputValue(seqVal, qSteps) : seqVal;
  }

  const m = clamp(morphOverride ?? slot.morph, 0, 1);
  const valA = evaluateWaveform(
    slot.waveform,
    evalPhase,
    cycleIndex,
    slot.id * 17,
    slot.customNodes,
    slot.warpNodes
  );

  let blended: number;
  if (m <= 0.0005) {
    blended = valA;
  } else {
    const valB = evaluateWaveform(
      slot.morphTarget.waveform,
      evalPhase,
      cycleIndex,
      slot.id * 31 + 7,
      slot.morphTarget.customNodes,
      slot.morphTarget.warpNodes
    );
    blended = m >= 0.9995 ? valB : valA * (1 - m) + valB * m;
  }

  return slot.quantize ? quantizeOutputValue(blended, qSteps) : blended;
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
    const y = evaluateBaseWaveform(waveform, x === 1 ? 0.999 : x, 0, seed);
    nodes.push({
      x: Number(x.toFixed(3)),
      y: Number(clamp(y, -1, 1).toFixed(3)),
    });
  }
  return nodes;
}

/**
 * Generates an SVG polyline path string for compact waveform icons & saved A/B shape previews.
 */
export function buildWaveformSvgPath(
  waveform: WaveformType,
  width: number,
  height: number,
  phaseDeg = 0,
  customNodes?: ControlPoint[],
  samples = 48,
  seed = 1,
  warpNodes?: ControlPoint[]
): string {
  const padY = height * 0.16;
  const usableH = height - padY * 2;
  const phaseOffset = normalizePhaseOffset(phaseDeg);
  let d = '';

  for (let i = 0; i <= samples; i++) {
    const t = i / samples;
    const val = evaluateWaveform(waveform, t + phaseOffset, 0, seed, customNodes, warpNodes);
    const x = (t * width).toFixed(2);
    const y = (padY + ((1 - val) / 2) * usableH).toFixed(2);
    d += i === 0 ? `M ${x} ${y}` : ` L ${x} ${y}`;
  }
  return d;
}

const staticWaveformSvgCache = new Map<string, string>();

/**
 * Returns a cached SVG path string for any unwarped, zero-phase standard waveform icon.
 * Eliminates repeated per-render path recomputation across WaveformPickerGrid & StepSequencerBay.
 */
export function getStaticWaveformSvgPath(
  waveform: WaveformType,
  width: number,
  height: number,
  samples = 28,
  seed = 1
): string {
  // Deterministic non-seeded waveforms ignore `seed`, so share a single key across all LFOs/steps
  const effectiveSeed = waveform === 'sampleHold' || waveform === 'smoothRandom' ? seed : 0;
  const key = `${waveform}:${width}:${height}:${samples}:${effectiveSeed}`;
  let cached = staticWaveformSvgCache.get(key);
  if (!cached) {
    cached = buildWaveformSvgPath(waveform, width, height, 0, undefined, samples, seed);
    staticWaveformSvgCache.set(key, cached);
  }
  return cached;
}

/**
 * Deterministic 32-bit PRNG (Mulberry32) so any seed reproduces the exact same waveform shape.
 */
function createSeededRng(seed: number): () => number {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface GeneratedRandomWaveform {
  seed: number;
  archetype: string;
  nodes: ControlPoint[];
}

/**
 * Produces a fresh 4-digit seed (1000..9999) guaranteed distinct from the previous seed.
 */
export function nextRandomLfoSeed(previousSeed?: number): number {
  let candidate = 1000 + Math.floor(Math.random() * 9000);
  if (previousSeed !== undefined && candidate === previousSeed) {
    candidate = 1000 + ((candidate - 1000 + 137) % 9000);
  }
  return candidate;
}

/**
 * Generates a musically structured, editable LFO waveform (as PCHIP ControlPoint anchors)
 * deterministically from a numeric seed across 6 synth modulation archetypes.
 */
export function generateSeededMusicalWaveform(seed: number): GeneratedRandomWaveform {
  const cleanSeed = Math.max(1, Math.floor(Math.abs(seed))) % 100000;
  const rng = createSeededRng(cleanSeed * 2654435761);
  const clampY = (v: number) => Number(clamp(v, -0.96, 0.96).toFixed(3));
  const clampX = (v: number) => Number(clamp(v, 0.03, 0.97).toFixed(3));

  const archetypeIndex = Math.floor(rng() * 6);
  const invert = rng() < 0.35 ? -1 : 1;
  let archetype = 'Harmonic Swell';
  let rawNodes: ControlPoint[] = [];

  switch (archetypeIndex) {
    case 0: {
      archetype = 'Syncopated Pluck';
      const slots = [0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875];
      const baseFloor = -0.68 - rng() * 0.22;
      const startY = clampY(baseFloor * invert);
      rawNodes = [{ x: 0, y: startY }];
      let lastHigh = false;
      for (const sx of slots) {
        const hit: boolean = lastHigh ? rng() < 0.22 : rng() < 0.62;
        const jitterX = (rng() - 0.5) * 0.035;
        const val = hit ? 0.45 + rng() * 0.5 : baseFloor + rng() * 0.32;
        rawNodes.push({ x: clampX(sx + jitterX), y: clampY(val * invert) });
        lastHigh = hit;
      }
      rawNodes.push({ x: 1, y: startY });
      break;
    }

    case 1: {
      archetype = 'Harmonic Swell';
      const h1 = 0.55 + rng() * 0.35;
      const h2 = (0.2 + rng() * 0.45) * (rng() < 0.5 ? 1 : -1);
      const h3 = (0.1 + rng() * 0.3) * (rng() < 0.5 ? 1 : -1);
      const p1 = rng() * Math.PI * 2;
      const p2 = rng() * Math.PI * 2;
      const p3 = rng() * Math.PI * 2;
      const count = 8;
      const evalHarmonic = (t: number) =>
        h1 * Math.sin(t * Math.PI * 2 + p1) +
        h2 * Math.sin(t * Math.PI * 4 + p2) +
        h3 * Math.sin(t * Math.PI * 6 + p3);

      let maxAbs = 0.001;
      for (let i = 0; i <= 32; i++) {
        maxAbs = Math.max(maxAbs, Math.abs(evalHarmonic(i / 32)));
      }
      const scale = (0.82 + rng() * 0.14) / maxAbs;
      const startY = clampY(evalHarmonic(0) * scale * invert);
      rawNodes = [{ x: 0, y: startY }];
      for (let i = 1; i < count; i++) {
        const x = i / count;
        rawNodes.push({ x: Number(x.toFixed(3)), y: clampY(evalHarmonic(x) * scale * invert) });
      }
      rawNodes.push({ x: 1, y: startY });
      break;
    }

    case 2: {
      archetype = 'Bouncing Ratchet';
      const reverse = rng() < 0.5;
      const bounceCount = 3 + Math.floor(rng() * 2);
      const floor = -0.82;
      const pts: ControlPoint[] = [];
      let cursor = 0;
      const weights: number[] = [];
      let totalW = 0;
      for (let i = 0; i < bounceCount; i++) {
        const w = Math.pow(0.62, reverse ? bounceCount - 1 - i : i);
        weights.push(w);
        totalW += w;
      }

      pts.push({ x: 0, y: clampY(floor * invert) });
      for (let i = 0; i < bounceCount; i++) {
        const span = weights[i] / totalW;
        const peakX = cursor + span * (0.35 + rng() * 0.2);
        const decayFactor = reverse
          ? 0.45 + 0.55 * ((i + 1) / bounceCount)
          : 1 - i * 0.16;
        const peakY = Math.min(0.95, (0.62 + rng() * 0.34) * decayFactor);
        pts.push({ x: clampX(peakX), y: clampY(peakY * invert) });

        cursor += span;
        if (i < bounceCount - 1) {
          pts.push({
            x: clampX(cursor),
            y: clampY((floor + rng() * 0.18) * invert),
          });
        }
      }
      pts.push({ x: 1, y: clampY(floor * invert) });
      rawNodes = pts;
      break;
    }

    case 3: {
      archetype = 'Polyrhythmic Groove';
      const steps = rng() < 0.5 ? 5 : 6;
      const startY = clampY((-0.45 + rng() * 0.35) * invert);
      rawNodes = [{ x: 0, y: startY }];
      for (let i = 1; i < steps; i++) {
        const x = i / steps + (rng() - 0.5) * 0.04;
        const accent = i % 2 === 1 ? 0.5 + rng() * 0.45 : -0.78 + rng() * 0.45;
        rawNodes.push({ x: clampX(x), y: clampY(accent * invert) });
      }
      rawNodes.push({ x: 1, y: startY });
      break;
    }

    case 4: {
      archetype = 'Rising Cascade';
      const rising = rng() < 0.65;
      const startY = clampY((rising ? -0.82 : 0.82) * invert);
      const peaks = [0.18, 0.36, 0.55, 0.74, 0.9];
      rawNodes = [{ x: 0, y: startY }];
      peaks.forEach((px, idx) => {
        const progress = (idx + 1) / peaks.length;
        const trend = rising ? -0.75 + progress * 1.65 : 0.75 - progress * 1.65;
        const ripple = (idx % 2 === 0 ? 1 : -1) * (0.22 + rng() * 0.22);
        rawNodes.push({
          x: clampX(px + (rng() - 0.5) * 0.03),
          y: clampY((trend + ripple) * invert),
        });
      });
      rawNodes.push({ x: 1, y: startY });
      break;
    }

    default: {
      archetype = 'Acid Contour';
      const startY = clampY((-0.72 + rng() * 0.2) * invert);
      rawNodes = [
        { x: 0, y: startY },
        { x: clampX(0.08 + rng() * 0.07), y: clampY((0.72 + rng() * 0.24) * invert) },
        { x: clampX(0.28 + rng() * 0.08), y: clampY((-0.25 + rng() * 0.35) * invert) },
        { x: clampX(0.48 + rng() * 0.08), y: clampY((-0.85 + rng() * 0.25) * invert) },
        { x: clampX(0.68 + rng() * 0.07), y: clampY((0.15 + rng() * 0.45) * invert) },
        { x: clampX(0.84 + rng() * 0.06), y: clampY((0.55 + rng() * 0.38) * invert) },
        { x: 1, y: startY },
      ];
      break;
    }
  }

  const sorted = rawNodes.sort((a, b) => a.x - b.x);
  const spaced: ControlPoint[] = [sorted[0]];
  for (let i = 1; i < sorted.length - 1; i++) {
    const prev = spaced[spaced.length - 1];
    const nextX = clamp(sorted[i].x, prev.x + 0.045, 0.955);
    spaced.push({ x: Number(nextX.toFixed(3)), y: sorted[i].y });
  }
  spaced.push({ x: 1, y: sorted[sorted.length - 1].y });

  return {
    seed: cleanSeed,
    archetype,
    nodes: spaced,
  };
}
