import React, { useEffect, useMemo, useRef } from 'react';
import { Blend, Equal, ExternalLink } from 'lucide-react';
import type { LfoSlot } from '../types/plugin';
import { audioEngine } from '../engine/AudioEngine';
import { buildWaveformSvgPath, WAVEFORM_OPTIONS_MAP } from '../engine/waveforms';
import { getLfoSeed } from '../utils/lfo';
import { clamp } from '../utils/math';
import { BayHeader } from './BayHeader';
import { RotaryKnob, type AssignedLfoBadge } from './RotaryKnob';
import { useMidiLearn } from '../context/MidiLearnContext';

interface ChannelCrossfadeBayProps {
  lfo: LfoSlot;
  allLfos: LfoSlot[];
  bypassed?: boolean;
  onSelectSourceChannel: (lfoId: number, sourceId: number | null) => void;
  onUpdateCrossfadeAmount: (lfoId: number, amount: number) => void;
  onJumpToLfo: (lfoId: number) => void;
  onClose: () => void;
  assignedXfadeLfos?: AssignedLfoBadge[];
  isDropCandidate?: boolean;
  hoveredParamId?: string | null;
  learnActive?: boolean;
  onLearnCapture?: (paramId: string) => void;
  onClearModulation?: (lfoId: number) => void;
  onBeginGesture?: (label: string) => void;
  onEndGesture?: () => void;
}

function formatXfadeDisplay(amount: number, primaryId: number, sourceId: number | null): string {
  if (sourceId === null) return 'OFF';
  const pct = Math.round(amount * 100);
  if (pct <= 0) return `100% L${primaryId}`;
  if (pct >= 100) return `100% L${sourceId}`;
  return `${100 - pct} / ${pct}`;
}

export const ChannelCrossfadeBay: React.FC<ChannelCrossfadeBayProps> = ({
  lfo,
  allLfos,
  bypassed = false,
  onSelectSourceChannel,
  onUpdateCrossfadeAmount,
  onJumpToLfo,
  onClose,
  assignedXfadeLfos = [],
  isDropCandidate = false,
  hoveredParamId = null,
  learnActive = false,
  onLearnCapture,
  onClearModulation,
  onBeginGesture,
  onEndGesture,
}) => {
  const midi = useMidiLearn();
  const trackRef = useRef<HTMLDivElement | null>(null);
  const needleRef = useRef<HTMLDivElement | null>(null);
  const draggingTrackRef = useRef(false);
  const lfoRef = useRef(lfo);

  useEffect(() => {
    lfoRef.current = lfo;
  }, [lfo]);

  const xfadeParamId = `lfo.${lfo.id}.xfade`;
  const sourceLfo =
    lfo.crossfadeSourceId !== null && lfo.crossfadeSourceId !== lfo.id
      ? allLfos.find((c) => c.id === lfo.crossfadeSourceId) ?? null
      : null;

  const otherLfos = allLfos.filter((c) => c.id !== lfo.id);

  useEffect(() => {
    return audioEngine.subscribe(() => {
      const current = lfoRef.current;
      const liveAmt =
        audioEngine.telemetry.effectiveParams[`lfo.${current.id}.xfade`] ??
        current.crossfadeAmount;
      if (needleRef.current) {
        needleRef.current.style.left = `${(clamp(liveAmt, 0, 1) * 100).toFixed(1)}%`;
      }
    });
  }, []);

  const primaryWaveInfo = WAVEFORM_OPTIONS_MAP[lfo.waveform];
  const sourceWaveInfo = sourceLfo ? WAVEFORM_OPTIONS_MAP[sourceLfo.waveform] : null;

  const primaryPath = useMemo(
    () =>
      buildWaveformSvgPath(
        lfo.waveform,
        60,
        22,
        lfo.phase,
        lfo.customNodes,
        36,
        getLfoSeed(lfo.id),
        lfo.warpNodes
      ),
    [lfo.waveform, lfo.phase, lfo.customNodes, lfo.id, lfo.warpNodes]
  );

  const sourcePath = useMemo(
    () =>
      sourceLfo
        ? buildWaveformSvgPath(
            sourceLfo.waveform,
            60,
            22,
            sourceLfo.phase,
            sourceLfo.customNodes,
            36,
            getLfoSeed(sourceLfo.id),
            sourceLfo.warpNodes
          )
        : null,
    [
      sourceLfo?.waveform,
      sourceLfo?.phase,
      sourceLfo?.customNodes,
      sourceLfo?.id,
      sourceLfo?.warpNodes,
    ]
  );

  const updateFromPointer = (clientX: number) => {
    const el = trackRef.current;
    if (!el || !sourceLfo) return;
    const rect = el.getBoundingClientRect();
    const norm = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    onUpdateCrossfadeAmount(lfo.id, Number(norm.toFixed(3)));
  };

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (bypassed || !sourceLfo) return;
    if (midi?.midiLearnActive) {
      e.preventDefault();
      e.stopPropagation();
      midi.armControl(xfadeParamId, `LFO 0${lfo.id} Channel Crossfade`);
      return;
    }
    if (learnActive && onLearnCapture) {
      e.preventDefault();
      e.stopPropagation();
      onLearnCapture(xfadeParamId);
      return;
    }
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    draggingTrackRef.current = true;
    onBeginGesture?.(`LFO 0${lfo.id} Channel Crossfade`);
    updateFromPointer(e.clientX);
  };

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingTrackRef.current) return;
    updateFromPointer(e.clientX);
  };

  const handleTrackPointerUp = () => {
    if (!draggingTrackRef.current) return;
    draggingTrackRef.current = false;
    onEndGesture?.();
  };

  const isSliderMidiArmed = midi?.midiLearnActive && midi.armedControl?.controlId === xfadeParamId;

  return (
    <div className="rounded-[4px] border border-[#3a414d] bg-[#13151a] p-4">
      <BayHeader
        title={
          <>
            <Blend className="h-3.5 w-3.5 text-[#8BB8D6]" />
            <span>CHANNEL CROSSFADE (LFO BLEND)</span>
          </>
        }
        subtitle={`Layer a second LFO channel into LFO 0${lfo.id} for compound modulation textures`}
        closeTitle="Close Channel Crossfade Controls"
        onClose={onClose}
        className="mb-3 pb-2"
      />

      {/* Secondary Channel Selector Strip */}
      <div className="mb-3.5 flex flex-wrap items-center gap-1.5">
        <span className="mr-1 font-mono text-[10px] font-semibold tracking-wider text-[#8d95a3] whitespace-nowrap">
          BLEND SOURCE:
        </span>
        <button
          type="button"
          onClick={() => onSelectSourceChannel(lfo.id, null)}
          data-tip-title="Disable Channel Crossfade"
          data-tip={`Output only LFO 0${lfo.id} with no second LFO blended in.`}
          className={`rounded-[2px] border px-2.5 py-1 font-mono text-[10px] font-semibold transition-colors whitespace-nowrap ${
            sourceLfo === null
              ? 'border-[#aeb6c2]/80 bg-[#232730] text-[#f3f5f8]'
              : 'border-[#272b34] bg-[#0e1014] text-[#7c838f] hover:border-[#4b5260] hover:text-[#d5d9e0]'
          }`}
        >
          OFF
        </button>
        {otherLfos.map((cand) => {
          const isSelected = sourceLfo?.id === cand.id;
          const rateTxt = cand.syncMode ? cand.syncDivision : `${cand.rateHz.toFixed(1)}Hz`;
          return (
            <button
              key={cand.id}
              type="button"
              onClick={() => onSelectSourceChannel(lfo.id, cand.id)}
              data-tip-title={`Blend with LFO 0${cand.id}`}
              data-tip={`Mix LFO 0${cand.id}'s live output into LFO 0${lfo.id} to build complex compound curves.`}
              style={
                isSelected
                  ? {
                      borderColor: cand.accentHex,
                      backgroundColor: `${cand.accentHex}1c`,
                      color: '#f3f5f8',
                    }
                  : undefined
              }
              className={`flex items-center gap-1.5 rounded-[2px] border px-2.5 py-1 font-mono text-[10px] font-semibold transition-colors whitespace-nowrap ${
                isSelected
                  ? ''
                  : 'border-[#2a2f38] bg-[#0e1014] text-[#969da8] hover:border-[#555e6e] hover:text-[#e5e8ee]'
              }`}
            >
              <span
                className="inline-block h-2 w-1 rounded-[1px]"
                style={{ backgroundColor: cand.accentHex }}
              />
              <span>LFO 0{cand.id}</span>
              <span className="text-[9px] font-normal text-[#808896]">{rateTxt}</span>
            </button>
          );
        })}
      </div>

      {/* Main A <-> B Crossfade Mixer Row */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        {/* Primary Channel Card */}
        <div className="relative flex min-w-[168px] flex-1 items-center justify-between gap-3 rounded-[3px] border border-[#3a414d] bg-[#161921] px-3 py-2">
          <div
            className="absolute inset-x-0 top-0 h-[2px] rounded-t-[3px]"
            style={{ backgroundColor: lfo.accentHex }}
          />
          <div className="flex flex-col">
            <span
              className="font-mono text-[10px] font-semibold tracking-[0.14em]"
              style={{ color: lfo.accentHex }}
            >
              PRIMARY · LFO 0{lfo.id}
            </span>
            <span className="mt-0.5 text-xs font-medium text-[#eceff4]">
              {primaryWaveInfo?.label} ·{' '}
              <span className="font-mono text-[11px] text-[#a7afb9]">
                {lfo.syncMode ? lfo.syncDivision : `${lfo.rateHz.toFixed(2)} Hz`}
              </span>
            </span>
          </div>
          <svg viewBox="0 0 60 22" className="h-6 w-14 shrink-0 overflow-visible">
            <path
              d={primaryPath}
              fill="none"
              stroke={lfo.accentHex}
              strokeWidth={1.7}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>

        {/* Center Crossfade Machined Knob + Interactive Horizontal Crossfade Fader */}
        <div className="flex flex-wrap items-center justify-center gap-4">
          <RotaryKnob
            paramId={xfadeParamId}
            midiLabel={`LFO 0${lfo.id} Channel Crossfade`}
            label="Crossfade"
            value={sourceLfo ? lfo.crossfadeAmount : 0}
            defaultValue={0.5}
            displayValue={formatXfadeDisplay(lfo.crossfadeAmount, lfo.id, sourceLfo?.id ?? null)}
            size="sm"
            disabled={bypassed || sourceLfo === null}
            tooltipTitle="Channel Crossfade Mix"
            tooltip="Blends between the primary LFO (left) and the layered blend LFO (right)."
            assignedLfos={assignedXfadeLfos}
            isDropCandidate={isDropCandidate && sourceLfo !== null}
            isDropHovered={hoveredParamId === xfadeParamId}
            learnActive={learnActive && sourceLfo !== null}
            onChange={(v) => onUpdateCrossfadeAmount(lfo.id, Number(v.toFixed(3)))}
            onGestureStart={() => onBeginGesture?.(`LFO 0${lfo.id} Channel Crossfade`)}
            onGestureEnd={onEndGesture}
            onLearnCapture={onLearnCapture}
            onClearModulation={onClearModulation}
          />

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2 font-mono text-[9px] tracking-wider">
              <span style={{ color: lfo.accentHex }}>LFO 0{lfo.id}</span>
              <button
                type="button"
                disabled={bypassed || !sourceLfo}
                onClick={() => onUpdateCrossfadeAmount(lfo.id, 0.5)}
                data-tip-title="Equal 50/50 Blend"
                data-tip="Snap the crossfade slider to an equal 50/50 mix of both LFOs."
                className="flex items-center gap-0.5 rounded-[2px] border border-[#303540] bg-[#161920] px-1.5 py-[1px] text-[8.5px] text-[#aeb6c2] transition-colors hover:border-[#8e96a3] hover:text-white disabled:opacity-35"
              >
                <Equal className="h-2.5 w-2.5" />
                <span>50/50</span>
              </button>
              <span style={{ color: sourceLfo ? sourceLfo.accentHex : '#646c78' }}>
                {sourceLfo ? `LFO 0${sourceLfo.id}` : 'NONE'}
              </span>
            </div>

            {/* Interactive Hardware Crossfade Fader Track */}
            <div
              ref={trackRef}
              role="slider"
              aria-label={`LFO 0${lfo.id} Channel Crossfade`}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round((sourceLfo ? lfo.crossfadeAmount : 0) * 100)}
              data-tip-title="Crossfade Fader"
              data-tip="Drag left or right to mix between the two LFO channels."
              onPointerDown={handleTrackPointerDown}
              onPointerMove={handleTrackPointerMove}
              onPointerUp={handleTrackPointerUp}
              onPointerCancel={handleTrackPointerUp}
              className={`relative h-3.5 w-36 rounded-[2px] border bg-[#0b0d11] transition-colors touch-none ${
                sourceLfo && !bypassed ? 'cursor-ew-resize' : 'cursor-not-allowed opacity-45'
              } ${
                isSliderMidiArmed
                  ? 'border-[#5ec9e6] ring-1 ring-[#5ec9e6]/70'
                  : 'border-white/12 hover:border-white/25'
              }`}
            >
              {/* Center detent mark */}
              <div className="pointer-events-none absolute left-1/2 top-0 bottom-0 w-[1px] bg-white/15" />

              {/* Left (Primary) and Right (Secondary) fill gradients */}
              {sourceLfo && (
                <>
                  <div
                    className="pointer-events-none absolute inset-y-0 left-0 rounded-l-[1px] opacity-35"
                    style={{
                      width: `${((1 - lfo.crossfadeAmount) * 100).toFixed(1)}%`,
                      backgroundColor: lfo.accentHex,
                    }}
                  />
                  <div
                    className="pointer-events-none absolute inset-y-0 right-0 rounded-r-[1px] opacity-40"
                    style={{
                      width: `${(lfo.crossfadeAmount * 100).toFixed(1)}%`,
                      backgroundColor: sourceLfo.accentHex,
                    }}
                  />
                </>
              )}

              {/* Machined Fader Cap */}
              <div
                ref={needleRef}
                style={{
                  left: `${((sourceLfo ? lfo.crossfadeAmount : 0) * 100).toFixed(1)}%`,
                  borderColor: sourceLfo ? sourceLfo.accentHex : '#646c78',
                }}
                className="pointer-events-none absolute top-1/2 h-4 w-2 -translate-x-1/2 -translate-y-1/2 rounded-[1px] border bg-[#e2e7ef] shadow-[0_1px_5px_rgba(0,0,0,0.85)]"
              />
            </div>

            <span className="font-mono text-[9px] text-[#6d7480]">
              {sourceLfo
                ? 'Drag fader · MIDI & Mod Target'
                : 'Select a blend channel above'}
            </span>
          </div>
        </div>

        {/* Secondary Blend Channel Card */}
        <div
          className={`relative flex min-w-[168px] flex-1 items-center justify-between gap-3 rounded-[3px] border px-3 py-2 ${
            sourceLfo
              ? 'border-[#3a414d] bg-[#161921]'
              : 'border-dashed border-[#2c313b] bg-[#0e1014]'
          }`}
        >
          <div
            className="absolute inset-x-0 top-0 h-[2px] rounded-t-[3px]"
            style={{
              backgroundColor: sourceLfo ? sourceLfo.accentHex : '#4b5260',
              opacity: sourceLfo ? 1 : 0.3,
            }}
          />

          {sourceLfo ? (
            <>
              <div className="flex flex-col">
                <div className="flex items-center gap-1.5">
                  <span
                    className="font-mono text-[10px] font-semibold tracking-[0.14em]"
                    style={{ color: sourceLfo.accentHex }}
                  >
                    LAYER · LFO 0{sourceLfo.id}
                  </span>
                  <button
                    type="button"
                    onClick={() => onJumpToLfo(sourceLfo.id)}
                    data-tip-title={`Edit LFO 0${sourceLfo.id}`}
                    data-tip={`Switch the main workspace to edit the layered blend source LFO 0${sourceLfo.id}.`}
                    className="rounded-[2px] p-0.5 text-[#8d95a3] transition-colors hover:bg-white/10 hover:text-white"
                  >
                    <ExternalLink className="h-2.5 w-2.5" />
                  </button>
                </div>
                <span className="mt-0.5 text-xs font-medium text-[#eceff4]">
                  {sourceWaveInfo?.label} ·{' '}
                  <span className="font-mono text-[11px] text-[#a7afb9]">
                    {sourceLfo.syncMode
                      ? sourceLfo.syncDivision
                      : `${sourceLfo.rateHz.toFixed(2)} Hz`}
                  </span>
                </span>
              </div>
              {sourcePath && (
                <svg viewBox="0 0 60 22" className="h-6 w-14 shrink-0 overflow-visible">
                  <path
                    d={sourcePath}
                    fill="none"
                    stroke={sourceLfo.accentHex}
                    strokeWidth={1.7}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              )}
            </>
          ) : (
            <div className="flex flex-col py-0.5">
              <span className="font-mono text-[10px] font-semibold tracking-[0.14em] text-[#7c838f]">
                LAYER · NONE
              </span>
              <span className="mt-0.5 text-xs text-[#68707d]">
                Pick any LFO above to blend
              </span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
