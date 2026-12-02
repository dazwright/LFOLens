import React, { useEffect, useMemo, useRef } from 'react';
import { ArrowRight, ExternalLink, Power, Waves } from 'lucide-react';
import type { CrossModRouting, CrossModTarget, LfoSlot } from '../types/plugin';
import { audioEngine } from '../engine/AudioEngine';
import { buildWaveformSvgPath, divisionToHz, WAVEFORM_OPTIONS_MAP } from '../engine/waveforms';
import { getLfoSeed } from '../utils/lfo';
import { clamp } from '../utils/math';
import { BayHeader } from './BayHeader';
import { RotaryKnob } from './RotaryKnob';

interface CrossModBayProps {
  crossMod: CrossModRouting;
  lfos: LfoSlot[];
  bpm: number;
  bypassed?: boolean;
  onUpdateCrossMod: (
    patch: Partial<CrossModRouting>,
    historyLabel?: string,
    coalesceKey?: string
  ) => void;
  onEnableLfo: (lfoId: number) => void;
  onJumpToLfo: (lfoId: number) => void;
  onClose: () => void;
  onBeginGesture?: (label: string) => void;
  onEndGesture?: () => void;
}

const TARGET_MODES: Array<{ id: CrossModTarget; label: string; sub: string }> = [
  { id: 'rate', label: 'RATE (FM)', sub: 'Frequency Mod' },
  { id: 'depth', label: 'DEPTH (AM)', sub: 'Amplitude Mod' },
  { id: 'both', label: 'RATE + DEPTH', sub: 'Dual FM / AM' },
];

export const CrossModBay: React.FC<CrossModBayProps> = ({
  crossMod,
  lfos,
  bpm,
  bypassed = false,
  onUpdateCrossMod,
  onEnableLfo,
  onJumpToLfo,
  onClose,
  onBeginGesture,
  onEndGesture,
}) => {
  const sourceLfo = lfos.find((l) => l.id === crossMod.sourceLfoId) ?? lfos[0];
  const targetLfo = lfos.find((l) => l.id === crossMod.targetLfoId) ?? lfos[1] ?? lfos[0];

  const liveRateReadoutRef = useRef<HTMLSpanElement | null>(null);
  const liveDepthReadoutRef = useRef<HTMLSpanElement | null>(null);
  const liveFmBarRef = useRef<HTMLDivElement | null>(null);
  const liveAmBarRef = useRef<HTMLDivElement | null>(null);

  const stateRef = useRef({ crossMod, targetLfo, bpm, bypassed });
  useEffect(() => {
    stateRef.current = { crossMod, targetLfo, bpm, bypassed };
  }, [crossMod, targetLfo, bpm, bypassed]);

  // 60fps direct-DOM live FM Rate & AM Depth telemetry readout (zero React re-renders)
  useEffect(() => {
    return audioEngine.subscribe(() => {
      const { crossMod: xm, targetLfo: tgt, bpm: curBpm, bypassed: isByp } = stateRef.current;
      const baseHz = tgt.syncMode ? divisionToHz(tgt.syncDivision, curBpm) : tgt.rateHz;
      const rateMult =
        xm.enabled && !isByp ? (audioEngine.telemetry.lfoCrossModRateFactor[tgt.id] ?? 1) : 1;
      const depthMult =
        xm.enabled && !isByp ? (audioEngine.telemetry.lfoCrossModDepthFactor[tgt.id] ?? 1) : 1;

      const liveHz = baseHz * rateMult;
      const liveDepthPct = Math.round(tgt.depth * depthMult * 100);

      if (liveRateReadoutRef.current) {
        liveRateReadoutRef.current.textContent = `${liveHz.toFixed(2)} Hz (×${rateMult.toFixed(2)})`;
      }
      if (liveDepthReadoutRef.current) {
        liveDepthReadoutRef.current.textContent = `${liveDepthPct >= 0 ? '+' : ''}${liveDepthPct}%`;
      }
      if (liveFmBarRef.current) {
        // Map log2(rateMult) from [-3..+3] octaves onto 0..100% bar position
        const norm = clamp((Math.log2(Math.max(0.125, rateMult)) + 3) / 6, 0, 1);
        liveFmBarRef.current.style.left = `${(norm * 100).toFixed(1)}%`;
      }
      if (liveAmBarRef.current) {
        const norm = clamp(depthMult / 2, 0, 1);
        liveAmBarRef.current.style.width = `${(norm * 100).toFixed(1)}%`;
      }
    });
  }, []);

  const srcWaveMeta = WAVEFORM_OPTIONS_MAP[sourceLfo.waveform];
  const tgtWaveMeta = WAVEFORM_OPTIONS_MAP[targetLfo.waveform];

  const srcPath = useMemo(
    () =>
      buildWaveformSvgPath(
        sourceLfo.waveform,
        60,
        20,
        sourceLfo.phase,
        sourceLfo.customNodes,
        34,
        getLfoSeed(sourceLfo.id),
        sourceLfo.warpNodes
      ),
    [
      sourceLfo.waveform,
      sourceLfo.phase,
      sourceLfo.customNodes,
      sourceLfo.id,
      sourceLfo.warpNodes,
    ]
  );

  const tgtPath = useMemo(
    () =>
      buildWaveformSvgPath(
        targetLfo.waveform,
        60,
        20,
        targetLfo.phase,
        targetLfo.customNodes,
        34,
        getLfoSeed(targetLfo.id),
        targetLfo.warpNodes
      ),
    [
      targetLfo.waveform,
      targetLfo.phase,
      targetLfo.customNodes,
      targetLfo.id,
      targetLfo.warpNodes,
    ]
  );

  const rateActive = crossMod.targetParam === 'rate' || crossMod.targetParam === 'both';
  const depthActive = crossMod.targetParam === 'depth' || crossMod.targetParam === 'both';

  const handleSelectSource = (id: number) => {
    if (id === crossMod.targetLfoId) {
      // Swap cleanly if clicking the current target
      onUpdateCrossMod(
        { sourceLfoId: id, targetLfoId: crossMod.sourceLfoId },
        `Cross-Mod: LFO 0${id} → LFO 0${crossMod.sourceLfoId}`
      );
      return;
    }
    onUpdateCrossMod({ sourceLfoId: id }, `Cross-Mod Source: LFO 0${id}`);
  };

  const handleSelectTarget = (id: number) => {
    if (id === crossMod.sourceLfoId) {
      onUpdateCrossMod(
        { sourceLfoId: crossMod.targetLfoId, targetLfoId: id },
        `Cross-Mod: LFO 0${crossMod.targetLfoId} → LFO 0${id}`
      );
      return;
    }
    onUpdateCrossMod({ targetLfoId: id }, `Cross-Mod Target: LFO 0${id}`);
  };

  return (
    <div className="rounded-[4px] border border-[#3a414d] bg-[#13151a] p-4">
      {/* Header Control Bar */}
      <BayHeader
        title={
          <>
            <Waves className="h-3.5 w-3.5 text-[#E07A5F]" />
            <span>CROSS-MODULATION (FM / AM ROUTING)</span>
          </>
        }
        leftExtra={
          <>
            <button
              type="button"
              aria-pressed={crossMod.enabled}
              onClick={() =>
                onUpdateCrossMod(
                  { enabled: !crossMod.enabled },
                  `${crossMod.enabled ? 'Disable' : 'Enable'} Cross-Mod (LFO 0${crossMod.sourceLfoId} → LFO 0${crossMod.targetLfoId})`
                )
              }
              data-tip-title="Cross-Modulation Power"
              data-tip={
                crossMod.enabled
                  ? 'Turn off Cross-Modulation so the carrier LFO runs at its own fixed rate and depth.'
                  : `Turn on Cross-Modulation so LFO 0${crossMod.sourceLfoId} dynamically modulates LFO 0${crossMod.targetLfoId}.`
              }
              className={`flex items-center gap-1.5 rounded-[2px] border px-2.5 py-0.5 font-mono text-[10px] font-semibold tracking-wider transition-colors whitespace-nowrap ${
                crossMod.enabled
                  ? 'border-[#E07A5F]/80 bg-[#E07A5F]/18 text-[#ffd7cb]'
                  : 'border-[#333842] bg-[#0e1014] text-[#838b98] hover:border-[#606878] hover:text-[#e5e8ee]'
              }`}
            >
              <Power className="h-2.5 w-2.5" />
              <span>{crossMod.enabled ? 'XMOD ON' : 'XMOD OFF'}</span>
            </button>

            {(crossMod.sourceLfoId !== 1 || crossMod.targetLfoId !== 2) && (
              <button
                type="button"
                onClick={() =>
                  onUpdateCrossMod(
                    { sourceLfoId: 1, targetLfoId: 2 },
                    'Cross-Mod Route: LFO 01 → LFO 02'
                  )
                }
                data-tip-title="Reset XMOD Route"
                data-tip="Reset Cross-Modulation back to the default LFO 01 modulating LFO 02 routing."
                className="rounded-[2px] border border-[#303540] bg-[#161920] px-2 py-0.5 font-mono text-[9.5px] font-semibold text-[#aeb6c2] transition-colors hover:border-[#E07A5F]/65 hover:text-white whitespace-nowrap"
              >
                RESET L1 → L2
              </button>
            )}
          </>
        }
        closeTitle="Close Cross-Modulation Controls"
        onClose={onClose}
      />

      {/* Warning banner if source LFO is switched OFF while XMOD is enabled */}
      {crossMod.enabled && !sourceLfo.enabled && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-amber-400/35 bg-amber-500/10 px-3 py-1.5 font-mono text-[10px] text-amber-200">
          <span>
            Modulator LFO 0{sourceLfo.id} is currently OFF — enable it to drive Cross-Modulation on
            LFO 0{targetLfo.id}.
          </span>
          <button
            type="button"
            onClick={() => onEnableLfo(sourceLfo.id)}
            className="rounded-[2px] border border-amber-400/60 bg-amber-500/20 px-2 py-0.5 font-semibold text-amber-100 hover:bg-amber-500/30"
          >
            ENABLE LFO 0{sourceLfo.id}
          </button>
        </div>
      )}

      {/* Main Modulator → FM/AM Engine → Carrier Layout */}
      <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-12 lg:items-stretch">
        {/* 1. MODULATOR SOURCE CARD (Default: LFO 01) */}
        <div className="relative flex flex-col justify-between rounded-[3px] border border-[#323844] bg-[#161921] p-3 lg:col-span-3">
          <div
            className="absolute inset-x-0 top-0 h-[2px] rounded-t-[3px]"
            style={{ backgroundColor: sourceLfo.accentHex }}
          />
          <div>
            <div className="flex items-center justify-between gap-1">
              <span
                className="font-mono text-[9.5px] font-semibold tracking-[0.14em]"
                style={{ color: sourceLfo.accentHex }}
              >
                MODULATOR · LFO 0{sourceLfo.id}
              </span>
              <button
                type="button"
                onClick={() => onJumpToLfo(sourceLfo.id)}
                data-tip-title={`Edit LFO 0${sourceLfo.id}`}
                data-tip={`Switch the main workspace to edit the Modulator LFO 0${sourceLfo.id}.`}
                className="rounded-[2px] p-0.5 text-[#8d95a3] transition-colors hover:bg-white/10 hover:text-white"
              >
                <ExternalLink className="h-2.5 w-2.5" />
              </button>
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-[#eceff4]">
                {srcWaveMeta?.label} ·{' '}
                <span className="font-mono text-[10.5px] text-[#a7afb9]">
                  {sourceLfo.syncMode ? sourceLfo.syncDivision : `${sourceLfo.rateHz.toFixed(2)}Hz`}
                </span>
              </span>
              <svg viewBox="0 0 60 20" className="h-5 w-12 shrink-0 overflow-visible">
                <path
                  d={srcPath}
                  fill="none"
                  stroke={sourceLfo.accentHex}
                  strokeWidth={1.65}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </div>

          <div className="mt-2.5 flex items-center gap-1 border-t border-white/[0.06] pt-2">
            {lfos.map((slot) => {
              const isSel = slot.id === crossMod.sourceLfoId;
              return (
                <button
                  key={slot.id}
                  type="button"
                  onClick={() => handleSelectSource(slot.id)}
                  data-tip-title={`Modulator: LFO 0${slot.id}`}
                  data-tip={`Use LFO 0${slot.id} as the source that pushes the carrier LFO's speed or depth.`}
                  style={
                    isSel
                      ? {
                          borderColor: slot.accentHex,
                          backgroundColor: `${slot.accentHex}22`,
                          color: '#f3f5f8',
                        }
                      : undefined
                  }
                  className={`flex-1 rounded-[2px] border py-0.5 font-mono text-[9.5px] font-semibold transition-colors ${
                    isSel
                      ? ''
                      : 'border-[#272c35] bg-[#0e1014] text-[#7c838f] hover:border-[#4c5464] hover:text-[#e5e8ee]'
                  }`}
                >
                  L{slot.id}
                </button>
              );
            })}
          </div>
        </div>

        {/* 2. CENTER FM / AM ROUTING ENGINE */}
        <div className="flex flex-col justify-between gap-3 rounded-[3px] border border-[#2d333f] bg-[#0f1116] p-3 lg:col-span-6">
          {/* Destination Mode Switcher */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
            <span className="flex items-center gap-1.5 font-mono text-[9.5px] font-semibold tracking-[0.12em] text-[#8d95a3]">
              <span>LFO 0{sourceLfo.id}</span>
              <ArrowRight className="h-3 w-3 text-[#E07A5F]" />
              <span>LFO 0{targetLfo.id} DESTINATION</span>
            </span>

            <div
              className="flex items-center rounded-[2px] border border-[#2d323b] bg-[#0b0d11] p-[1px]"
              role="group"
              aria-label="Cross-Modulation Destination"
            >
              {TARGET_MODES.map((m) => {
                const isAct = crossMod.targetParam === m.id;
                const modeTip =
                  m.id === 'rate'
                    ? 'Modulator speeds up and slows down the carrier LFO (FM).'
                    : m.id === 'depth'
                      ? 'Modulator swells and shrinks the carrier LFO strength (AM).'
                      : 'Modulator controls both speed (FM) and strength (AM) of the carrier LFO at once.';
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() =>
                      onUpdateCrossMod(
                        { targetParam: m.id },
                        `Cross-Mod Target: ${m.label}`
                      )
                    }
                    data-tip-title={`XMOD Target · ${m.label}`}
                    data-tip={modeTip}
                    className={`rounded-[1px] px-2 py-0.5 font-mono text-[9.5px] font-semibold transition-colors whitespace-nowrap ${
                      isAct
                        ? 'bg-[#E07A5F]/25 text-[#ffe1d7]'
                        : 'text-[#7c838f] hover:text-[#e5e8ee]'
                    }`}
                  >
                    {m.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* FM Rate & AM Depth Machined Knobs + Live Telemetry */}
          <div className="flex flex-wrap items-center justify-around gap-4">
            <div className="flex items-center gap-4">
              <RotaryKnob
                midiId="global.xmod.rate"
                midiLabel="Cross-Mod Rate (FM) Depth"
                label="Rate FM"
                value={(crossMod.rateAmount + 1) / 2}
                defaultValue={0.775}
                bipolar
                displayValue={`${crossMod.rateAmount >= 0 ? '+' : ''}${Math.round(
                  crossMod.rateAmount * 100
                )}%`}
                size="sm"
                disabled={bypassed || !rateActive}
                tooltipTitle="Cross-Mod Rate (FM)"
                tooltip="How strongly the modulator LFO speeds up and slows down the carrier LFO. Negative values invert the direction."
                onChange={(norm) =>
                  onUpdateCrossMod(
                    { rateAmount: Number((norm * 2 - 1).toFixed(2)) },
                    'Cross-Mod Rate (FM) Amount',
                    'global:xmod:rate'
                  )
                }
                onGestureStart={() => onBeginGesture?.('Cross-Mod Rate (FM) Amount')}
                onGestureEnd={onEndGesture}
              />

              <RotaryKnob
                midiId="global.xmod.depth"
                midiLabel="Cross-Mod Depth (AM) Amount"
                label="Depth AM"
                value={(crossMod.depthAmount + 1) / 2}
                defaultValue={0.725}
                bipolar
                displayValue={`${crossMod.depthAmount >= 0 ? '+' : ''}${Math.round(
                  crossMod.depthAmount * 100
                )}%`}
                size="sm"
                disabled={bypassed || !depthActive}
                tooltipTitle="Cross-Mod Depth (AM)"
                tooltip="How strongly the modulator LFO swells and fades the carrier LFO's output depth."
                onChange={(norm) =>
                  onUpdateCrossMod(
                    { depthAmount: Number((norm * 2 - 1).toFixed(2)) },
                    'Cross-Mod Depth (AM) Amount',
                    'global:xmod:depth'
                  )
                }
                onGestureStart={() => onBeginGesture?.('Cross-Mod Depth (AM) Amount')}
                onGestureEnd={onEndGesture}
              />
            </div>

            {/* Real-Time FM / AM Modulation Telemetry Bars */}
            <div className="flex min-w-[170px] flex-1 flex-col gap-2 font-mono text-[9.5px]">
              <div className={rateActive ? 'opacity-100' : 'opacity-40'}>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[#8a92a0]">LIVE RATE</span>
                  <span
                    ref={liveRateReadoutRef}
                    className="tabular-nums font-semibold text-[#eceff4]"
                  >
                    -- Hz (×1.00)
                  </span>
                </div>
                <div className="relative h-2 w-full rounded-[1px] border border-white/10 bg-[#090b0f]">
                  <div className="absolute left-1/2 top-0 bottom-0 w-[1px] bg-white/20" />
                  <div
                    ref={liveFmBarRef}
                    style={{ left: '50%', backgroundColor: sourceLfo.accentHex }}
                    className="absolute top-0 bottom-0 w-1.5 -translate-x-1/2 rounded-[1px] shadow-[0_0_6px_rgba(242,169,59,0.65)]"
                  />
                </div>
              </div>

              <div className={depthActive ? 'opacity-100' : 'opacity-40'}>
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="text-[#8a92a0]">LIVE DEPTH</span>
                  <span
                    ref={liveDepthReadoutRef}
                    className="tabular-nums font-semibold text-[#eceff4]"
                  >
                    +0%
                  </span>
                </div>
                <div className="relative h-2 w-full overflow-hidden rounded-[1px] border border-white/10 bg-[#090b0f]">
                  <div
                    ref={liveAmBarRef}
                    style={{ width: '50%', backgroundColor: targetLfo.accentHex }}
                    className="h-full opacity-80"
                  />
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* 3. CARRIER TARGET CARD (Default: LFO 02) */}
        <div className="relative flex flex-col justify-between rounded-[3px] border border-[#323844] bg-[#161921] p-3 lg:col-span-3">
          <div
            className="absolute inset-x-0 top-0 h-[2px] rounded-t-[3px]"
            style={{ backgroundColor: targetLfo.accentHex }}
          />
          <div>
            <div className="flex items-center justify-between gap-1">
              <span
                className="font-mono text-[9.5px] font-semibold tracking-[0.14em]"
                style={{ color: targetLfo.accentHex }}
              >
                CARRIER · LFO 0{targetLfo.id}
              </span>
              <button
                type="button"
                onClick={() => onJumpToLfo(targetLfo.id)}
                data-tip-title={`View Carrier LFO 0${targetLfo.id}`}
                data-tip={`Switch the main waveform display to LFO 0${targetLfo.id} to watch its cross-modulated motion.`}
                className="flex items-center gap-1 rounded-[2px] border border-[#303540] bg-[#101318] px-1.5 py-[1px] font-mono text-[8.5px] text-[#aeb6c2] transition-colors hover:border-[#7c8594] hover:text-white"
              >
                <span>VIEW</span>
                <ExternalLink className="h-2.5 w-2.5" />
              </button>
            </div>
            <div className="mt-1.5 flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-[#eceff4]">
                {tgtWaveMeta?.label} ·{' '}
                <span className="font-mono text-[10.5px] text-[#a7afb9]">
                  {targetLfo.syncMode ? targetLfo.syncDivision : `${targetLfo.rateHz.toFixed(2)}Hz`}
                </span>
              </span>
              <svg viewBox="0 0 60 20" className="h-5 w-12 shrink-0 overflow-visible">
                <path
                  d={tgtPath}
                  fill="none"
                  stroke={targetLfo.accentHex}
                  strokeWidth={1.65}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </div>

          <div className="mt-2.5 flex items-center gap-1 border-t border-white/[0.06] pt-2">
            {lfos.map((slot) => {
              const isSel = slot.id === crossMod.targetLfoId;
              return (
                <button
                  key={slot.id}
                  type="button"
                  onClick={() => handleSelectTarget(slot.id)}
                  data-tip-title={`Carrier: LFO 0${slot.id}`}
                  data-tip={`Choose LFO 0${slot.id} as the destination whose rate or depth gets modulated.`}
                  style={
                    isSel
                      ? {
                          borderColor: slot.accentHex,
                          backgroundColor: `${slot.accentHex}22`,
                          color: '#f3f5f8',
                        }
                      : undefined
                  }
                  className={`flex-1 rounded-[2px] border py-0.5 font-mono text-[9.5px] font-semibold transition-colors ${
                    isSel
                      ? ''
                      : 'border-[#272c35] bg-[#0e1014] text-[#7c838f] hover:border-[#4c5464] hover:text-[#e5e8ee]'
                  }`}
                >
                  L{slot.id}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};
