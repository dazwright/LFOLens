import React, { useEffect, useState } from 'react';
import { Check, Plus, Radio, Send, Trash2 } from 'lucide-react';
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
  onAddTarget: () => void;
  onRemoveTarget: (targetId: string) => void;
  onUpdateTarget: (targetId: string, patch: Partial<Omit<StripCcTarget, 'id'>>) => void;
  onTriggerPulse: (target: StripCcTarget) => void;
  onParamChange: (id: string, value: number) => void;
  onAssignLfoTarget: (lfoId: number, paramId: string) => void;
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
  { cc: 74, label: 'CC 74 · Cutoff / Brightness' },
  { cc: 91, label: 'CC 91 · Reverb / FX' },
  { cc: 93, label: 'CC 93 · Chorus' },
];

const ALL_CC_NUMBERS = Array.from({ length: 119 }, (_, idx) => idx + 1);
const ALL_CHANNELS = Array.from({ length: 16 }, (_, idx) => idx + 1);

/**
 * Native DAW manual parameter target bay allowing users to map LFO channels to
 * outgoing MIDI CC targets (via SEND PULSE or incoming CC DETECT) without scanning disk.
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
  onAddTarget,
  onRemoveTarget,
  onUpdateTarget,
  onTriggerPulse,
  onParamChange,
  onAssignLfoTarget,
  onLearnCapture,
  onClearModulation,
  onBeginGesture,
  onEndGesture,
}) => {
  const activeLfo = lfos.find((l) => l.id === selectedLfoId) ?? lfos[0];
  const [pulsingTargetId, setPulsingTargetId] = useState<string | null>(null);
  const [detectingTargetId, setDetectingTargetId] = useState<string | null>(null);

  // If user arms "Detect CC" on a target and incoming MIDI CC arrives, latch its Channel + CC
  useEffect(() => {
    if (!detectingTargetId || !lastIncomingMidi) return;
    if (lastIncomingMidi.cc >= 1 && lastIncomingMidi.cc <= 119) {
      onUpdateTarget(detectingTargetId, {
        channel: lastIncomingMidi.channel,
        cc: lastIncomingMidi.cc,
      });
      setDetectingTargetId(null);
    }
  }, [detectingTargetId, lastIncomingMidi, onUpdateTarget]);

  /** Triggers a 1.2s isolated CC learn pulse on the native processor and highlights the button. */
  const handlePulseClick = (target: StripCcTarget) => {
    onTriggerPulse(target);
    setPulsingTargetId(target.id);
    window.setTimeout(() => {
      setPulsingTargetId((curr) => (curr === target.id ? null : curr));
    }, 1250);
  };

  return (
    <section
      aria-label="Channel Strip Parameter MIDI CC Router"
      className="chassis-matte-black rounded-[6px] border border-[#343943] p-4 sm:p-5"
    >
      {/* Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-[11px] font-semibold tracking-[0.12em] text-[#cfd5de] whitespace-nowrap">
            STRIP PARAMETER TARGETS
          </span>

          <span className="rounded-[2px] border border-[#3c4452] bg-[#14171e] px-2 py-0.5 font-mono text-[10px] font-semibold tracking-wider text-[#9db4c8]">
            MIDI CC · LFO 1–6 OUT
          </span>

          <span className="hidden md:inline font-mono text-[11px] text-[#7e8592]">
            Active LFO:{' '}
            <strong style={{ color: activeLfo.accentHex }}>LFO 0{activeLfo.id}</strong>
          </span>
        </div>

        <div className="flex items-center gap-2">
          {targets.length < 12 && (
            <button
              type="button"
              onClick={onAddTarget}
              className="flex items-center gap-1.5 rounded-[3px] border border-[#4b5260] bg-[#191c22] px-3 py-1.5 text-xs font-medium text-[#e5e8ee] transition-colors hover:border-[#aeb6c2] whitespace-nowrap"
            >
              <Plus className="h-3.5 w-3.5 text-amber-400" />
              <span>Add Parameter</span>
            </button>
          )}
        </div>
      </div>

      {/* Concise Manual Learn Instructions */}
      <div className="mt-3 rounded-[4px] border border-[#2a2f38] bg-[#101217] px-3.5 py-2 text-[11px] leading-relaxed text-[#9aa3b2]">
        <span className="font-mono font-semibold text-[#cfd5de]">MANUAL LEARN:</span>{' '}
        Enable <strong className="text-[#e6e9ef]">MIDI Learn</strong> on any target synth/FX knob
        (or press <span className="font-mono text-[#e6e9ef]">⌘L</span> in Logic), then click{' '}
        <strong className="text-amber-300">SEND PULSE</strong> below to map it—or click{' '}
        <strong className="text-[#8ee3f8]">DETECT</strong> to capture an incoming CC. Live{' '}
        <span className="font-mono text-[#cfd5de]">LFO 1 Out – LFO 6 Out</span> host parameters are
        also exposed directly to your DAW.
      </div>

      {/* Parameter Target Bays */}
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {targets.map((target) => {
          const val = params[target.id] ?? target.defaultValue;
          const ccInt = Math.round(val * 127);
          const isLinkedToActive = activeLfo.targetParamId === target.id;
          const isPulsing = pulsingTargetId === target.id;
          const isDetecting = detectingTargetId === target.id;
          const presetMatch = COMMON_CC_PRESETS.find((c) => c.cc === target.cc);

          return (
            <div
              key={target.id}
              className="flex items-center justify-between gap-3 rounded-[4px] border border-[#2d323c] bg-[#13161c] p-3"
            >
              {/* Left side: Editable name, CC/Channel selectors, Learn Pulse & Link LFO */}
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    value={target.name}
                    maxLength={28}
                    aria-label="Parameter target name"
                    onChange={(e) => onUpdateTarget(target.id, { name: e.target.value })}
                    className="w-full min-w-0 rounded-[2px] border border-transparent bg-transparent px-1 py-0.5 text-xs font-semibold text-[#eef1f6] outline-none hover:border-[#363c48] focus:border-[#9aa4b2] focus:bg-[#0d0f13]"
                  />
                  {targets.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onRemoveTarget(target.id)}
                      title="Remove parameter target"
                      className="rounded-[2px] p-1 text-[#6e7582] transition-colors hover:bg-white/[0.06] hover:text-[#e5e8ee]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {/* MIDI CC & Channel Row */}
                <div className="flex items-center gap-1.5">
                  <select
                    aria-label={`MIDI CC number for ${target.name}`}
                    value={target.cc}
                    onChange={(e) => onUpdateTarget(target.id, { cc: Number(e.target.value) })}
                    className="min-w-0 flex-1 rounded-[2px] border border-[#343a46] bg-[#0d0f13] px-1.5 py-1 font-mono text-[10px] text-[#d6dbe3] outline-none focus:border-[#aeb6c2]"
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

                  <select
                    aria-label={`MIDI channel for ${target.name}`}
                    value={target.channel}
                    onChange={(e) => onUpdateTarget(target.id, { channel: Number(e.target.value) })}
                    className="w-14 shrink-0 rounded-[2px] border border-[#343a46] bg-[#0d0f13] px-1 py-1 font-mono text-[10px] text-[#cfd5de] outline-none focus:border-[#aeb6c2]"
                  >
                    {ALL_CHANNELS.map((ch) => (
                      <option key={ch} value={ch}>
                        Ch {ch}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Action Row: SEND PULSE, DETECT CC, LINK LFO */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => handlePulseClick(target)}
                    title="Send an isolated 1.2s CC sweep so your instrument's MIDI Learn locks onto this CC immediately"
                    className={`flex items-center gap-1 rounded-[2px] border px-2 py-1 font-mono text-[9.5px] font-semibold tracking-wide transition-colors whitespace-nowrap ${
                      isPulsing
                        ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                        : 'border-[#4a515e] bg-[#1b1f27] text-[#e6e9ef] hover:border-amber-400/70 hover:text-amber-200'
                    }`}
                  >
                    <Send className="h-2.5 w-2.5" />
                    <span>{isPulsing ? 'PULSING...' : 'SEND PULSE'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      setDetectingTargetId((curr) => (curr === target.id ? null : target.id))
                    }
                    title="Listen for the next incoming MIDI CC message to auto-fill this CC number"
                    className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-1 font-mono text-[9.5px] font-semibold transition-colors whitespace-nowrap ${
                      isDetecting
                        ? 'border-[#5ec9e6] bg-[#102630] text-[#8ee3f8]'
                        : 'border-[#333945] bg-[#161920] text-[#969da8] hover:border-[#6e7685] hover:text-[#e6e9ef]'
                    }`}
                  >
                    <Radio className="h-2.5 w-2.5" />
                    <span>{isDetecting ? 'WAIT CC...' : 'DETECT'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      if (isLinkedToActive) {
                        onClearModulation(activeLfo.id);
                      } else {
                        onAssignLfoTarget(activeLfo.id, target.id);
                      }
                    }}
                    style={
                      isLinkedToActive
                        ? {
                            borderColor: activeLfo.accentHex,
                            color: activeLfo.accentHex,
                            backgroundColor: `${activeLfo.accentHex}18`,
                          }
                        : undefined
                    }
                    className={`flex items-center gap-1 rounded-[2px] border px-2 py-1 font-mono text-[9.5px] font-semibold transition-colors whitespace-nowrap ${
                      isLinkedToActive
                        ? ''
                        : 'border-[#333945] bg-[#161920] text-[#cfd5de] hover:border-[#8e96a3] hover:text-white'
                    }`}
                  >
                    {isLinkedToActive && <Check className="h-2.5 w-2.5 shrink-0" />}
                    <span>LFO 0{activeLfo.id}</span>
                  </button>
                </div>
              </div>

              {/* Right side: Machined Silver Rotary Knob (supports Drag Cable + Learn + Mod Ring) */}
              <div className="shrink-0">
                <RotaryKnob
                  paramId={target.id}
                  midiLabel={`${target.name} (CC ${target.cc})`}
                  label={`CC ${target.cc}`}
                  value={val}
                  defaultValue={target.defaultValue}
                  displayValue={`${ccInt}`}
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
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
};
