import React, { useEffect, useMemo, useRef } from 'react';
import { ArrowLeftRight, Copy } from 'lucide-react';
import type { LfoSlot } from '../types/plugin';
import { audioEngine } from '../engine/AudioEngine';
import { buildWaveformSvgPath, WAVEFORM_OPTIONS_MAP } from '../engine/waveforms';
import { getLfoMorphSeed, getLfoSeed } from '../utils/lfo';
import { clamp } from '../utils/math';
import { BayHeader } from './BayHeader';
import { RotaryKnob, type AssignedLfoBadge } from './RotaryKnob';

interface MorphControlBayProps {
  lfo: LfoSlot;
  bypassed?: boolean;
  editingShapeSlot: 'A' | 'B';
  onEditingShapeSlotChange: (slot: 'A' | 'B') => void;
  onUpdateMorph: (lfoId: number, morph: number) => void;
  onCopyAToB: (lfoId: number) => void;
  onSwapAB: (lfoId: number) => void;
  onClose: () => void;
  assignedMorphLfos?: AssignedLfoBadge[];
  isDropCandidate?: boolean;
  hoveredParamId?: string | null;
  learnActive?: boolean;
  onLearnCapture?: (paramId: string) => void;
  onClearModulation?: (lfoId: number) => void;
  onBeginGesture?: (label: string) => void;
  onEndGesture?: () => void;
}

function formatMorphDisplay(morph: number): string {
  const pct = Math.round(morph * 100);
  if (pct <= 0) return '100% A';
  if (pct >= 100) return '100% B';
  return `${100 - pct}A · ${pct}B`;
}

export const MorphControlBay: React.FC<MorphControlBayProps> = ({
  lfo,
  bypassed = false,
  editingShapeSlot,
  onEditingShapeSlotChange,
  onUpdateMorph,
  onCopyAToB,
  onSwapAB,
  onClose,
  assignedMorphLfos = [],
  isDropCandidate = false,
  hoveredParamId = null,
  learnActive = false,
  onLearnCapture,
  onClearModulation,
  onBeginGesture,
  onEndGesture,
}) => {
  const morphBarDotRef = useRef<HTMLDivElement | null>(null);
  const lfoRef = useRef(lfo);

  useEffect(() => {
    lfoRef.current = lfo;
  }, [lfo]);

  useEffect(() => {
    return audioEngine.subscribe(() => {
      const current = lfoRef.current;
      const liveMorph =
        audioEngine.telemetry.effectiveParams[`lfo.${current.id}.morph`] ?? current.morph;
      if (morphBarDotRef.current) {
        morphBarDotRef.current.style.left = `${(clamp(liveMorph, 0, 1) * 100).toFixed(1)}%`;
      }
    });
  }, []);

  const morphParamId = `lfo.${lfo.id}.morph`;
  const waveInfoA = WAVEFORM_OPTIONS_MAP[lfo.waveform];
  const waveInfoB = WAVEFORM_OPTIONS_MAP[lfo.morphTarget.waveform];

  const previewPathA = useMemo(
    () =>
      buildWaveformSvgPath(
        lfo.waveform,
        60,
        22,
        0,
        lfo.customNodes,
        36,
        getLfoSeed(lfo.id),
        lfo.warpNodes
      ),
    [lfo.waveform, lfo.customNodes, lfo.id, lfo.warpNodes]
  );

  const previewPathB = useMemo(
    () =>
      buildWaveformSvgPath(
        lfo.morphTarget.waveform,
        60,
        22,
        0,
        lfo.morphTarget.customNodes,
        36,
        getLfoMorphSeed(lfo.id),
        lfo.morphTarget.warpNodes
      ),
    [
      lfo.morphTarget.waveform,
      lfo.morphTarget.customNodes,
      lfo.id,
      lfo.morphTarget.warpNodes,
    ]
  );

  return (
    <div className="rounded-[4px] border border-[#3a414d] bg-[#13151a] p-4">
      <BayHeader
        title="SHAPE MORPH (A ↔ B)"
        subtitle={`LFO 0${lfo.id} Crossfade & Dual Waveform Slots`}
        closeTitle="Close Morph Controls"
        onClose={onClose}
        className="mb-3 pb-2"
      />

      <div className="flex flex-wrap items-center justify-between gap-4">
        {/* Saved Shape A Slot */}
        <button
          type="button"
          onClick={() => onEditingShapeSlotChange('A')}
          data-tip-title="Edit Shape A"
          data-tip="Select Shape A so waveform buttons and curve pointers edit the starting shape of the morph."
          className={`relative flex min-w-[168px] flex-1 items-center justify-between gap-3 rounded-[3px] border px-3 py-2 text-left transition-colors ${
            editingShapeSlot === 'A'
              ? 'border-[#aeb6c2]/80 bg-[#1e222b] text-[#f3f5f8]'
              : 'border-[#272b34] bg-[#0e1014] text-[#8e95a3] hover:border-[#4b5260] hover:text-[#d5d9e0]'
          }`}
        >
          <div
            className="absolute inset-x-0 top-0 h-[2px] rounded-t-[3px]"
            style={{
              backgroundColor: lfo.accentHex,
              opacity: editingShapeSlot === 'A' ? 1 : 0.25,
            }}
          />
          <div className="flex flex-col">
            <span className="font-mono text-[10px] font-semibold tracking-[0.14em] text-[#aeb6c2]">
              SHAPE A {editingShapeSlot === 'A' ? '· EDIT' : ''}
            </span>
            <span className="mt-0.5 text-xs font-medium text-[#eceff4]">
              {waveInfoA?.label}
              {lfo.waveform !== 'custom' && lfo.warpNodes.length > 0
                ? ` (${lfo.warpNodes.length}pt)`
                : ''}
            </span>
          </div>
          <svg viewBox="0 0 60 22" className="h-6 w-14 shrink-0 overflow-visible">
            <path
              d={previewPathA}
              fill="none"
              stroke={editingShapeSlot === 'A' ? lfo.accentHex : '#7f8794'}
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>

        {/* Center Morph Controls: Copy/Swap + Automation-Friendly Morph Dial + Live Crossfade Track */}
        <div className="flex flex-wrap items-center justify-center gap-4">
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              onClick={() => onCopyAToB(lfo.id)}
              data-tip-title="Copy Shape A → B"
              data-tip="Duplicate Shape A (including custom sculpt pointers) into Shape B as a starting point."
              className="flex items-center justify-center gap-1 rounded-[2px] border border-[#343a46] bg-[#171a21] px-2 py-1 font-mono text-[10px] text-[#c7ccd4] transition-colors hover:border-[#8e96a3] hover:text-white whitespace-nowrap"
            >
              <Copy className="h-2.5 w-2.5" />
              <span>Save A → B</span>
            </button>
            <button
              type="button"
              onClick={() => onSwapAB(lfo.id)}
              data-tip-title="Swap Shapes A ↔ B"
              data-tip="Exchange Shape A and Shape B while keeping your current Morph blend position."
              className="flex items-center justify-center gap-1 rounded-[2px] border border-[#343a46] bg-[#171a21] px-2 py-1 font-mono text-[10px] text-[#c7ccd4] transition-colors hover:border-[#8e96a3] hover:text-white whitespace-nowrap"
            >
              <ArrowLeftRight className="h-2.5 w-2.5" />
              <span>Swap A ↔ B</span>
            </button>
          </div>

          <div className="flex items-center gap-3">
            <RotaryKnob
              paramId={morphParamId}
              midiLabel={`LFO 0${lfo.id} Shape Morph`}
              label="Morph"
              value={lfo.morph}
              defaultValue={0}
              displayValue={formatMorphDisplay(lfo.morph)}
              size="sm"
              disabled={bypassed}
              tooltipTitle="Shape Morph Blend"
              tooltip="Smoothly transforms the LFO waveform from Shape A (0%) to Shape B (100%). Can also be modulated by another LFO."
              assignedLfos={assignedMorphLfos}
              isDropCandidate={isDropCandidate}
              isDropHovered={hoveredParamId === morphParamId}
              learnActive={learnActive}
              onChange={(v) => onUpdateMorph(lfo.id, Number(v.toFixed(3)))}
              onGestureStart={() => onBeginGesture?.(`LFO 0${lfo.id} Shape Morph`)}
              onGestureEnd={onEndGesture}
              onLearnCapture={onLearnCapture}
              onClearModulation={onClearModulation}
            />

            <div className="hidden sm:flex flex-col gap-1.5">
              <div className="flex items-center justify-between font-mono text-[9px] tracking-wider text-[#828996]">
                <span>A</span>
                <span>CROSSFADE</span>
                <span>B</span>
              </div>
              <div className="relative h-2 w-28 rounded-[2px] border border-white/10 bg-[#0b0d11]">
                <div
                  className="absolute inset-y-0 left-0 rounded-l-[1px] opacity-35"
                  style={{
                    width: `${(lfo.morph * 100).toFixed(1)}%`,
                    backgroundColor: lfo.accentHex,
                  }}
                />
                <div
                  ref={morphBarDotRef}
                  style={{
                    left: `${(lfo.morph * 100).toFixed(1)}%`,
                    backgroundColor: lfo.accentHex,
                  }}
                  className="absolute top-1/2 h-3 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-[1px] shadow-[0_0_6px_rgba(255,255,255,0.45)]"
                />
              </div>
              <span className="font-mono text-[9px] text-[#6d7480]">
                Automatable · Mod Target
              </span>
            </div>
          </div>
        </div>

        {/* Saved Shape B Slot */}
        <button
          type="button"
          onClick={() => onEditingShapeSlotChange('B')}
          data-tip-title="Edit Shape B"
          data-tip="Select Shape B so waveform buttons and curve pointers edit the destination shape of the morph."
          className={`relative flex min-w-[168px] flex-1 items-center justify-between gap-3 rounded-[3px] border px-3 py-2 text-left transition-colors ${
            editingShapeSlot === 'B'
              ? 'border-[#d8e3ef]/80 bg-[#1e222b] text-[#f3f5f8]'
              : 'border-[#272b34] bg-[#0e1014] text-[#8e95a3] hover:border-[#4b5260] hover:text-[#d5d9e0]'
          }`}
        >
          <div
            className="absolute inset-x-0 top-0 h-[2px] rounded-t-[3px]"
            style={{
              backgroundColor: '#d8e3ef',
              opacity: editingShapeSlot === 'B' ? 1 : 0.25,
            }}
          />
          <div className="flex flex-col">
            <span className="font-mono text-[10px] font-semibold tracking-[0.14em] text-[#aeb6c2]">
              SHAPE B {editingShapeSlot === 'B' ? '· EDIT' : ''}
            </span>
            <span className="mt-0.5 text-xs font-medium text-[#eceff4]">
              {waveInfoB?.label}
              {lfo.morphTarget.waveform !== 'custom' && lfo.morphTarget.warpNodes.length > 0
                ? ` (${lfo.morphTarget.warpNodes.length}pt)`
                : ''}
            </span>
          </div>
          <svg viewBox="0 0 60 22" className="h-6 w-14 shrink-0 overflow-visible">
            <path
              d={previewPathB}
              fill="none"
              stroke={editingShapeSlot === 'B' ? '#d8e3ef' : '#7f8794'}
              strokeWidth={1.6}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>
    </div>
  );
};
