import React, { useEffect, useState } from 'react';
import { ChevronDown, Cpu, Plus, Radio, Send, Sliders, Trash2, X } from 'lucide-react';
import type { LfoSlot, StripCcTarget } from '../types/plugin';
import type { NativeIncomingMidi } from '../bridge/nativeBridge';
import { ALL_PARAMS_MAP } from '../data/stripPlugins';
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
  onAddInternalTarget: (internalParamId: string, name: string, defaultValue: number) => void;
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

const INTERNAL_PARAMETER_OPTIONS: Array<{
  group: string;
  items: Array<{ id: string; label: string; defaultValue: number }>;
}> = [
  {
    group: 'LFO Shape Morph',
    items: [
      { id: 'lfo.1.morph', label: 'LFO 01 Shape Morph', defaultValue: 0 },
      { id: 'lfo.2.morph', label: 'LFO 02 Shape Morph', defaultValue: 0 },
      { id: 'lfo.3.morph', label: 'LFO 03 Shape Morph', defaultValue: 0 },
      { id: 'lfo.4.morph', label: 'LFO 04 Shape Morph', defaultValue: 0 },
      { id: 'lfo.5.morph', label: 'LFO 05 Shape Morph', defaultValue: 0 },
      { id: 'lfo.6.morph', label: 'LFO 06 Shape Morph', defaultValue: 0 },
    ],
  },
  {
    group: 'LFO Channel Crossfade',
    items: [
      { id: 'lfo.1.xfade', label: 'LFO 01 Crossfade', defaultValue: 0 },
      { id: 'lfo.2.xfade', label: 'LFO 02 Crossfade', defaultValue: 0 },
      { id: 'lfo.3.xfade', label: 'LFO 03 Crossfade', defaultValue: 0 },
      { id: 'lfo.4.xfade', label: 'LFO 04 Crossfade', defaultValue: 0 },
      { id: 'lfo.5.xfade', label: 'LFO 05 Crossfade', defaultValue: 0 },
      { id: 'lfo.6.xfade', label: 'LFO 06 Crossfade', defaultValue: 0 },
    ],
  },
];

const ALL_CC_NUMBERS = Array.from({ length: 119 }, (_, idx) => idx + 1);
const ALL_CHANNELS = Array.from({ length: 16 }, (_, idx) => idx + 1);

/** Resolves the effective parameter ID controlled by a strip target card. */
function resolveTargetParamId(target: StripCcTarget): string {
  return target.kind === 'internal' && target.internalParamId
    ? target.internalParamId
    : target.id;
}

/** Reads the current normalized 0..1 value for either an external CC or internal LFO parameter. */
function readTargetValue(
  target: StripCcTarget,
  params: Record<string, number>,
  lfos: LfoSlot[]
): number {
  const paramId = resolveTargetParamId(target);
  const lfoMatch = /^lfo\.([1-6])\.(morph|xfade)$/.exec(paramId);
  if (lfoMatch) {
    const slot = lfos.find((l) => l.id === Number(lfoMatch[1]));
    if (slot) {
      return lfoMatch[2] === 'morph' ? slot.morph : slot.crossfadeAmount;
    }
  }
  return params[paramId] ?? target.defaultValue;
}

/**
 * Native DAW strip parameter router supporting empty startup, explicit External (MIDI CC)
 * vs Internal (LFO Morph/Crossfade) parameter addition, isolated MIDI Learn pulses,
 * incoming CC detection, and a dedicated per-parameter LFO assignment dropdown next to DETECT.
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
  onAddInternalTarget,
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
  const [addMenuOpen, setAddMenuOpen] = useState<boolean>(false);
  const [selectedInternalId, setSelectedInternalId] = useState<string>('lfo.1.morph');

  // If user arms "DETECT" on an external target and incoming MIDI CC arrives, latch its Channel + CC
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

  /** Triggers an isolated 1.2s CC learn pulse on the native processor and highlights the button. */
  const handlePulseClick = (target: StripCcTarget) => {
    onTriggerPulse(target);
    setPulsingTargetId(target.id);
    window.setTimeout(() => {
      setPulsingTargetId((curr) => (curr === target.id ? null : curr));
    }, 1250);
  };

  /** Adds the selected internal LFO Lens parameter to the strip parameter bay. */
  const handleConfirmInternalAdd = () => {
    for (const group of INTERNAL_PARAMETER_OPTIONS) {
      const match = group.items.find((item) => item.id === selectedInternalId);
      if (match) {
        onAddInternalTarget(match.id, match.label, match.defaultValue);
        setAddMenuOpen(false);
        return;
      }
    }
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

          <span className="rounded-[2px] border border-[#3c4452] bg-[#14171e] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold tracking-wider text-[#9db4c8]">
            MIDI FX · EXTERNAL &amp; INTERNAL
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
              aria-expanded={addMenuOpen}
              onClick={() => setAddMenuOpen((open) => !open)}
              className={`flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                addMenuOpen
                  ? 'border-amber-400/70 bg-amber-500/15 text-amber-100'
                  : 'border-[#4b5260] bg-[#191c22] text-[#e5e8ee] hover:border-[#aeb6c2]'
              }`}
            >
              {addMenuOpen ? (
                <X className="h-3 w-3 text-amber-300" />
              ) : (
                <Plus className="h-3 w-3 text-amber-400" />
              )}
              <span>{addMenuOpen ? 'Close' : 'Add Parameter'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Inline Internal vs External Parameter Chooser */}
      {addMenuOpen && (
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5 rounded-[4px] border border-amber-400/35 bg-[#12151c] px-3 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-[10px] font-semibold tracking-wider text-amber-200 whitespace-nowrap">
              CHOOSE TARGET TYPE:
            </span>
            <button
              type="button"
              onClick={() => {
                onAddExternalTarget();
                setAddMenuOpen(false);
              }}
              className="flex items-center gap-1.5 rounded-[3px] border border-[#5ec9e6]/55 bg-[#10242e] px-2.5 py-1 font-mono text-[10px] font-semibold text-[#a5e7f8] transition-colors hover:border-[#8ee3f8] hover:bg-[#15313f] whitespace-nowrap"
            >
              <Sliders className="h-3 w-3" />
              <span>External (MIDI CC Synth / FX)</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[10px] text-[#8d95a3] whitespace-nowrap">
              or Internal:
            </span>
            <div className="relative">
              <select
                aria-label="Choose internal LFO Lens parameter"
                value={selectedInternalId}
                onChange={(e) => setSelectedInternalId(e.target.value)}
                className="rounded-[2px] border border-[#3d4452] bg-[#0c0e13] py-1 pl-2 pr-6 font-mono text-[10px] text-[#e3e7ee] outline-none focus:border-[#aeb6c2]"
              >
                {INTERNAL_PARAMETER_OPTIONS.map((group) => (
                  <optgroup key={group.group} label={group.group}>
                    {group.items.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.label}
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-1.5 top-1/2 h-3 w-3 -translate-y-1/2 text-[#8d95a3]" />
            </div>
            <button
              type="button"
              onClick={handleConfirmInternalAdd}
              className="flex items-center gap-1 rounded-[3px] border border-[#6BD4A8]/55 bg-[#152822] px-2.5 py-1 font-mono text-[10px] font-semibold text-[#b8f4db] transition-colors hover:border-[#6BD4A8] hover:bg-[#1b362d] whitespace-nowrap"
            >
              <Cpu className="h-3 w-3" />
              <span>Add Internal</span>
            </button>
          </div>
        </div>
      )}

      {/* Empty State or Parameter Target Grid */}
      {targets.length === 0 ? (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-[4px] border border-dashed border-[#2f3542] bg-[#101217] px-3 py-2 text-[11px] text-[#8e96a4]">
          <span>
            No strip parameters added yet. Click{' '}
            <strong className="text-[#e6e9ef]">Add Parameter</strong> to create an{' '}
            <strong className="text-[#8ee3f8]">External (MIDI CC)</strong> target for your synth/FX
            or an <strong className="text-[#9be8c7]">Internal</strong> LFO Lens target.
          </span>
        </div>
      ) : (
        <div className="mt-2.5 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {targets.map((target) => {
            const targetParamId = resolveTargetParamId(target);
            const val = readTargetValue(target, params, lfos);
            const assignedLfo = lfos.find((l) => l.targetParamId === targetParamId) ?? null;
            const isInternal = target.kind === 'internal';
            const isPulsing = pulsingTargetId === target.id;
            const isDetecting = detectingTargetId === target.id;
            const presetMatch = COMMON_CC_PRESETS.find((c) => c.cc === target.cc);
            const meta = ALL_PARAMS_MAP[targetParamId];
            const displayVal = isInternal
              ? meta
                ? meta.formatValue(val)
                : `${Math.round(val * 100)}%`
              : `${Math.round(val * 127)}`;

            return (
              <div
                key={target.id}
                className="flex items-center justify-between gap-2.5 rounded-[4px] border border-[#2d323c] bg-[#13161c] p-2.5"
              >
                {/* Left Column: Name, Config, Actions + LFO Selector Dropdown */}
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`shrink-0 rounded-[2px] border px-1 py-0.5 font-mono text-[8.5px] font-semibold tracking-wider ${
                        isInternal
                          ? 'border-[#6BD4A8]/45 bg-[#132620] text-[#9be8c7]'
                          : 'border-[#5ec9e6]/45 bg-[#10242e] text-[#8ee3f8]'
                      }`}
                    >
                      {isInternal ? 'INT' : 'EXT'}
                    </span>

                    {isInternal ? (
                      <span className="min-w-0 flex-1 truncate text-xs font-semibold text-[#eef1f6]">
                        {target.name}
                      </span>
                    ) : (
                      <input
                        type="text"
                        value={target.name}
                        maxLength={28}
                        aria-label="Parameter target name"
                        onChange={(e) => onUpdateTarget(target.id, { name: e.target.value })}
                        className="w-full min-w-0 rounded-[2px] border border-transparent bg-transparent px-1 py-0.5 text-xs font-semibold text-[#eef1f6] outline-none hover:border-[#363c48] focus:border-[#9aa4b2] focus:bg-[#0d0f13]"
                      />
                    )}

                    <button
                      type="button"
                      onClick={() => onRemoveTarget(target.id)}
                      title="Remove parameter target"
                      className="rounded-[2px] p-1 text-[#6e7582] transition-colors hover:bg-white/[0.06] hover:text-[#e5e8ee]"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>

                  {/* External MIDI CC / Channel selectors OR Internal param subtitle */}
                  {!isInternal ? (
                    <div className="flex items-center gap-1.5">
                      <div className="relative min-w-0 flex-1">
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

                      <div className="relative w-14 shrink-0">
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
                  ) : (
                    <div className="font-mono text-[9.5px] text-[#858e9d]">
                      {meta ? `${meta.pluginName} · ${meta.id}` : targetParamId}
                    </div>
                  )}

                  {/* Action Row: SEND PULSE + DETECT (external) + Dedicated LFO Selector Dropdown */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!isInternal && (
                      <>
                        <button
                          type="button"
                          onClick={() => handlePulseClick(target)}
                          title="Send an isolated 1.2s CC sweep so your synth's MIDI Learn locks onto only this CC"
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
                          onClick={() =>
                            setDetectingTargetId((curr) =>
                              curr === target.id ? null : target.id
                            )
                          }
                          title="Listen for the next incoming MIDI CC to fill this CC number"
                          className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-1 font-mono text-[9px] font-semibold transition-colors whitespace-nowrap ${
                            isDetecting
                              ? 'border-[#5ec9e6] bg-[#102630] text-[#8ee3f8]'
                              : 'border-[#333945] bg-[#161920] text-[#969da8] hover:border-[#6e7685] hover:text-[#e6e9ef]'
                          }`}
                        >
                          <Radio className="h-2.5 w-2.5" />
                          <span>{isDetecting ? 'WAIT...' : 'DETECT'}</span>
                        </button>
                      </>
                    )}

                    {/* Dedicated LFO Selector Dropdown right next to DETECT */}
                    <div className="relative">
                      <select
                        aria-label={`Select LFO controlling ${target.name}`}
                        value={assignedLfo ? String(assignedLfo.id) : ''}
                        onChange={(e) => {
                          const nextVal = e.target.value;
                          onSelectTargetLfo(targetParamId, nextVal ? Number(nextVal) : null);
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
                        {lfos.map((slot) => {
                          const isSelfMod =
                            targetParamId === `lfo.${slot.id}.morph` ||
                            targetParamId === `lfo.${slot.id}.xfade`;
                          return (
                            <option
                              key={slot.id}
                              value={String(slot.id)}
                              disabled={isSelfMod}
                              className="bg-[#0d0f13] text-[#eef1f6]"
                            >
                              LFO 0{slot.id}
                              {isSelfMod ? ' (Self)' : ''}
                            </option>
                          );
                        })}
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
                    paramId={targetParamId}
                    midiLabel={
                      isInternal ? target.name : `${target.name} (CC ${target.cc})`
                    }
                    label={isInternal ? meta?.shortName ?? 'Value' : `CC ${target.cc}`}
                    value={val}
                    defaultValue={target.defaultValue}
                    displayValue={displayVal}
                    size="sm"
                    assignedLfos={getLfoBadgesForParam(lfos, targetParamId)}
                    isDropCandidate={isDraggingMod}
                    isDropHovered={hoveredParamId === targetParamId}
                    learnActive={learnActive}
                    onChange={(v) => onParamChange(targetParamId, v)}
                    onGestureStart={() =>
                      onBeginGesture(
                        isInternal ? target.name : `${target.name} (CC ${target.cc})`
                      )
                    }
                    onGestureEnd={onEndGesture}
                    onLearnCapture={onLearnCapture}
                    onClearModulation={onClearModulation}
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
