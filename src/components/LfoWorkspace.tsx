import React, { useEffect, useRef } from 'react';
import { Crosshair, Radio, X, Zap } from 'lucide-react';
import type {
  ControlPoint,
  FilterMode,
  InternalFunctionType,
  LfoSlot,
  SyncDivision,
  WaveformType,
} from '../types/plugin';
import {
  buildWaveformSvgPath,
  SYNC_DIVISIONS,
  WAVEFORM_OPTIONS,
} from '../engine/waveforms';
import {
  ALL_PARAMS_MAP,
  INTERNAL_FUNCTION_PARAMS,
} from '../data/stripPlugins';
import { audioEngine } from '../engine/AudioEngine';
import { LensOscilloscope } from './LensOscilloscope';
import { VuMeterPair } from './VuMeter';
import { RotaryKnob, type AssignedLfoBadge } from './RotaryKnob';

interface LfoWorkspaceProps {
  lfos: LfoSlot[];
  selectedLfoId: number;
  bpm: number;
  params: Record<string, number>;
  filterMode: FilterMode;
  masterVolume: number;
  wetDryMix: number;
  lfoLensBypassed: boolean;
  learnLfoId: number | null;
  draggingLfoId: number | null;
  hoveredParamId: string | null;
  onSelectLfo: (id: number) => void;
  onUpdateLfo: (id: number, patch: Partial<LfoSlot>) => void;
  onSetInternalFunction: (lfoId: number, fn: InternalFunctionType) => void;
  onToggleLearn: (id: number) => void;
  onStartDragMod: (lfo: LfoSlot, e: React.PointerEvent<HTMLButtonElement>) => void;
  onParamChange: (id: string, value: number) => void;
  onFilterModeChange: (mode: FilterMode) => void;
  onMasterVolumeChange: (vol: number) => void;
  onWetDryMixChange: (mix: number) => void;
  onLearnCapture: (paramId: string) => void;
  onClearModulation: (lfoId: number) => void;
}

function formatAttackMs(norm: number): string {
  const sec = 0.002 + Math.pow(norm, 1.8) * 2.4;
  return sec >= 1 ? `${sec.toFixed(2)} s` : `${Math.round(sec * 1000)} ms`;
}

function formatDecayMs(norm: number): string {
  const sec = 0.03 + Math.pow(norm, 1.8) * 3.0;
  return sec >= 1 ? `${sec.toFixed(2)} s` : `${Math.round(sec * 1000)} ms`;
}

function formatWetDry(mix: number): string {
  const wetPct = Math.round(mix * 100);
  if (wetPct === 0) return '100% Dry';
  if (wetPct === 100) return '100% Wet';
  return `${wetPct}% Wet`;
}

export const LfoWorkspace: React.FC<LfoWorkspaceProps> = ({
  lfos,
  selectedLfoId,
  bpm,
  params,
  filterMode,
  masterVolume,
  wetDryMix,
  lfoLensBypassed,
  learnLfoId,
  draggingLfoId,
  hoveredParamId,
  onSelectLfo,
  onUpdateLfo,
  onSetInternalFunction,
  onToggleLearn,
  onStartDragMod,
  onParamChange,
  onFilterModeChange,
  onMasterVolumeChange,
  onWetDryMixChange,
  onLearnCapture,
  onClearModulation,
}) => {
  const selected = lfos.find((l) => l.id === selectedLfoId) ?? lfos[0];
  const isLearning = learnLfoId === selected.id;
  const isDragging = draggingLfoId === selected.id;
  const targetMeta = selected.targetParamId ? ALL_PARAMS_MAP[selected.targetParamId] : null;
  const activeRoutesCount = lfos.filter((l) => l.enabled && l.targetParamId).length;

  const gateBarRef = useRef<HTMLDivElement | null>(null);
  const panDotRef = useRef<HTMLDivElement | null>(null);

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
      const idx = Math.round(norm * (SYNC_DIVISIONS.length - 1));
      onUpdateLfo(selected.id, { syncDivision: SYNC_DIVISIONS[idx].id });
    } else {
      const hz = 0.05 * Math.pow(400, norm);
      onUpdateLfo(selected.id, { rateHz: Number(hz.toFixed(2)) });
    }
  };

  const rateNorm = selected.syncMode
    ? Math.max(
        0,
        SYNC_DIVISIONS.findIndex((d) => d.id === selected.syncDivision)
      ) /
      (SYNC_DIVISIONS.length - 1)
    : Math.log(Math.max(0.05, selected.rateHz) / 0.05) / Math.log(400);

  const rateLabel = selected.syncMode
    ? selected.syncDivision
    : `${selected.rateHz.toFixed(2)} Hz`;

  const getBadges = (paramId: string): AssignedLfoBadge[] =>
    lfos
      .filter((l) => l.targetParamId === paramId)
      .map((l) => ({ lfoId: l.id, accentHex: l.accentHex, enabled: l.enabled }));

  const handleUpdateNodes = (lfoId: number, nodes: ControlPoint[]) => {
    onUpdateLfo(lfoId, { customNodes: nodes });
  };

  const handleConvertToCustom = (lfoId: number, nodes: ControlPoint[]) => {
    onUpdateLfo(lfoId, { waveform: 'custom', customNodes: nodes });
  };

  return (
    <div className="flex flex-col gap-5">
      {/* 1. TOP STEREO OUTPUT BAR: TWIN VU METERS + WET/DRY MIX + OUTPUT DIAL */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-white/[0.08] pb-4">
        <div className="flex items-center gap-4">
          <VuMeterPair />
          <div className="hidden md:flex flex-col gap-0.5 text-xs">
            <span className="font-semibold tracking-[0.12em] text-[#cfd5de]">
              STEREO OUTPUT
            </span>
            <span className="font-mono text-[11px] tabular-nums text-[#858d9b]">
              {activeRoutesCount} / 6 LFO Routes · {Math.round(wetDryMix * 100)}% Wet
            </span>
          </div>
        </div>

        <div className="flex items-center gap-5">
          <RotaryKnob
            label="Wet / Dry"
            value={wetDryMix}
            defaultValue={1.0}
            displayValue={formatWetDry(wetDryMix)}
            size="sm"
            onChange={onWetDryMixChange}
          />
          <RotaryKnob
            label="Output"
            value={masterVolume}
            defaultValue={0.78}
            displayValue={`${Math.round(masterVolume * 100)}%`}
            size="sm"
            onChange={onMasterVolumeChange}
          />
        </div>
      </div>

      {/* 2. LARGE MAIN OPTICAL CRT LENS OSCILLOSCOPE */}
      <LensOscilloscope
        lfos={lfos}
        selectedLfoId={selectedLfoId}
        bpm={bpm}
        onUpdateNodes={handleUpdateNodes}
        onConvertToCustom={handleConvertToCustom}
      />

      {/* 3. DIRECTLY BELOW LFO DISPLAY: LFO ENVELOPE (A·D·S) + OSCILLATOR CALIBRATION */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* Attack / Decay / Sustain Envelope Section */}
        <div className="flex flex-col justify-between rounded-[4px] border border-[#2d323b] bg-[#13151a] p-4 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
            <span className="text-[11px] font-semibold tracking-[0.12em] text-[#d6dbe3]">
              LFO ENVELOPE (A · D · S)
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onUpdateLfo(selected.id, { envRetrig: !selected.envRetrig })}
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
              label="Attack"
              value={selected.attack}
              defaultValue={0.1}
              displayValue={formatAttackMs(selected.attack)}
              size="md"
              onChange={(v) => onUpdateLfo(selected.id, { attack: Number(v.toFixed(3)) })}
            />
            <RotaryKnob
              label="Decay"
              value={selected.decay}
              defaultValue={0.35}
              displayValue={formatDecayMs(selected.decay)}
              size="md"
              onChange={(v) => onUpdateLfo(selected.id, { decay: Number(v.toFixed(3)) })}
            />
            <RotaryKnob
              label="Sustain"
              value={selected.sustain}
              defaultValue={0.85}
              displayValue={`${Math.round(selected.sustain * 100)}%`}
              size="md"
              onChange={(v) => onUpdateLfo(selected.id, { sustain: Number(v.toFixed(3)) })}
            />
          </div>
        </div>

        {/* Oscillator Calibration with DAW Tempo Sync */}
        <div className="flex flex-col justify-between rounded-[4px] border border-[#2d323b] bg-[#13151a] p-4 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] pb-2">
            <span className="text-[11px] font-semibold tracking-[0.12em] text-[#d6dbe3]">
              OSCILLATOR CALIBRATION
            </span>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onUpdateLfo(selected.id, { syncMode: !selected.syncMode })}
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
                onClick={() => onUpdateLfo(selected.id, { bipolar: !selected.bipolar })}
                className={`rounded-[2px] border px-2 py-0.5 font-mono text-[10px] transition-colors whitespace-nowrap ${
                  selected.bipolar
                    ? 'border-[#aeb6c2]/70 bg-[#252932] text-[#eceff4]'
                    : 'border-[#303540] bg-[#0e1014] text-[#7c838f] hover:text-[#cfd5de]'
                }`}
              >
                {selected.bipolar ? 'BIPOLAR ±' : 'UNIPOLAR +'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-2 py-1">
            <RotaryKnob
              label={selected.syncMode ? 'DAW Div' : 'Rate'}
              value={rateNorm}
              defaultValue={0.45}
              displayValue={rateLabel}
              size="md"
              onChange={handleRateKnob}
            />
            <RotaryKnob
              label="Depth"
              value={(selected.depth + 1) / 2}
              defaultValue={0.75}
              bipolar
              displayValue={`${selected.depth >= 0 ? '+' : ''}${Math.round(selected.depth * 100)}%`}
              size="md"
              onChange={(n) => onUpdateLfo(selected.id, { depth: Number((n * 2 - 1).toFixed(2)) })}
            />
            <RotaryKnob
              label="Phase"
              value={selected.phase / 360}
              defaultValue={0}
              displayValue={`${Math.round(selected.phase)}°`}
              size="md"
              onChange={(n) => onUpdateLfo(selected.id, { phase: Math.round(n * 360) })}
            />
            <RotaryKnob
              label="Smooth"
              value={selected.smooth}
              defaultValue={0.1}
              displayValue={`${Math.round(selected.smooth * 100)}%`}
              size="md"
              onChange={(n) => onUpdateLfo(selected.id, { smooth: Number(n.toFixed(2)) })}
            />
          </div>

          {selected.syncMode && (
            <div className="mt-2.5 flex items-center gap-1 overflow-x-auto pt-2 border-t border-white/[0.05]">
              {(['1/1', '1/2', '1/4', '1/4.', '1/8', '1/8.', '1/16', '1/32'] as SyncDivision[]).map(
                (div) => (
                  <button
                    key={div}
                    type="button"
                    onClick={() => onUpdateLfo(selected.id, { syncDivision: div })}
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
          )}
        </div>
      </div>

      {/* 4. SIX LFO CHANNEL SELECTOR TABS */}
      <div
        role="tablist"
        aria-label="LFO Modulation Channels"
        className="grid grid-cols-3 gap-1.5 rounded-[5px] border border-[#2b3039] bg-[#0e1014] p-1.5 sm:grid-cols-6"
      >
        {lfos.map((lfo) => {
          const active = lfo.id === selectedLfoId;
          const target = lfo.targetParamId ? ALL_PARAMS_MAP[lfo.targetParamId] : null;
          const fnTag =
            lfo.internalFunction !== 'none'
              ? lfo.internalFunction.toUpperCase()
              : target
                ? target.shortName
                : 'Empty';

          return (
            <button
              key={lfo.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => onSelectLfo(lfo.id)}
              className={`relative flex flex-col items-start justify-between rounded-[3px] border px-3 py-2 text-left transition-colors ${
                active
                  ? 'border-[#aeb6c2]/80 bg-[#1f232b] text-[#f3f5f8]'
                  : 'border-transparent bg-[#14161b] text-[#8b929f] hover:border-[#434a57] hover:text-[#d5d9e0]'
              }`}
            >
              <div
                className="absolute inset-x-0 top-0 h-[2px] rounded-t-[3px] transition-opacity"
                style={{
                  backgroundColor: lfo.accentHex,
                  opacity: active ? 1 : lfo.enabled ? 0.45 : 0,
                }}
              />

              <div className="flex w-full items-center justify-between gap-1">
                <span
                  className="font-mono text-[11px] font-semibold tracking-wider whitespace-nowrap"
                  style={{ color: lfo.enabled ? lfo.accentHex : active ? '#d6dbe3' : '#747b88' }}
                >
                  LFO 0{lfo.id}
                </span>
                <span className="font-mono text-[9px] text-[#7c838f] whitespace-nowrap">
                  {lfo.enabled ? 'ON' : 'OFF'}
                </span>
              </div>

              <span className="mt-1 w-full truncate text-[11px] font-medium text-[#c0c6d0]">
                {fnTag}
              </span>
            </button>
          );
        })}
      </div>

      {/* 5. ACTIVE LFO ROUTING & OPTIONAL INTERNAL FX TOOLBAR */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-[#2d323b] bg-[#14161c] px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            onClick={() => onUpdateLfo(selected.id, { enabled: !selected.enabled })}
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
            onClick={() => onToggleLearn(selected.id)}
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

      {/* 5. ALL 12 WAVEFORM TYPES SELECTOR STRIP */}
      <div className="rounded-[4px] border border-[#2d323b] bg-[#13151a] p-3.5">
        <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6 lg:grid-cols-12">
          {WAVEFORM_OPTIONS.map((w) => {
            const active = selected.waveform === w.id;
            const iconPath = buildWaveformSvgPath(
              w.id as WaveformType,
              44,
              18,
              0,
              selected.customNodes,
              28,
              selected.id * 17
            );
            return (
              <button
                key={w.id}
                type="button"
                title={w.label}
                onClick={() => onUpdateLfo(selected.id, { waveform: w.id })}
                className={`flex flex-col items-center justify-center gap-1 rounded-[3px] border px-1.5 py-1.5 transition-colors ${
                  active
                    ? 'border-[#c5ccd6] bg-[#242830] text-[#f3f5f8]'
                    : 'border-[#262a32] bg-[#0e1014] text-[#828996] hover:border-[#4c525f] hover:text-[#d1d5db]'
                }`}
              >
                <svg viewBox="0 0 44 18" className="h-3.5 w-9 overflow-visible">
                  <path
                    d={iconPath}
                    fill="none"
                    stroke={active ? selected.accentHex : '#7e8592'}
                    strokeWidth={active ? 1.8 : 1.3}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="font-mono text-[9px] font-medium tracking-wider whitespace-nowrap">
                  {w.shortLabel}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 6. CONDITIONAL INTERNAL MODULE BAY (ONLY SHOWN WHEN ASSIGNED TO FILTER, GATE, OR PAN) */}
      {selected.internalFunction !== 'none' && (
        <div className="rounded-[4px] border border-[#464d59] bg-[#161920] p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] pb-2.5">
            <div className="flex items-center gap-2.5">
              <span
                className="font-mono text-[11px] font-semibold tracking-wider"
                style={{ color: selected.accentHex }}
              >
                LFO 0{selected.id} INTERNAL MODULE · {selected.internalFunction.toUpperCase()}
              </span>

              {selected.internalFunction === 'filter' && (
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

              {selected.internalFunction === 'gate' && (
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

              {selected.internalFunction === 'pan' && (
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
              {INTERNAL_FUNCTION_PARAMS[selected.internalFunction].map((pid) => {
                const pm = ALL_PARAMS_MAP[pid];
                const isTarget = selected.targetParamId === pid;
                return (
                  <button
                    key={pid}
                    type="button"
                    onClick={() => onUpdateLfo(selected.id, { targetParamId: pid, enabled: true })}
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
            {INTERNAL_FUNCTION_PARAMS[selected.internalFunction].map((pid) => {
              const meta = ALL_PARAMS_MAP[pid];
              const val = params[pid] ?? meta.defaultValue;
              return (
                <RotaryKnob
                  key={pid}
                  paramId={pid}
                  label={meta.name}
                  value={val}
                  defaultValue={meta.defaultValue}
                  displayValue={meta.formatValue(val)}
                  size="md"
                  bipolar={pid === 'lens.pan.position'}
                  disabled={lfoLensBypassed}
                  assignedLfos={getBadges(pid)}
                  isDropCandidate={draggingLfoId !== null}
                  isDropHovered={hoveredParamId === pid}
                  learnActive={learnLfoId !== null}
                  onChange={(v) => onParamChange(pid, v)}
                  onLearnCapture={onLearnCapture}
                  onClearModulation={onClearModulation}
                />
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
