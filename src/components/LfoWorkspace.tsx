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
  LfoDirection,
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
import { formatDelayOrRise } from '../engine/dspCurves';
import { ALL_PARAMS_MAP } from '../data/stripPlugins';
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
import { RotaryKnob } from './RotaryKnob';
import { WaveformPickerGrid } from './WaveformPickerGrid';
import { useMidiLearn } from '../context/MidiLearnContext';

interface LfoWorkspaceProps {
  lfos: LfoSlot[];
  crossMod: CrossModRouting;
  selectedLfoId: number;
  bpm: number;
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
  onToggleLearn: (id: number) => void;
  onStartDragMod: (lfo: LfoSlot, e: React.PointerEvent<HTMLButtonElement>) => void;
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

const DIRECTION_OPTIONS: Array<{ id: LfoDirection; label: string; title: string }> = [
  { id: 'forward', label: 'FWD ▶', title: 'Scan LFO waveform forward (left to right)' },
  { id: 'reverse', label: 'REV ◀', title: 'Scan LFO waveform in reverse (right to left)' },
  { id: 'pingpong', label: 'PING PONG ⇄', title: 'Alternate forward and reverse on each cycle' },
];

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
  modDepthMultiplier,
  lfoLensBypassed,
  learnLfoId,
  draggingLfoId,
  hoveredParamId,
  onSelectLfo,
  onUpdateLfo,
  onUpdateCrossMod,
  onToggleLearn,
  onStartDragMod,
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

  const prevLfoIdRef = useRef<number>(selectedLfoId);
  const [tabSwitchAnim, setTabSwitchAnim] = useState<{
    dir: 'next' | 'prev';
    tick: number;
  } | null>(null);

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

  const handleToggleMorphOpen = () => {
    setMorphOpen((prev) => {
      if (prev) setEditingShapeSlot('A');
      return !prev;
    });
  };

  const pulseRingRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const pulseHaloRefs = useRef<Record<number, HTMLDivElement | null>>({});
  const pulseStateRef = useRef({
    lfos,
    modDepthMultiplier,
    lfoLensBypassed,
  });

  useEffect(() => {
    pulseStateRef.current = {
      lfos,
      modDepthMultiplier,
      lfoLensBypassed,
    };
  }, [lfos, modDepthMultiplier, lfoLensBypassed]);

  useEffect(() => {
    return audioEngine.subscribe(() => {
      const {
        lfos: currentLfos,
        modDepthMultiplier: modMult,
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
        const rawModDepth = Math.abs(shaped * slot.depth * depthFactor * modMult);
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
    <div className="flex flex-col gap-2">
      {/* 1. OPTICAL CRT LENS OSCILLOSCOPE */}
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

      {/* 3. UNIFIED LFO CONTROLS SECTION (RATE, DEPTH, PHASE, SMOOTH, DELAY, RISE + DIRECTION & MODES) */}
      <div className="flex flex-col">
        <div className="relative flex flex-col justify-between overflow-hidden rounded-[4px] border border-[#2d323b] bg-[#13151a] p-2.5 transition-colors duration-200">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-[1.5px] transition-[background-color,opacity] duration-300"
            style={{
              backgroundColor: selected.accentHex,
              opacity: selected.enabled ? 0.55 : 0.16,
            }}
          />

          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="flex items-center gap-1.5 text-[10.5px] font-semibold tracking-[0.12em] text-[#d6dbe3]">
                <strong className="font-mono" style={{ color: selected.accentHex }}>
                  LFO 0{selected.id}
                </strong>
                <span>LFO CONTROLS</span>
              </span>

              {/* Forward / Reverse / Ping Pong Direction Selector */}
              <div
                role="group"
                aria-label={`LFO 0${selected.id} playback direction`}
                className="flex items-center rounded-[3px] border border-[#2d3340] bg-[#0c0e13] p-0.5"
              >
                {DIRECTION_OPTIONS.map((opt) => {
                  const isActive = (selected.direction ?? 'forward') === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={isActive}
                      data-tip-title={`Direction · ${opt.label}`}
                      data-tip={opt.title}
                      onClick={() =>
                        onUpdateLfo(
                          selected.id,
                          { direction: opt.id },
                          `LFO 0${selected.id} Direction (${opt.label})`
                        )
                      }
                      className={`rounded-[2px] px-2 py-0.5 font-mono text-[9.5px] font-semibold transition-colors whitespace-nowrap ${
                        isActive
                          ? 'bg-[#263140] text-[#e8f6ff] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                          : 'text-[#7c838f] hover:text-[#d5d9e0]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() =>
                  onUpdateLfo(
                    selected.id,
                    { envRetrig: !selected.envRetrig },
                    `LFO 0${selected.id} Delay/Rise Retrig`
                  )
                }
                data-tip-title={selected.envRetrig ? 'Retrigger: ON' : 'Retrigger: FREE'}
                data-tip="When RETRIG is on, Delay and Rise restart on every new note or chord. In FREE mode, the LFO keeps running continuously."
                className={`rounded-[2px] border px-2 py-0.5 font-mono text-[9.5px] transition-colors whitespace-nowrap ${
                  selected.envRetrig
                    ? 'border-[#aeb6c2]/70 bg-[#252932] text-[#eceff4]'
                    : 'border-[#303540] bg-[#0e1014] text-[#7c838f] hover:text-[#cfd5de]'
                }`}
              >
                {selected.envRetrig ? 'RETRIG' : 'FREE'}
              </button>

              <button
                type="button"
                onClick={() => audioEngine.triggerLfoEnvelope(selected.id)}
                data-tip-title="Manual Trigger (TRIG)"
                data-tip={`Restarts LFO 0${selected.id}'s cycle and replays its Delay & Rise fade-in right now so you can test the timing.`}
                className="flex items-center gap-1 rounded-[2px] border border-[#444b58] bg-[#1a1d24] px-2 py-0.5 font-mono text-[9.5px] text-[#d8dce3] hover:border-[#aeb6c2] hover:text-white whitespace-nowrap"
              >
                <Zap className="h-2.5 w-2.5 text-amber-400" />
                <span>TRIG</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onUpdateLfo(
                    selected.id,
                    { syncMode: !selected.syncMode },
                    `LFO 0${selected.id} ${selected.syncMode ? 'Free Hz' : 'DAW Sync'}`
                  )
                }
                data-tip-title={selected.syncMode ? 'DAW Tempo Sync' : 'Free Rate (Hz)'}
                data-tip="Switch between musical note divisions locked to your DAW tempo (1/4, 1/8, etc.) or free-running Hz speed."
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
                data-tip-title={selected.bipolar ? 'Bipolar (±)' : 'Unipolar (+)'}
                data-tip="Bipolar swings both above and below the target knob's position. Unipolar only pushes in one direction from the knob's position."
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
                data-tip-title="Shape Morph (A ↔ B)"
                data-tip="Blend smoothly between two different waveforms (Shape A and Shape B) on this LFO channel."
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
                data-tip-title="Channel Crossfade (XFADE)"
                data-tip="Mix another LFO channel's live output into this LFO to create evolving, polyrhythmic compound shapes."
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
                data-tip-title="Waveform Step Sequencer (SEQ)"
                data-tip="Chain up to 16 different LFO shapes in a looping sequence, with custom step lengths and morph transitions."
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
                data-tip-title="Cross-Modulation (XMOD)"
                data-tip="Use one LFO to modulate another LFO's speed (FM Rate) or strength (AM Depth) for speeding-up/slowing-down wobbles and swells."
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

          <div className="grid grid-cols-3 gap-2 py-0.5 sm:grid-cols-6">
            <RotaryKnob
              midiId={`lfo.${selected.id}.rate`}
              midiLabel={`LFO 0${selected.id} Rate`}
              label={selected.syncMode ? 'DAW Div' : 'Rate'}
              value={rateNorm}
              defaultValue={0.45}
              displayValue={rateLabel}
              size="sm"
              onChange={handleRateKnob}
              onGestureStart={() =>
                onBeginGesture(`LFO 0${selected.id} ${selected.syncMode ? 'DAW Division' : 'Rate'}`)
              }
              onGestureEnd={onEndGesture}
              tooltipTitle={selected.syncMode ? 'DAW Division' : 'LFO Rate'}
              tooltip="Controls how fast this LFO cycles — either in musical beats synced to your DAW or in free Hz. Double-click to reset."
            />
            <RotaryKnob
              midiId={`lfo.${selected.id}.depth`}
              midiLabel={`LFO 0${selected.id} Depth`}
              label="Depth"
              value={(selected.depth + 1) / 2}
              defaultValue={0.75}
              bipolar
              displayValue={`${selected.depth >= 0 ? '+' : ''}${Math.round(selected.depth * 100)}%`}
              size="sm"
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
              tooltipTitle="Modulation Depth (±100%)"
              tooltip="Sets how far this LFO pushes its target knob. Negative values invert the waveform upside down."
            />
            <RotaryKnob
              midiId={`lfo.${selected.id}.phase`}
              midiLabel={`LFO 0${selected.id} Phase`}
              label="Phase"
              value={selected.phase / 360}
              defaultValue={0}
              displayValue={`${Math.round(selected.phase)}°`}
              size="sm"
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
              tooltipTitle="Phase Offset (0°–360°)"
              tooltip="Shifts the starting point of the LFO waveform horizontally across the cycle."
            />
            <RotaryKnob
              midiId={`lfo.${selected.id}.smooth`}
              midiLabel={`LFO 0${selected.id} Smooth`}
              label="Smooth"
              value={selected.smooth}
              defaultValue={0.1}
              displayValue={`${Math.round(selected.smooth * 100)}%`}
              size="sm"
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
              tooltipTitle="Smoothing / Slew"
              tooltip="Rounds off sharp corners and sudden jumps (great for softening Square or Sample & Hold steps)."
            />
            <RotaryKnob
              midiId={`lfo.${selected.id}.delay`}
              midiLabel={`LFO 0${selected.id} Delay`}
              label="Delay"
              value={selected.delay ?? 0}
              defaultValue={0}
              displayValue={formatDelayOrRise(selected.delay ?? 0)}
              size="sm"
              onChange={(n) =>
                onUpdateLfo(
                  selected.id,
                  { delay: Number(n.toFixed(3)) },
                  `LFO 0${selected.id} Delay`,
                  `lfo:${selected.id}:delay`
                )
              }
              onGestureStart={() => onBeginGesture(`LFO 0${selected.id} Delay`)}
              onGestureEnd={onEndGesture}
              tooltipTitle="Delay (0 ms – 4 s)"
              tooltip="Waits this long after a note or trigger before the LFO modulation begins."
            />
            <RotaryKnob
              midiId={`lfo.${selected.id}.rise`}
              midiLabel={`LFO 0${selected.id} Rise`}
              label="Rise"
              value={selected.rise ?? 0}
              defaultValue={0}
              displayValue={formatDelayOrRise(selected.rise ?? 0)}
              size="sm"
              onChange={(n) =>
                onUpdateLfo(
                  selected.id,
                  { rise: Number(n.toFixed(3)) },
                  `LFO 0${selected.id} Rise`,
                  `lfo:${selected.id}:rise`
                )
              }
              onGestureStart={() => onBeginGesture(`LFO 0${selected.id} Rise`)}
              onGestureEnd={onEndGesture}
              tooltipTitle="Rise (0 ms – 4 s)"
              tooltip="Gradually fades the LFO depth in from 0% to full strength after the Delay finishes."
            />
          </div>

          <CollapsibleBay
            isOpen={selected.syncMode}
            topSpacingClass="pt-2"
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
      {/* 3b. COLLAPSIBLE SHAPE MORPH (A ↔ B) CONTROLS (CLOSED BY DEFAULT, BELOW LFO CONTROLS) */}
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
        className="grid grid-cols-2 gap-2 rounded-[5px] border border-[#2b3039] bg-[#0e1014] p-1.5 sm:grid-cols-3 lg:grid-cols-6"
      >
        {lfos.map((lfo) => {
          const active = lfo.id === selectedLfoId;
          const target = lfo.targetParamId ? ALL_PARAMS_MAP[lfo.targetParamId] : null;
          const baseTag = target ? target.shortName : 'Empty';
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
                    ? '-translate-y-[1px] border-[#aeb6c2]/85 bg-[#20252f] text-[#f3f5f8] shadow-[0_4px_12px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.12)]'
                    : 'translate-y-0 border-[#20242c] bg-[#14161b] text-[#8b929f] hover:border-[#434a57] hover:bg-[#171a21]'
                }`}
              >
                <div
                  className="lfo-tab-lamp pointer-events-none absolute inset-x-0 top-0 h-[2px]"
                  style={{
                    backgroundColor: lfo.accentHex,
                    opacity: active ? 1 : lfo.enabled ? 0.45 : 0,
                    transform: active ? 'scaleX(1)' : lfo.enabled ? 'scaleX(0.55)' : 'scaleX(0.15)',
                    boxShadow: active ? `0 0 8px ${lfo.accentHex}99` : 'none',
                  }}
                />

                {/* Row 1: Channel ID + Status + Assigned Target */}
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectLfo(lfo.id)}
                  data-tip-title={`Select LFO 0${lfo.id}`}
                  data-tip={`Switch the waveform editor and LFO Controls above to edit LFO 0${lfo.id}. Each of the 6 LFOs stores its own independent settings.`}
                  className="flex w-full flex-col items-start px-2.5 pt-2 pb-1.5 text-left outline-none transition-colors duration-150 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-amber-400/80"
                >
                  <div className="flex w-full items-center justify-between gap-1">
                    <span
                      className="font-mono text-[10.5px] font-semibold tracking-wider transition-colors duration-200 whitespace-nowrap"
                      style={{ color: lfo.enabled ? lfo.accentHex : active ? '#d6dbe3' : '#747b88' }}
                    >
                      LFO 0{lfo.id}
                    </span>
                    <span
                      className={`font-mono text-[8.5px] transition-colors duration-200 whitespace-nowrap ${
                        lfo.frozen && lfo.enabled ? 'font-semibold text-[#7ce6ff]' : 'text-[#7c838f]'
                      }`}
                    >
                      {lfo.frozen && lfo.enabled ? 'HOLD' : lfo.enabled ? 'ON' : 'OFF'}
                    </span>
                  </div>

                  <span
                    className={`mt-0.5 w-full truncate text-[10.5px] font-medium transition-colors duration-200 ${
                      active ? 'text-[#e3e7ee]' : 'text-[#b3b9c4]'
                    }`}
                  >
                    {fnTag}
                  </span>
                </button>

                {/* Row 2: Compact Humanize + Phase Lock Toggle Pair */}
                <div className="grid grid-cols-2 border-t border-white/[0.06] bg-[#0f1116]/80">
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
                    data-tip-title={`Humanize (HUM) · LFO 0${lfo.id}`}
                    data-tip="Adds subtle analog drift to this LFO's speed and depth so it feels organic rather than robotic."
                    className={`flex items-center justify-center gap-1 border-r border-white/[0.06] px-1.5 py-1 font-mono text-[8.5px] font-semibold tracking-wider transition-colors whitespace-nowrap ${
                      lfo.humanize
                        ? 'bg-amber-500/15 text-amber-200 hover:bg-amber-500/20'
                        : 'text-[#727a88] hover:bg-[#191d25] hover:text-[#cfd5de]'
                    }`}
                  >
                    <span>HUM</span>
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
                    data-tip-title={`Phase Lock (LOCK) · LFO 0${lfo.id}`}
                    data-tip="Locks this LFO's position to the beat grid so it plays back in the exact same spot every time you hit play."
                    className={`flex items-center justify-center gap-1 px-1.5 py-1 font-mono text-[8.5px] font-semibold tracking-wider transition-colors whitespace-nowrap ${
                      lfo.phaseLock
                        ? 'bg-[#8BB8D6]/14 text-[#cfe6f5] hover:bg-[#8BB8D6]/20'
                        : 'text-[#727a88] hover:bg-[#191d25] hover:text-[#cfd5de]'
                    }`}
                  >
                    <Lock
                      className={`h-2.5 w-2.5 shrink-0 ${
                        lfo.phaseLock ? 'text-[#8BB8D6]' : 'text-[#5b6270]'
                      }`}
                    />
                    <span>LOCK</span>
                  </button>
                </div>

                {/* Row 3: Compact Randomise + Copy + Paste Strip */}
                <div className="grid grid-cols-3 border-t border-white/[0.06] bg-[#0a0c10]/95">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleRandomiseLfo(lfo);
                    }}
                    data-tip-title={`Randomise (RND) · LFO 0${lfo.id}`}
                    data-tip={`Generates a fresh musical waveform shape for LFO 0${lfo.id}.${
                      lfo.randomSeed !== undefined ? ` (Last seed #${lfo.randomSeed})` : ''
                    }`}
                    className="flex items-center justify-center gap-0.5 border-r border-white/[0.06] px-1 py-1 font-mono text-[8.5px] font-semibold text-[#9aa2b0] transition-colors hover:bg-[#1b2029] hover:text-[#f3f5f8] whitespace-nowrap"
                  >
                    <Dices className="h-2.5 w-2.5 shrink-0 text-[#aeb6c2]" />
                    <span>RND</span>
                  </button>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleCopyLfo(lfo);
                    }}
                    data-tip-title={`Copy (CPY) · LFO 0${lfo.id}`}
                    data-tip={`Copies LFO 0${lfo.id}'s waveform, rate, depth, direction, Delay/Rise, morph, and sequencer settings so you can paste them into another LFO.`}
                    className={`flex items-center justify-center gap-0.5 border-r border-white/[0.06] px-1 py-1 font-mono text-[8.5px] font-semibold transition-colors whitespace-nowrap ${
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
                    <span>CPY</span>
                  </button>

                  <button
                    type="button"
                    disabled={!copiedLfo}
                    onClick={(e) => {
                      e.stopPropagation();
                      handlePasteLfo(lfo);
                    }}
                    data-tip-title={`Paste (PST) · LFO 0${lfo.id}`}
                    data-tip={
                      copiedLfo
                        ? `Pastes all copied settings from LFO 0${copiedLfo.sourceId} into LFO 0${lfo.id}.`
                        : 'Click CPY on any LFO first to copy its settings, then click PST here to paste.'
                    }
                    className={`flex items-center justify-center gap-0.5 px-1 py-1 font-mono text-[8.5px] font-semibold transition-colors whitespace-nowrap ${
                      copiedLfo
                        ? 'text-[#a9b4c4] hover:bg-[#1a2623] hover:text-[#d6f8e8]'
                        : 'cursor-not-allowed text-[#484f5c] opacity-55'
                    }`}
                  >
                    <ClipboardPaste
                      className={`h-2.5 w-2.5 shrink-0 ${
                        copiedLfo ? 'text-[#6BD4A8]' : 'text-[#484f5c]'
                      }`}
                    />
                    <span>PST</span>
                  </button>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* 5. ACTIVE LFO ROUTING & OPTIONAL INTERNAL FX TOOLBAR */}
      <div className="relative flex flex-wrap items-center justify-between gap-2 overflow-hidden rounded-[4px] border border-[#2d323b] bg-[#14161c] px-3 py-1.5 transition-colors duration-200">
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
            data-tip-title={`LFO 0${selected.id} Power`}
            data-tip="Turns this LFO channel on or off without losing its settings or parameter assignment."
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
            data-tip-title="Drag to Modulate"
            data-tip={`Drag a patch cable from here onto any Strip Parameter knob below (or another LFO's Morph/XFade knob) to assign LFO 0${selected.id}.`}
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
            data-tip-title="Assign Target (LEARN)"
            data-tip={`Quick way to point LFO 0${selected.id} at a Strip Parameter knob below: click LEARN, then click the target knob. (You can also just pick LFO 0${selected.id} from that parameter's dropdown.)`}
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
              data-tip-title="Unlink Target"
              data-tip={`Disconnects LFO 0${selected.id} from ${targetMeta.shortName}.`}
              className="flex items-center gap-1 rounded-[3px] border border-[#323742] bg-[#0f1115] px-2 py-1.5 font-mono text-[10px] text-[#969da8] hover:border-[#68707d] hover:text-white whitespace-nowrap"
            >
              <X className="h-3 w-3" />
              <span>Unlink {targetMeta.shortName}</span>
            </button>
          )}
        </div>

        {/* Global Mod Depth & Undo / Redo History Controls */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            className="flex items-center gap-2 rounded-[3px] border border-[#2d323b] bg-[#0e1014] px-2 py-1"
            data-tip-title="Global Mod Depth (0%–200%)"
            data-tip="Master intensity dial that scales all 6 LFOs proportionally at once. Click the percentage to reset to 100%."
          >
            <span className="font-mono text-[9.5px] font-semibold tracking-wider text-[#8d95a3] whitespace-nowrap">
              MOD DEPTH
            </span>
            <input
              type="range"
              min={0}
              max={200}
              step={1}
              aria-label="Global Modulation Depth"
              value={Math.round(modDepthMultiplier * 100)}
              onPointerDown={() => onBeginGesture('Global Mod Depth Multiplier')}
              onPointerUp={onEndGesture}
              onChange={(e) => {
                const rawMult = Number(e.target.value) / 100;
                const snapped = Math.abs(rawMult - 1.0) < 0.03 ? 1.0 : Number(rawMult.toFixed(2));
                onModDepthMultiplierChange(snapped);
              }}
              className="h-1 w-20 cursor-pointer rounded-full bg-[#2a303c] accent-amber-400"
            />
            <button
              type="button"
              onClick={() => onModDepthMultiplierChange(1.0)}
              className="w-9 text-right font-mono text-[10px] font-semibold tabular-nums text-[#e6e9ef] hover:text-amber-300"
            >
              {Math.round(modDepthMultiplier * 100)}%
            </button>
          </div>

          <div
            className="flex items-center rounded-[3px] border border-[#343a46] bg-[#14171d] text-[#e8ebf0]"
            role="group"
            aria-label="Undo and Redo History"
          >
            <button
              type="button"
              onClick={onUndo}
              disabled={!canUndo}
              aria-label={nextUndoLabel ? `Undo: ${nextUndoLabel}` : 'Undo'}
              data-tip-title="Undo (⌘Z / Ctrl+Z)"
              data-tip={
                nextUndoLabel
                  ? `Undo last change: ${nextUndoLabel}.`
                  : 'Reverts your most recent waveform or knob edit.'
              }
              className="flex items-center gap-1 border-r border-white/10 px-2 py-1 font-mono text-[9.5px] font-semibold text-[#d8dce3] transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
            >
              <Undo2 className="h-3 w-3" />
              <span className="hidden sm:inline">UNDO</span>
            </button>
            <button
              type="button"
              onClick={onRedo}
              disabled={!canRedo}
              aria-label={nextRedoLabel ? `Redo: ${nextRedoLabel}` : 'Redo'}
              data-tip-title="Redo (⇧⌘Z / Ctrl+Y)"
              data-tip={
                nextRedoLabel
                  ? `Redo change: ${nextRedoLabel}.`
                  : 'Re-applies an undone edit.'
              }
              className="flex items-center gap-1 px-2 py-1 font-mono text-[9.5px] font-semibold text-[#d8dce3] transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
            >
              <Redo2 className="h-3 w-3" />
              <span className="hidden sm:inline">REDO</span>
            </button>
          </div>
        </div>
      </div>

      {/* 5. WAVEFORM SELECTOR STRIP */}
      <div className="flex flex-col">
      <div className="rounded-[4px] border border-[#2d323b] bg-[#13151a] p-2.5">
        <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-[10px] font-mono">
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
                data-tip-title="Quantize (Stepped Output)"
                data-tip="Turns smooth curves into crisp rhythmic staircase steps (sample-and-hold) locked to 4, 8, 12, or 16 steps per cycle."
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
                        data-tip-title={`${steps} Quantize Steps`}
                        data-tip={`Divides one LFO cycle into ${steps} discrete stepped holds.`}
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
      </div>
    </div>
  );
};
