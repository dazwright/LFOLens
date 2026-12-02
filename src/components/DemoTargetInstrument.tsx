import React, { useEffect, useState } from 'react';
import { Play, Radio, Square, Volume2, X } from 'lucide-react';
import type { LfoSlot, PlayPattern, StripCcTarget } from '../types/plugin';
import { ALL_PARAMS_MAP } from '../data/stripPlugins';
import { audioEngine } from '../engine/AudioEngine';
import { RotaryKnob, type AssignedLfoBadge } from './RotaryKnob';

export interface DemoCcMapping {
  channel: number;
  cc: number;
}

interface DemoSynthControlDef {
  paramId: string;
  label: string;
  fallbackCc: number;
}

export const DEMO_SYNTH_CONTROLS: DemoSynthControlDef[] = [
  { paramId: 'synth.tone', label: 'Filter Cutoff', fallbackCc: 74 },
  { paramId: 'synth.detune', label: 'Osc Detune', fallbackCc: 71 },
  { paramId: 'synth.sub', label: 'Sub Level', fallbackCc: 73 },
  { paramId: 'echo.mix', label: 'Echo Mix', fallbackCc: 91 },
];

interface DemoTargetInstrumentProps {
  params: Record<string, number>;
  pattern: PlayPattern;
  lfos: LfoSlot[];
  stripTargets: StripCcTarget[];
  demoMappings: Record<string, DemoCcMapping>;
  armedLearnParamId: string | null;
  onArmLearn: (paramId: string | null) => void;
  onClearMapping: (paramId: string) => void;
  onParamChange: (paramId: string, value: number) => void;
  onPatternChange: (pattern: PlayPattern) => void;
  onEmitDemoIncomingCc: (channel: number, cc: number, value01: number) => void;
  onBeginGesture: (label: string) => void;
  onEndGesture: () => void;
}

/**
 * Resolves which LFO badges (if any) are currently driving a demo synth knob
 * via a learned MIDI Channel + CC matching an external Strip Parameter Target.
 */
function getDemoControlLfoBadges(
  mapping: DemoCcMapping | undefined,
  stripTargets: StripCcTarget[],
  lfos: LfoSlot[]
): AssignedLfoBadge[] {
  if (!mapping) return [];
  const matchingTarget = stripTargets.find(
    (t) =>
      t.kind === 'external' &&
      t.channel === mapping.channel &&
      t.cc === mapping.cc
  );
  if (!matchingTarget) return [];

  return lfos
    .filter((l) => l.targetParamId === matchingTarget.id)
    .map((l) => ({
      lfoId: l.id,
      accentHex: l.accentHex,
      enabled: l.enabled,
    }));
}

/**
 * Browser-preview-only example target synthesizer placed above the LFO Lens chassis.
 * Demonstrates the exact DAW MIDI FX workflow: arm MIDI LEARN on a synth knob, then
 * trigger PULSE on an External Strip Parameter Target inside LFO Lens to link MIDI CC.
 */
export const DemoTargetInstrument: React.FC<DemoTargetInstrumentProps> = ({
  params,
  pattern,
  lfos,
  stripTargets,
  demoMappings,
  armedLearnParamId,
  onArmLearn,
  onClearMapping,
  onParamChange,
  onPatternChange,
  onEmitDemoIncomingCc,
  onBeginGesture,
  onEndGesture,
}) => {
  const [isPlaying, setIsPlaying] = useState<boolean>(audioEngine.telemetry.isPlaying);

  useEffect(() => {
    return audioEngine.subscribe(() => {
      const playing = audioEngine.telemetry.isPlaying;
      setIsPlaying((prev) => (prev === playing ? prev : playing));
    });
  }, []);

  /** Toggles browser preview synth audio playback so MIDI CC modulation can be auditioned live. */
  const handleTogglePlay = () => {
    void audioEngine.togglePlay();
  };

  return (
    <section
      aria-label="Preview Demonstration Target Instrument"
      className="rounded-[6px] border border-dashed border-[#495366] bg-[#11141b] px-3.5 py-2.5 shadow-[0_8px_24px_rgba(0,0,0,0.45)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Left: Preview-only identification + audition transport */}
        <div className="flex min-w-[240px] flex-1 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-[2px] border border-amber-400/50 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold tracking-[0.12em] text-amber-200 whitespace-nowrap">
              PREVIEW DEMO ONLY
            </span>
            <h2 className="font-mono text-[11px] font-semibold tracking-[0.12em] text-[#e6e9ef] whitespace-nowrap">
              EXAMPLE TARGET SYNTH
            </h2>
            <span className="hidden sm:inline text-[11px] text-[#8690a0]">
              (Simulates a synth plugin downstream of LFO Lens MIDI FX)
            </span>
          </div>

          <p className="text-[11px] leading-snug text-[#9aa3b2]">
            Click <strong className="text-[#8ee3f8]">LEARN</strong> on any synth knob below, then
            click <strong className="text-[#e6e9ef]">Add Parameter</strong> in LFO Lens and press{' '}
            <strong className="text-amber-300">PULSE</strong> to link them.
          </p>

          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleTogglePlay}
              data-tip-title="Audition Demo Synth"
              data-tip="Plays a built-in test synth in this browser preview so you can hear your LFO modulation in real time."
              className={`flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wider transition-colors whitespace-nowrap ${
                isPlaying
                  ? 'border-[#6BD4A8]/70 bg-[#152b23] text-[#c4f7e1]'
                  : 'border-[#4a5262] bg-[#1a1f28] text-[#e6e9ef] hover:border-[#aeb6c2]'
              }`}
            >
              {isPlaying ? (
                <Square className="h-3 w-3 fill-current" />
              ) : (
                <Play className="h-3 w-3 fill-current" />
              )}
              <span>{isPlaying ? 'STOP SYNTH' : 'AUDITION SYNTH'}</span>
            </button>

            <div
              className="flex items-center rounded-[3px] border border-[#2d3340] bg-[#0c0e13] p-0.5"
              data-tip-title="Demo Synth Pattern"
              data-tip="Switch the preview synth between sustained chords, an arpeggio, or a continuous drone."
            >
              {(['chords', 'arp', 'drone'] as const).map((pat) => (
                <button
                  key={pat}
                  type="button"
                  onClick={() => onPatternChange(pat)}
                  className={`rounded-[2px] px-2 py-0.5 font-mono text-[9.5px] font-semibold uppercase transition-colors ${
                    pattern === pat
                      ? 'bg-[#2a3140] text-[#f3f5f8]'
                      : 'text-[#7e8796] hover:text-[#d6dbe3]'
                  }`}
                >
                  {pat}
                </button>
              ))}
            </div>

            <span className="hidden md:flex items-center gap-1 font-mono text-[9.5px] text-[#737c8c]">
              <Volume2 className="h-3 w-3" />
              <span>Demo Audio</span>
            </span>
          </div>
        </div>

        {/* Right: 4 Demo Synth Knobs with per-knob MIDI Learn */}
        <div className="flex flex-wrap items-center gap-3 sm:gap-4">
          {DEMO_SYNTH_CONTROLS.map((ctrl) => {
            const meta = ALL_PARAMS_MAP[ctrl.paramId];
            const val = params[ctrl.paramId] ?? meta?.defaultValue ?? 0.5;
            const mapping = demoMappings[ctrl.paramId];
            const isArmed = armedLearnParamId === ctrl.paramId;
            const badges = getDemoControlLfoBadges(mapping, stripTargets, lfos);

            return (
              <div
                key={ctrl.paramId}
                className={`flex flex-col items-center rounded-[4px] border px-2.5 py-2 transition-colors ${
                  isArmed
                    ? 'border-[#5ec9e6] bg-[#10242e]/80'
                    : 'border-[#2b313d] bg-[#151922]'
                }`}
              >
                <RotaryKnob
                  paramId={ctrl.paramId}
                  label={ctrl.label}
                  value={val}
                  defaultValue={meta?.defaultValue ?? 0.5}
                  displayValue={meta ? meta.formatValue(val) : `${Math.round(val * 100)}%`}
                  size="sm"
                  assignedLfos={badges}
                  onChange={(v) => {
                    onParamChange(ctrl.paramId, v);
                    const emitCh = mapping?.channel ?? 1;
                    const emitCc = mapping?.cc ?? ctrl.fallbackCc;
                    onEmitDemoIncomingCc(emitCh, emitCc, v);
                  }}
                  onGestureStart={() => onBeginGesture(`Demo Synth: ${ctrl.label}`)}
                  onGestureEnd={onEndGesture}
                  tooltipTitle={`Demo Synth · ${ctrl.label}`}
                  tooltip="Drag vertically to set this demo synth knob's base position. Turn it while DETECT is active below to send its CC number."
                />

                {/* Per-knob MIDI Learn / Learned CC badge */}
                <div className="mt-1.5 flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => onArmLearn(isArmed ? null : ctrl.paramId)}
                    data-tip-title={`Synth MIDI Learn · ${ctrl.label}`}
                    data-tip={
                      isArmed
                        ? 'Listening now — click PULSE on any Strip Parameter Target below to link it to this knob. Click here again to cancel.'
                        : `Click LEARN here first, then click PULSE on a Strip Parameter Target below to link an LFO to ${ctrl.label}.`
                    }
                    className={`flex items-center gap-1 rounded-[2px] border px-1.5 py-0.5 font-mono text-[8.5px] font-semibold tracking-wider transition-colors whitespace-nowrap ${
                      isArmed
                        ? 'border-[#7cd8f0] bg-[#153545] text-[#aef0ff]'
                        : mapping
                          ? 'border-amber-400/55 bg-amber-500/15 text-amber-200 hover:border-amber-300'
                          : 'border-[#3a4252] bg-[#0e1117] text-[#a9b2c2] hover:border-[#7c8799] hover:text-white'
                    }`}
                  >
                    <Radio className="h-2.5 w-2.5 shrink-0" />
                    <span>
                      {isArmed
                        ? 'WAIT CC...'
                        : mapping
                          ? `CC ${mapping.cc}`
                          : 'LEARN'}
                    </span>
                  </button>

                  {mapping && !isArmed && (
                    <button
                      type="button"
                      onClick={() => onClearMapping(ctrl.paramId)}
                      data-tip-title="Unlink MIDI CC"
                      data-tip={`Disconnects CC ${mapping.cc} from ${ctrl.label}.`}
                      className="rounded-[2px] border border-[#323846] bg-[#0d1016] p-0.5 text-[#858e9e] hover:border-[#6e7788] hover:text-white"
                    >
                      <X className="h-2.5 w-2.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
};
