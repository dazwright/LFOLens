import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Dices, ListOrdered, Minus, Plus, Power } from 'lucide-react';
import type { LfoSeqStep, LfoSlot, WaveformType } from '../types/plugin';
import { audioEngine } from '../engine/AudioEngine';
import {
  buildWaveformSvgPath,
  findActiveSeqStep,
  getSeqStepBounds,
  getStaticWaveformSvgPath,
  SEQ_DURATION_OPTIONS,
  WAVEFORM_OPTIONS_MAP,
} from '../engine/waveforms';
import { getSeqStepSeed } from '../utils/lfo';
import { clamp, normalizePhaseOffset, wrap01 } from '../utils/math';
import { BayHeader } from './BayHeader';
import { RotaryKnob } from './RotaryKnob';
import { WaveformPickerGrid } from './WaveformPickerGrid';

interface StepSequencerBayProps {
  lfo: LfoSlot;
  bypassed?: boolean;
  onToggleEnabled: (lfoId: number, enabled: boolean) => void;
  onChangeLength: (lfoId: number, length: number) => void;
  onUpdateStep: (
    lfoId: number,
    stepIndex: number,
    patch: Partial<LfoSeqStep>,
    coalesceKey?: string
  ) => void;
  onApplyMorphAll: (lfoId: number, morph: number) => void;
  onRandomiseSeq: (lfoId: number) => void;
  onClose: () => void;
  onBeginGesture?: (label: string) => void;
  onEndGesture?: () => void;
}

function formatDurationLabel(dur: number): string {
  if (dur <= 0.5) return '½×';
  return `${dur}×`;
}

function padStepNum(idx: number): string {
  return String(idx + 1).padStart(2, '0');
}

const QUICK_LENGTHS = [4, 8, 12, 16] as const;

export const StepSequencerBay: React.FC<StepSequencerBayProps> = ({
  lfo,
  bypassed = false,
  onToggleEnabled,
  onChangeLength,
  onUpdateStep,
  onApplyMorphAll,
  onRandomiseSeq,
  onClose,
  onBeginGesture,
  onEndGesture,
}) => {
  const [selectedStepIdx, setSelectedStepIdx] = useState<number>(0);
  const [playingStepIdx, setPlayingStepIdx] = useState<number>(-1);
  const lfoRef = useRef(lfo);
  const lastPlayingRef = useRef<number>(-1);

  useEffect(() => {
    lfoRef.current = lfo;
  }, [lfo]);

  const activeLen = clamp(Math.round(lfo.stepSeqLength || 8), 2, 16);
  const clampedSelectedIdx = Math.min(selectedStepIdx, activeLen - 1);

  useEffect(() => {
    if (selectedStepIdx >= activeLen) {
      setSelectedStepIdx(activeLen - 1);
    }
  }, [activeLen, selectedStepIdx]);

  // Track currently playing step index without forcing 60fps React re-renders
  useEffect(() => {
    return audioEngine.subscribe(() => {
      const current = lfoRef.current;
      if (!current.stepSeqEnabled || !current.enabled) {
        if (lastPlayingRef.current !== -1) {
          lastPlayingRef.current = -1;
          setPlayingStepIdx(-1);
        }
        return;
      }

      const rawPhase = audioEngine.telemetry.lfoPhases[current.id] ?? 0;
      const p = wrap01(rawPhase + normalizePhaseOffset(current.phase));
      const bounds = getSeqStepBounds(current);
      const activeIdx = findActiveSeqStep(bounds, p);

      if (activeIdx !== lastPlayingRef.current) {
        lastPlayingRef.current = activeIdx;
        setPlayingStepIdx(activeIdx);
      }
    });
  }, []);

  const activeSteps = useMemo(
    () => lfo.stepSeqSteps.slice(0, activeLen),
    [lfo.stepSeqSteps, activeLen]
  );

  // Memoize custom-wave SVG path once for step cards so playback ticks do zero DSP recomputation
  const customStepSvgPath = useMemo(
    () => buildWaveformSvgPath('custom', 48, 18, 0, lfo.customNodes, 26, getSeqStepSeed(lfo.id, 0)),
    [lfo.customNodes, lfo.id]
  );

  const selectedStep = activeSteps[clampedSelectedIdx] ?? {
    waveform: 'sine' as WaveformType,
    duration: 1,
    morph: 0.25,
  };
  const nextStepIdx = (clampedSelectedIdx + 1) % activeLen;
  const nextStep = activeSteps[nextStepIdx] ?? selectedStep;
  const selectedWaveMeta = WAVEFORM_OPTIONS_MAP[selectedStep.waveform];
  const nextWaveMeta = WAVEFORM_OPTIONS_MAP[nextStep.waveform];

  const totalUnits = useMemo(
    () => activeSteps.reduce((acc, s) => acc + Math.max(0.25, s.duration || 1), 0),
    [activeSteps]
  );

  return (
    <div className="rounded-[4px] border border-[#3a414d] bg-[#13151a] p-4">
      {/* Header Control Bar */}
      <BayHeader
        title={
          <>
            <ListOrdered className="h-3.5 w-3.5 text-[#6BD4A8]" />
            <span>STEP SEQUENCER · LFO 0{lfo.id}</span>
          </>
        }
        leftExtra={
          <>
            <button
              type="button"
              aria-pressed={lfo.stepSeqEnabled}
              onClick={() => onToggleEnabled(lfo.id, !lfo.stepSeqEnabled)}
              data-tip-title="Step Sequencer Power"
              data-tip={
                lfo.stepSeqEnabled
                  ? 'Turn off Step Sequencer and return this LFO to its single waveform.'
                  : 'Turn on Step Sequencer to chain 2 to 16 different waveform shapes in a loop.'
              }
              className={`flex items-center gap-1.5 rounded-[2px] border px-2.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider transition-colors whitespace-nowrap ${
                lfo.stepSeqEnabled
                  ? 'border-[#6BD4A8]/75 bg-[#6BD4A8]/16 text-[#d2f9e7]'
                  : 'border-[#333842] bg-[#0e1014] text-[#838b98] hover:border-[#606878] hover:text-[#e5e8ee]'
              }`}
            >
              <Power className="h-2.5 w-2.5" />
              <span>{lfo.stepSeqEnabled ? 'SEQ ON' : 'SEQ OFF'}</span>
            </button>

            <span className="hidden md:inline font-mono text-[10px] tabular-nums text-[#7c8492]">
              {activeLen} steps · {totalUnits.toFixed(totalUnits % 1 === 0 ? 0 : 1)} units / cycle
            </span>
          </>
        }
        rightExtra={
          <>
            {/* Loop Length Stepper (2..16) */}
            <div
              className="flex items-center rounded-[2px] border border-[#303540] bg-[#0e1014]"
              role="group"
              aria-label="Sequence Step Length"
              data-tip-title="Sequence Length"
              data-tip="Set how many waveform steps (2 to 16) play in one full LFO cycle."
            >
              <span className="border-r border-white/[0.06] px-2 py-0.5 font-mono text-[9px] tracking-wider text-[#7f8795]">
                LEN
              </span>
              <button
                type="button"
                aria-label="Decrease sequence length"
                disabled={activeLen <= 2}
                onClick={() => onChangeLength(lfo.id, Math.max(2, activeLen - 1))}
                className="px-1.5 py-0.5 text-[#9aa2b0] transition-colors hover:text-white disabled:opacity-30"
              >
                <Minus className="h-3 w-3" />
              </button>
              <span className="min-w-[34px] text-center font-mono text-[10px] font-semibold tabular-nums text-[#eceff4]">
                {activeLen}ST
              </span>
              <button
                type="button"
                aria-label="Increase sequence length"
                disabled={activeLen >= 16}
                onClick={() => onChangeLength(lfo.id, Math.min(16, activeLen + 1))}
                className="px-1.5 py-0.5 text-[#9aa2b0] transition-colors hover:text-white disabled:opacity-30"
              >
                <Plus className="h-3 w-3" />
              </button>
            </div>

            {/* Quick Step Length Buttons */}
            <div className="hidden sm:flex items-center rounded-[2px] border border-[#2b303a] bg-[#0d0f13] p-[1px]">
              {QUICK_LENGTHS.map((len) => (
                <button
                  key={len}
                  type="button"
                  onClick={() => onChangeLength(lfo.id, len)}
                  data-tip-title={`${len}-Step Loop`}
                  data-tip={`Quickly set the sequencer loop length to ${len} steps.`}
                  className={`rounded-[1px] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tabular-nums transition-colors ${
                    activeLen === len
                      ? 'bg-[#2a313c] text-[#f3f5f8]'
                      : 'text-[#757d8b] hover:text-[#d5d9e0]'
                  }`}
                >
                  {len}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => onRandomiseSeq(lfo.id)}
              data-tip-title="Randomise Sequence"
              data-tip="Generate a fresh rhythmic pattern of waveforms, step lengths, and morph glides."
              className="flex items-center gap-1 rounded-[2px] border border-[#3e4552] bg-[#171a22] px-2 py-0.5 font-mono text-[10px] font-semibold text-[#cfd5de] transition-colors hover:border-[#aeb6c2] hover:text-white whitespace-nowrap"
            >
              <Dices className="h-3 w-3 text-[#aeb6c2]" />
              <span>RANDOMISE SEQ</span>
            </button>
          </>
        }
        closeTitle="Close Step Sequencer"
        onClose={onClose}
      />

      {/* Step Chain Grid (up to 16 loopable waveform steps) */}
      <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
        {activeSteps.map((step, idx) => {
          const isSelected = idx === clampedSelectedIdx;
          const isPlaying = lfo.stepSeqEnabled && idx === playingStepIdx;
          const meta = WAVEFORM_OPTIONS_MAP[step.waveform];
          const svgPath =
            step.waveform === 'custom'
              ? customStepSvgPath
              : getStaticWaveformSvgPath(step.waveform, 48, 18, 26, getSeqStepSeed(lfo.id, idx));
          const morphPct = Math.round((step.morph || 0) * 100);

          return (
            <button
              key={idx}
              type="button"
              onClick={() => setSelectedStepIdx(idx)}
              data-tip-title={`Step ${padStepNum(idx)} · ${meta?.label ?? 'Sine'}`}
              data-tip="Click to select this step and edit its waveform shape, relative duration, and morph glide."
              style={
                isPlaying
                  ? {
                      borderColor: lfo.accentHex,
                      boxShadow: `inset 0 0 12px ${lfo.accentHex}24`,
                    }
                  : undefined
              }
              className={`relative flex flex-col justify-between overflow-hidden rounded-[3px] border px-2 pt-1.5 pb-1.5 text-left transition-colors outline-none focus-visible:ring-1 focus-visible:ring-amber-400/80 ${
                isSelected
                  ? 'border-[#cfd6e0]/85 bg-[#222732] text-[#f3f5f8]'
                  : 'border-[#252a33] bg-[#0f1116] text-[#969da8] hover:border-[#4c5362] hover:text-[#e5e8ee]'
              }`}
            >
              {/* Top live playhead accent bar */}
              <span
                className="pointer-events-none absolute inset-x-0 top-0 h-[2px] transition-opacity"
                style={{
                  backgroundColor: isPlaying ? lfo.accentHex : isSelected ? '#cfd6e0' : 'transparent',
                  opacity: isPlaying ? 1 : isSelected ? 0.75 : 0,
                }}
              />

              {/* Step Index & Duration Weight */}
              <div className="flex w-full items-center justify-between gap-1 font-mono text-[9px] tabular-nums">
                <span
                  className="font-semibold"
                  style={{ color: isPlaying ? lfo.accentHex : isSelected ? '#f3f5f8' : '#7f8794' }}
                >
                  {padStepNum(idx)}
                </span>
                <span
                  className={`rounded-[1px] px-1 py-[0.5px] text-[8.5px] font-semibold ${
                    step.duration !== 1
                      ? 'bg-amber-500/15 text-amber-200'
                      : 'text-[#6c7380]'
                  }`}
                >
                  {formatDurationLabel(step.duration)}
                </span>
              </div>

              {/* Mini Waveform SVG Preview */}
              <div className="my-1.5 flex items-center justify-center">
                <svg viewBox="0 0 48 18" className="h-4 w-full overflow-visible">
                  <path
                    d={svgPath}
                    fill="none"
                    stroke={
                      isPlaying
                        ? lfo.accentHex
                        : isSelected
                          ? '#eceff4'
                          : lfo.stepSeqEnabled
                            ? '#9aa3b2'
                            : '#5f6775'
                    }
                    strokeWidth={isPlaying || isSelected ? 1.65 : 1.25}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </div>

              {/* Short Wave Label + Morph Glide Bar */}
              <div className="flex flex-col gap-1">
                <div className="flex items-center justify-between font-mono text-[8.5px]">
                  <span className="truncate font-semibold tracking-wider">
                    {meta?.shortLabel ?? 'SIN'}
                  </span>
                  <span className="tabular-nums text-[#727a88]">
                    {morphPct > 0 ? `M${morphPct}` : 'CUT'}
                  </span>
                </div>
                <div className="h-[2.5px] w-full overflow-hidden rounded-[1px] bg-[#1a1e26]">
                  <div
                    className="h-full transition-[width]"
                    style={{
                      width: `${morphPct}%`,
                      backgroundColor: isPlaying ? lfo.accentHex : '#6BD4A8',
                      opacity: morphPct > 0 ? 0.85 : 0,
                    }}
                  />
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Selected Step Inspector & Editor Strip */}
      <div className="mt-3.5 rounded-[3px] border border-[#2b303a] bg-[#0f1116] p-3">
        <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
            <span
              className="font-semibold tracking-[0.14em]"
              style={{ color: lfo.accentHex }}
            >
              STEP {padStepNum(clampedSelectedIdx)}
            </span>
            <span className="text-[#4a505b]" aria-hidden="true">
              /
            </span>
            <span className="font-sans text-xs font-medium text-[#eceff4]">
              {selectedWaveMeta?.label}
            </span>
            <span className="text-[#4a505b]" aria-hidden="true">
              →
            </span>
            <span className="text-[#8a92a0]">
              Morphs into STEP {padStepNum(nextStepIdx)} ({nextWaveMeta?.shortLabel})
            </span>
          </div>

          {!lfo.stepSeqEnabled && (
            <button
              type="button"
              onClick={() => onToggleEnabled(lfo.id, true)}
              className="rounded-[2px] border border-[#6BD4A8]/50 bg-[#6BD4A8]/12 px-2 py-0.5 font-mono text-[9.5px] font-semibold text-[#c9f7e2] transition-colors hover:bg-[#6BD4A8]/20 whitespace-nowrap"
            >
              ENGAGE SEQ ON LFO 0{lfo.id}
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-12 lg:items-center">
          {/* 12-Waveform Selector for Selected Step */}
          <div className="lg:col-span-7">
            <div className="mb-1.5 font-mono text-[9.5px] tracking-[0.12em] text-[#7f8795]">
              STEP {padStepNum(clampedSelectedIdx)} WAVEFORM SHAPE
            </div>
            <WaveformPickerGrid
              compact
              selectedWaveform={selectedStep.waveform}
              customNodes={lfo.customNodes}
              seed={getSeqStepSeed(lfo.id, clampedSelectedIdx)}
              accentHex={lfo.accentHex}
              disabled={bypassed}
              titlePrefix={`Step ${padStepNum(clampedSelectedIdx)}:`}
              onSelect={(w) => onUpdateStep(lfo.id, clampedSelectedIdx, { waveform: w.id })}
            />
          </div>

          {/* Per-Step Duration + Per-Step Morph Controls */}
          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.06] pt-3 lg:col-span-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-4">
            {/* Step Duration Selector */}
            <div className="flex flex-col gap-1.5">
              <span className="font-mono text-[9.5px] tracking-[0.12em] text-[#7f8795]">
                STEP DURATION
              </span>
              <div
                className="flex items-center gap-1"
                role="group"
                aria-label={`Step ${padStepNum(clampedSelectedIdx)} Duration`}
              >
                {SEQ_DURATION_OPTIONS.map((dur) => {
                  const isActiveDur = selectedStep.duration === dur;
                  return (
                    <button
                      key={dur}
                      type="button"
                      disabled={bypassed}
                      onClick={() =>
                        onUpdateStep(lfo.id, clampedSelectedIdx, { duration: dur })
                      }
                      data-tip-title={`Step Duration · ${formatDurationLabel(dur)}`}
                      data-tip={`Make Step ${padStepNum(clampedSelectedIdx)} take ${formatDurationLabel(dur)} relative time inside the loop.`}
                      className={`rounded-[2px] border px-2 py-1 font-mono text-[10px] font-semibold tabular-nums transition-colors ${
                        isActiveDur
                          ? 'border-amber-400/70 bg-amber-500/18 text-amber-100'
                          : 'border-[#2b303a] bg-[#14171d] text-[#88909e] hover:border-[#525a6a] hover:text-white'
                      }`}
                    >
                      {formatDurationLabel(dur)}
                    </button>
                  );
                })}
              </div>
              <span className="font-mono text-[9px] tabular-nums text-[#6d7583]">
                {Math.round((Math.max(0.25, selectedStep.duration) / totalUnits) * 100)}% of loop
              </span>
            </div>

            {/* Per-Step Morph Glide Knob */}
            <div className="flex items-center gap-3">
              <RotaryKnob
                label="Step Morph"
                value={selectedStep.morph}
                defaultValue={0.25}
                displayValue={
                  selectedStep.morph <= 0.01
                    ? 'Cut'
                    : `${Math.round(selectedStep.morph * 100)}%`
                }
                size="sm"
                disabled={bypassed}
                tooltipTitle="Step Morph Glide"
                tooltip="Controls how smoothly this step's waveform glides into the next step. Set to 0% (Cut) for an instant switch."
                onChange={(v) =>
                  onUpdateStep(
                    lfo.id,
                    clampedSelectedIdx,
                    { morph: Number(v.toFixed(2)) },
                    `lfo:${lfo.id}:seqStep:${clampedSelectedIdx}:morph`
                  )
                }
                onGestureStart={() =>
                  onBeginGesture?.(
                    `LFO 0${lfo.id} Step ${padStepNum(clampedSelectedIdx)} Morph`
                  )
                }
                onGestureEnd={onEndGesture}
              />

              <button
                type="button"
                disabled={bypassed}
                onClick={() => onApplyMorphAll(lfo.id, selectedStep.morph)}
                data-tip-title="Apply Morph to All Steps"
                data-tip="Copy this step's morph glide amount to every step in the sequence."
                className="rounded-[2px] border border-[#303540] bg-[#161920] px-2 py-1 font-mono text-[9px] font-semibold tracking-wider text-[#aeb6c2] transition-colors hover:border-[#8e96a3] hover:text-white disabled:opacity-35 whitespace-nowrap"
              >
                APPLY ALL
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
