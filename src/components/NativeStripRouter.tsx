import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Plus, Radio, Send, Trash2 } from 'lucide-react';
import type { LfoSlot, StripCcTarget } from '../types/plugin';
import type { NativeIncomingMidi } from '../bridge/nativeBridge';
import { getLfoBadgesForParam } from '../utils/lfo';
import { RotaryKnob } from './RotaryKnob';

interface NativeStripRouterProps {
  targets: StripCcTarget[];
  params: Record<string, number>;
  lfos: LfoSlot[];
  selectedLfoId: number;
  isDraggingMod: boolean;
  hoveredParamId: string | null;
  learnActive: boolean;
  lastIncomingMidi: NativeIncomingMidi | null;
  onAddExternalTarget: () => void;
  onRemoveTarget: (targetId: string) => void;
  onUpdateTarget: (targetId: string, patch: Partial<Omit<StripCcTarget, 'id'>>) => void;
  onSelectTargetLfo: (paramId: string, lfoId: number | null) => void;
  onTriggerPulse: (target: StripCcTarget) => void;
  onParamChange: (id: string, value: number) => void;
  onLearnCapture: (paramId: string) => void;
  onClearModulation: (lfoId: number) => void;
  onBeginGesture: (label: string) => void;
  onEndGesture: () => void;
}

const COMMON_CC_PRESETS: Array<{ cc: number; label: string }> = [
  { cc: 1, label: 'CC 1 · Mod Wheel' },
  { cc: 2, label: 'CC 2 · Breath' },
  { cc: 7, label: 'CC 7 · Volume' },
  { cc: 10, label: 'CC 10 · Pan' },
  { cc: 11, label: 'CC 11 · Expression' },
  { cc: 71, label: 'CC 71 · Resonance' },
  { cc: 72, label: 'CC 72 · Release' },
  { cc: 73, label: 'CC 73 · Attack' },
  { cc: 74, label: 'CC 74 · Cutoff' },
  { cc: 91, label: 'CC 91 · Reverb / FX' },
  { cc: 93, label: 'CC 93 · Chorus' },
];

const ALL_CC_NUMBERS = Array.from({ length: 119 }, (_, idx) => idx + 1);
const ALL_CHANNELS = Array.from({ length: 16 }, (_, idx) => idx + 1);

/**
 * Strip parameter router for external MIDI CC targets supporting empty startup,
 * one-click parameter creation, isolated MIDI Learn pulses, incoming CC detection,
 * and a dedicated per-parameter LFO assignment dropdown next to DETECT.
 */
export const NativeStripRouter: React.FC<NativeStripRouterProps> = ({
  targets,
  params,
  lfos,
  selectedLfoId,
  isDraggingMod,
  hoveredParamId,
  learnActive,
  lastIncomingMidi,
  onAddExternalTarget,
  onRemoveTarget,
  onUpdateTarget,
  onSelectTargetLfo,
  onTriggerPulse,
  onParamChange,
  onLearnCapture,
  onClearModulation,
  onBeginGesture,
  onEndGesture,
}) => {
  const activeLfo = lfos.find((l) => l.id === selectedLfoId) ?? lfos[0];
  const [pulsingTargetId, setPulsingTargetId] = useState<string | null>(null);
  const [detectingTargetId, setDetectingTargetId] = useState<string | null>(null);
  const armedMidiSeqRef = useRef<number>(0);

  // If user arms "DETECT" on a target and a new incoming MIDI CC arrives, latch its Channel + CC
  useEffect(() => {
    if (!detectingTargetId || !lastIncomingMidi) return;
    if (lastIncomingMidi.seq <= armedMidiSeqRef.current) return;
    if (lastIncomingMidi.cc >= 1 && lastIncomingMidi.cc <= 119) {
      onUpdateTarget(detectingTargetId, {
        channel: lastIncomingMidi.channel,
        cc: lastIncomingMidi.cc,
      });
      setDetectingTargetId(null);
    }
  }, [detectingTargetId, lastIncomingMidi, onUpdateTarget]);

  /** Arms or disarms incoming MIDI CC detection for a specific external strip parameter. */
  const handleToggleDetect = (targetId: string) => {
    setDetectingTargetId((curr) => {
      if (curr === targetId) return null;
      armedMidiSeqRef.current = lastIncomingMidi?.seq ?? 0;
      return targetId;
    });
  };

  /** Triggers an isolated 1.2s CC learn pulse and highlights the button while pulsing. */
  const handlePulseClick = (target: StripCcTarget) => {
    onTriggerPulse(target);
    setPulsingTargetId(target.id);
    window.setTimeout(() => {
      setPulsingTargetId((curr) => (curr === target.id ? null : curr));
    }, 1250);
  };

  return (
    <section
      aria-label="Channel Strip Parameter Targets"
      className="chassis-matte-black rounded-[6px] border border-[#343943] p-3"
    >
      {/* Compact Header Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="font-mono text-[10.5px] font-semibold tracking-[0.12em] text-[#cfd5de] whitespace-nowrap">
            STRIP PARAMETER TARGETS
          </span>

          <span className="hidden md:inline font-mono text-[10px] text-[#7e8592]">
            Editing:{' '}
            <strong style={{ color: activeLfo.accentHex }}>LFO 0{activeLfo.id}</strong>
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {targets.length < 12 && (
            <button
              type="button"
              onClick={onAddExternalTarget}
              data-tip-title="Add Strip Parameter"
              data-tip="Creates a new MIDI CC output slot that an LFO can modulate. Pick an LFO from its dropdown, then use PULSE to link it to a synth knob."
              className="flex items-center gap-1.5 rounded-[3px] border border-[#4b5260] bg-[#191c22] px-2.5 py-1 text-[11px] font-medium text-[#e5e8ee] transition-colors hover:border-[#aeb6c2] whitespace-nowrap"
            >
              <Plus className="h-3 w-3 text-amber-400" />
              <span>Add Parameter</span>
            </button>
          )}
        </div>
      </div>

      {/* Empty State or External MIDI CC Parameter Target Grid */}
      {targets.length === 0 ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-dashed border-[#2f3542] bg-[#101217] px-3 py-2 text-[11px] text-[#8e96a4]">
          <span>
            No strip parameters added yet. Click{' '}
            <strong className="text-[#e6e9ef]">Add Parameter</strong> to add a MIDI CC target for
            your synth or FX.
          </span>
        </div>
      ) : (
        <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {targets.map((target) => {
            const val = params[target.id] ?? target.defaultValue;
            const assignedLfo = lfos.find((l) => l.targetParamId === target.id) ?? null;
            const isPulsing = pulsingTargetId === target.id;
            const isDetecting = detectingTargetId === target.id;
            const presetMatch = COMMON_CC_PRESETS.find((c) => c.cc === target.cc);
            const displayVal = `${Math.round(val * 127)}`;

            return (
              <div
                key={target.id}
                className="flex items-center justify-between gap-2.5 rounded-[4px] border border-[#2d323c] bg-[#13161c] p-2.5"
              >
                {/* Left Column: Name, CC/Channel Config, Actions + LFO Selector Dropdown */}
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={target.name}
                      maxLength={28}
                      aria-label="Parameter target name"
                      onChange={(e) => onUpdateTarget(target.id, { name: e.target.value })}
                      className="w-full min-w-0 rounded-[2px] border border-transparent bg-transparent px-1 py-0.5 text-xs font-semibold text-[#eef1f6] outline-none hover:border-[#363c48] focus:border-[#9aa4b2] focus:bg-[#0d0f13]"
                    />

                    <button
                      type="button"
                      onClick={() => onRemoveTarget(target.id)}
                      data-tip-title="Remove Parameter"
                      data-tip="Deletes this MIDI CC target slot and unlinks any LFO assigned to it."
                      className="rounded-[2px] p-1 text-[#6e7582] transition-colors hover:bg-white/[0.06] hover:text-[#e5e8ee]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>

                  {/* External MIDI CC / Channel selectors */}
                  <div className="flex items-center gap-1.5">
                    <div
                      className="relative min-w-0 flex-1"
                      data-tip-title="MIDI CC Number"
                      data-tip="Choose which MIDI CC number (1–119) LFO Lens transmits to your synth or effect for this parameter."
                    >
                      <select
                        aria-label={`MIDI CC number for ${target.name}`}
                        value={target.cc}
                        onChange={(e) =>
                          onUpdateTarget(target.id, { cc: Number(e.target.value) })
                        }
                        className="w-full rounded-[2px] border border-[#343a46] bg-[#0d0f13] py-0.5 pl-1.5 pr-5 font-mono text-[10px] text-[#d6dbe3] outline-none focus:border-[#aeb6c2]"
                      >
                        {presetMatch && (
                          <option value={presetMatch.cc}>{presetMatch.label}</option>
                        )}
                        <optgroup label="Common Synth CCs">
                          {COMMON_CC_PRESETS.map((c) => (
                            <option key={`p-${c.cc}`} value={c.cc}>
                              {c.label}
                            </option>
                          ))}
                        </optgroup>
                        <optgroup label="All MIDI CCs (1–119)">
                          {ALL_CC_NUMBERS.map((num) => (
                            <option key={`cc-${num}`} value={num}>
                              CC {num}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-1 top-1/2 h-3 w-3 -translate-y-1/2 text-[#7e8592]" />
                    </div>

                    <div
                      className="relative w-14 shrink-0"
                      data-tip-title="MIDI Channel"
                      data-tip="Select the MIDI channel (1–16) used to send this CC to your downstream synth."
                    >
                      <select
                        aria-label={`MIDI channel for ${target.name}`}
                        value={target.channel}
                        onChange={(e) =>
                          onUpdateTarget(target.id, { channel: Number(e.target.value) })
                        }
                        className="w-full rounded-[2px] border border-[#343a46] bg-[#0d0f13] py-0.5 pl-1.5 pr-4 font-mono text-[10px] text-[#cfd5de] outline-none focus:border-[#aeb6c2]"
                      >
                        {ALL_CHANNELS.map((ch) => (
                          <option key={ch} value={ch}>
                            Ch {ch}
                          </option>
                        ))}
                      </select>
                      <ChevronDown className="pointer-events-none absolute right-1 top-1/2 h-2.5 w-2.5 -translate-y-1/2 text-[#7e8592]" />
                    </div>
                  </div>

                  {/* Action Row: PULSE + DETECT + Dedicated LFO Selector Dropdown */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handlePulseClick(target)}
                      data-tip-title="PULSE — Link to Synth Knob"
                      data-tip="Click LEARN on your synth knob first, then click PULSE here. It pauses other LFOs for 1 second and sends only this CC so your synth locks onto it."
                      className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-1 font-mono text-[9px] font-semibold tracking-wide transition-colors whitespace-nowrap ${
                        isPulsing
                          ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                          : 'border-[#4a515e] bg-[#1b1f27] text-[#e6e9ef] hover:border-amber-400/70 hover:text-amber-200'
                      }`}
                    >
                      <Send className="h-2.5 w-2.5" />
                      <span>{isPulsing ? 'PULSING' : 'PULSE'}</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleToggleDetect(target.id)}
                      data-tip-title="DETECT — Copy Incoming CC"
                      data-tip="Optional reverse learn: click DETECT, then wiggle a hardware MIDI knob or synth control to auto-fill its CC number here."
                      className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-1 font-mono text-[9px] font-semibold transition-colors whitespace-nowrap ${
                        isDetecting
                          ? 'border-[#5ec9e6] bg-[#102630] text-[#8ee3f8]'
                          : 'border-[#333945] bg-[#161920] text-[#969da8] hover:border-[#6e7685] hover:text-[#e6e9ef]'
                      }`}
                    >
                      <Radio className="h-2.5 w-2.5" />
                      <span>{isDetecting ? 'WAIT...' : 'DETECT'}</span>
                    </button>

                    {/* Dedicated LFO Selector Dropdown right next to DETECT */}
                    <div
                      className="relative"
                      data-tip-title="LFO Assignment"
                      data-tip="Choose which LFO channel (01–06) modulates this MIDI CC target."
                    >
                      <select
                        aria-label={`Select LFO controlling ${target.name}`}
                        value={assignedLfo ? String(assignedLfo.id) : ''}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          onSelectTargetLfo(target.id, nextVal ? Number(nextVal) : null);
                        }}
                        style={
                          assignedLfo
                            ? {
                                borderColor: assignedLfo.accentHex,
                                color: assignedLfo.accentHex,
                                backgroundColor: `${assignedLfo.accentHex}18`,
                              }
                            : undefined
                        }
                        className={`rounded-[2px] border py-1 pl-1.5 pr-5 font-mono text-[9.5px] font-semibold outline-none transition-colors ${
                          assignedLfo
                            ? ''
                            : 'border-[#3a414f] bg-[#161920] text-[#cfd5de] hover:border-[#8e96a3]'
                        }`}
                      >
                        <option value="" className="bg-[#0d0f13] text-[#aeb6c2]">
                          LFO: None
                        </option>
                        {lfos.map((slot) => (
                          <option
                            key={slot.id}
                            value={String(slot.id)}
                            className="bg-[#0d0f13] text-[#eef1f6]"
                          >
                            LFO 0{slot.id}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        className="pointer-events-none absolute right-1 top-1/2 h-2.5 w-2.5 -translate-y-1/2"
                        style={{ color: assignedLfo ? assignedLfo.accentHex : '#8d95a3' }}
                      />
                    </div>
                  </div>
                </div>

                {/* Right Column: Rotary Knob with live modulation halo */}
                <div className="shrink-0">
                  <RotaryKnob
                    paramId={target.id}
                    midiLabel={`${target.name} (CC ${target.cc})`}
                    label={`CC ${target.cc}`}
                    value={val}
                    defaultValue={target.defaultValue}
                    displayValue={displayVal}
                    size="sm"
                    assignedLfos={getLfoBadgesForParam(lfos, target.id)}
                    isDropCandidate={isDraggingMod}
                    isDropHovered={hoveredParamId === target.id}
                    learnActive={learnActive}
                    onChange={(v) => onParamChange(target.id, v)}
                    onGestureStart={() => onBeginGesture(`${target.name} (CC ${target.cc})`)}
                    onGestureEnd={onEndGesture}
                    onLearnCapture={onLearnCapture}
                    onClearModulation={onClearModulation}
                    tooltipTitle={`Base Value (CC ${target.cc})`}
                    tooltip="Sets the center/resting MIDI CC value (0–127) that the assigned LFO modulates around. Double-click to reset."
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
};
