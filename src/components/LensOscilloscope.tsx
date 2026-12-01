import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AudioWaveform,
  Pause,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Snowflake,
  Trash2,
} from 'lucide-react';
import type {
  ControlPoint,
  CrossModRouting,
  LfoSlot,
  SavedWaveShape,
  WaveformType,
} from '../types/plugin';
import { audioEngine } from '../engine/AudioEngine';
import {
  DEFAULT_CUSTOM_NODES,
  divisionToHz,
  evaluateMorphedWaveform,
  evaluateWaveform,
  getSeqStepBounds,
  quantizeOutputValue,
  WAVEFORM_OPTIONS_MAP,
} from '../engine/waveforms';
import { ALL_PARAMS_MAP } from '../data/stripPlugins';
import { cloneControlPoints, getLfoMorphSeed, getLfoSeed } from '../utils/lfo';
import { clamp, normalizePhaseOffset, wrap01 } from '../utils/math';

interface LensOscilloscopeProps {
  lfos: LfoSlot[];
  crossMod?: CrossModRouting;
  selectedLfoId: number;
  bpm: number;
  bypassed?: boolean;
  modDepthMultiplier?: number;
  morphOpen?: boolean;
  editingShapeSlot: 'A' | 'B';
  onUpdateNodes: (lfoId: number, nodes: ControlPoint[], label?: string) => void;
  onUpdateWarpNodes: (lfoId: number, nodes: ControlPoint[], label?: string) => void;
  onUpdateMorphTarget: (lfoId: number, nextTarget: SavedWaveShape, label?: string) => void;
  onApplyFreehandShape: (
    lfoId: number,
    slot: 'A' | 'B',
    nodes: ControlPoint[],
    label?: string
  ) => void;
  onToggleFreeze: (lfoId: number) => void;
  onBeginGesture?: (label: string) => void;
  onEndGesture?: () => void;
}

const PAD_X = 20;
const PAD_Y = 16;
const GRAB_RADIUS_PX = 14;
const DRAG_DEADZONE_PX = 4;
const DRAG_SENSITIVITY = 0.65; // Calm, weighted precision movement (less sensitive)
const MAX_POINTERS = 12;
const DRAW_BINS = 48; // Divides evenly by 4, 8, 12, and 16 quantize steps

const DRAW_COMMIT_INTERVAL_MS = 32;
const GHOST_OPACITIES = [0.34, 0.2, 0.11] as const;
const GHOST_WIDTHS = [1.8, 1.45, 1.1] as const;

function nodePhaseToScreenX(nodeX: number, phaseOffset: number, isCustomEndpoint: boolean): number {
  if (isCustomEndpoint && phaseOffset === 0) return nodeX;
  return wrap01(nodeX - phaseOffset);
}

function sampleDrawBufferAt(buf: Float32Array, phase01: number): number {
  const f = wrap01(phase01) * DRAW_BINS;
  const i0 = Math.floor(f);
  const i1 = i0 >= DRAW_BINS ? DRAW_BINS : i0 + 1;
  const frac = f - i0;
  return buf[i0] + (buf[i1] - buf[i0]) * frac;
}

function nudgeOffDiscontinuity(x: number, waveform: WaveformType): number {
  if (waveform === 'square' && Math.abs(x - 0.5) < 0.025) return 0.45;
  if (waveform === 'pulse' && Math.abs(x - 0.22) < 0.025) return 0.27;
  if (waveform === 'staircase') {
    for (let k = 1; k < 6; k++) {
      const edge = k / 6;
      if (Math.abs(x - edge) < 0.02) return Number(Math.min(0.95, edge + 0.04).toFixed(3));
    }
  }
  return x;
}

const GHOST_BINS = 144;
const GHOST_CYCLES = 3;
const SCOPE_BUFFER_SIZE = 2048;
const MOD_HISTORY_LEN = 300; // ~5s rolling high-res modulation layering history at 60fps
const SCOPE_TIMEBASES = [10, 25, 42] as const;
type ScopeTimebaseMs = (typeof SCOPE_TIMEBASES)[number];
type DisplayTab = 'lfo' | 'oscilloscope';

interface GhostCycleSnapshot {
  samples: Float32Array;
  quantized: boolean;
}

interface LfoGhostTracker {
  lastCycleIdx: number;
  lastBin: number;
  lastVal: number;
  activeBuffer: Float32Array;
  activeQuantized: boolean;
  // Pre-allocated pool of GHOST_CYCLES snapshots rotated in-place (zero GC per cycle)
  history: GhostCycleSnapshot[]; // [newest (cycle-1), cycle-2, oldest (cycle-3)]
}

function createSeededHistory(
  lfo: LfoSlot,
  cycleIdx: number,
  liveMorph: number,
  effScale: number
): GhostCycleSnapshot[] {
  const phaseOff = normalizePhaseOffset(lfo.phase);
  const history: GhostCycleSnapshot[] = [];
  for (let age = 1; age <= GHOST_CYCLES; age++) {
    const arr = new Float32Array(GHOST_BINS + 1);
    const pastCycle = cycleIdx - age;
    for (let i = 0; i <= GHOST_BINS; i++) {
      const t = i / GHOST_BINS;
      const v = evaluateMorphedWaveform(lfo, t + phaseOff, pastCycle, liveMorph);
      arr[i] = clamp(v * effScale, -1, 1);
    }
    history.push({ samples: arr, quantized: lfo.quantize });
  }
  return history;
}

function rotateGhostBufferInPlace(tracker: LfoGhostTracker, quantized: boolean): Float32Array {
  const lastIdx = tracker.history.length - 1;
  const recycledSnap = tracker.history[lastIdx];
  const recycledBuf = recycledSnap.samples;
  for (let i = lastIdx; i > 0; i--) {
    tracker.history[i] = tracker.history[i - 1];
  }
  recycledSnap.samples = tracker.activeBuffer;
  recycledSnap.quantized = quantized;
  tracker.history[0] = recycledSnap;
  tracker.activeBuffer = recycledBuf;
  return recycledBuf;
}

export const LensOscilloscope: React.FC<LensOscilloscopeProps> = ({
  lfos,
  crossMod,
  selectedLfoId,
  bpm,
  bypassed = false,
  modDepthMultiplier = 1.0,
  morphOpen = false,
  editingShapeSlot,
  onUpdateNodes,
  onUpdateWarpNodes,
  onUpdateMorphTarget,
  onApplyFreehandShape,
  onToggleFreeze,
  onBeginGesture,
  onEndGesture,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [displayTab, setDisplayTab] = useState<DisplayTab>('lfo');
  const [drawMode, setDrawMode] = useState<boolean>(false);
  const [scopeTimebaseMs, setScopeTimebaseMs] = useState<ScopeTimebaseMs>(25);
  const [scopeTrigger, setScopeTrigger] = useState<boolean>(true);
  const [showModLayers, setShowModLayers] = useState<boolean>(true);
  const [scopeFrozen, setScopeFrozen] = useState<boolean>(false);
  const [showAllOverlay, setShowAllOverlay] = useState(false);
  const [showGhosting, setShowGhosting] = useState(true);
  const [hoveredNodeIdx, setHoveredNodeIdx] = useState<number | null>(null);
  const [selectedNodeIdx, setSelectedNodeIdx] = useState<number | null>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);
  const isDrawingRef = useRef<boolean>(false);
  const drawBufferRef = useRef<Float32Array | null>(null);
  const drawLastPtRef = useRef<{ screenX: number; rawY: number } | null>(null);
  const drawCursorRef = useRef<{ screenX: number; rawY: number } | null>(null);
  const drawLastCommitTimeRef = useRef<number>(0);
  const drawCommitTimerRef = useRef<number | null>(null);
  const drawDirtyRef = useRef<boolean>(false);

  const ghostTrackersRef = useRef<Record<number, LfoGhostTracker>>({});
  const scopeBufLRef = useRef<Float32Array<ArrayBuffer>>(
    new Float32Array(new ArrayBuffer(SCOPE_BUFFER_SIZE * 4))
  );
  const scopeBufRRef = useRef<Float32Array<ArrayBuffer>>(
    new Float32Array(new ArrayBuffer(SCOPE_BUFFER_SIZE * 4))
  );
  const scopeMetaRef = useRef<{ active: boolean; sampleRate: number; peakDb: number; rmsDb: number }>({
    active: false,
    sampleRate: 48000,
    peakDb: -96,
    rmsDb: -96,
  });
  const modHistoryRef = useRef<Record<number, Float32Array>>({});
  const modHistoryHeadRef = useRef<number>(0);

  const dragOriginRef = useRef<{
    clientX: number;
    clientY: number;
    nodeX: number;
    nodeY: number;
    activated: boolean;
  } | null>(null);

  const selectedLfo = lfos.find((l) => l.id === selectedLfoId) ?? lfos[0];
  const activeShape: SavedWaveShape =
    editingShapeSlot === 'A'
      ? {
          waveform: selectedLfo.waveform,
          customNodes: selectedLfo.customNodes,
          warpNodes: selectedLfo.warpNodes,
        }
      : selectedLfo.morphTarget;
  const activeSeed =
    editingShapeSlot === 'A' ? getLfoSeed(selectedLfo.id) : getLfoMorphSeed(selectedLfo.id);

  const isCustomMode = activeShape.waveform === 'custom';
  const activeNodes = isCustomMode ? activeShape.customNodes : activeShape.warpNodes;
  const targetMeta = selectedLfo.targetParamId ? ALL_PARAMS_MAP[selectedLfo.targetParamId] : null;
  const waveInfoA = WAVEFORM_OPTIONS_MAP[selectedLfo.waveform];
  const waveInfoB = WAVEFORM_OPTIONS_MAP[selectedLfo.morphTarget.waveform];
  const effHz = selectedLfo.syncMode
    ? divisionToHz(selectedLfo.syncDivision, bpm)
    : selectedLfo.rateHz;

  const lfosRef = useRef(lfos);
  const bpmRef = useRef(bpm);
  const selectedIdRef = useRef(selectedLfoId);
  const editingSlotRef = useRef(editingShapeSlot);
  const displayTabRef = useRef<DisplayTab>(displayTab);
  const drawModeRef = useRef<boolean>(drawMode);
  const scopeTimebaseRef = useRef<ScopeTimebaseMs>(scopeTimebaseMs);
  const scopeTriggerRef = useRef<boolean>(scopeTrigger);
  const showModLayersRef = useRef<boolean>(showModLayers);
  const scopeFrozenRef = useRef<boolean>(scopeFrozen);
  const overlayRef = useRef(showAllOverlay);
  const ghostingRef = useRef(showGhosting);
  const bypassedRef = useRef(bypassed);
  const modDepthMultRef = useRef(modDepthMultiplier);
  const hoveredNodeRef = useRef(hoveredNodeIdx);
  const selectedNodeRef = useRef(selectedNodeIdx);
  const draggingNodeRef = useRef(draggingIdx);

  const [crtSettleTick, setCrtSettleTick] = useState<number>(0);
  const crtFirstRenderRef = useRef<boolean>(true);

  useEffect(() => {
    lfosRef.current = lfos;
  }, [lfos]);
  useEffect(() => {
    bpmRef.current = bpm;
  }, [bpm]);
  useEffect(() => {
    displayTabRef.current = displayTab;
  }, [displayTab]);
  useEffect(() => {
    if (crtFirstRenderRef.current) {
      crtFirstRenderRef.current = false;
      return;
    }
    setCrtSettleTick((n) => n + 1);
  }, [selectedLfoId, displayTab]);
  useEffect(() => {
    drawModeRef.current = drawMode;
    if (!drawMode) {
      if (drawCommitTimerRef.current !== null) {
        window.clearTimeout(drawCommitTimerRef.current);
        drawCommitTimerRef.current = null;
      }
      drawDirtyRef.current = false;
      drawCursorRef.current = null;
      isDrawingRef.current = false;
      drawBufferRef.current = null;
      drawLastPtRef.current = null;
    } else {
      setSelectedNodeIdx(null);
      setHoveredNodeIdx(null);
    }
  }, [drawMode]);

  useEffect(() => {
    return () => {
      if (drawCommitTimerRef.current !== null) {
        window.clearTimeout(drawCommitTimerRef.current);
        drawCommitTimerRef.current = null;
      }
    };
  }, []);
  useEffect(() => {
    scopeTimebaseRef.current = scopeTimebaseMs;
  }, [scopeTimebaseMs]);
  useEffect(() => {
    scopeTriggerRef.current = scopeTrigger;
  }, [scopeTrigger]);
  useEffect(() => {
    showModLayersRef.current = showModLayers;
  }, [showModLayers]);
  useEffect(() => {
    scopeFrozenRef.current = scopeFrozen;
  }, [scopeFrozen]);
  useEffect(() => {
    bypassedRef.current = bypassed;
  }, [bypassed]);
  useEffect(() => {
    modDepthMultRef.current = modDepthMultiplier;
  }, [modDepthMultiplier]);
  useEffect(() => {
    editingSlotRef.current = editingShapeSlot;
    setSelectedNodeIdx(null);
    setHoveredNodeIdx(null);
    setDraggingIdx(null);
  }, [editingShapeSlot]);
  useEffect(() => {
    selectedIdRef.current = selectedLfoId;
    setSelectedNodeIdx(null);
    setHoveredNodeIdx(null);
    setDraggingIdx(null);
  }, [selectedLfoId]);
  useEffect(() => {
    setSelectedNodeIdx(null);
    setHoveredNodeIdx(null);
    setDraggingIdx(null);
  }, [activeShape.waveform]);
  useEffect(() => {
    overlayRef.current = showAllOverlay;
  }, [showAllOverlay]);
  useEffect(() => {
    ghostingRef.current = showGhosting;
  }, [showGhosting]);
  useEffect(() => {
    hoveredNodeRef.current = hoveredNodeIdx;
  }, [hoveredNodeIdx]);
  useEffect(() => {
    selectedNodeRef.current = selectedNodeIdx;
  }, [selectedNodeIdx]);
  useEffect(() => {
    draggingNodeRef.current = draggingIdx;
  }, [draggingIdx]);

  const getPlotMetrics = (rect: DOMRect) => {
    const plotW = Math.max(100, rect.width - PAD_X * 2);
    const plotH = Math.max(80, rect.height - PAD_Y * 2);
    const midY = PAD_Y + plotH / 2;
    return { plotW, plotH, midY };
  };

  const nodeToCanvas = (
    node: ControlPoint,
    idx: number,
    total: number,
    rect: DOMRect,
    phaseOffset: number,
    isCustom: boolean
  ) => {
    const { plotW, plotH, midY } = getPlotMetrics(rect);
    const isCustomEndpoint = isCustom && (idx === 0 || idx === total - 1);
    const screenX = nodePhaseToScreenX(node.x, phaseOffset, isCustomEndpoint);
    return {
      cx: PAD_X + screenX * plotW,
      cy: midY - node.y * (plotH * 0.44),
    };
  };

  const findNearestNode = (
    localX: number,
    localY: number,
    rect: DOMRect,
    nodes: ControlPoint[],
    phaseOffset: number,
    isCustom: boolean
  ): number | null => {
    let bestIdx: number | null = null;
    let bestDist = GRAB_RADIUS_PX;
    nodes.forEach((n, idx) => {
      const { cx, cy } = nodeToCanvas(n, idx, nodes.length, rect, phaseOffset, isCustom);
      const d = Math.hypot(localX - cx, localY - cy);
      if (d <= bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });
    return bestIdx;
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let cachedW = 640;
    let cachedH = 290;

    const syncSize = (width: number, height: number) => {
      cachedW = Math.max(240, Math.floor(width));
      cachedH = Math.max(180, Math.floor(height));
    };

    const initialRect = canvas.getBoundingClientRect();
    syncSize(initialRect.width, initialRect.height);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry) {
              syncSize(entry.contentRect.width, entry.contentRect.height);
            }
          })
        : null;
    resizeObserver?.observe(canvas);

    const renderFrame = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = cachedW;
      const h = cachedH;
      const targetW = Math.floor(w * dpr);
      const targetH = Math.floor(h * dpr);

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const plotW = w - PAD_X * 2;
      const plotH = h - PAD_Y * 2;
      const midY = PAD_Y + plotH / 2;

      const allLfos = lfosRef.current;
      const selId = selectedIdRef.current;
      const current = allLfos.find((l) => l.id === selId) ?? allLfos[0];
      const isBypassed = bypassedRef.current;
      const globalMult = modDepthMultRef.current;

      // Always record live layered modulation telemetry into rolling ring buffers (even while on LFO tab)
      if (!scopeFrozenRef.current) {
        const head = (modHistoryHeadRef.current + 1) % MOD_HISTORY_LEN;
        modHistoryHeadRef.current = head;
        for (const slot of allLfos) {
          let buf = modHistoryRef.current[slot.id];
          if (!buf) {
            buf = new Float32Array(MOD_HISTORY_LEN);
            modHistoryRef.current[slot.id] = buf;
          }
          const hDepth =
            (audioEngine.telemetry.lfoHumanizeDepthFactor[slot.id] ?? 1) *
            (audioEngine.telemetry.lfoCrossModDepthFactor[slot.id] ?? 1);
          const layeredVal =
            (audioEngine.telemetry.lfoOutputs[slot.id] ?? 0) *
            slot.depth *
            hDepth *
            globalMult;
          buf[head] = clamp(layeredVal, -1, 1);
        }
      }

      // DEDICATED HIGH-RESOLUTION TIME-DOMAIN OSCILLOSCOPE VIEW MODE
      if (displayTabRef.current === 'oscilloscope') {
        const scopeL = scopeBufLRef.current;
        const scopeR = scopeBufRRef.current;
        if (!scopeFrozenRef.current) {
          const freshMeta = audioEngine.readTimeDomainScope(scopeL, scopeR);
          scopeMetaRef.current.active = freshMeta.active;
          scopeMetaRef.current.sampleRate = freshMeta.sampleRate;
          scopeMetaRef.current.peakDb = freshMeta.peakDb;
          scopeMetaRef.current.rmsDb = freshMeta.rmsDb;
        }
        const meta = scopeMetaRef.current;
        const tbMs = scopeTimebaseRef.current;
        const flickerJitter = isBypassed
          ? Math.sin(performance.now() * 0.043) * Math.sin(performance.now() * 0.017) * 1.2
          : 0;

        // 1. Precision Tektronix 10x8 CRT Graticule with fine 0.2-division center axis ticks
        ctx.strokeStyle = 'rgba(135, 205, 175, 0.09)';
        ctx.lineWidth = 1;
        for (let i = 0; i <= 10; i++) {
          const x = PAD_X + (plotW * i) / 10;
          ctx.beginPath();
          ctx.moveTo(x, PAD_Y);
          ctx.lineTo(x, PAD_Y + plotH);
          ctx.stroke();
        }
        for (let j = 0; j <= 8; j++) {
          const y = PAD_Y + (plotH * j) / 8;
          ctx.beginPath();
          ctx.moveTo(PAD_X, y);
          ctx.lineTo(PAD_X + plotW, y);
          ctx.stroke();
        }

        // Center 0V axis & calibration hash marks
        ctx.strokeStyle = 'rgba(155, 225, 192, 0.24)';
        ctx.beginPath();
        ctx.moveTo(PAD_X, midY);
        ctx.lineTo(PAD_X + plotW, midY);
        ctx.stroke();

        ctx.strokeStyle = 'rgba(155, 225, 192, 0.2)';
        for (let i = 0; i <= 50; i++) {
          const x = PAD_X + (plotW * i) / 50;
          const tickH = i % 5 === 0 ? 4.5 : 2.2;
          ctx.beginPath();
          ctx.moveTo(x, midY - tickH);
          ctx.lineTo(x, midY + tickH);
          ctx.stroke();
        }
        for (let j = 0; j <= 40; j++) {
          const y = PAD_Y + (plotH * j) / 40;
          const tickW = j % 5 === 0 ? 4.5 : 2.2;
          const cx = PAD_X + plotW / 2;
          ctx.beginPath();
          ctx.moveTo(cx - tickW, y);
          ctx.lineTo(cx + tickW, y);
          ctx.stroke();
        }

        // Left voltage scale markers (+1.0, 0.0, -1.0)
        ctx.font = '600 9px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = 'rgba(145, 190, 170, 0.55)';
        ctx.fillText('+1.0', PAD_X + 4, PAD_Y + 10);
        ctx.fillText(' 0.0', PAD_X + 4, midY - 4);
        ctx.fillText('-1.0', PAD_X + 4, PAD_Y + plotH - 4);

        // 2. Real-time rolling Modulation Layering traces (all active LFOs + highlighted selected LFO)
        if (showModLayersRef.current) {
          const head = modHistoryHeadRef.current;

          for (const slot of allLfos) {
            if (!slot.enabled || slot.id === current.id) continue;
            const buf = modHistoryRef.current[slot.id];
            if (!buf) continue;
            ctx.beginPath();
            for (let i = 0; i < MOD_HISTORY_LEN; i++) {
              const idx = (head + 1 + i) % MOD_HISTORY_LEN;
              const x = PAD_X + (i / (MOD_HISTORY_LEN - 1)) * plotW;
              const y = midY - buf[idx] * (plotH * 0.43) + flickerJitter;
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = slot.accentHex;
            ctx.globalAlpha = 0.24;
            ctx.lineWidth = 1.15;
            ctx.stroke();
          }

          // Primary selected LFO final layered modulation trajectory (Morph + XFade + Quantize + Humanize + ADS + Global)
          const selBuf = modHistoryRef.current[current.id];
          if (selBuf) {
            ctx.beginPath();
            for (let i = 0; i < MOD_HISTORY_LEN; i++) {
              const idx = (head + 1 + i) % MOD_HISTORY_LEN;
              const x = PAD_X + (i / (MOD_HISTORY_LEN - 1)) * plotW;
              const y = midY - selBuf[idx] * (plotH * 0.43) + flickerJitter;
              if (i === 0) ctx.moveTo(x, y);
              else ctx.lineTo(x, y);
            }
            ctx.strokeStyle = current.accentHex;
            ctx.globalAlpha = meta.active ? 0.62 : 0.9;
            ctx.lineWidth = 1.65;
            ctx.setLineDash([4, 3]);
            ctx.stroke();
            ctx.setLineDash([]);

            const latestVal = selBuf[head];
            const leadX = PAD_X + plotW;
            const leadY = midY - latestVal * (plotH * 0.43) + flickerJitter;
            ctx.beginPath();
            ctx.fillStyle = current.accentHex;
            ctx.globalAlpha = 0.95;
            ctx.arc(leadX, leadY, 3, 0, Math.PI * 2);
            ctx.fill();
          }
          ctx.globalAlpha = 1;
        }

        // 3. High-Resolution Stereo Final Audio Output Waveforms (CH1 Left + CH2 Right)
        const visibleSamples = Math.max(
          128,
          Math.min(SCOPE_BUFFER_SIZE - 1, Math.round((tbMs / 1000) * meta.sampleRate))
        );

        let triggerIdx = 0;
        if (scopeTriggerRef.current && meta.active) {
          const maxSearch = Math.max(1, SCOPE_BUFFER_SIZE - visibleSamples - 1);
          let bestSlope = -1;
          for (let i = 1; i < maxSearch; i++) {
            if (scopeL[i - 1] < 0 && scopeL[i] >= 0) {
              const slope = scopeL[i] - scopeL[i - 1];
              if (slope > 0.002) {
                triggerIdx = i;
                bestSlope = slope;
                break;
              }
              if (slope > bestSlope) {
                bestSlope = slope;
                triggerIdx = i;
              }
            }
          }
        }

        const displayGain = 1.28;

        ctx.save();
        ctx.beginPath();
        ctx.rect(PAD_X, PAD_Y, plotW, plotH);
        ctx.clip();

        // CH2 Right channel (cool brushed cyan trace revealing stereo pan & chorus modulation)
        ctx.beginPath();
        for (let i = 0; i < visibleSamples; i++) {
          const sample = Math.max(-1, Math.min(1, scopeR[triggerIdx + i] * displayGain));
          const x = PAD_X + (i / (visibleSamples - 1)) * plotW;
          const y = midY - sample * (plotH * 0.45) + flickerJitter;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = meta.active ? '#7cc4e4' : 'rgba(124, 196, 228, 0.22)';
        ctx.globalAlpha = meta.active ? 0.56 : 0.35;
        ctx.lineWidth = 1.35;
        ctx.stroke();

        // CH1 Left channel (primary glowing Tektronix CRT phosphor mint beam)
        ctx.beginPath();
        for (let i = 0; i < visibleSamples; i++) {
          const sample = Math.max(-1, Math.min(1, scopeL[triggerIdx + i] * displayGain));
          const x = PAD_X + (i / (visibleSamples - 1)) * plotW;
          const y = midY - sample * (plotH * 0.45) + flickerJitter;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.globalAlpha = isBypassed ? 0.72 : 1;
        ctx.strokeStyle = meta.active ? '#6BD4A8' : 'rgba(107, 212, 168, 0.42)';
        ctx.lineWidth = meta.active ? 2.1 : 1.4;
        ctx.shadowColor = meta.active ? '#6BD4A8' : 'transparent';
        ctx.shadowBlur = meta.active ? 10 : 0;
        ctx.stroke();
        ctx.shadowBlur = 0;

        if (meta.active) {
          ctx.lineTo(PAD_X + plotW, midY);
          ctx.lineTo(PAD_X, midY);
          ctx.closePath();
          ctx.fillStyle = 'rgba(107, 212, 168, 0.08)';
          ctx.fill();
        }
        ctx.restore();

        // 4. Precision Corner CRT Engineering Telemetry
        const activeLayerCount = allLfos.filter((l) => l.enabled).length;
        const msPerDiv = (tbMs / 10).toFixed(1);
        const pkTxt = meta.peakDb <= -90 ? '-∞' : meta.peakDb.toFixed(1);
        const rmsTxt = meta.rmsDb <= -90 ? '-∞' : meta.rmsDb.toFixed(1);

        ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        ctx.fillStyle = 'rgba(165, 226, 200, 0.84)';
        ctx.fillText(
          `CH1 L (MINT) · CH2 R (CYAN) · ${msPerDiv} ms/div · ${
            scopeTriggerRef.current ? 'TRIG AUTO' : 'FREE RUN'
          }`,
          PAD_X + 4,
          PAD_Y - 7
        );

        const rightLabel = scopeFrozenRef.current
          ? `HOLD · FROZEN · PK ${pkTxt} dB`
          : `PK ${pkTxt} dB · RMS ${rmsTxt} dB · ${activeLayerCount}/6 MOD LAYERS`;
        const rightW = ctx.measureText(rightLabel).width;
        ctx.fillStyle = scopeFrozenRef.current ? '#F2A93B' : 'rgba(182, 208, 198, 0.8)';
        ctx.fillText(rightLabel, PAD_X + plotW - rightW - 2, PAD_Y - 7);

        if (!meta.active) {
          const idleMsg = 'OUTPUT IDLE · AWAITING STEREO AUDIO SIGNAL';
          ctx.font = '600 10px ui-monospace, SFMono-Regular, Menlo, monospace';
          const tw = ctx.measureText(idleMsg).width;
          ctx.fillStyle = 'rgba(142, 178, 162, 0.65)';
          ctx.fillText(idleMsg, PAD_X + (plotW - tw) / 2, PAD_Y + 24);
        }

        ctx.restore();
        return;
      }

      // 1. Calibrated Tektronix / Hi-Fi CRT Graticule (LFO Display Mode)
      ctx.strokeStyle = 'rgba(160, 200, 180, 0.08)';
      ctx.lineWidth = 1;
      for (let i = 0; i <= 8; i++) {
        const x = PAD_X + (plotW * i) / 8;
        ctx.beginPath();
        ctx.moveTo(x, PAD_Y);
        ctx.lineTo(x, PAD_Y + plotH);
        ctx.stroke();
      }
      for (let j = 0; j <= 4; j++) {
        const y = PAD_Y + (plotH * j) / 4;
        ctx.beginPath();
        ctx.moveTo(PAD_X, y);
        ctx.lineTo(PAD_X + plotW, y);
        ctx.stroke();
      }

      // Center zero-axis with fine tick notches
      ctx.strokeStyle = 'rgba(185, 220, 200, 0.22)';
      ctx.beginPath();
      ctx.moveTo(PAD_X, midY);
      ctx.lineTo(PAD_X + plotW, midY);
      ctx.stroke();

      // 1b. Free-Hand Draw Mode Quantize Snap Grid Overlay (when Draw Mode + Quantize are active)
      if (drawModeRef.current && current.quantize) {
        const qSteps = Math.max(2, Math.round(current.quantizeSteps || 8));
        const halfLevels = Math.max(2, Math.round(qSteps / 2));

        // Vertical time-step snap columns
        ctx.strokeStyle = 'rgba(107, 212, 168, 0.22)';
        ctx.lineWidth = 1;
        for (let c = 0; c <= qSteps; c++) {
          const x = PAD_X + (plotW * c) / qSteps;
          ctx.beginPath();
          ctx.moveTo(x, PAD_Y);
          ctx.lineTo(x, PAD_Y + plotH);
          ctx.stroke();
        }

        // Horizontal amplitude voltage snap rows
        ctx.strokeStyle = 'rgba(107, 212, 168, 0.14)';
        ctx.setLineDash([3, 4]);
        for (let lvl = -halfLevels; lvl <= halfLevels; lvl++) {
          if (lvl === 0) continue;
          const y = midY - (lvl / halfLevels) * (plotH * 0.44);
          ctx.beginPath();
          ctx.moveTo(PAD_X, y);
          ctx.lineTo(PAD_X + plotW, y);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      const liveEnv = audioEngine.telemetry.lfoEnvLevels[current.id] ?? 1;
      const liveMorph =
        audioEngine.telemetry.effectiveParams[`lfo.${current.id}.morph`] ?? current.morph;
      const liveXfade =
        audioEngine.telemetry.effectiveParams[`lfo.${current.id}.xfade`] ??
        current.crossfadeAmount;
      const xfadeSource =
        current.crossfadeSourceId !== null && current.crossfadeSourceId !== current.id
          ? allLfos.find((l) => l.id === current.crossfadeSourceId) ?? null
          : null;
      const hasActiveXfade = xfadeSource !== null && liveXfade > 0.005;

      const editSlot = editingSlotRef.current;
      const editShape: SavedWaveShape =
        editSlot === 'A'
          ? {
              waveform: current.waveform,
              customNodes: current.customNodes,
              warpNodes: current.warpNodes,
            }
          : current.morphTarget;
      const editSeed =
        editSlot === 'A' ? getLfoSeed(current.id) : getLfoMorphSeed(current.id);
      const editIsCustom = editShape.waveform === 'custom';
      const editNodes = editIsCustom ? editShape.customNodes : editShape.warpNodes;
      const liveDrawBuf = isDrawingRef.current ? drawBufferRef.current : null;

      // 2. Optional faint ghost traces of other active LFOs
      if (overlayRef.current) {
        for (const lfo of allLfos) {
          if (lfo.id === current.id || !lfo.enabled) continue;
          const phaseOff = normalizePhaseOffset(lfo.phase);
          const otherMorph =
            audioEngine.telemetry.effectiveParams[`lfo.${lfo.id}.morph`] ?? lfo.morph;
          ctx.beginPath();
          ctx.strokeStyle = lfo.accentHex;
          ctx.globalAlpha = 0.2;
          ctx.lineWidth = 1.25;
          const steps = 120;
          for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const v = evaluateMorphedWaveform(lfo, t + phaseOff, 0, otherMorph);
            const x = PAD_X + t * plotW;
            const scaledV = clamp(v * lfo.depth * modDepthMultRef.current, -1, 1);
            const y = midY - scaledV * (plotH * 0.44);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }

      ctx.globalAlpha = 1;
      const phaseOffset = normalizePhaseOffset(current.phase);
      const steps = 220;

      // 3a. Step Sequencer CRT Step Boundaries + Live Step Band Highlight (when Step Seq is active)
      if (current.stepSeqEnabled && !(liveDrawBuf && editSlot === 'A')) {
        const bounds = getSeqStepBounds(current);
        const rawLivePhase = audioEngine.telemetry.lfoPhases[current.id] ?? 0;
        const shiftedPlayPhase = wrap01(rawLivePhase + phaseOffset);

        for (let b = 0; b < bounds.length; b++) {
          const bound = bounds[b];
          // Map sequence-space boundaries into screen-space (accounting for phaseOffset)
          const screenStart = wrap01(bound.start - phaseOffset);
          const screenSpan = bound.end - bound.start;
          const x1 = PAD_X + screenStart * plotW;
          const isStepActive =
            current.enabled &&
            shiftedPlayPhase >= bound.start &&
            shiftedPlayPhase < (b === bounds.length - 1 ? 1.0001 : bound.end);

          // Highlight currently playing step band cleanly (handling wrap-around when phase != 0)
          if (isStepActive) {
            ctx.fillStyle = `${current.accentHex}14`;
            if (screenStart + screenSpan <= 1.0001) {
              ctx.fillRect(x1, PAD_Y, screenSpan * plotW, plotH);
            } else {
              const part1 = (1 - screenStart) * plotW;
              const part2 = (screenStart + screenSpan - 1) * plotW;
              ctx.fillRect(x1, PAD_Y, part1, plotH);
              ctx.fillRect(PAD_X, PAD_Y, part2, plotH);
            }
          }

          // Vertical step boundary line
          ctx.strokeStyle = 'rgba(170, 218, 198, 0.22)';
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(x1, PAD_Y);
          ctx.lineTo(x1, PAD_Y + plotH);
          ctx.stroke();
          ctx.setLineDash([]);

          // Step index label along top graticule when wide enough
          if (screenSpan * plotW >= 20) {
            ctx.font = '600 8.5px ui-monospace, SFMono-Regular, Menlo, monospace';
            ctx.fillStyle = isStepActive
              ? current.accentHex
              : 'rgba(155, 195, 178, 0.58)';
            ctx.fillText(String(b + 1).padStart(2, '0'), x1 + 3, PAD_Y + 10);
          }
        }
      } else {
        // 3a. Subtle dotted ghost of the secondary morph shape when crossfading or editing B
        if (liveMorph > 0.01 || editSlot === 'B') {
          const ghostShape: SavedWaveShape =
            editSlot === 'A'
              ? current.morphTarget
              : {
                  waveform: current.waveform,
                  customNodes: current.customNodes,
                  warpNodes: current.warpNodes,
                };
          const ghostSeed =
            editSlot === 'A' ? getLfoMorphSeed(current.id) : getLfoSeed(current.id);

          ctx.beginPath();
          for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const v = evaluateWaveform(
              ghostShape.waveform,
              t + phaseOffset,
              0,
              ghostSeed,
              ghostShape.customNodes,
              ghostShape.warpNodes
            );
            const x = PAD_X + t * plotW;
            const y = midY - v * (plotH * 0.44);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = 'rgba(182, 198, 212, 0.22)';
          ctx.lineWidth = 1.1;
          ctx.setLineDash([2, 5]);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        // 3b. Active editing slot (Shape A or Shape B) full-amplitude dashed outline so pointers always sit on their curve
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const v = liveDrawBuf
            ? sampleDrawBufferAt(liveDrawBuf, t + phaseOffset)
            : evaluateWaveform(
                editShape.waveform,
                t + phaseOffset,
                0,
                editSeed,
                editShape.customNodes,
                editShape.warpNodes
              );
          const x = PAD_X + t * plotW;
          const y = midY - v * (plotH * 0.44);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle =
          editSlot === 'B'
            ? 'rgba(220, 232, 245, 0.52)'
            : editNodes.length > 0
              ? `${current.accentHex}58`
              : `${current.accentHex}38`;
        ctx.lineWidth = 1.25;
        ctx.setLineDash([4, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      // 3c. Calibrated voltage-level edge ticks when Quantize is active
      if (current.quantize) {
        const qSteps = Math.max(2, Math.round(current.quantizeSteps || 8));
        const halfLevels = Math.max(2, Math.round(qSteps / 2));
        ctx.strokeStyle = 'rgba(220, 232, 224, 0.24)';
        ctx.lineWidth = 1;
        for (let lvl = -halfLevels; lvl <= halfLevels; lvl++) {
          const normV = (lvl / halfLevels) * current.depth * modDepthMultRef.current * liveEnv;
          if (Math.abs(normV) > 1.01) continue;
          const yTick = Math.round(midY - normV * (plotH * 0.44)) + 0.5;
          ctx.beginPath();
          ctx.moveTo(PAD_X, yTick);
          ctx.lineTo(PAD_X + 6, yTick);
          ctx.moveTo(PAD_X + plotW - 6, yTick);
          ctx.lineTo(PAD_X + plotW, yTick);
          ctx.stroke();
        }
      }

      // 3d. Real-Time 3-Cycle CRT Waveform Ghosting (Pooled Phosphor Persistence Ring Buffer)
      const liveHumanizeDepth =
        (audioEngine.telemetry.lfoHumanizeDepthFactor[current.id] ?? 1) *
        (audioEngine.telemetry.lfoCrossModDepthFactor[current.id] ?? 1);
      const effScale =
        current.depth * liveHumanizeDepth * globalMult * liveEnv * (isBypassed ? 0.86 : 1);
      const currentCycleIdx = audioEngine.telemetry.lfoCycles[current.id] ?? 0;
      const livePhaseNow = audioEngine.telemetry.lfoPhases[current.id] ?? 0;
      const livePlayVal = clamp(
        (audioEngine.telemetry.lfoOutputs[current.id] ?? 0) *
          current.depth *
          liveHumanizeDepth *
          globalMult *
          (isBypassed ? 0.86 : 1),
        -1,
        1
      );

      // Update per-LFO cycle ring buffer in-place so the last 3 completed cycles are captured with zero GC
      let tracker = ghostTrackersRef.current[current.id];
      const curBin = clamp(Math.floor(livePhaseNow * GHOST_BINS), 0, GHOST_BINS);
      if (!tracker) {
        const seeded = createSeededHistory(current, currentCycleIdx, liveMorph, effScale);
        const initBuf = new Float32Array(seeded[0].samples);
        tracker = {
          lastCycleIdx: currentCycleIdx,
          lastBin: curBin,
          lastVal: livePlayVal,
          activeBuffer: initBuf,
          activeQuantized: current.quantize,
          history: seeded,
        };
        ghostTrackersRef.current[current.id] = tracker;
      } else if (!current.frozen) {
        if (currentCycleIdx !== tracker.lastCycleIdx) {
          // Fill remaining tail bins of the cycle that just finished
          for (let b = Math.max(0, tracker.lastBin); b <= GHOST_BINS; b++) {
            const t = b / GHOST_BINS;
            const v = evaluateMorphedWaveform(
              current,
              t + phaseOffset,
              tracker.lastCycleIdx,
              liveMorph
            );
            tracker.activeBuffer[b] = clamp(v * effScale, -1, 1);
          }

          // Rotate completed cycle into pooled 3-cycle history (zero Float32Array allocations)
          let nextBuf = rotateGhostBufferInPlace(tracker, tracker.activeQuantized);

          // If multiple cycles elapsed during a very fast LFO rate, seed intermediate cycles in-place
          const skipped = Math.min(
            GHOST_CYCLES - 1,
            Math.max(0, currentCycleIdx - tracker.lastCycleIdx - 1)
          );
          for (let s = 1; s <= skipped; s++) {
            for (let b = 0; b <= GHOST_BINS; b++) {
              const t = b / GHOST_BINS;
              const v = evaluateMorphedWaveform(
                current,
                t + phaseOffset,
                tracker.lastCycleIdx + s,
                liveMorph
              );
              nextBuf[b] = clamp(v * effScale, -1, 1);
            }
            nextBuf = rotateGhostBufferInPlace(tracker, current.quantize);
          }

          // Populate fresh active cycle buffer up to curBin
          for (let b = 0; b <= curBin; b++) {
            const t = b / GHOST_BINS;
            const v = evaluateMorphedWaveform(current, t + phaseOffset, currentCycleIdx, liveMorph);
            nextBuf[b] = clamp(v * effScale, -1, 1);
          }
          nextBuf[curBin] = livePlayVal;
          tracker.activeQuantized = current.quantize;
          tracker.lastCycleIdx = currentCycleIdx;
          tracker.lastBin = curBin;
          tracker.lastVal = livePlayVal;
        } else {
          // Record live progression within the current cycle, interpolating across skipped bins
          const startB = Math.min(tracker.lastBin, curBin);
          const endB = Math.max(tracker.lastBin, curBin);
          const span = Math.max(1, endB - startB);
          for (let b = startB; b <= endB; b++) {
            const frac = (b - startB) / span;
            tracker.activeBuffer[b] =
              tracker.lastBin <= curBin
                ? tracker.lastVal + (livePlayVal - tracker.lastVal) * frac
                : livePlayVal;
          }
          tracker.activeQuantized = current.quantize;
          tracker.lastBin = curBin;
          tracker.lastVal = livePlayVal;
        }
      }

      const traceLit = current.enabled && !isBypassed;
      const flickerJitter = isBypassed
        ? Math.sin(performance.now() * 0.043) * Math.sin(performance.now() * 0.017) * 1.4
        : 0;

      // Render previous 3 cycles (oldest → newest) clipped cleanly inside the CRT graticule
      if (ghostingRef.current && tracker.history.length > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(PAD_X, PAD_Y, plotW, plotH);
        ctx.clip();

        for (let g = tracker.history.length - 1; g >= 0; g--) {
          const snap = tracker.history[g];
          const age = g + 1; // 1 = prev cycle, 2 = 2 cycles ago, 3 = 3 cycles ago
          // Subtle phosphor persistence lag & recession so even steady waves show 3 timing echoes
          const shiftX = -age * 4.5;
          const shiftY = age * 1.6;

          ctx.beginPath();
          let prevGhostY = midY;
          for (let i = 0; i <= GHOST_BINS; i++) {
            const x = PAD_X + (i / GHOST_BINS) * plotW + shiftX;
            const y = midY - snap.samples[i] * (plotH * 0.44) + shiftY + flickerJitter;
            if (i === 0) {
              ctx.moveTo(x, y);
            } else if (snap.quantized && Math.abs(y - prevGhostY) > 0.5) {
              ctx.lineTo(x, prevGhostY);
              ctx.lineTo(x, y);
            } else {
              ctx.lineTo(x, y);
            }
            prevGhostY = y;
          }

          ctx.strokeStyle = traceLit ? current.accentHex : '#6f7875';
          ctx.globalAlpha = isBypassed ? GHOST_OPACITIES[g] * 0.55 : GHOST_OPACITIES[g];
          ctx.lineWidth = GHOST_WIDTHS[g];
          ctx.shadowColor = traceLit && g === 0 ? current.accentHex : 'transparent';
          ctx.shadowBlur = traceLit && g === 0 ? 5 : 0;
          ctx.stroke();
        }

        ctx.restore();
        ctx.globalAlpha = 1;
        ctx.shadowBlur = 0;
      }

      // 4. Primary Effective Phosphor Trace (Morph + Two-Channel LFO Crossfade + Depth/Global/Humanize/ADS)
      const activeBpm = bpmRef.current;
      const currentHz = current.syncMode
        ? divisionToHz(current.syncDivision, activeBpm)
        : current.rateHz;

      let sourceRatio = 1;
      let sourcePhaseOff = 0;
      let sourceBasePhase = 0;
      let sourceCycleIdx = 0;
      let sourceLiveMorph = 0;
      let sourceLiveEnv = 1;

      if (hasActiveXfade && xfadeSource) {
        const srcHz = xfadeSource.syncMode
          ? divisionToHz(xfadeSource.syncDivision, activeBpm)
          : xfadeSource.rateHz;
        sourceRatio = clamp(srcHz / Math.max(0.02, currentHz), 0.0625, 16);
        sourcePhaseOff = normalizePhaseOffset(xfadeSource.phase);
        const srcLivePhase = audioEngine.telemetry.lfoPhases[xfadeSource.id] ?? 0;
        sourceCycleIdx = audioEngine.telemetry.lfoCycles[xfadeSource.id] ?? 0;
        sourceBasePhase = srcLivePhase - livePhaseNow * sourceRatio;
        sourceLiveMorph =
          audioEngine.telemetry.effectiveParams[`lfo.${xfadeSource.id}.morph`] ??
          xfadeSource.morph;
        sourceLiveEnv = audioEngine.telemetry.lfoEnvLevels[xfadeSource.id] ?? 1;

        // Subtle dotted reference trace of the secondary LFO channel being woven in
        ctx.beginPath();
        for (let i = 0; i <= steps; i++) {
          const t = i / steps;
          const srcPos = sourceCycleIdx + sourceBasePhase + t * sourceRatio;
          const srcV =
            evaluateMorphedWaveform(
              xfadeSource,
              srcPos + sourcePhaseOff,
              Math.floor(srcPos),
              sourceLiveMorph
            ) * sourceLiveEnv;
          const scaledSrc = clamp(srcV * current.depth * liveHumanizeDepth * globalMult, -1, 1);
          const x = PAD_X + t * plotW;
          const y = midY - scaledSrc * (plotH * 0.44);
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = xfadeSource.accentHex;
        ctx.globalAlpha = 0.24;
        ctx.lineWidth = 1.15;
        ctx.setLineDash([3, 4]);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
      }

      const depthGainNoEnv =
        current.depth * liveHumanizeDepth * globalMult * (isBypassed ? 0.86 : 1);

      ctx.beginPath();
      let prevY = midY;
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        let primaryV: number;
        if (liveDrawBuf) {
          const p = t + phaseOffset;
          const drawSample = sampleDrawBufferAt(liveDrawBuf, p);
          let val: number;
          if (editSlot === 'A') {
            if (liveMorph <= 0.001) {
              val = drawSample;
            } else {
              const valB = evaluateWaveform(
                current.morphTarget.waveform,
                p,
                currentCycleIdx,
                getLfoMorphSeed(current.id),
                current.morphTarget.customNodes,
                current.morphTarget.warpNodes
              );
              val = drawSample * (1 - liveMorph) + valB * liveMorph;
            }
          } else {
            const valA = evaluateWaveform(
              current.waveform,
              p,
              currentCycleIdx,
              getLfoSeed(current.id),
              current.customNodes,
              current.warpNodes
            );
            val = valA * (1 - liveMorph) + drawSample * liveMorph;
          }
          if (current.quantize) {
            val = quantizeOutputValue(val, current.quantizeSteps);
          }
          primaryV = val * liveEnv;
        } else {
          primaryV =
            evaluateMorphedWaveform(current, t + phaseOffset, currentCycleIdx, liveMorph) * liveEnv;
        }

        let combinedV = primaryV;
        if (hasActiveXfade && xfadeSource) {
          const srcPos = sourceCycleIdx + sourceBasePhase + t * sourceRatio;
          const srcV =
            evaluateMorphedWaveform(
              xfadeSource,
              srcPos + sourcePhaseOff,
              Math.floor(srcPos),
              sourceLiveMorph
            ) * sourceLiveEnv;
          combinedV = primaryV * (1 - liveXfade) + srcV * liveXfade;
        }

        const x = PAD_X + t * plotW;
        const clampedOut = clamp(combinedV * depthGainNoEnv, -1, 1);
        const y = midY - clampedOut * (plotH * 0.44) + flickerJitter;
        if (i === 0) {
          ctx.moveTo(x, y);
        } else if (current.quantize && !hasActiveXfade && Math.abs(y - prevY) > 0.5) {
          // Crisp 90-degree sample-and-hold vertical edge transition
          ctx.lineTo(x, prevY);
          ctx.lineTo(x, y);
        } else {
          ctx.lineTo(x, y);
        }
        prevY = y;
      }

      ctx.strokeStyle = traceLit ? current.accentHex : '#6f7875';
      ctx.lineWidth = isBypassed ? 1.8 : 2.6;
      ctx.shadowColor = traceLit ? current.accentHex : 'transparent';
      ctx.shadowBlur = traceLit ? 12 : 0;
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.lineTo(PAD_X + plotW, midY);
      ctx.lineTo(PAD_X, midY);
      ctx.closePath();
      ctx.fillStyle = traceLit ? `${current.accentHex}18` : 'rgba(115,130,124,0.04)';
      ctx.fill();

      // 5. Adjustable Pointer Handles for the currently selected Shape Slot (A or B)
      if (!current.stepSeqEnabled && !drawModeRef.current && editNodes.length > 0 && editNodes.length <= MAX_POINTERS) {
        editNodes.forEach((n, idx) => {
          const isCustomEndpoint = editIsCustom && (idx === 0 || idx === editNodes.length - 1);
          const screenX = nodePhaseToScreenX(n.x, phaseOffset, isCustomEndpoint);
          const x = PAD_X + screenX * plotW;
          const y = midY - n.y * (plotH * 0.44);
          const isHov = hoveredNodeRef.current === idx;
          const isSel = selectedNodeRef.current === idx;
          const isDrg = draggingNodeRef.current === idx;

          if (isHov || isDrg || isSel) {
            ctx.strokeStyle = 'rgba(220, 228, 238, 0.25)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, PAD_Y);
            ctx.lineTo(x, PAD_Y + plotH);
            ctx.stroke();
          }

          ctx.beginPath();
          ctx.arc(x, y, isDrg ? 8.5 : isHov || isSel ? 7.5 : 5.5, 0, Math.PI * 2);
          ctx.fillStyle = '#0e1311';
          ctx.fill();
          ctx.lineWidth = isDrg || isSel ? 2.2 : 1.6;
          ctx.strokeStyle =
            isDrg || isSel ? '#ffffff' : editSlot === 'B' ? '#d8e3ef' : current.accentHex;
          ctx.stroke();

          ctx.beginPath();
          ctx.arc(x, y, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = isDrg ? '#ffffff' : '#dce2ea';
          ctx.fill();
        });
      }

      // 6. Live Phase Playhead & Optical Reticle (with Sample-Hold Lock Overlay when Frozen)
      const livePhase = audioEngine.telemetry.lfoPhases[current.id] ?? 0;
      const rawPlayOut =
        (audioEngine.telemetry.lfoOutputs[current.id] ?? 0) *
        current.depth *
        liveHumanizeDepth *
        globalMult;
      const liveOut = Math.max(-1, Math.min(1, rawPlayOut));
      const playX = PAD_X + livePhase * plotW;
      const playY = midY - liveOut * (plotH * 0.44);

      if (current.frozen) {
        // Horizontal sample-hold lock line across entire CRT width at the frozen modulation level
        ctx.strokeStyle = 'rgba(110, 224, 248, 0.52)';
        ctx.lineWidth = 1.25;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(PAD_X, playY);
        ctx.lineTo(PAD_X + plotW, playY);
        ctx.stroke();

        // Vertical locked phase reticle
        ctx.strokeStyle = 'rgba(110, 224, 248, 0.42)';
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 3]);
        ctx.beginPath();
        ctx.moveTo(playX, PAD_Y);
        ctx.lineTo(playX, PAD_Y + plotH);
        ctx.stroke();
        ctx.setLineDash([]);

        // Double-ring ice-cyan lock reticle
        ctx.beginPath();
        ctx.strokeStyle = 'rgba(110, 224, 248, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.arc(playX, playY, 13, 0, Math.PI * 2);
        ctx.stroke();

        ctx.beginPath();
        ctx.strokeStyle = '#7ce6ff';
        ctx.lineWidth = 2;
        ctx.arc(playX, playY, 8.5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.beginPath();
        ctx.fillStyle = '#e6fbff';
        ctx.shadowColor = '#5ec9e6';
        ctx.shadowBlur = 14;
        ctx.arc(playX, playY, 3.6, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;

        // Instantaneous locked value readout beside the reticle
        const holdLabel = `HOLD ${liveOut >= 0 ? '+' : ''}${liveOut.toFixed(2)}`;
        ctx.font = '600 9.5px ui-monospace, SFMono-Regular, Menlo, monospace';
        const labelW = ctx.measureText(holdLabel).width + 10;
        const labelH = 16;
        const labelX =
          playX + 16 + labelW > PAD_X + plotW ? playX - 16 - labelW : playX + 16;
        const labelY = Math.max(
          PAD_Y + 4,
          Math.min(PAD_Y + plotH - labelH - 4, playY - labelH / 2)
        );
        ctx.fillStyle = 'rgba(11, 24, 30, 0.9)';
        ctx.strokeStyle = 'rgba(110, 224, 248, 0.65)';
        ctx.lineWidth = 1;
        ctx.fillRect(labelX, labelY, labelW, labelH);
        ctx.strokeRect(labelX, labelY, labelW, labelH);
        ctx.fillStyle = '#9eeeff';
        ctx.fillText(holdLabel, labelX + 5, labelY + 11.2);
      } else {
        ctx.strokeStyle = `${current.accentHex}48`;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(playX, PAD_Y);
        ctx.lineTo(playX, PAD_Y + plotH);
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.beginPath();
        ctx.strokeStyle = current.enabled ? current.accentHex : '#828a97';
        ctx.lineWidth = 1.6;
        ctx.arc(playX, playY, 8.5, 0, Math.PI * 2);
        ctx.stroke();

        ctx.beginPath();
        ctx.fillStyle = '#ffffff';
        ctx.shadowColor = current.accentHex;
        ctx.shadowBlur = 12;
        ctx.arc(playX, playY, 3.4, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
      }

      // 6b. Free-Hand Draw Mode Live Optical Pen & Magnetic Grid-Snap Cursor
      if (drawModeRef.current && drawCursorRef.current && !isBypassed) {
        const { screenX, rawY } = drawCursorRef.current;
        if (current.quantize) {
          const qSteps = Math.max(2, Math.round(current.quantizeSteps || 8));
          const colIdx = Math.max(0, Math.min(qSteps - 1, Math.floor(screenX * qSteps)));
          const snappedY = quantizeOutputValue(rawY, qSteps);
          const colX = PAD_X + (colIdx / qSteps) * plotW;
          const colW = plotW / qSteps;
          const snapPy = midY - snappedY * (plotH * 0.44);

          // Highlight active quantized step column
          ctx.fillStyle = 'rgba(107, 212, 168, 0.1)';
          ctx.fillRect(colX, PAD_Y, colW, plotH);

          // Glowing snapped step bar at the quantized level
          ctx.strokeStyle = '#6BD4A8';
          ctx.lineWidth = 2.4;
          ctx.shadowColor = '#6BD4A8';
          ctx.shadowBlur = 8;
          ctx.beginPath();
          ctx.moveTo(colX + 1.5, snapPy);
          ctx.lineTo(colX + colW - 1.5, snapPy);
          ctx.stroke();
          ctx.shadowBlur = 0;

          // Center snap bead
          ctx.beginPath();
          ctx.fillStyle = '#e6fff4';
          ctx.arc(colX + colW / 2, snapPy, 3.2, 0, Math.PI * 2);
          ctx.fill();
        } else {
          const cx = PAD_X + screenX * plotW;
          const cy = midY - rawY * (plotH * 0.44);
          ctx.strokeStyle = 'rgba(242, 169, 59, 0.28)';
          ctx.lineWidth = 1;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.moveTo(cx, PAD_Y);
          ctx.lineTo(cx, PAD_Y + plotH);
          ctx.moveTo(PAD_X, cy);
          ctx.lineTo(PAD_X + plotW, cy);
          ctx.stroke();
          ctx.setLineDash([]);

          ctx.beginPath();
          ctx.strokeStyle = current.accentHex;
          ctx.lineWidth = 1.6;
          ctx.arc(cx, cy, 5.5, 0, Math.PI * 2);
          ctx.stroke();

          ctx.beginPath();
          ctx.fillStyle = '#ffffff';
          ctx.arc(cx, cy, 2, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // 7. Live ADS Envelope Bar along bottom-right graticule
      const barW = 86;
      const barH = 4;
      const barX = w - PAD_X - barW;
      const barY = h - 13;
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(barX, barY, barW, barH);
      ctx.fillStyle = current.accentHex;
      ctx.fillRect(barX, barY, barW * Math.max(0.02, liveEnv), barH);

      ctx.restore();
    };

    const unsubscribe = audioEngine.subscribe(renderFrame);
    return () => {
      unsubscribe();
      resizeObserver?.disconnect();
    };
  }, []);

  const commitActiveNodes = (nextNodes: ControlPoint[], label: string) => {
    if (editingShapeSlot === 'A') {
      if (isCustomMode) {
        onUpdateNodes(selectedLfo.id, nextNodes, label);
      } else {
        onUpdateWarpNodes(selectedLfo.id, nextNodes, label);
      }
    } else {
      const nextTarget: SavedWaveShape = {
        ...selectedLfo.morphTarget,
        customNodes: isCustomMode ? nextNodes : selectedLfo.morphTarget.customNodes,
        warpNodes: isCustomMode ? selectedLfo.morphTarget.warpNodes : nextNodes,
      };
      onUpdateMorphTarget(selectedLfo.id, nextTarget, label);
    }
  };

  const sampleShapeToDrawBuffer = (): Float32Array => {
    const buf = new Float32Array(DRAW_BINS + 1);
    for (let i = 0; i <= DRAW_BINS; i++) {
      const x = i / DRAW_BINS;
      const v = evaluateWaveform(
        activeShape.waveform,
        x === 1 ? 0.9999 : x,
        0,
        activeSeed,
        activeShape.customNodes,
        activeShape.warpNodes
      );
      buf[i] = Math.max(-1, Math.min(1, v));
    }
    return buf;
  };

  const flushDrawBufferToReact = () => {
    const buf = drawBufferRef.current;
    if (!buf) return;
    if (drawCommitTimerRef.current !== null) {
      window.clearTimeout(drawCommitTimerRef.current);
      drawCommitTimerRef.current = null;
    }
    drawDirtyRef.current = false;
    drawLastCommitTimeRef.current = performance.now();

    const nextNodes: ControlPoint[] = new Array(DRAW_BINS + 1);
    for (let i = 0; i <= DRAW_BINS; i++) {
      nextNodes[i] = {
        x: Number((i / DRAW_BINS).toFixed(4)),
        y: Number(clamp(buf[i], -1, 1).toFixed(3)),
      };
    }
    onApplyFreehandShape(
      selectedLfo.id,
      editingShapeSlot,
      nextNodes,
      `Free-Hand Draw LFO 0${selectedLfo.id} Shape ${editingShapeSlot}`
    );
  };

  const scheduleDrawCommit = (immediate = false) => {
    if (immediate) {
      flushDrawBufferToReact();
      return;
    }
    drawDirtyRef.current = true;
    const elapsed = performance.now() - drawLastCommitTimeRef.current;
    if (elapsed >= DRAW_COMMIT_INTERVAL_MS) {
      flushDrawBufferToReact();
      return;
    }
    if (drawCommitTimerRef.current === null) {
      drawCommitTimerRef.current = window.setTimeout(() => {
        drawCommitTimerRef.current = null;
        if (drawDirtyRef.current) {
          flushDrawBufferToReact();
        }
      }, DRAW_COMMIT_INTERVAL_MS - elapsed);
    }
  };

  const paintFreehandSegment = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    immediateCommit = false
  ) => {
    const buf = drawBufferRef.current;
    if (!buf) return;
    const phaseOffset = normalizePhaseOffset(selectedLfo.phase);

    if (selectedLfo.quantize) {
      const qSteps = Math.max(2, Math.round(selectedLfo.quantizeSteps || 8));
      const binsPerStep = Math.max(1, Math.round(DRAW_BINS / qSteps));
      const col0 = clamp(Math.floor(x0 * qSteps), 0, qSteps - 1);
      const col1 = clamp(Math.floor(x1 * qSteps), 0, qSteps - 1);
      const startCol = Math.min(col0, col1);
      const endCol = Math.max(col0, col1);

      for (let col = startCol; col <= endCol; col++) {
        const frac = col0 === col1 ? 1 : (col - col0) / (col1 - col0);
        const interpY = y0 + (y1 - y0) * frac;
        const snappedY = quantizeOutputValue(interpY, qSteps);

        for (let sub = 0; sub < binsPerStep; sub++) {
          const sx = (col * binsPerStep + sub) / DRAW_BINS;
          const wx = wrap01(sx + phaseOffset);
          const wBin = Math.round(wx * DRAW_BINS) % DRAW_BINS;
          buf[wBin] = snappedY;
        }
      }
      buf[DRAW_BINS] = buf[0];
    } else {
      const sBin0 = clamp(Math.round(x0 * DRAW_BINS), 0, DRAW_BINS);
      const sBin1 = clamp(Math.round(x1 * DRAW_BINS), 0, DRAW_BINS);
      const lo = Math.min(sBin0, sBin1);
      const hi = Math.max(sBin0, sBin1);

      for (let sb = lo; sb <= hi; sb++) {
        const frac = sBin0 === sBin1 ? 1 : (sb - sBin0) / (sBin1 - sBin0);
        const yVal = clamp(y0 + (y1 - y0) * frac, -1, 1);
        if (phaseOffset === 0) {
          buf[sb] = yVal;
        } else {
          const sx = sb / DRAW_BINS;
          const wx = wrap01(sx + phaseOffset);
          const wBin = Math.round(wx * DRAW_BINS) % DRAW_BINS;
          buf[wBin] = yVal;
        }
      }
      if (phaseOffset !== 0) {
        buf[DRAW_BINS] = buf[0];
      }
    }

    scheduleDrawCommit(immediateCommit);
  };

  // Intentional Pointer Interactions (Free-Hand Draw or Low-Sensitivity Pointer Sculpt, LFO Display tab only)
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (displayTab !== 'lfo') return;
    if (e.button === 2) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;

    if (drawMode) {
      e.preventDefault();
      const { plotW, plotH, midY } = getPlotMetrics(rect);
      const screenX = Math.max(0, Math.min(0.9999, (localX - PAD_X) / plotW));
      const rawY = Math.max(-1, Math.min(1, (midY - localY) / (plotH * 0.44)));

      drawBufferRef.current = sampleShapeToDrawBuffer();
      isDrawingRef.current = true;
      drawLastPtRef.current = { screenX, rawY };
      drawCursorRef.current = { screenX, rawY };
      onBeginGesture?.(
        `Free-Hand Draw LFO 0${selectedLfo.id} Shape ${editingShapeSlot}${
          selectedLfo.quantize ? ` (Grid ${selectedLfo.quantizeSteps}ST)` : ''
        }`
      );
      e.currentTarget.setPointerCapture(e.pointerId);
      paintFreehandSegment(screenX, rawY, screenX, rawY, true);
      return;
    }

    if (selectedLfo.stepSeqEnabled) return;
    if (activeNodes.length === 0 || activeNodes.length > MAX_POINTERS) return;

    const phaseOffset = normalizePhaseOffset(selectedLfo.phase);
    const hitIdx = findNearestNode(
      localX,
      localY,
      rect,
      activeNodes,
      phaseOffset,
      isCustomMode
    );
    if (hitIdx !== null) {
      e.preventDefault();
      const targetNode = activeNodes[hitIdx];
      setSelectedNodeIdx(hitIdx);
      setDraggingIdx(hitIdx);
      dragOriginRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        nodeX: targetNode.x,
        nodeY: targetNode.y,
        activated: false,
      };
      onBeginGesture?.(`Sculpt LFO 0${selectedLfo.id} Shape ${editingShapeSlot} Pointer`);
      e.currentTarget.setPointerCapture(e.pointerId);
    } else {
      setSelectedNodeIdx(null);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;

    if (displayTab === 'lfo' && drawMode) {
      const { plotW, plotH, midY } = getPlotMetrics(rect);
      const screenX = clamp((localX - PAD_X) / plotW, 0, 0.9999);
      const rawY = clamp((midY - localY) / (plotH * 0.44), -1, 1);
      drawCursorRef.current = { screenX, rawY };

      if (isDrawingRef.current) {
        const prev = drawLastPtRef.current ?? { screenX, rawY };
        paintFreehandSegment(prev.screenX, prev.rawY, screenX, rawY);
        drawLastPtRef.current = { screenX, rawY };
      }
      return;
    }

    const phaseOffset = normalizePhaseOffset(selectedLfo.phase);

    if (draggingIdx !== null && dragOriginRef.current) {
      const origin = dragOriginRef.current;
      const dxPx = e.clientX - origin.clientX;
      const dyPx = e.clientY - origin.clientY;

      if (!origin.activated) {
        if (Math.hypot(dxPx, dyPx) < DRAG_DEADZONE_PX) return;
        origin.activated = true;
      }

      const { plotW, plotH } = getPlotMetrics(rect);
      const scale = e.shiftKey ? 0.28 : DRAG_SENSITIVITY;
      const nextNodes = cloneControlPoints(activeNodes);

      const isLockedStart = isCustomMode && draggingIdx === 0;
      const isLockedEnd = isCustomMode && draggingIdx === nextNodes.length - 1;

      const minX = isLockedStart
        ? 0
        : draggingIdx === 0
          ? 0.025
          : nextNodes[draggingIdx - 1].x + 0.035;
      const maxX = isLockedEnd
        ? 1
        : draggingIdx === nextNodes.length - 1
          ? 0.975
          : nextNodes[draggingIdx + 1].x - 0.035;

      const rawX = isLockedStart ? 0 : isLockedEnd ? 1 : origin.nodeX + (dxPx / plotW) * scale;
      const rawY = origin.nodeY - (dyPx / (plotH * 0.44)) * scale;

      nextNodes[draggingIdx] = {
        x: Number(clamp(rawX, minX, maxX).toFixed(3)),
        y: Number(clamp(rawY, -1, 1).toFixed(3)),
      };
      commitActiveNodes(nextNodes, `Sculpt LFO 0${selectedLfo.id} Shape ${editingShapeSlot}`);
      return;
    }

    if (activeNodes.length > 0 && activeNodes.length <= MAX_POINTERS) {
      const hitIdx = findNearestNode(
        localX,
        localY,
        rect,
        activeNodes,
        phaseOffset,
        isCustomMode
      );
      if (hitIdx !== hoveredNodeIdx) {
        setHoveredNodeIdx(hitIdx);
      }
    } else if (hoveredNodeIdx !== null) {
      setHoveredNodeIdx(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (isDrawingRef.current) {
      if (drawDirtyRef.current) {
        flushDrawBufferToReact();
      } else if (drawCommitTimerRef.current !== null) {
        window.clearTimeout(drawCommitTimerRef.current);
        drawCommitTimerRef.current = null;
      }
      isDrawingRef.current = false;
      drawBufferRef.current = null;
      drawLastPtRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      onEndGesture?.();
      return;
    }

    if (draggingIdx !== null) {
      setDraggingIdx(null);
      dragOriginRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
      onEndGesture?.();
    }
  };

  const handlePointerLeave = () => {
    if (!isDrawingRef.current) {
      drawCursorRef.current = null;
    }
  };

  // Deliberate Double-Click places a new pointer EXACTLY ON the active shape curve (zero shape distortion)
  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (displayTab !== 'lfo' || selectedLfo.stepSeqEnabled || drawMode) return;
    if (activeNodes.length >= MAX_POINTERS) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const { plotW } = getPlotMetrics(rect);
    const localX = e.clientX - rect.left;
    const phaseOffset = normalizePhaseOffset(selectedLfo.phase);

    const screenX = clamp((localX - PAD_X) / plotW, 0.03, 0.97);
    const rawPhaseX = wrap01(screenX + phaseOffset);
    const clampedPhaseX = Number(
      nudgeOffDiscontinuity(clamp(rawPhaseX, 0.03, 0.97), activeShape.waveform).toFixed(3)
    );

    const tooClose = activeNodes.some((n) => Math.abs(n.x - clampedPhaseX) < 0.04);
    if (tooClose) return;

    const exactY = evaluateWaveform(
      activeShape.waveform,
      clampedPhaseX,
      0,
      activeSeed,
      activeShape.customNodes,
      activeShape.warpNodes
    );

    const nextNodes = [
      ...activeNodes,
      { x: clampedPhaseX, y: Number(clamp(exactY, -1, 1).toFixed(3)) },
    ].sort((a, b) => a.x - b.x);

    commitActiveNodes(
      nextNodes,
      `Add Pointer on LFO 0${selectedLfo.id} Shape ${editingShapeSlot}`
    );
    const insertedIdx = nextNodes.findIndex((n) => n.x === clampedPhaseX);
    setSelectedNodeIdx(insertedIdx >= 0 ? insertedIdx : null);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (displayTab !== 'lfo' || selectedLfo.stepSeqEnabled) return;
    if (activeNodes.length === 0) return;
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const phaseOffset = normalizePhaseOffset(selectedLfo.phase);
    const hitIdx = findNearestNode(
      e.clientX - rect.left,
      e.clientY - rect.top,
      rect,
      activeNodes,
      phaseOffset,
      isCustomMode
    );

    if (hitIdx === null) return;
    if (
      isCustomMode &&
      (hitIdx === 0 || hitIdx === activeNodes.length - 1 || activeNodes.length <= 3)
    ) {
      return;
    }

    const nextNodes = activeNodes.filter((_, i) => i !== hitIdx);
    commitActiveNodes(
      nextNodes,
      `Remove Pointer on LFO 0${selectedLfo.id} Shape ${editingShapeSlot}`
    );
    setSelectedNodeIdx(null);
  };

  const handleAddPointerButton = () => {
    if (activeNodes.length >= MAX_POINTERS) return;

    const xs = isCustomMode
      ? activeNodes.map((n) => n.x)
      : [0, ...activeNodes.map((n) => n.x), 1];

    let widestIdx = 0;
    let widestSpan = 0;
    for (let i = 0; i < xs.length - 1; i++) {
      const span = xs[i + 1] - xs[i];
      if (span > widestSpan) {
        widestSpan = span;
        widestIdx = i;
      }
    }

    const rawMidX = (xs[widestIdx] + xs[widestIdx + 1]) / 2;
    const midX = Number(
      nudgeOffDiscontinuity(Math.max(0.03, Math.min(0.97, rawMidX)), activeShape.waveform).toFixed(
        3
      )
    );

    const exactY = evaluateWaveform(
      activeShape.waveform,
      midX,
      0,
      activeSeed,
      activeShape.customNodes,
      activeShape.warpNodes
    );

    const nextNodes = [
      ...activeNodes,
      { x: midX, y: Number(Math.max(-1, Math.min(1, exactY)).toFixed(3)) },
    ].sort((p1, p2) => p1.x - p2.x);

    commitActiveNodes(
      nextNodes,
      `Add Pointer on LFO 0${selectedLfo.id} Shape ${editingShapeSlot}`
    );
    const insertedIdx = nextNodes.findIndex((n) => n.x === midX);
    setSelectedNodeIdx(insertedIdx >= 0 ? insertedIdx : null);
  };

  const handleRemoveSelectedPointer = () => {
    if (selectedNodeIdx === null) return;
    if (
      isCustomMode &&
      (selectedNodeIdx === 0 ||
        selectedNodeIdx === activeNodes.length - 1 ||
        activeNodes.length <= 3)
    ) {
      return;
    }
    const nextNodes = activeNodes.filter((_, i) => i !== selectedNodeIdx);
    commitActiveNodes(
      nextNodes,
      `Remove Pointer on LFO 0${selectedLfo.id} Shape ${editingShapeSlot}`
    );
    setSelectedNodeIdx(null);
  };

  const canRemoveSelected =
    selectedNodeIdx !== null &&
    (isCustomMode
      ? selectedNodeIdx > 0 &&
        selectedNodeIdx < activeNodes.length - 1 &&
        activeNodes.length > 3
      : selectedNodeIdx >= 0 && selectedNodeIdx < activeNodes.length);

  const canResetPointers = isCustomMode || activeShape.warpNodes.length > 0;
  const activeModLayerCount = lfos.filter((l) => l.enabled).length;

  return (
    <div className="flex flex-col gap-2">
      {/* Top Display Mode Tabs (LFO DISPLAY / OSCILLOSCOPE) + Mode-Specific Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Dual-Mode Hardware CRT Tab Switcher */}
          <div
            role="tablist"
            aria-label="Main Display Mode"
            className="inline-flex items-center overflow-hidden rounded-[3px] border border-[#343a46] bg-[#0e1014] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={displayTab === 'lfo'}
              onClick={() => setDisplayTab('lfo')}
              className={`relative flex items-center gap-1.5 overflow-hidden rounded-[2px] px-2.5 py-1 font-mono text-[10px] font-semibold tracking-[0.11em] transition-all duration-200 whitespace-nowrap ${
                displayTab === 'lfo'
                  ? 'bg-[#222731] text-[#f3f5f8] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                  : 'text-[#7f8794] hover:text-[#cfd5de]'
              }`}
            >
              <span
                className="lfo-tab-lamp pointer-events-none absolute inset-x-0 top-0 h-[2px] rounded-t-[2px]"
                style={{
                  backgroundColor: selectedLfo.accentHex,
                  opacity: displayTab === 'lfo' ? 1 : 0,
                  transform: displayTab === 'lfo' ? 'scaleX(1)' : 'scaleX(0.2)',
                  boxShadow: displayTab === 'lfo' ? `0 0 8px ${selectedLfo.accentHex}88` : 'none',
                }}
              />
              <AudioWaveform
                className="h-3 w-3 shrink-0 transition-colors duration-200"
                style={{ color: displayTab === 'lfo' ? selectedLfo.accentHex : '#7c838f' }}
              />
              <span>LFO DISPLAY</span>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={displayTab === 'oscilloscope'}
              onClick={() => setDisplayTab('oscilloscope')}
              className={`relative flex items-center gap-1.5 overflow-hidden rounded-[2px] px-2.5 py-1 font-mono text-[10px] font-semibold tracking-[0.11em] transition-all duration-200 whitespace-nowrap ${
                displayTab === 'oscilloscope'
                  ? 'bg-[#1a2724] text-[#d9f7ea] shadow-[inset_0_1px_0_rgba(107,212,168,0.16)]'
                  : 'text-[#7f8794] hover:text-[#cfd5de]'
              }`}
            >
              <span
                className="lfo-tab-lamp pointer-events-none absolute inset-x-0 top-0 h-[2px] rounded-t-[2px] bg-[#6BD4A8]"
                style={{
                  opacity: displayTab === 'oscilloscope' ? 1 : 0,
                  transform: displayTab === 'oscilloscope' ? 'scaleX(1)' : 'scaleX(0.2)',
                  boxShadow:
                    displayTab === 'oscilloscope' ? '0 0 8px rgba(107, 212, 168, 0.55)' : 'none',
                }}
              />
              <Activity
                className={`h-3 w-3 shrink-0 transition-colors duration-200 ${
                  displayTab === 'oscilloscope' ? 'text-[#6BD4A8]' : 'text-[#7c838f]'
                }`}
              />
              <span>OSCILLOSCOPE</span>
            </button>
          </div>

          {displayTab === 'lfo' ? (
            <>
              <span
                className="font-mono text-xs font-semibold tracking-wider"
                style={{ color: selectedLfo.accentHex }}
              >
                LFO 0{selectedLfo.id}
              </span>
              <span className="text-[#4a505b]" aria-hidden="true">
                /
              </span>
              <span className="font-medium text-[#e0e4eb]">
                {selectedLfo.stepSeqEnabled
                  ? `Step Seq (${selectedLfo.stepSeqLength} Steps)`
                  : selectedLfo.morph > 0.01 && selectedLfo.morph < 0.99
                    ? `${waveInfoA?.shortLabel} ↔ ${waveInfoB?.shortLabel} (${Math.round(selectedLfo.morph * 100)}%)`
                    : selectedLfo.morph >= 0.99
                      ? waveInfoB?.label
                      : waveInfoA?.label}
              </span>
              <span className="text-[#4a505b]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono tabular-nums text-[#969da8]">
                {selectedLfo.syncMode
                  ? `DAW ${selectedLfo.syncDivision} @ ${bpm} BPM (${effHz.toFixed(2)} Hz)`
                  : `${effHz.toFixed(2)} Hz`}
              </span>
              <span className="text-[#4a505b]" aria-hidden="true">
                ·
              </span>
              <span className="text-[11px] text-[#8d95a3]">
                Target:{' '}
                <strong className="font-medium text-[#eceff4]">
                  {targetMeta ? `${targetMeta.pluginName} — ${targetMeta.name}` : 'Unassigned'}
                </strong>
              </span>
              {selectedLfo.frozen && (
                <>
                  <span className="text-[#4a505b]" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[11px] font-semibold tracking-wider text-[#7ce6ff]">
                    FROZEN
                  </span>
                </>
              )}
              {selectedLfo.stepSeqEnabled && (
                <>
                  <span className="text-[#4a505b]" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[11px] font-semibold tabular-nums tracking-wider text-[#6BD4A8]">
                    STEP SEQ · {selectedLfo.stepSeqLength}ST
                  </span>
                </>
              )}
              {selectedLfo.quantize && (
                <>
                  <span className="text-[#4a505b]" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[11px] font-semibold tabular-nums tracking-wider text-[#6BD4A8]">
                    QUANT {selectedLfo.quantizeSteps}ST
                  </span>
                </>
              )}
              {selectedLfo.humanize && (
                <>
                  <span className="text-[#4a505b]" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[11px] font-semibold tracking-wider text-amber-300">
                    HUMANIZE
                  </span>
                </>
              )}
              {selectedLfo.phaseLock && (
                <>
                  <span className="text-[#4a505b]" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[11px] font-semibold tracking-wider text-[#8BB8D6]">
                    PHASE LOCK
                  </span>
                </>
              )}
              {selectedLfo.crossfadeSourceId !== null &&
                selectedLfo.crossfadeSourceId !== selectedLfo.id &&
                selectedLfo.crossfadeAmount > 0.005 && (
                  <>
                    <span className="text-[#4a505b]" aria-hidden="true">
                      ·
                    </span>
                    <span
                      className="font-mono text-[11px] font-semibold tabular-nums tracking-wider"
                      style={{
                        color:
                          lfos.find((l) => l.id === selectedLfo.crossfadeSourceId)?.accentHex ??
                          '#8BB8D6',
                      }}
                    >
                      XFADE LFO 0{selectedLfo.crossfadeSourceId} ·{' '}
                      {Math.round(selectedLfo.crossfadeAmount * 100)}%
                    </span>
                  </>
                )}
              {crossMod?.enabled && crossMod.targetLfoId === selectedLfo.id && (
                <>
                  <span className="text-[#4a505b]" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[11px] font-semibold tracking-wider text-[#E07A5F]">
                    XMOD L{crossMod.sourceLfoId}→
                    {crossMod.targetParam === 'rate'
                      ? 'FM RATE'
                      : crossMod.targetParam === 'depth'
                        ? 'AM DEPTH'
                        : 'FM+AM'}
                  </span>
                </>
              )}
              {Math.abs(modDepthMultiplier - 1.0) >= 0.015 && (
                <>
                  <span className="text-[#4a505b]" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-mono text-[11px] font-semibold tabular-nums text-amber-400">
                    MOD ×{modDepthMultiplier.toFixed(2)}
                  </span>
                </>
              )}
            </>
          ) : (
            <>
              <span className="font-mono text-[11px] font-semibold tracking-wider text-[#6BD4A8]">
                FINAL STEREO OUTPUT
              </span>
              <span className="text-[#4a505b]" aria-hidden="true">
                ·
              </span>
              <span className="font-mono text-[11px] tabular-nums text-[#969da8]">
                2048-PT TIME-DOMAIN · {activeModLayerCount}/6 ACTIVE LFO LAYERS
              </span>
            </>
          )}
        </div>

        {/* Mode-Specific Hardware Controls */}
        {displayTab === 'lfo' ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              aria-pressed={selectedLfo.frozen}
              onClick={() => onToggleFreeze(selectedLfo.id)}
              title={
                selectedLfo.frozen
                  ? `Release Freeze on LFO 0${selectedLfo.id} to resume live oscillation`
                  : `Freeze LFO 0${selectedLfo.id} output at its current instantaneous value until manually released`
              }
              className={`flex items-center gap-1 rounded-[3px] border px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wider transition-colors whitespace-nowrap ${
                selectedLfo.frozen
                  ? 'border-[#5ec9e6]/85 bg-[#102833] text-[#9eeeff] shadow-[0_0_10px_rgba(94,201,230,0.28)]'
                  : 'border-[#3e4450] bg-[#181b21] text-[#d8dce3] hover:border-[#7ce6ff]/70 hover:text-white'
              }`}
            >
              <Snowflake
                className={`h-3 w-3 shrink-0 ${
                  selectedLfo.frozen ? 'text-[#7ce6ff]' : 'text-[#8bb8d6]'
                }`}
              />
              <span>{selectedLfo.frozen ? 'FROZEN' : 'FREEZE'}</span>
            </button>

            <button
              type="button"
              aria-pressed={drawMode}
              onClick={() => setDrawMode((prev) => !prev)}
              title={
                drawMode
                  ? 'Exit Free-Hand Drawing Mode'
                  : selectedLfo.quantize
                    ? `Free-Hand Draw Mode — drag on CRT to paint custom curves snapped to the ${selectedLfo.quantizeSteps}-step Quantize grid`
                    : 'Free-Hand Draw Mode — drag directly on the CRT display to sketch custom modulation curves'
              }
              className={`flex items-center gap-1 rounded-[3px] border px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wider transition-colors whitespace-nowrap ${
                drawMode
                  ? selectedLfo.quantize
                    ? 'border-[#6BD4A8]/85 bg-[#122a22] text-[#d4faea] shadow-[0_0_10px_rgba(107,212,168,0.24)]'
                    : 'border-amber-400/85 bg-amber-500/20 text-amber-100 shadow-[0_0_10px_rgba(242,169,59,0.22)]'
                  : 'border-[#3e4450] bg-[#181b21] text-[#d8dce3] hover:border-amber-400/70 hover:text-white'
              }`}
            >
              <Pencil
                className={`h-3 w-3 shrink-0 ${
                  drawMode
                    ? selectedLfo.quantize
                      ? 'text-[#6BD4A8]'
                      : 'text-amber-300'
                    : 'text-[#c2c9d4]'
                }`}
              />
              <span>
                {drawMode
                  ? selectedLfo.quantize
                    ? 'DRAW · GRID'
                    : 'DRAW ON'
                  : 'DRAW'}
              </span>
            </button>

            {!selectedLfo.stepSeqEnabled && !drawMode && (
              <>
                <button
                  type="button"
                  onClick={handleAddPointerButton}
                  disabled={activeNodes.length >= MAX_POINTERS}
                  className="flex items-center gap-1 rounded-[3px] border border-[#3e4450] bg-[#181b21] px-2 py-1 font-mono text-[10px] font-medium text-[#d8dce3] transition-colors hover:border-[#aeb6c2] hover:text-white disabled:opacity-40 whitespace-nowrap"
                >
                  <Plus className="h-3 w-3" />
                  <span>{morphOpen ? `Add Pointer (${editingShapeSlot})` : 'Add Pointer'}</span>
                </button>

                {canRemoveSelected && (
                  <button
                    type="button"
                    onClick={handleRemoveSelectedPointer}
                    className="flex items-center gap-1 rounded-[3px] border border-[#6e3a32] bg-[#241614] px-2 py-1 font-mono text-[10px] font-medium text-[#efb4a8] transition-colors hover:bg-[#331d1a] whitespace-nowrap"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Remove</span>
                  </button>
                )}

                {canResetPointers && (
                  <button
                    type="button"
                    title={
                      isCustomMode
                        ? `Reset Shape ${editingShapeSlot} custom pointers`
                        : `Clear Shape ${editingShapeSlot} pointers`
                    }
                    onClick={() => {
                      if (isCustomMode) {
                        commitActiveNodes(
                          cloneControlPoints(DEFAULT_CUSTOM_NODES),
                          `Reset LFO 0${selectedLfo.id} Shape ${editingShapeSlot} Pointers`
                        );
                      } else {
                        commitActiveNodes(
                          [],
                          `Clear LFO 0${selectedLfo.id} Shape ${editingShapeSlot} Pointers`
                        );
                      }
                      setSelectedNodeIdx(null);
                    }}
                    className="flex items-center gap-1 rounded-[3px] border border-[#333842] bg-[#14161a] px-2 py-1 font-mono text-[10px] text-[#969da8] transition-colors hover:text-[#e6e9ef] whitespace-nowrap"
                  >
                    <RotateCcw className="h-3 w-3" />
                    <span>{isCustomMode ? 'Reset' : 'Clear Ptrs'}</span>
                  </button>
                )}
              </>
            )}

            <button
              type="button"
              aria-pressed={showGhosting}
              onClick={() => setShowGhosting((prev) => !prev)}
              title="Toggle 3-cycle CRT phosphor waveform ghosting trail"
              className={`rounded-[3px] border px-2 py-1 font-mono text-[10px] tracking-wide transition-colors whitespace-nowrap ${
                showGhosting
                  ? 'border-[#b9c0ca]/60 bg-[#252931] text-[#e6e9ef]'
                  : 'border-[#333842] bg-[#14161a] text-[#7c838f] hover:text-[#c7ccd4]'
              }`}
            >
              {showGhosting ? 'GHOST 3×' : 'GHOST OFF'}
            </button>

            <button
              type="button"
              onClick={() => setShowAllOverlay((prev) => !prev)}
              className={`rounded-[3px] border px-2 py-1 font-mono text-[10px] tracking-wide transition-colors whitespace-nowrap ${
                showAllOverlay
                  ? 'border-[#b9c0ca]/60 bg-[#252931] text-[#e6e9ef]'
                  : 'border-[#333842] bg-[#14161a] text-[#7c838f] hover:text-[#c7ccd4]'
              }`}
            >
              {showAllOverlay ? 'ALL TRACES' : 'SOLO TRACE'}
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Scope Timebase Zoom Selector */}
            <div
              className="flex items-center rounded-[3px] border border-[#303642] bg-[#0e1014] p-[1px]"
              role="group"
              aria-label="Oscilloscope Timebase"
            >
              {SCOPE_TIMEBASES.map((ms) => (
                <button
                  key={ms}
                  type="button"
                  onClick={() => setScopeTimebaseMs(ms)}
                  className={`rounded-[2px] px-2 py-0.5 font-mono text-[10px] font-semibold tabular-nums transition-colors whitespace-nowrap ${
                    scopeTimebaseMs === ms
                      ? 'bg-[#6BD4A8]/20 text-[#d8f8e8]'
                      : 'text-[#7c838f] hover:text-[#d5d9e0]'
                  }`}
                >
                  {ms}ms
                </button>
              ))}
            </div>

            <button
              type="button"
              aria-pressed={scopeTrigger}
              onClick={() => setScopeTrigger((prev) => !prev)}
              title="Lock waveform phase to rising zero-crossing trigger"
              className={`rounded-[3px] border px-2 py-1 font-mono text-[10px] tracking-wide transition-colors whitespace-nowrap ${
                scopeTrigger
                  ? 'border-[#6BD4A8]/55 bg-[#6BD4A8]/12 text-[#d4f6e6]'
                  : 'border-[#333842] bg-[#14161a] text-[#7c838f] hover:text-[#c7ccd4]'
              }`}
            >
              {scopeTrigger ? 'TRIG LOCK' : 'FREE RUN'}
            </button>

            <button
              type="button"
              aria-pressed={showModLayers}
              onClick={() => setShowModLayers((prev) => !prev)}
              title="Overlay real-time rolling modulation layer traces across the time-domain output scope"
              className={`rounded-[3px] border px-2 py-1 font-mono text-[10px] tracking-wide transition-colors whitespace-nowrap ${
                showModLayers
                  ? 'border-[#b9c0ca]/60 bg-[#252931] text-[#e6e9ef]'
                  : 'border-[#333842] bg-[#14161a] text-[#7c838f] hover:text-[#c7ccd4]'
              }`}
            >
              {showModLayers ? 'MOD LAYERS ON' : 'MOD LAYERS OFF'}
            </button>

            <button
              type="button"
              aria-pressed={scopeFrozen}
              onClick={() => setScopeFrozen((prev) => !prev)}
              title={scopeFrozen ? 'Resume live oscilloscope capture' : 'Hold / freeze current waveform capture'}
              className={`flex items-center gap-1 rounded-[3px] border px-2 py-1 font-mono text-[10px] font-semibold tracking-wide transition-colors whitespace-nowrap ${
                scopeFrozen
                  ? 'border-amber-400/70 bg-amber-500/20 text-amber-200'
                  : 'border-[#333842] bg-[#14161a] text-[#aeb6c2] hover:border-[#626a79] hover:text-white'
              }`}
            >
              {scopeFrozen ? <Play className="h-2.5 w-2.5" /> : <Pause className="h-2.5 w-2.5" />}
              <span>{scopeFrozen ? 'RESUME' : 'HOLD'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Main Recessed Machined Silver Bezel + Compact Widescreen CRT Glass */}
      <div className="rounded-[5px] border border-[#68707e]/65 bg-gradient-to-b from-[#454a54] via-[#1c1f25] to-[#2e333c] p-[3px] shadow-[0_8px_22px_rgba(0,0,0,0.72)]">
        <div className="lens-crt-glass relative h-[156px] w-full overflow-hidden rounded-[3px] sm:h-[172px]">
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerLeave={handlePointerLeave}
            onDoubleClick={handleDoubleClick}
            onContextMenu={handleContextMenu}
            className={`h-full w-full touch-none transition-[opacity,filter] duration-300 ${
              bypassed ? 'crt-bypassed-flicker' : ''
            } ${
              displayTab === 'lfo'
                ? drawMode
                  ? 'cursor-crosshair'
                  : draggingIdx !== null
                    ? 'cursor-grabbing'
                    : hoveredNodeIdx !== null
                      ? 'cursor-grab'
                      : 'cursor-default'
                : 'cursor-crosshair'
            }`}
          />

          {/* Subtle optical CRT phosphor settle pulse on LFO channel / display-mode switch */}
          {crtSettleTick > 0 && !bypassed && (
            <div
              key={crtSettleTick}
              aria-hidden="true"
              className="crt-channel-settle pointer-events-none absolute inset-0"
              style={{
                background: `radial-gradient(ellipse at 50% 50%, ${
                  displayTab === 'oscilloscope' ? '#6BD4A8' : selectedLfo.accentHex
                }2e 0%, transparent 72%)`,
              }}
            />
          )}

          {/* Free-Hand Draw Mode indicator inside CRT glass */}
          {displayTab === 'lfo' && drawMode && !bypassed && (
            <div
              className={`pointer-events-none absolute left-3.5 top-2.5 flex items-center gap-1.5 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-semibold tracking-[0.14em] ${
                selectedLfo.quantize
                  ? 'border-[#6BD4A8]/60 bg-[#0b1b16]/90 text-[#c9f8e4]'
                  : 'border-amber-400/60 bg-[#1c150a]/90 text-amber-200'
              }`}
            >
              <Pencil className="h-2.5 w-2.5" />
              <span>
                {selectedLfo.quantize
                  ? `FREE-HAND DRAW · SNAP GRID ${selectedLfo.quantizeSteps}ST`
                  : `FREE-HAND DRAW · SHAPE ${editingShapeSlot}`}
              </span>
            </div>
          )}

          {/* Frozen Hold indicator inside CRT glass (LFO Display mode only) */}
          {displayTab === 'lfo' && selectedLfo.frozen && !bypassed && (
            <div className="pointer-events-none absolute right-3.5 top-2.5 flex items-center gap-1.5 rounded-[2px] border border-[#5ec9e6]/60 bg-[#0a181f]/88 px-2 py-0.5 font-mono text-[10px] font-semibold tracking-[0.14em] text-[#9eeeff]">
              <Snowflake className="h-2.5 w-2.5 text-[#7ce6ff]" />
              <span>OUTPUT FROZEN · HOLD</span>
            </div>
          )}

          {/* Editing Shape B indicator inside CRT glass (LFO Display mode only) */}
          {displayTab === 'lfo' && editingShapeSlot === 'B' && !drawMode && !bypassed && (
            <div className="pointer-events-none absolute left-3.5 top-2.5 rounded-[2px] border border-[#d8e3ef]/35 bg-[#0a100e]/80 px-2 py-0.5 font-mono text-[10px] font-semibold tracking-[0.14em] text-[#d8e3ef]">
              EDITING SHAPE B · {waveInfoB?.label.toUpperCase()}
            </div>
          )}

          {/* Aging CRT scanline & warm vignette dimming overlay when bypassed */}
          {bypassed && (
            <>
              <div className="crt-scanlines pointer-events-none absolute inset-0 opacity-65" />
              <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_30%,rgba(4,6,5,0.68)_100%)]" />
              <div className="crt-bypassed-flicker pointer-events-none absolute right-3.5 top-2.5 font-mono text-[10px] font-semibold tracking-[0.16em] text-[#c7b38b]">
                STANDBY · BYPASSED
              </div>
            </>
          )}

          {/* Subtle vintage curved glass highlight */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-white/[0.045] to-transparent" />

          {/* Calm bottom CRT caption */}
          <div className="pointer-events-none absolute bottom-2 left-3.5 font-mono text-[10px] text-[#839c90]/85">
            {displayTab === 'oscilloscope'
              ? `Real-time post-FX stereo output (L mint · R cyan)${
                  showModLayers
                    ? ` + dashed LFO 0${selectedLfo.id} composite modulation & active layers`
                    : ''
                }`
              : bypassed
                ? 'LFO Lens bypassed — modulation suspended in low-power standby'
                : drawMode
                  ? selectedLfo.quantize
                    ? `Free-hand Draw (Quantize Snap ${selectedLfo.quantizeSteps}ST) — click & drag across CRT to paint grid-locked steps`
                    : `Free-hand Draw — click & drag across CRT to sketch custom curve (enable Quantize to snap to grid)`
                  : selectedLfo.frozen
                    ? `LFO 0${selectedLfo.id} output frozen — holding instantaneous modulation state until FROZEN is released`
                    : selectedLfo.stepSeqEnabled
                      ? `Step Sequencer active (${selectedLfo.stepSeqLength} chained steps) — press SEQ to edit step waveforms, durations & morph`
                      : activeNodes.length > MAX_POINTERS
                        ? `Custom free-hand curve active — press DRAW to repaint or click Reset for editable pointers`
                        : activeNodes.length > 0
                          ? `Sculpting Shape ${editingShapeSlot} — drag pointers (Shift = fine) · Double-click to add · Right-click to remove`
                          : `Double-click wave, press DRAW to sketch free-hand, or click "Add Pointer" to sculpt Shape ${editingShapeSlot}`}
          </div>

          {displayTab === 'lfo' && (
            <div className="pointer-events-none absolute bottom-2 right-28 font-mono text-[10px] tabular-nums text-[#8da398]/90">
              ADS ENV
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
