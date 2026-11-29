import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ClipboardPaste,
  Copy,
  Crosshair,
  Dices,
  Lock,
  Radio,
  Redo2,
  Undo2,
  X,
  Zap,
} from 'lucide-react';
import type {
  ControlPoint,
  CrossModRouting,
  FilterMode,
  InternalFunctionType,
  LfoSeqStep,
  LfoSlot,
  SavedWaveShape,
  SyncDivision,
} from '../types/plugin';
import {
  generateRandomSeqSteps,
  generateSeededMusicalWaveform,
  nextRandomLfoSeed,
  QUANTIZE_STEP_OPTIONS,
} from '../engine/waveforms';
import {
  formatSecOrMs,
  normToAttackSec,
  normToDecaySec,
} from '../engine/dspCurves';
import {
  ALL_PARAMS_MAP,
  INTERNAL_FUNCTION_PARAMS,
} from '../data/stripPlugins';
import { audioEngine } from '../engine/AudioEngine';
import {
  buildPasteLfoPatch,
  cloneControlPoints,
  cloneWaveShape,
  extractCopyableLfoSettings,
  freeRateHzToNorm,
  getLfoBadgesForParam,
  getLfoMorphSeed,
  getLfoSeed,
  normToFreeRateHz,
  normToSyncDivision,
  syncDivisionToNorm,
  type CopyableLfoSettings,
} from '../utils/lfo';
import { clamp } from '../utils/math';
import { LensOscilloscope } from './LensOscilloscope';
import { MorphControlBay } from './MorphControlBay';
import { ChannelCrossfadeBay } from './ChannelCrossfadeBay';
import { StepSequencerBay } from './StepSequencerBay';
import { CrossModBay } from './CrossModBay';
import { CollapsibleBay } from './CollapsibleBay';
import { VuMeterPair } from './VuMeter';
import { MiniSpectrumAnalyzer } from './MiniSpectrumAnalyzer';
import { RotaryKnob } from './RotaryKnob';
import { WaveformPickerGrid } from './WaveformPickerGrid';
import { useMidiLearn } from '../context/MidiLearnContext';

interface LfoWorkspaceProps {
  lfos: LfoSlot[];
  crossMod: CrossModRouting;
  selectedLfoId: number;
  bpm: number;
  params: Record<string, number>;
  filterMode: FilterMode;
  masterVolume: number;
  wetDryMix: number;
  modDepthMultiplier: number;
  lfoLensBypassed: boolean;
  learnLfoId: number | null;
  draggingLfoId: number | null;
  hoveredParamId: string | null;
  onSelectLfo: (id: number) => void;
  onUpdateLfo: (
    id: number,
    patch: Partial<LfoSlot>,
    historyLabel?: string,
    coalesceKey?: string
  ) => void;
  onUpdateCrossMod: (
    patch: Partial<CrossModRouting>,
    historyLabel?: string,
    coalesceKey?: string
  ) => void;
  onSetInternalFunction: (lfoId: number, fn: InternalFunctionType) => void;
  onToggleLearn: (id: number) => void;
  onStartDragMod: (lfo: LfoSlot, e: React.PointerEvent<HTMLButtonElement>) => void;
  onParamChange: (id: string, value: number) => void;
  onFilterModeChange: (mode: FilterMode) => void;
  onMasterVolumeChange: (vol: number) => void;
  onWetDryMixChange: (mix: number) => void;
  onModDepthMultiplierChange: (mult: number) => void;
  canUndo: boolean;
  canRedo: boolean;
  nextUndoLabel: string | null;
  nextRedoLabel: string | null;
  onUndo: () => void;
  onRedo: () => void;
  onLearnCapture: (paramId: string) => void;
  onClearModulation: (lfoId: number) => void;
  onBeginGesture: (label: string) => void;
  onEndGesture: () => void;
  onNotice?: (message: string) => void;
}

function formatAttackMs(norm: number): string {
  return formatSecOrMs(normToAttackSec(norm));
}

function formatDecayMs(norm: number): string {
  return formatSecOrMs(normToDecaySec(norm));
}

function formatWetDry(mix: number): string {
  const wetPct = Math.round(mix * 100);
  if (wetPct === 0) return '100% Dry';
  if (wetPct === 100) return '100% Wet';
  return `${wetPct}% Wet`;
}

const HEX_RGB_CACHE = new Map<string, string>();

function hexToRgbTriplet(hex: string): string {
  const cached = HEX_RGB_CACHE.get(hex);
  if (cached) return cached;
  const clean = hex.replace('#', '');
  let result = '242, 169, 59';
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      result = `${r}, ${g}, ${b}`;
    }
  }
  HEX_RGB_CACHE.set(hex, result);
  return result;
}

export const LfoWorkspace: React.FC<LfoWorkspaceProps> = ({
  lfos,
  crossMod,
  selectedLfoId,
  bpm,
  params,
  filterMode,
  masterVolume,
  wetDryMix,
  modDepthMultiplier,
  lfoLensBypassed,
  learnLfoId,
  draggingLfoId,
  hoveredParamId,
  onSelectLfo,
  onUpdateLfo,
  onUpdateCrossMod,
  onSetInternalFunction,
  onToggleLearn,
  onStartDragMod,
  onParamChange,
  onFilterModeChange,
  onMasterVolumeChange,
  onWetDryMixChange,
  onModDepthMultiplierChange,
  canUndo,
  canRedo,
  nextUndoLabel,
  nextRedoLabel,
  onUndo,
  onRedo,
  onLearnCapture,
  onClearModulation,
  onBeginGesture,
  onEndGesture,
  onNotice,
}) => {
  const selected = lfos.find((l) => l.id === selectedLfoId) ?? lfos[0];
  const midi = useMidiLearn();
  const [morphOpen, setMorphOpen] = useState<boolean>(false);
  const [xfadeOpen, setXfadeOpen] = useState<boolean>(false);
  const [seqOpen, setSeqOpen] = useState<boolean>(false);
  const [xmodOpen, setXmodOpen] = useState<boolean>(false);
  const [editingShapeSlot, setEditingShapeSlot] = useState<'A' | 'B'>('A');
  const [copiedLfo, setCopiedLfo] = useState<{
    sourceId: number;
    settings: CopyableLfoSettings;
  } | null>(null);
  const isLearning = learnLfoId === selected.id;
  const isDragging = draggingLfoId === selected.id;
  const targetMeta = selected.targetParamId ? ALL_PARAMS_MAP[selected.targetParamId] : null;
  const activeRoutesCount = lfos.filter((l) => l.enabled && l.targetParamId).length;

  const prevLfoIdRef = useRef<number>(selectedLfoId);
  const [tabSwitchAnim, setTabSwitchAnim] = useState<{
    dir: 'next' | 'prev';
    tick: number;
  } | null>(null);
  const [lastInternalFn, setLastInternalFn] = useState<Exclude<InternalFunctionType, 'none'>>(
    selected.internalFunction !== 'none' ? selected.internalFunction : 'filter'
  );

  useEffect(() => {
    if (selected.internalFunction !== 'none') {
      setLastInternalFn(selected.internalFunction);
    }
  }, [selected.internalFunction]);

  useEffect(() => {
    setEditingShapeSlot('A');
    if (prevLfoIdRef.current !== selectedLfoId) {
      const dir: 'next' | 'prev' = selectedLfoId > prevLfoIdRef.current ? 'next' : 'prev';
      prevLfoIdRef.current = selectedLfoId;
      setTabSwitchAnim((prev) => ({ dir, tick: (prev?.tick ?? 0) + 1 }));
    }
  }, [selectedLfoId]);

  const tabSwitchClass = tabSwitchAnim
    ? tabSwitchAnim.dir === 'next'
      ? 'lfo-switch-next'
      : 'lfo-switch-prev'
    : '';

  const activeInternalFn: Exclude<InternalFunctionType, 'none'> =
    selected.internalFunction !== 'none' ? selected.internalFunction : lastInternalFn;

  const handleToggleMorphOpen = () => {
    setMorphOpen((prev) => {
      if (prev) setEditingShapeSlot('A');
      return !prev;
    });
  };

  const gateBarRef = useRef<HTMLDivElement | null>(null);
  const panDotRef = useRef<HTMLDivElement | null>(null);
  const pulseRingRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const pulseHaloRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const pulseStateRef = useRef({
    lfos,
    modDepthMultiplier,
    wetDryMix,
    lfoLensBypassed,
  });

  useEffect(() => {
    pulseStateRef.current = {
      lfos,
      modDepthMultiplier,
      wetDryMix,
      lfoLensBypassed,
    };
  }, [lfos, modDepthMultiplier, wetDryMix, lfoLensBypassed]);

  useEffect(() => {
    return audioEngine.subscribe(() => {
      const {
        lfos: currentLfos,
        modDepthMultiplier: modMult,
        wetDryMix: wetMix,
        lfoLensBypassed: isBypassed,
      } = pulseStateRef.current;

      for (const slot of currentLfos) {
        const ringEl = pulseRingRefs.current[slot.id];
        const haloEl = pulseHaloRefs.current[slot.id];
        if (!ringEl && !haloEl) continue;

        const isDriving = slot.enabled && !isBypassed && Boolean(slot.targetParamId);
        if (!isDriving) {
          if (ringEl) {
            ringEl.style.opacity = '0';
            ringEl.style.boxShadow = 'none';
          }
          if (haloEl) {
            haloEl.style.opacity = '0';
            haloEl.style.transform = 'scale(1)';
          }
          continue;
        }

        const blendedOut = audioEngine.telemetry.lfoOutputs[slot.id] ?? 0;
        const shaped = slot.bipolar ? blendedOut : (blendedOut + 1) * 0.5;
        const depthFactor =
          (audioEngine.telemetry.lfoHumanizeDepthFactor[slot.id] ?? 1) *
          (audioEngine.telemetry.lfoCrossModDepthFactor[slot.id] ?? 1);
        const rawModDepth = Math.abs(shaped * slot.depth * depthFactor * modMult * wetMix);
        const clamped = Math.max(0, Math.min(1, rawModDepth));
        const glow = clamped <= 0.004 ? 0 : Math.pow(clamped, 0.72);
        const rgb = hexToRgbTriplet(slot.accentHex);

        if (ringEl) {
          if (glow <= 0.004) {
            ringEl.style.opacity = '0';
            ringEl.style.boxShadow = 'none';
          } else {
            ringEl.style.opacity = (0.24 + glow * 0.76).toFixed(3);
            ringEl.style.borderColor = `rgba(${rgb}, ${(0.42 + glow * 0.58).toFixed(3)})`;
            ringEl.style.boxShadow = `0 0 ${(5 + glow * 15).toFixed(1)}px rgba(${rgb}, ${(
              0.24 +
              glow * 0.6
            ).toFixed(3)}), inset 0 0 ${(2 + glow * 7).toFixed(1)}px rgba(${rgb}, ${(
              0.12 +
              glow * 0.32
            ).toFixed(3)})`;
          }
        }

        if (haloEl) {
          if (glow <= 0.02) {
            haloEl.style.opacity = '0';
            haloEl.style.transform = 'scale(1)';
          } else {
            haloEl.style.opacity = (glow * 0.58).toFixed(3);
            haloEl.style.borderColor = `rgba(${rgb}, ${(0.22 + glow * 0.48).toFixed(3)})`;
            haloEl.style.boxShadow = `0 0 ${(8 + glow * 18).toFixed(1)}px rgba(${rgb}, ${(
              0.12 +
              glow * 0.34
            ).toFixed(3)})`;
            haloEl.style.transform = `scale(${(1 + glow * 0.018).toFixed(4)})`;
          }
        }
      }
    });
  }, []);

  useEffect(() => {
    if (selected.internalFunction !== 'gate' && selected.internalFunction !== 'pan') return;
    return audioEngine.subscribe(() => {
      const p = audioEngine.telemetry.effectiveParams;
      if (gateBarRef.current) {
        const lvl = p['lens.gate.depth'] ?? 1;
        const flr = p['lens.gate.floor'] ?? 0.16;
        const eff = flr + (1 - flr) * lvl;
        gateBarRef.current.style.transform = `scaleX(${Math.max(0.02, Math.min(1, eff)).toFixed(3)})`;
      }
      if (panDotRef.current) {
        const pan = p['lens.pan.position'] ?? 0.5;
        const width = p['lens.pan.width'] ?? 0.82;
        const posPct = 50 + (pan - 0.5) * 92 * width;
        panDotRef.current.style.left = `${Math.max(4, Math.min(96, posPct)).toFixed(1)}%`;
      }
    });
  }, [selected.internalFunction]);

  const handleRateKnob = (norm: number) => {
    if (selected.syncMode) {
      onUpdateLfo(
        selected.id,
        { syncDivision: normToSyncDivision(norm) },
        `LFO 0${selected.id} DAW Division`,
        `lfo:${selected.id}:syncDiv`
      );
    } else {
      onUpdateLfo(
        selected.id,
        { rateHz: normToFreeRateHz(norm) },
        `LFO 0${selected.id} Rate`,
        `lfo:${selected.id}:rateHz`
      );
    }
  };

  const rateNorm = selected.syncMode
    ? syncDivisionToNorm(selected.syncDivision)
    : freeRateHzToNorm(selected.rateHz);

  const rateLabel = selected.syncMode
    ? selected.syncDivision
    : `${selected.rateHz.toFixed(2)} Hz`;

  const handleUpdateNodes = (lfoId: number, nodes: ControlPoint[], label?: string) => {
    onUpdateLfo(lfoId, { customNodes: nodes }, label ?? `LFO 0${lfoId} Custom Shape`);
  };

  const handleUpdateWarpNodes = (lfoId: number, nodes: ControlPoint[], label?: string) => {
    onUpdateLfo(lfoId, { warpNodes: nodes }, label ?? `LFO 0${lfoId} Sculpt Pointers`);
  };

  const handleUpdateMorphTarget = (lfoId: number, nextTarget: SavedWaveShape, label?: string) => {
    onUpdateLfo(
      lfoId,
      { morphTarget: nextTarget },
      label ?? `LFO 0${lfoId} Shape B`
    );
  };

  const handleApplyFreehandShape = (
    lfoId: number,
    slot: 'A' | 'B',
    nodes: ControlPoint[],
    label?: string
  ) => {
    const historyLabel = label ?? `Free-Hand Draw LFO 0${lfoId} Shape ${slot}`;
    if (slot === 'B') {
      onUpdateLfo(
        lfoId,
        {
          morphTarget: {
            waveform: 'custom',
            customNodes: nodes,
            warpNodes: [],
          },
        },
        historyLabel,
        `lfo:${lfoId}:freehand:B`
      );
      return;
    }

    onUpdateLfo(
      lfoId,
      {
        waveform: 'custom',
        customNodes: nodes,
        warpNodes: [],
        stepSeqEnabled: false,
      },
      historyLabel,
      `lfo:${lfoId}:freehand:A`
    );
  };

  const handleUpdateMorph = (lfoId: number, morph: number) => {
    onUpdateLfo(lfoId, { morph }, `LFO 0${lfoId} Shape Morph`, `lfo:${lfoId}:morph`);
  };

  const handleCopyAToB = (lfoId: number) => {
    const slot = lfos.find((l) => l.id === lfoId);
    if (!slot) return;
    onUpdateLfo(
      lfoId,
      {
        morphTarget: cloneWaveShape({
          waveform: slot.waveform,
          customNodes: slot.customNodes,
          warpNodes: slot.warpNodes,
        }),
      },
      `Copy LFO 0${lfoId} Shape A → B`
    );
  };

  const handleSwapAB = (lfoId: number) => {
    const slot = lfos.find((l) => l.id === lfoId);
    if (!slot) return;
    onUpdateLfo(
      lfoId,
      {
        waveform: slot.morphTarget.waveform,
        customNodes: cloneControlPoints(slot.morphTarget.customNodes),
        warpNodes: cloneControlPoints(slot.morphTarget.warpNodes),
        morphTarget: cloneWaveShape({
          waveform: slot.waveform,
          customNodes: slot.customNodes,
          warpNodes: slot.warpNodes,
        }),
      },
      `Swap LFO 0${lfoId} Shape A ↔ B`
    );
  };

  const handleRandomiseLfo = (lfo: LfoSlot) => {
    const seed = nextRandomLfoSeed(lfo.randomSeed);
    const generated = generateSeededMusicalWaveform(seed);
    const targetingShapeB = lfo.id === selectedLfoId && morphOpen && editingShapeSlot === 'B';

    if (targetingShapeB) {
      onUpdateLfo(
        lfo.id,
        {
          morphTarget: {
            waveform: 'custom',
            customNodes: generated.nodes,
            warpNodes: [],
          },
          randomSeed: generated.seed,
        },
        `Randomise LFO 0${lfo.id} Shape B (#${generated.seed})`
      );
      onNotice?.(
        `Randomised LFO 0${lfo.id} Shape B · ${generated.archetype} (Seed #${generated.seed})`
      );
      return;
    }

    onUpdateLfo(
      lfo.id,
      {
        waveform: 'custom',
        customNodes: generated.nodes,
        warpNodes: [],
        randomSeed: generated.seed,
      },
      `Randomise LFO 0${lfo.id} (#${generated.seed})`
    );
    if (lfo.id !== selectedLfoId) {
      onSelectLfo(lfo.id);
    }
    onNotice?.(`Randomised LFO 0${lfo.id} · ${generated.archetype} (Seed #${generated.seed})`);
  };

  const handleSelectCrossfadeSource = (lfoId: number, sourceId: number | null) => {
    const slot = lfos.find((l) => l.id === lfoId);
    if (!slot) return;
    if (sourceId === null || sourceId === lfoId) {
      onUpdateLfo(
        lfoId,
        { crossfadeSourceId: null, crossfadeAmount: 0 },
        `Clear LFO 0${lfoId} Channel Crossfade`
      );
      onNotice?.(`Disabled channel crossfade on LFO 0${lfoId}`);
      return;
    }
    const nextAmt = slot.crossfadeAmount > 0.01 ? slot.crossfadeAmount : 0.5;
    onUpdateLfo(
      lfoId,
      { crossfadeSourceId: sourceId, crossfadeAmount: nextAmt },
      `Crossfade LFO 0${lfoId} ↔ LFO 0${sourceId}`
    );
    onNotice?.(
      `Crossfading LFO 0${lfoId} with LFO 0${sourceId} (${Math.round(nextAmt * 100)}% blend)`
    );
  };

  const handleUpdateCrossfadeAmount = (lfoId: number, crossfadeAmount: number) => {
    onUpdateLfo(
      lfoId,
      { crossfadeAmount },
      `LFO 0${lfoId} Channel Crossfade`,
      `lfo:${lfoId}:xfade`
    );
  };

  const handleToggleStepSeq = (lfoId: number, enabled: boolean) => {
    onUpdateLfo(
      lfoId,
      { stepSeqEnabled: enabled },
      `${enabled ? 'Enable' : 'Disable'} LFO 0${lfoId} Step Sequencer`
    );
    onNotice?.(
      enabled
        ? `Step Sequencer engaged on LFO 0${lfoId}`
        : `Step Sequencer bypassed on LFO 0${lfoId}`
    );
  };

  const handleStepSeqLength = (lfoId: number, length: number) => {
    const clamped = clamp(Math.round(length), 2, 16);
    onUpdateLfo(
      lfoId,
      { stepSeqLength: clamped },
      `LFO 0${lfoId} Sequence Length (${clamped} Steps)`
    );
  };

  const handleUpdateSeqStep = (
    lfoId: number,
    stepIndex: number,
    patch: Partial<LfoSeqStep>,
    coalesceKey?: string
  ) => {
    const slot = lfos.find((l) => l.id === lfoId);
    if (!slot) return;
    const nextSteps = slot.stepSeqSteps.map((st, idx) =>
      idx === stepIndex ? { ...st, ...patch } : st
    );
    onUpdateLfo(
      lfoId,
      { stepSeqSteps: nextSteps },
      `LFO 0${lfoId} Step ${String(stepIndex + 1).padStart(2, '0')}`,
      coalesceKey
    );
  };

  const handleApplySeqMorphAll = (lfoId: number, morph: number) => {
    const slot = lfos.find((l) => l.id === lfoId);
    if (!slot) return;
    const nextSteps = slot.stepSeqSteps.map((st) => ({ ...st, morph }));
    onUpdateLfo(
      lfoId,
      { stepSeqSteps: nextSteps },
      `LFO 0${lfoId} Sequence Morph All (${Math.round(morph * 100)}%)`
    );
    onNotice?.(`Applied ${Math.round(morph * 100)}% morph to all steps on LFO 0${lfoId}`);
  };

  const handleRandomiseSeq = (lfoId: number) => {
    const slot = lfos.find((l) => l.id === lfoId);
    if (!slot) return;
    const seed = nextRandomLfoSeed(slot.randomSeed);
    const nextSteps = generateRandomSeqSteps(seed);
    onUpdateLfo(
      lfoId,
      { stepSeqSteps: nextSteps, stepSeqEnabled: true, randomSeed: seed },
      `Randomise LFO 0${lfoId} Step Sequence (#${seed})`
    );
    onNotice?.(`Randomised LFO 0${lfoId} ${slot.stepSeqLength}-step sequence (Seed #${seed})`);
  };

  const handleToggleFreeze = (lfoId: number) => {
    const slot = lfos.find((l) => l.id === lfoId);
    if (!slot) return;
    const nextFrozen = !slot.frozen;
    onUpdateLfo(
      lfoId,
      { frozen: nextFrozen },
      `${nextFrozen ? 'Freeze' : 'Release Freeze on'} LFO 0${lfoId}`
    );
    onNotice?.(
      nextFrozen
        ? `Froze LFO 0${lfoId} output — holding instantaneous modulation state`
        : `Released Freeze on LFO 0${lfoId} — live modulation resumed`
    );
  };

  const handleCopyLfo = (lfo: LfoSlot) => {
    setCopiedLfo({
      sourceId: lfo.id,
      settings: extractCopyableLfoSettings(lfo),
    });
    onNotice?.(`Copied LFO 0${lfo.id} settings to clipboard`);
  };

  const handlePasteLfo = (targetLfo: LfoSlot) => {
    if (!copiedLfo) return;
    onUpdateLfo(
      targetLfo.id,
      buildPasteLfoPatch(copiedLfo.settings, targetLfo.id),
      `Paste LFO 0${copiedLfo.sourceId} → LFO 0${targetLfo.id}`
    );
    if (targetLfo.id !== selectedLfoId) {
      onSelectLfo(targetLfo.id);
    }
    onNotice?.(`Pasted LFO 0${copiedLfo.sourceId} settings → LFO 0${targetLfo.id}`);
  };

  return (
    <div className="flex flex-col gap-5">
      {/* 1. TOP STEREO OUTPUT BAR: TWIN VU METERS + REAL-TIME SPECTRAL ANALYZER + UNDO/REDO + WET/DRY + MOD DEPTH + OUTPUT */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
        <div className="flex flex-wrap items-center gap-3.5">
          <VuMeterPair />
          <MiniSpectrumAnalyzer accentHex={selected.accentHex} />
          <div className="hidden lg:flex flex-col gap-0.5 text-xs">
            <span className="font-semibold tracking-[0.12em] text-[#cfd5de]">
              STEREO OUTPUT
            </span>
            <span className="font-mono text-[11px] tabular-nums text-[#858d9b]">
              {activeRoutesCount} / 6 LFO Routes · {Math.round(wetDryMix * 100)}% Wet
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4 sm:gap-5">
          {/* Undo / Redo Hardware Rocker Pair */}
          <div
            className="flex items-center rounded-[3px] border border-[#343a46] bg-[#14171d] text-[#e8ebf0] shadow-[inset_0_1px_0_rgba(255,255,255,0.04)]"
            role="group"
            aria-label="Undo and Redo History"
          >
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              aria-label={nextUndoLabel ? `Undo: ${nextUndoLabel}` : 'Undo'}
              title={
                nextUndoLabel
                  ? `Undo: ${nextUndoLabel} (⌘Z / Ctrl+Z)`
                  : 'Nothing to undo (⌘Z / Ctrl+Z)'
              }
              className="flex items-center gap-1 border-r border-white/10 px-2.5 py-1.5 font-mono text-[10px] font-semibold text-[#d8dce3] transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">UNDO</span>
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              aria-label={nextRedoLabel ? `Redo: ${nextRedoLabel}` : 'Redo'}
              title={
                nextRedoLabel
                  ? `Redo: ${nextRedoLabel} (⇧⌘Z / Ctrl+Y)`
                  : 'Nothing to redo (⇧⌘Z / Ctrl+Y)'
              }
              className="flex items-center gap-1 px-2.5 py-1.5 font-mono text-[10px] font-semibold text-[#d8dce3] transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
            >
              <Redo2 className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">REDO</span>
            </button>
          </div>

          <RotaryKnob
            midiId="global.wetDry"
            midiLabel="Wet / Dry Mix"
            label="Wet / Dry"
            value={wetDryMix}
            defaultValue={1.0}
            displayValue={formatWetDry(wetDryMix)}
            size="sm"
            onChange={onWetDryMixChange}
            onGestureStart={() => onBeginGesture('Wet / Dry Mix')}
            onGestureEnd={onEndGesture}
          />
          <RotaryKnob
            midiId="global.modDepth"
            midiLabel="Global Mod Depth"
            label="Mod Depth"
            value={clamp(modDepthMultiplier / 2, 0, 1)}
            defaultValue={0.5}
            displayValue={`${Math.round(modDepthMultiplier * 100)}%`}
            size="sm"
            onChange={(nextNorm) => {
              const rawMult = clamp(nextNorm, 0, 1) * 2;
              const snapped =
                Math.abs(rawMult - 1.0) < 0.025 ? 1.0 : Number(rawMult.toFixed(2));
              onModDepthMultiplierChange(snapped);
            }}
            onGestureStart={() => onBeginGesture('Global Mod Depth Multiplier')}
            onGestureEnd={onEndGesture}
          />
          <RotaryKnob
            midiId="global.output"
            midiLabel="Stereo Output"
            label="Output"
            value={masterVolume}
            defaultValue={0.78}
            displayValue={`${Math.round(masterVolume * 100)}%`}
            size="sm"
            onChange={onMasterVolumeChange}
            onGestureStart={() => onBeginGesture('Stereo Output Level')}
            onGestureEnd={onEndGesture}
          />
        </div>
      </div>

      {/* 2. LARGE MAIN OPTICAL CRT LENS OSCILLOSCOPE */}
      <LensOscilloscope
        lfos={lfos}
        crossMod={crossMod}
        selectedLfoId={selectedLfoId}
        bpm={bpm}
        bypassed={lfoLensBypassed}
        modDepthMultiplier={modDepthMultiplier}
        morphOpen={morphOpen}
        editingShapeSlot={morphOpen ? editingShapeSlot : 'A'}
        onUpdateNodes={handleUpdateNodes}
        onUpdateWarpNodes={handleUpdateWarpNodes}
        onUpdateMorphTarget={handleUpdateMorphTarget}
        onApplyFreehandShape={handleApplyFreehandShape}
        onToggleFreeze={handleToggleFreeze}
        onBeginGesture={onBeginGesture}
        onEndGesture={onEndGesture}
      />

      {/* 3. DIRECTLY BELOW LFO DISPLAY: LFO ENVELOPE (A·D·S) + OSCILLATOR CALIBRATION + COLLAPSIBLE BAYS */}
      <div className="flex flex-col">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Attack / Decay / Sustain Envelope Section */}
          <div className="relative flex flex-col justify-between overflow-hidden rounded-[4px] border border-[#2d323b] bg-[#13151a] p-4 transition-colors duration-200 lg:col-span-5">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] transition-[background-color,opacity] duration-300"
              style={{
                backgroundColor: selected.accentHex,
                opacity: selected.enabled ? 0.55 : 0.16,
              }}
            />
            <div className="mb-3 flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
            <span className="text-[11px] font-semibold tracking-[0.12em] text-[#d6dbe3]">
              LFO ENVELOPE (A · D · S)
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onUpdateLfo(
                    selected.id,
                    { envRetrig: !selected.envRetrig },
                    `LFO 0${selected.id} Envelope Retrig`
                  )
                }
                className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] transition-colors whitespace-nowrap ${
                  selected.envRetrig
                    ? 'border-[#aeb6c2]/70 bg-[#252932] text-[#eceff4]'
                    : 'border-[#303540] bg-[#0e1014] text-[#7c838f] hover:text-[#cfd5de]'
                }`}
              >
                {selected.envRetrig ? 'RETRIG ON' : 'FREE ENV'}
              </button>

              <button
                type="button"
                onClick={() => audioEngine.triggerLfoEnvelope(selected.id)}
                title="Manually re-trigger Attack-Decay-Sustain envelope"
                className="flex items-center gap-1 rounded-[2px] border border-[#444b58] bg-[#1a1d24] px-2 py-0.5 font-mono text-[10px] text-[#d8dce3] hover:border-[#aeb6c2] hover:text-white whitespace-nowrap"
              >
                <Zap className="h-2.5 w-2.5 text-amber-400" />
                <span>TRIG</span>
              </button>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2 py-1">
            <RotaryKnob
              midiId={`lfo.${selected.id}.attack`}
              midiLabel={`LFO 0${selected.id} Attack`}
              label="Attack"
              value={selected.attack}
              defaultValue={0.1}
              displayValue={formatAttackMs(selected.attack)}
              size="md"
              onChange={(v) =>
                onUpdateLfo(
                  selected.id,
                  { attack: Number(v.toFixed(3)) },
                  `LFO 0${selected.id} Attack`,
                  `lfo:${selected.id}:attack`
                )
              }
              onGestureStart={() => onBeginGesture(`LFO 0${selected.id} Attack`)}
              onGestureEnd={onEndGesture}
            />
            <RotaryKnob
              midiId={`lfo.${selected.id}.decay`}
              midiLabel={`LFO 0${selected.id} Decay`}
              label="Decay"
              value={selected.decay}
              defaultValue={0.35}
              displayValue={formatDecayMs(selected.decay)}
              size="md"
              onChange={(v) =>
                onUpdateLfo(
                  selected.id,
                  { decay: Number(v.toFixed(3)) },
                  `LFO 0${selected.id} Decay`,
                  `lfo:${selected.id}:decay`
                )
              }
              onGestureStart={() => onBeginGesture(`LFO 0${selected.id} Decay`)}
              onGestureEnd={onEndGesture}
            />
            <RotaryKnob
              midiId={`lfo.${selected.id}.sustain`}
              midiLabel={`LFO 0${selected.id} Sustain`}
              label="Sustain"
              value={selected.sustain}
              defaultValue={0.85}
              displayValue={`${Math.round(selected.sustain * 100)}%`}
              size="md"
              onChange={(v) =>
                onUpdateLfo(
                  selected.id,
                  { sustain: Number(v.toFixed(3)) },
                  `LFO 0${selected.id} Sustain`,
                  `lfo:${selected.id}:sustain`
                )
              }
              onGestureStart={() => onBeginGesture(`LFO 0${selected.id} Sustain`)}
              onGestureEnd={onEndGesture}
            />
          </div>
        </div>

        {/* Oscillator Calibration with DAW Tempo Sync */}
        <div className="relative flex flex-col justify-between overflow-hidden rounded-[4px] border border-[#2d323b] bg-[#13151a] p-4 transition-colors duration-200 lg:col-span-7">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] transition-[background-color,opacity] duration-300"
            style={{
              backgroundColor: selected.accentHex,
              opacity: selected.enabled ? 0.55 : 0.16,
            }}
          />
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
            <span className="text-[11px] font-semibold tracking-[0.12em] text-[#d6dbe3]">
              OSCILLATOR CALIBRATION
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onUpdateLfo(
                    selected.id,
                    { syncMode: !selected.syncMode },
                    `LFO 0${selected.id} ${selected.syncMode ? 'Free Hz' : 'DAW Sync'}`
                  )
                }
                className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] transition-colors whitespace-nowrap ${
                  selected.syncMode
                    ? 'border-amber-400/70 bg-amber-500/15 text-amber-200'
                    : 'border-[#303540] bg-[#0e1014] text-[#7c838f] hover:text-[#cfd5de]'
                }`}
              >
                {selected.syncMode ? `DAW SYNC · ${bpm} BPM` : 'FREE HZ'}
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateLfo(
                    selected.id,
                    { bipolar: !selected.bipolar },
                    `LFO 0${selected.id} Polarity`
                  )
                }
                className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] transition-colors whitespace-nowrap ${
                  selected.bipolar
                    ? 'border-[#aeb6c2]/70 bg-[#252932] text-[#eceff4]'
                    : 'border-[#303540] bg-[#0e1014] text-[#7c838f] hover:text-[#cfd5de]'
                }`}
              >
                {selected.bipolar ? 'BIPOLAR ±' : 'UNIPOLAR +'}
              </button>

              <button
                type="button"
                aria-expanded={morphOpen}
                onClick={handleToggleMorphOpen}
                title={morphOpen ? 'Close Shape Morph Controls' : 'Open Shape Morph (A ↔ B) Controls'}
                className={`flex items-center gap-1 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-semibold transition-all duration-200 active:scale-[0.97] whitespace-nowrap ${
                  morphOpen
                    ? 'border-[#d8e3ef]/80 bg-[#252a34] text-[#f3f5f8] shadow-[0_0_8px_rgba(216,227,239,0.16)]'
                    : selected.morph > 0.01
                      ? 'border-amber-400/55 bg-amber-500/12 text-amber-200 hover:border-amber-300'
                      : 'border-[#3e4552] bg-[#161920] text-[#c7ccd4] hover:border-[#aeb6c2] hover:text-white'
                }`}
              >
                <span>
                  {!morphOpen && selected.morph > 0.01
                    ? `MORPH · ${Math.round(selected.morph * 100)}%`
                    : 'MORPH'}
                </span>
                <ChevronDown
                  className={`h-3 w-3 shrink-0 transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    morphOpen ? 'rotate-180' : 'rotate-0'
                  }`}
                />
              </button>

              <button
                type="button"
                aria-expanded={xfadeOpen}
                onClick={() => setXfadeOpen((prev) => !prev)}
                title={
                  xfadeOpen
                    ? 'Close Channel Crossfade Controls'
                    : 'Open Channel Crossfade (Blend two LFO channels)'
                }
                className={`flex items-center gap-1 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-semibold transition-all duration-200 active:scale-[0.97] whitespace-nowrap ${
                  xfadeOpen
                    ? 'border-[#8BB8D6]/85 bg-[#1b2733] text-[#e6f3fc] shadow-[0_0_8px_rgba(139,184,214,0.2)]'
                    : selected.crossfadeSourceId !== null && selected.crossfadeAmount > 0.01
                      ? 'border-[#8BB8D6]/60 bg-[#8BB8D6]/14 text-[#cfe6f5] hover:border-[#8BB8D6]'
                      : 'border-[#3e4552] bg-[#161920] text-[#c7ccd4] hover:border-[#aeb6c2] hover:text-white'
                }`}
              >
                <span>
                  {!xfadeOpen &&
                  selected.crossfadeSourceId !== null &&
                  selected.crossfadeAmount > 0.01
                    ? `XFADE L${selected.crossfadeSourceId} · ${Math.round(
                        selected.crossfadeAmount * 100
                      )}%`
                    : 'XFADE'}
                </span>
                <ChevronDown
                  className={`h-3 w-3 shrink-0 transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    xfadeOpen ? 'rotate-180' : 'rotate-0'
                  }`}
                />
              </button>

              <button
                type="button"
                aria-expanded={seqOpen}
                onClick={() => setSeqOpen((prev) => !prev)}
                title={
                  seqOpen
                    ? 'Close 16-Step Waveform Sequencer'
                    : 'Open 16-Step Waveform Sequencer (chain waveform shapes with per-step duration & morph)'
                }
                className={`flex items-center gap-1 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-semibold transition-all duration-200 active:scale-[0.97] whitespace-nowrap ${
                  seqOpen
                    ? 'border-[#6BD4A8]/85 bg-[#182924] text-[#dffaf0] shadow-[0_0_8px_rgba(107,212,168,0.2)]'
                    : selected.stepSeqEnabled
                      ? 'border-[#6BD4A8]/60 bg-[#6BD4A8]/14 text-[#c8f5e2] hover:border-[#6BD4A8]'
                      : 'border-[#3e4552] bg-[#161920] text-[#c7ccd4] hover:border-[#aeb6c2] hover:text-white'
                }`}
              >
                <span>
                  {!seqOpen && selected.stepSeqEnabled
                    ? `SEQ · ${selected.stepSeqLength}ST`
                    : 'SEQ'}
                </span>
                <ChevronDown
                  className={`h-3 w-3 shrink-0 transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    seqOpen ? 'rotate-180' : 'rotate-0'
                  }`}
                />
              </button>

              <button
                type="button"
                aria-expanded={xmodOpen}
                onClick={() => setXmodOpen((prev) => !prev)}
                title={
                  xmodOpen
                    ? 'Close Cross-Modulation (FM / AM) Routing'
                    : 'Open Cross-Modulation (route LFO 1 to modulate LFO 2 Rate or Depth)'
                }
                className={`flex items-center gap-1 rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-semibold transition-all duration-200 active:scale-[0.97] whitespace-nowrap ${
                  xmodOpen
                    ? 'border-[#E07A5F]/85 bg-[#2a1b17] text-[#ffe1d7] shadow-[0_0_8px_rgba(224,122,95,0.2)]'
                    : crossMod.enabled
                      ? 'border-[#E07A5F]/65 bg-[#E07A5F]/16 text-[#ffd7cb] hover:border-[#E07A5F]'
                      : 'border-[#3e4552] bg-[#161920] text-[#c7ccd4] hover:border-[#aeb6c2] hover:text-white'
                }`}
              >
                <span>
                  {!xmodOpen && crossMod.enabled
                    ? `XMOD L${crossMod.sourceLfoId}→L${crossMod.targetLfoId}`
                    : 'XMOD'}
                </span>
                <ChevronDown
                  className={`h-3 w-3 shrink-0 transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    xmodOpen ? 'rotate-180' : 'rotate-0'
                  }`}
                />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2 py-1">
            <RotaryKnob
              midiId={`lfo.${selected.id}.rate`}
              midiLabel={`LFO 0${selected.id} Rate`}
              label={selected.syncMode ? 'DAW Div' : 'Rate'}
              value={rateNorm}
              defaultValue={0.45}
              displayValue={rateLabel}
              size="md"
              onChange={handleRateKnob}
              onGestureStart={() =>
                onBeginGesture(`LFO 0${selected.id} ${selected.syncMode ? 'DAW Division' : 'Rate'}`)
              }
              onGestureEnd={onEndGesture}
            />
            <RotaryKnob
              midiId={`lfo.${selected.id}.depth`}
              midiLabel={`LFO 0${selected.id} Depth`}
              label="Depth"
              value={(selected.depth + 1) / 2}
              defaultValue={0.75}
              bipolar
              displayValue={`${selected.depth >= 0 ? '+' : ''}${Math.round(selected.depth * 100)}%`}
              size="md"
              onChange={(n) =>
                onUpdateLfo(
                  selected.id,
                  { depth: Number((n * 2 - 1).toFixed(2)) },
                  `LFO 0${selected.id} Depth`,
                  `lfo:${selected.id}:depth`
                )
              }
              onGestureStart={() => onBeginGesture(`LFO 0${selected.id} Depth`)}
              onGestureEnd={onEndGesture}
            />
            <RotaryKnob
              midiId={`lfo.${selected.id}.phase`}
              midiLabel={`LFO 0${selected.id} Phase`}
              label="Phase"
              value={selected.phase / 360}
              defaultValue={0}
              displayValue={`${Math.round(selected.phase)}°`}
              size="md"
              onChange={(n) =>
                onUpdateLfo(
                  selected.id,
                  { phase: Math.round(n * 360) },
                  `LFO 0${selected.id} Phase`,
                  `lfo:${selected.id}:phase`
                )
              }
              onGestureStart={() => onBeginGesture(`LFO 0${selected.id} Phase`)}
              onGestureEnd={onEndGesture}
            />
            <RotaryKnob
              midiId={`lfo.${selected.id}.smooth`}
              midiLabel={`LFO 0${selected.id} Smooth`}
              label="Smooth"
              value={selected.smooth}
              defaultValue={0.1}
              displayValue={`${Math.round(selected.smooth * 100)}%`}
              size="md"
              onChange={(n) =>
                onUpdateLfo(
                  selected.id,
                  { smooth: Number(n.toFixed(2)) },
                  `LFO 0${selected.id} Smooth`,
                  `lfo:${selected.id}:smooth`
                )
              }
              onGestureStart={() => onBeginGesture(`LFO 0${selected.id} Smooth`)}
              onGestureEnd={onEndGesture}
            />
          </div>

          <CollapsibleBay
            isOpen={selected.syncMode}
            topSpacingClass="pt-2.5"
            unmountWhenClosed={false}
          >
            <div className="flex items-center gap-1 overflow-x-auto border-t border-white/[0.05] pt-2">
              {(['1/1', '1/2', '1/4', '1/4.', '1/8', '1/8.', '1/16', '1/32'] as SyncDivision[]).map(
                (div) => (
                  <button
                    key={div}
                    type="button"
                    onClick={() =>
                      onUpdateLfo(
                        selected.id,
                        { syncDivision: div },
                        `LFO 0${selected.id} Div ${div}`
                      )
                    }
                    className={`flex-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-[10px] tabular-nums transition-colors whitespace-nowrap ${
                      selected.syncDivision === div
                        ? 'border-[#c8cfd8] bg-[#2a2f39] text-[#f3f5f8]'
                        : 'border-[#272b33] bg-[#0e1014] text-[#7c838f] hover:text-[#d5d9e0]'
                    }`}
                  >
                    {div}
                  </button>
                )
              )}
            </div>
          </CollapsibleBay>
        </div>
      </div>

      {/* 3b. COLLAPSIBLE SHAPE MORPH (A ↔ B) CONTROLS (CLOSED BY DEFAULT, BELOW ENVELOPE & OSCILLATOR) */}
      <CollapsibleBay isOpen={morphOpen} topSpacingClass="pt-4">
        <MorphControlBay
          lfo={selected}
          bypassed={lfoLensBypassed}
          editingShapeSlot={editingShapeSlot}
          onEditingShapeSlotChange={setEditingShapeSlot}
          onUpdateMorph={handleUpdateMorph}
          onCopyAToB={handleCopyAToB}
          onSwapAB={handleSwapAB}
          onClose={handleToggleMorphOpen}
          assignedMorphLfos={getLfoBadgesForParam(lfos, `lfo.${selected.id}.morph`)}
          isDropCandidate={draggingLfoId !== null && draggingLfoId !== selected.id}
          hoveredParamId={hoveredParamId}
          learnActive={learnLfoId !== null && learnLfoId !== selected.id}
          onLearnCapture={onLearnCapture}
          onClearModulation={onClearModulation}
          onBeginGesture={onBeginGesture}
          onEndGesture={onEndGesture}
        />
      </CollapsibleBay>

      {/* 3c. COLLAPSIBLE CHANNEL CROSSFADE (LFO A ↔ LFO B BLENDING, CLOSED BY DEFAULT) */}
      <CollapsibleBay isOpen={xfadeOpen} topSpacingClass="pt-4">
        <ChannelCrossfadeBay
          lfo={selected}
          allLfos={lfos}
          bypassed={lfoLensBypassed}
          onSelectSourceChannel={handleSelectCrossfadeSource}
          onUpdateCrossfadeAmount={handleUpdateCrossfadeAmount}
          onJumpToLfo={onSelectLfo}
          onClose={() => setXfadeOpen(false)}
          assignedXfadeLfos={getLfoBadgesForParam(lfos, `lfo.${selected.id}.xfade`)}
          isDropCandidate={draggingLfoId !== null && draggingLfoId !== selected.id}
          hoveredParamId={hoveredParamId}
          learnActive={learnLfoId !== null && learnLfoId !== selected.id}
          onLearnCapture={onLearnCapture}
          onClearModulation={onClearModulation}
          onBeginGesture={onBeginGesture}
          onEndGesture={onEndGesture}
        />
      </CollapsibleBay>

      {/* 3d. COLLAPSIBLE 16-STEP WAVEFORM SEQUENCER (CLOSED BY DEFAULT, OPENED VIA SEQ BUTTON) */}
      <CollapsibleBay isOpen={seqOpen} topSpacingClass="pt-4">
        <StepSequencerBay
          lfo={selected}
          bypassed={lfoLensBypassed}
          onToggleEnabled={handleToggleStepSeq}
          onChangeLength={handleStepSeqLength}
          onUpdateStep={handleUpdateSeqStep}
          onApplyMorphAll={handleApplySeqMorphAll}
          onRandomiseSeq={handleRandomiseSeq}
          onClose={() => setSeqOpen(false)}
          onBeginGesture={onBeginGesture}
          onEndGesture={onEndGesture}
        />
      </CollapsibleBay>

      {/* 3e. COLLAPSIBLE CROSS-MODULATION BAY (CLOSED BY DEFAULT, OPENED VIA XMOD BUTTON) */}
      <CollapsibleBay isOpen={xmodOpen} topSpacingClass="pt-4">
        <CrossModBay
          crossMod={crossMod}
          lfos={lfos}
          bpm={bpm}
          bypassed={lfoLensBypassed}
          onUpdateCrossMod={onUpdateCrossMod}
          onEnableLfo={(lfoId) =>
            onUpdateLfo(lfoId, { enabled: true }, `Enable LFO 0${lfoId}`)
          }
          onJumpToLfo={onSelectLfo}
          onClose={() => setXmodOpen(false)}
          onBeginGesture={onBeginGesture}
          onEndGesture={onEndGesture}
        />
      </CollapsibleBay>
      </div>

      {/* 4. SIX LFO CHANNEL SELECTOR TABS WITH LIVE MODULATION PULSE RINGS */}
      <div
        role="tablist"
        aria-label="LFO Modulation Channels"
        className="grid grid-cols-2 gap-2.5 rounded-[5px] border border-[#2b3039] bg-[#0e1014] p-2 sm:grid-cols-3 lg:grid-cols-6"
      >
        {lfos.map((lfo) => {
          const active = lfo.id === selectedLfoId;
          const target = lfo.targetParamId ? ALL_PARAMS_MAP[lfo.targetParamId] : null;
          const baseTag =
            lfo.internalFunction !== 'none'
              ? lfo.internalFunction.toUpperCase()
              : target
                ? target.shortName
                : 'Empty';
          const withXfadeTag =
            lfo.crossfadeSourceId !== null &&
            lfo.crossfadeSourceId !== lfo.id &&
            lfo.crossfadeAmount > 0.01
              ? `${baseTag} · +L${lfo.crossfadeSourceId}`
              : baseTag;
          const withSeqTag = lfo.stepSeqEnabled
            ? `${withXfadeTag} · SEQ${lfo.stepSeqLength}`
            : withXfadeTag;
          const fnTag =
            crossMod.enabled && crossMod.targetLfoId === lfo.id
              ? `${withSeqTag} · ${
                  crossMod.targetParam === 'rate'
                    ? 'FM'
                    : crossMod.targetParam === 'depth'
                      ? 'AM'
                      : 'FM+AM'
                }`
              : withSeqTag;

          return (
            <div key={lfo.id} className="relative rounded-[4px]">
              {/* Outer Breathing Pulse Halo synced to real-time output modulation depth */}
              <div
                ref={(el) => {
                  pulseHaloRefs.current[lfo.id] = el;
                }}
                aria-hidden="true"
                className="pointer-events-none absolute -inset-[3px] z-0 rounded-[5.5px] border border-transparent opacity-0 will-change-[opacity,transform]"
              />

              {/* Primary Luminous Pulse Ring around tab perimeter */}
              <div
                ref={(el) => {
                  pulseRingRefs.current[lfo.id] = el;
                }}
                aria-hidden="true"
                className="pointer-events-none absolute -inset-[1.5px] z-10 rounded-[4.5px] border-[1.5px] border-transparent opacity-0 will-change-[opacity,box-shadow]"
              />

              <div
                className={`lfo-tab-card relative z-[1] flex h-full flex-col justify-between overflow-hidden rounded-[3px] border ${
                  active
                    ? '-translate-y-[1.5px] border-[#aeb6c2]/85 bg-[#20252f] text-[#f3f5f8] shadow-[0_6px_16px_rgba(0,0,0,0.48),inset_0_1px_0_rgba(255,255,255,0.12)]'
                    : 'translate-y-0 border-[#20242c] bg-[#14161b] text-[#8b929f] hover:-translate-y-[0.5px] hover:border-[#434a57] hover:bg-[#171a21]'
                }`}
              >
                <div
                  className="lfo-tab-lamp pointer-events-none absolute inset-x-0 top-0 h-[2.5px]"
                  style={{
                    backgroundColor: lfo.accentHex,
                    opacity: active ? 1 : lfo.enabled ? 0.45 : 0,
                    transform: active ? 'scaleX(1)' : lfo.enabled ? 'scaleX(0.55)' : 'scaleX(0.15)',
                    boxShadow: active ? `0 0 10px ${lfo.accentHex}99` : 'none',
                  }}
                />

              <button
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onSelectLfo(lfo.id)}
                className="flex w-full flex-col items-start px-3 pt-2.5 pb-2 text-left outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-amber-400/80"
              >
                <div className="flex w-full items-center justify-between gap-1">
                  <span
                    className="font-mono text-[11px] font-semibold tracking-wider transition-colors duration-200 whitespace-nowrap"
                    style={{ color: lfo.enabled ? lfo.accentHex : active ? '#d6dbe3' : '#747b88' }}
                  >
                    LFO 0{lfo.id}
                  </span>
                  <span
                    className={`font-mono text-[9px] transition-colors duration-200 whitespace-nowrap ${
                      lfo.frozen && lfo.enabled ? 'font-semibold text-[#7ce6ff]' : 'text-[#7c838f]'
                    }`}
                  >
                    {lfo.frozen && lfo.enabled ? 'HOLD' : lfo.enabled ? 'ON' : 'OFF'}
                  </span>
                </div>

                <span
                  className={`mt-1 w-full truncate text-[11px] font-medium transition-colors duration-200 ${
                    active ? 'text-[#e3e7ee]' : 'text-[#b3b9c4]'
                  }`}
                >
                  {fnTag}
                </span>
              </button>

              <button
                type="button"
                aria-pressed={lfo.humanize}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateLfo(
                    lfo.id,
                    { humanize: !lfo.humanize },
                    `${lfo.humanize ? 'Disable' : 'Enable'} LFO 0${lfo.id} Humanize`
                  );
                }}
                title={`Toggle analog Humanize jitter on LFO 0${lfo.id} rate and depth`}
                className={`flex w-full items-center justify-between border-t px-3 py-1.5 font-mono text-[9px] font-semibold tracking-[0.11em] transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-amber-400/80 whitespace-nowrap ${
                  lfo.humanize
                    ? 'border-amber-400/35 bg-amber-500/15 text-amber-200 hover:bg-amber-500/20'
                    : 'border-white/[0.06] bg-[#0f1116]/80 text-[#727a88] hover:bg-[#191d25] hover:text-[#cfd5de]'
                }`}
              >
                <span>HUMANIZE</span>
                <span className={lfo.humanize ? 'text-amber-300' : 'text-[#5b6270]'}>
                  {lfo.humanize ? 'ON' : 'OFF'}
                </span>
              </button>

              <button
                type="button"
                aria-pressed={lfo.phaseLock}
                onClick={(e) => {
                  e.stopPropagation();
                  onUpdateLfo(
                    lfo.id,
                    { phaseLock: !lfo.phaseLock },
                    `${lfo.phaseLock ? 'Disable' : 'Enable'} LFO 0${lfo.id} Phase Lock`
                  );
                }}
                title={`Toggle Phase Lock on LFO 0${lfo.id} — aligns LFO phase strictly to global DAW transport position on playback start`}
                className={`flex w-full items-center justify-between border-t px-3 py-1.5 font-mono text-[9px] font-semibold tracking-[0.11em] transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#8BB8D6] whitespace-nowrap ${
                  lfo.phaseLock
                    ? 'border-[#8BB8D6]/35 bg-[#8BB8D6]/14 text-[#cfe6f5] hover:bg-[#8BB8D6]/20'
                    : 'border-white/[0.06] bg-[#0f1116]/80 text-[#727a88] hover:bg-[#191d25] hover:text-[#cfd5de]'
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <Lock
                    className={`h-2.5 w-2.5 shrink-0 ${
                      lfo.phaseLock ? 'text-[#8BB8D6]' : 'text-[#5b6270]'
                    }`}
                  />
                  <span>PHASE LOCK</span>
                </span>
                <span className={lfo.phaseLock ? 'text-[#8BB8D6]' : 'text-[#5b6270]'}>
                  {lfo.phaseLock ? 'ON' : 'OFF'}
                </span>
              </button>

              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  handleRandomiseLfo(lfo);
                }}
                title={`Randomise LFO 0${lfo.id} with a new seeded musical waveform${
                  lfo.randomSeed !== undefined ? ` (last seed #${lfo.randomSeed})` : ''
                }`}
                className="flex w-full items-center justify-between gap-1 border-t border-white/[0.06] bg-[#0c0e13]/90 px-3 py-1.5 font-mono text-[9px] font-semibold tracking-[0.1em] text-[#9aa2b0] transition-colors hover:bg-[#1b2029] hover:text-[#f3f5f8] active:bg-[#252b36] outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-amber-400/80 whitespace-nowrap"
              >
                <span className="flex items-center gap-1.5">
                  <Dices className="h-3 w-3 shrink-0 text-[#aeb6c2]" />
                  <span>RANDOMISE LFO</span>
                </span>
                {lfo.randomSeed !== undefined && (
                  <span className="tabular-nums text-[8.5px] text-[#7c8594]">
                    #{lfo.randomSeed}
                  </span>
                )}
              </button>

              {/* Copy / Paste LFO Settings Rocker Pair */}
              <div className="grid grid-cols-2 border-t border-white/[0.06] bg-[#0a0c10]/95">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    handleCopyLfo(lfo);
                  }}
                  title={`Copy all waveform, envelope, morph, and sequencer settings from LFO 0${lfo.id}`}
                  className={`flex items-center justify-center gap-1 border-r border-white/[0.06] px-2 py-1.5 font-mono text-[9px] font-semibold tracking-[0.1em] transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-amber-400/80 whitespace-nowrap ${
                    copiedLfo?.sourceId === lfo.id
                      ? 'bg-[#222833] text-[#f3f5f8]'
                      : 'text-[#8c94a3] hover:bg-[#191e27] hover:text-[#f3f5f8]'
                  }`}
                >
                  <Copy
                    className={`h-2.5 w-2.5 shrink-0 ${
                      copiedLfo?.sourceId === lfo.id ? 'text-amber-300' : 'text-[#7c8494]'
                    }`}
                  />
                  <span>{copiedLfo?.sourceId === lfo.id ? 'COPIED' : 'COPY'}</span>
                </button>

                <button
                  type="button"
                  disabled={!copiedLfo}
                  onClick={(e) => {
                    e.stopPropagation();
                    handlePasteLfo(lfo);
                  }}
                  title={
                    copiedLfo
                      ? `Paste settings from LFO 0${copiedLfo.sourceId} into LFO 0${lfo.id}`
                      : 'Copy an LFO slot first to enable Paste'
                  }
                  className={`flex items-center justify-center gap-1 px-2 py-1.5 font-mono text-[9px] font-semibold tracking-[0.1em] transition-colors outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[#6BD4A8] whitespace-nowrap ${
                    copiedLfo
                      ? 'text-[#a9b4c4] hover:bg-[#1a2623] hover:text-[#d6f8e8] active:bg-[#22332e]'
                      : 'cursor-not-allowed text-[#484f5c] opacity-55'
                  }`}
                >
                  <ClipboardPaste
                    className={`h-2.5 w-2.5 shrink-0 ${
                      copiedLfo ? 'text-[#6BD4A8]' : 'text-[#484f5c]'
                    }`}
                  />
                  <span>PASTE</span>
                </button>
              </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 5. ACTIVE LFO ROUTING & OPTIONAL INTERNAL FX TOOLBAR */}
      <div className="relative flex flex-wrap items-center justify-between gap-3 overflow-hidden rounded-[4px] border border-[#2d323b] bg-[#14161c] px-4 py-2.5 transition-colors duration-200">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 w-[2.5px] transition-[background-color,box-shadow] duration-300"
          style={{
            backgroundColor: selected.accentHex,
            boxShadow: selected.enabled ? `0 0 8px ${selected.accentHex}88` : 'none',
          }}
        />
        <div
          key={tabSwitchAnim ? `route-${tabSwitchAnim.tick}` : 'route-init'}
          className={`flex flex-wrap items-center gap-2.5 ${tabSwitchClass}`}
        >
          <button
            type="button"
            onClick={() =>
              onUpdateLfo(
                selected.id,
                { enabled: !selected.enabled },
                `${selected.enabled ? 'Disable' : 'Enable'} LFO 0${selected.id}`
              )
            }
            className={`flex items-center gap-2 rounded-[3px] border px-2.5 py-1.5 font-mono text-[11px] font-semibold transition-colors whitespace-nowrap ${
              selected.enabled
                ? 'border-[#969fae]/70 bg-[#232730] text-[#f3f5f8]'
                : 'border-[#333842] bg-[#0e1014] text-[#7c838f] hover:text-[#c7ccd4]'
            }`}
          >
            <span
              className="metal-lever inline-block h-2.5 w-4 rounded-[1px]"
              style={{
                boxShadow: selected.enabled
                  ? `0 0 6px ${selected.accentHex}99`
                  : '0 1px 2px rgba(0,0,0,0.8)',
              }}
            />
            <span>
              {selected.enabled ? `LFO 0${selected.id} ACTIVE` : `LFO 0${selected.id} OFF`}
            </span>
          </button>

          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              onStartDragMod(selected, e);
            }}
            title={`Drag LFO 0${selected.id} onto any strip knob to modulate`}
            className={`brushed-silver flex items-center gap-1.5 rounded-[3px] px-3 py-1.5 text-xs font-bold tracking-wider text-[#14161a] transition-transform active:scale-95 whitespace-nowrap cursor-grab active:cursor-grabbing ${
              isDragging ? 'ring-2 ring-amber-400' : ''
            }`}
          >
            <Crosshair className="h-3.5 w-3.5 shrink-0" />
            <span>DRAG TO MODULATE</span>
          </button>

          <button
            type="button"
            onClick={() => {
              if (!isLearning && midi?.midiLearnActive) {
                midi.setMidiLearnActive(false);
              }
              onToggleLearn(selected.id);
            }}
            className={`flex items-center gap-1.5 rounded-[3px] border px-3 py-1.5 font-mono text-[11px] font-semibold tracking-wide transition-colors whitespace-nowrap ${
              isLearning
                ? 'border-amber-400 bg-amber-500/20 text-amber-200'
                : 'border-[#3e4450] bg-[#181b21] text-[#c2c8d2] hover:border-[#8e96a3] hover:text-white'
            }`}
          >
            <Radio className="h-3.5 w-3.5 shrink-0" />
            <span>{isLearning ? 'LISTENING...' : 'LEARN'}</span>
          </button>

          {targetMeta && (
            <button
              type="button"
              onClick={() => onClearModulation(selected.id)}
              title="Unassign current modulation target"
              className="flex items-center gap-1 rounded-[3px] border border-[#323742] bg-[#0f1115] px-2 py-1.5 font-mono text-[10px] text-[#969da8] hover:border-[#68707d] hover:text-white whitespace-nowrap"
            >
              <X className="h-3 w-3" />
              <span>Unlink {targetMeta.shortName}</span>
            </button>
          )}
        </div>

        {/* Optional Additional Internal Function Selector (Filter / Gate / Pan) */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[10px] tracking-wider text-[#828996] whitespace-nowrap">
            INTERNAL FX:
          </span>
          <div className="flex items-center rounded-[3px] border border-[#2d323b] bg-[#0d0f13] p-0.5">
            {(
              [
                { id: 'none', label: 'Off' },
                { id: 'filter', label: 'Filter' },
                { id: 'gate', label: 'Gate' },
                { id: 'pan', label: 'Pan' },
              ] as const
            ).map((opt) => {
              const active = selected.internalFunction === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onSetInternalFunction(selected.id, opt.id)}
                  className={`rounded-[2px] px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#c9cfd8] font-semibold text-[#111317]'
                      : 'text-[#8e95a3] hover:text-[#e5e8ee]'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* 5 & 6. WAVEFORM SELECTOR STRIP + COLLAPSIBLE CONDITIONAL INTERNAL MODULE BAY */}
      <div className="flex flex-col">
      <div className="rounded-[4px] border border-[#2d323b] bg-[#13151a] p-3.5">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="tracking-[0.12em] text-[#8d95a3]">
              WAVEFORM SELECTOR
              {morphOpen && (
                <>
                  {' '}
                  ·{' '}
                  <strong className={editingShapeSlot === 'B' ? 'text-[#d8e3ef]' : 'text-[#eceff4]'}>
                    SHAPE {editingShapeSlot}
                  </strong>
                </>
              )}
            </span>

            {/* Discrete Stepped Quantize Toggle + Step Resolution */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-pressed={selected.quantize}
                onClick={() =>
                  onUpdateLfo(
                    selected.id,
                    { quantize: !selected.quantize },
                    `${selected.quantize ? 'Disable' : 'Enable'} LFO 0${selected.id} Quantize`
                  )
                }
                title="Snap LFO shape output into discrete rhythmic sample-and-hold steps"
                className={`rounded-[2px] border px-2 py-0.5 font-mono text-[9px] font-semibold tracking-wider transition-colors whitespace-nowrap ${
                  selected.quantize
                    ? 'border-[#6BD4A8]/70 bg-[#6BD4A8]/15 text-[#c7f5e1]'
                    : 'border-[#2f3540] bg-[#0e1014] text-[#7c838f] hover:border-[#4e5665] hover:text-[#d5d9e0]'
                }`}
              >
                {selected.quantize ? 'QUANTIZE ON' : 'QUANTIZE OFF'}
              </button>

              {selected.quantize && (
                <div
                  className="flex items-center rounded-[2px] border border-[#2d323b] bg-[#0b0d11] p-[1px]"
                  role="group"
                  aria-label="Quantize Steps Per Cycle"
                >
                  {QUANTIZE_STEP_OPTIONS.map((steps) => {
                    const isActiveSteps = selected.quantizeSteps === steps;
                    return (
                      <button
                        key={steps}
                        type="button"
                        onClick={() =>
                          onUpdateLfo(
                            selected.id,
                            { quantizeSteps: steps },
                            `LFO 0${selected.id} Quantize ${steps} Steps`
                          )
                        }
                        title={`${steps} discrete steps per LFO cycle`}
                        className={`rounded-[1px] px-1.5 py-0.5 font-mono text-[9px] font-semibold tabular-nums transition-colors whitespace-nowrap ${
                          isActiveSteps
                            ? 'bg-[#6BD4A8]/25 text-[#e2fbf0]'
                            : 'text-[#7b8391] hover:text-[#d5d9e0]'
                        }`}
                      >
                        {steps}ST
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {morphOpen && (
            <div className="flex items-center gap-1">
              {(['A', 'B'] as const).map((slot) => (
                <button
                  key={slot}
                  type="button"
                  onClick={() => setEditingShapeSlot(slot)}
                  className={`rounded-[2px] border px-2 py-0.5 font-mono text-[9px] font-semibold transition-colors ${
                    editingShapeSlot === slot
                      ? 'border-[#c5ccd6] bg-[#262b35] text-[#f3f5f8]'
                      : 'border-[#272b33] bg-[#0e1014] text-[#7c838f] hover:text-[#d5d9e0]'
                  }`}
                >
                  EDIT {slot}
                </button>
              ))}
            </div>
          )}
        </div>
        <div
          key={tabSwitchAnim ? `waves-${tabSwitchAnim.tick}` : 'waves-init'}
          className={tabSwitchClass}
        >
          <WaveformPickerGrid
            selectedWaveform={
              editingShapeSlot === 'A' ? selected.waveform : selected.morphTarget.waveform
            }
            customNodes={
              editingShapeSlot === 'A'
                ? selected.customNodes
                : selected.morphTarget.customNodes
            }
            seed={
              editingShapeSlot === 'A'
                ? getLfoSeed(selected.id)
                : getLfoMorphSeed(selected.id)
            }
            accentHex={editingShapeSlot === 'B' ? '#d8e3ef' : selected.accentHex}
            titlePrefix={`Shape ${editingShapeSlot}:`}
            onSelect={(w) => {
              if (editingShapeSlot === 'A') {
                onUpdateLfo(
                  selected.id,
                  w.id === selected.waveform
                    ? { waveform: w.id }
                    : { waveform: w.id, warpNodes: [] },
                  `LFO 0${selected.id} Shape A: ${w.label}`
                );
              } else {
                onUpdateLfo(
                  selected.id,
                  {
                    morphTarget: {
                      ...selected.morphTarget,
                      waveform: w.id,
                      warpNodes:
                        w.id === selected.morphTarget.waveform
                          ? selected.morphTarget.warpNodes
                          : [],
                    },
                  },
                  `LFO 0${selected.id} Shape B: ${w.label}`
                );
              }
            }}
          />
        </div>
      </div>

      {/* 6. CONDITIONAL INTERNAL MODULE BAY (ONLY SHOWN WHEN ASSIGNED TO FILTER, GATE, OR PAN) */}
      <CollapsibleBay isOpen={selected.internalFunction !== 'none'} topSpacingClass="pt-5">
        <div className="rounded-[4px] border border-[#464d59] bg-[#161920] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
            <div className="flex items-center gap-2.5">
              <span
                className="font-mono text-[11px] font-semibold tracking-wider transition-colors duration-200"
                style={{ color: selected.accentHex }}
              >
                LFO 0{selected.id} INTERNAL MODULE · {activeInternalFn.toUpperCase()}
              </span>

              {activeInternalFn === 'filter' && (
                <div className="flex items-center gap-1">
                  {(
                    [
                      { id: 'lowpass', label: 'LP' },
                      { id: 'bandpass', label: 'BP' },
                      { id: 'highpass', label: 'HP' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onFilterModeChange(m.id)}
                      className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] font-semibold transition-colors ${
                        filterMode === m.id
                          ? 'border-[#cbd2dc] bg-[#2a2f39] text-[#f3f5f8]'
                          : 'border-[#2b303a] bg-[#0e1014] text-[#7c838f] hover:text-[#cfd5de]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
              )}

              {activeInternalFn === 'gate' && (
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[9px] text-[#7d8491]">VCA</span>
                  <div className="h-1.5 w-20 overflow-hidden rounded-[1px] bg-[#0b0d10] ring-1 ring-white/10">
                    <div
                      ref={gateBarRef}
                      className="h-full w-full origin-left bg-[#6BD4A8]"
                      style={{ transform: 'scaleX(1)' }}
                    />
                  </div>
                </div>
              )}

              {activeInternalFn === 'pan' && (
                <div className="flex items-center gap-1.5 font-mono text-[9px] text-[#7d8491]">
                  <span>L</span>
                  <div className="relative h-2 w-24 rounded-[1px] bg-[#0b0d10] ring-1 ring-white/10">
                    <div className="absolute left-1/2 top-0 h-full w-[1px] bg-white/15" />
                    <div
                      ref={panDotRef}
                      style={{ left: '50%' }}
                      className="absolute top-1/2 h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#E07A5F] shadow-[0_0_6px_#E07A5F]"
                    />
                  </div>
                  <span>R</span>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] text-[#8e95a3]">Modulating:</span>
              {INTERNAL_FUNCTION_PARAMS[activeInternalFn].map((pid) => {
                const pm = ALL_PARAMS_MAP[pid];
                const isTarget = selected.targetParamId === pid;
                return (
                  <button
                    key={pid}
                    type="button"
                    onClick={() =>
                      onUpdateLfo(
                        selected.id,
                        { targetParamId: pid, enabled: true },
                        `LFO 0${selected.id} → ${pm.name}`
                      )
                    }
                    className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] transition-colors whitespace-nowrap ${
                      isTarget
                        ? 'border-[#cbd2dc] bg-[#2a2f39] text-[#f3f5f8]'
                        : 'border-[#2f343e] bg-[#0e1014] text-[#828996] hover:text-[#e5e8ee]'
                    }`}
                  >
                    {pm.shortName}
                  </button>
                );
              })}

              <button
                type="button"
                onClick={() => onSetInternalFunction(selected.id, 'none')}
                className="ml-1 rounded-[2px] border border-[#3a404c] bg-[#0f1115] px-2 py-0.5 font-mono text-[10px] text-[#9ca3af] hover:text-white"
              >
                Remove FX
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-around gap-4 py-1">
            {INTERNAL_FUNCTION_PARAMS[activeInternalFn].map((pid) => {
              const meta = ALL_PARAMS_MAP[pid];
              const val = params[pid] ?? meta.defaultValue;
              return (
                <RotaryKnob
                  key={pid}
                  paramId={pid}
                  midiLabel={`${meta.pluginName}: ${meta.name}`}
                  label={meta.name}
                  value={val}
                  defaultValue={meta.defaultValue}
                  displayValue={meta.formatValue(val)}
                  size="md"
                  bipolar={pid === 'lens.pan.position'}
                  disabled={lfoLensBypassed}
                  assignedLfos={getLfoBadgesForParam(lfos, pid)}
                  isDropCandidate={draggingLfoId !== null}
                  isDropHovered={hoveredParamId === pid}
                  learnActive={learnLfoId !== null}
                  onChange={(v) => onParamChange(pid, v)}
                  onGestureStart={() => onBeginGesture(`${meta.pluginName}: ${meta.name}`)}
                  onGestureEnd={onEndGesture}
                  onLearnCapture={onLearnCapture}
                  onClearModulation={onClearModulation}
                />
              );
            })}
          </div>
        </div>
      </CollapsibleBay>
      </div>
    </div>
  );
};
