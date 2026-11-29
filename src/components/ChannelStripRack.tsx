import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, Power, Radar, X } from 'lucide-react';
import type { LfoSlot, PlayPattern, PluginUnit } from '../types/plugin';
import { CHORD_PROGRESSION } from '../engine/dspCurves';
import { getLfoBadgesForParam } from '../utils/lfo';
import { RotaryKnob } from './RotaryKnob';

interface ChannelStripRackProps {
  plugins: PluginUnit[];
  params: Record<string, number>;
  lfos: LfoSlot[];
  selectedLfoId: number;
  pattern: PlayPattern;
  isDraggingMod: boolean;
  hoveredParamId: string | null;
  learnActive: boolean;
  onParamChange: (id: string, value: number) => void;
  onAssignLfoTarget: (lfoId: number, paramId: string) => void;
  onTogglePluginBypass: (pluginId: string) => void;
  onInstallPlugin: (pluginId: string) => void;
  onPatternChange: (pattern: PlayPattern) => void;
  onTriggerChord: (chordIndex: number) => void;
  onLearnCapture: (paramId: string) => void;
  onClearModulation: (lfoId: number) => void;
  onOpenScanner: () => void;
  onBeginGesture: (label: string) => void;
  onEndGesture: () => void;
}



export const ChannelStripRack: React.FC<ChannelStripRackProps> = ({
  plugins,
  params,
  lfos,
  selectedLfoId,
  pattern,
  isDraggingMod,
  hoveredParamId,
  learnActive,
  onParamChange,
  onAssignLfoTarget,
  onTogglePluginBypass,
  onInstallPlugin,
  onPatternChange,
  onTriggerChord,
  onLearnCapture,
  onClearModulation,
  onOpenScanner,
  onBeginGesture,
  onEndGesture,
}) => {
  const instrumentUnits = plugins
    .filter((p) => p.category === 'instrument')
    .sort((a, b) => a.slotIndex - b.slotIndex);

  const fxUnits = plugins
    .filter((p) => p.category === 'effect')
    .sort((a, b) => a.slotIndex - b.slotIndex);

  const selectableUnits = [...instrumentUnits, ...fxUnits];
  const activeLfo = lfos.find((l) => l.id === selectedLfoId) ?? lfos[0];

  const resolveAttachedUnitId = (enabled: boolean, targetParamId: string | null): string => {
    if (!enabled || !targetParamId) return '';
    const match = selectableUnits.find((u) => u.params.some((p) => p.id === targetParamId));
    return match ? match.id : '';
  };

  const [selectedUnitId, setSelectedUnitId] = useState<string>(() =>
    resolveAttachedUnitId(activeLfo.enabled, activeLfo.targetParamId)
  );

  // Sync bottom panel whenever switching LFO tabs, toggling LFO active state, or changing target
  useEffect(() => {
    setSelectedUnitId(resolveAttachedUnitId(activeLfo.enabled, activeLfo.targetParamId));
  }, [activeLfo.id, activeLfo.enabled, activeLfo.targetParamId]);

  const selectedUnit = selectableUnits.find((p) => p.id === selectedUnitId) ?? null;

  const formatOptionLabel = (unit: PluginUnit) => {
    const modCount = lfos.filter(
      (l) =>
        l.enabled &&
        l.targetParamId &&
        unit.params.some((p) => p.id === l.targetParamId)
    ).length;
    const status = modCount > 0 ? ` · ${modCount} LFO` : unit.bypassed ? ' · Off' : '';
    return `Slot 0${unit.slotIndex} — ${unit.name} (${unit.format})${status}`;
  };

  const handleSelectUnit = (unitId: string) => {
    setSelectedUnitId(unitId);
    if (unitId) {
      const found = selectableUnits.find((u) => u.id === unitId);
      if (found && !found.installed) {
        onInstallPlugin(unitId);
      }
    }
  };

  return (
    <section
      aria-label="Channel Strip Instrument and FX Selector"
      className="chassis-matte-black rounded-[6px] border border-[#343943] p-4 sm:p-5"
    >
      {/* Unified Instrument / FX Selector Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <label
            htmlFor="strip-unit-select"
            className="font-mono text-[11px] font-semibold tracking-[0.12em] text-[#cfd5de] whitespace-nowrap"
          >
            INSTRUMENT / FX
          </label>

          <div className="relative">
            <select
              id="strip-unit-select"
              aria-label="Select Instrument or Effect to Attach to LFO"
              value={selectedUnitId}
              onChange={(e) => handleSelectUnit(e.target.value)}
              className="appearance-none rounded-[3px] border border-[#4a515e] bg-[#0e1014] py-1.5 pl-3 pr-9 text-xs font-medium text-[#eceff4] outline-none focus:border-[#c8cfd8]"
            >
              <option value="">Select Instrument or FX...</option>
              <optgroup label="Instruments">
                {instrumentUnits.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {formatOptionLabel(unit)}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Effects Chain">
                {fxUnits.map((unit) => (
                  <option key={unit.id} value={unit.id}>
                    {formatOptionLabel(unit)}
                  </option>
                ))}
              </optgroup>
            </select>
            <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9ca3af]" />
          </div>

          <span className="hidden md:inline font-mono text-[11px] text-[#7e8592]">
            Target for{' '}
            <strong style={{ color: activeLfo.accentHex }}>LFO 0{activeLfo.id}</strong>
          </span>
        </div>

        <div className="flex items-center gap-2.5">
          {selectedUnit && (
            <button
              type="button"
              onClick={() => setSelectedUnitId('')}
              className="flex items-center gap-1 rounded-[3px] border border-[#343a46] bg-[#12151a] px-2.5 py-1.5 font-mono text-[10px] text-[#969da8] transition-colors hover:border-[#6c7482] hover:text-[#eceff4] whitespace-nowrap"
            >
              <X className="h-3 w-3" />
              <span>Close</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenScanner}
            className="flex items-center gap-1.5 rounded-[3px] border border-[#4b5260] bg-[#191c22] px-3 py-1.5 text-xs font-medium text-[#e5e8ee] transition-colors hover:border-[#aeb6c2] whitespace-nowrap"
          >
            <Radar className="h-3.5 w-3.5 text-amber-400" />
            <span>Scan Strip</span>
          </button>
        </div>
      </div>

      {/* Selected Instrument or FX Title & Selectable Parameters (hidden until chosen) */}
      {selectedUnit && (
        <div className="mt-4 border-t border-white/[0.08] pt-4">
          {/* Selected Unit Title Row */}
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10px] font-semibold tracking-wider text-[#89919e]">
                  {selectedUnit.category === 'instrument' ? 'INSTRUMENT' : 'EFFECT'} · SLOT 0
                  {selectedUnit.slotIndex}
                </span>
                <span className="text-[#4a505b]" aria-hidden="true">
                  ·
                </span>
                <span className="font-mono text-[10px] text-[#7c838f]">
                  {selectedUnit.format}
                </span>
              </div>
              <h2 className="mt-0.5 text-base font-semibold tracking-wide text-[#f0f2f6]">
                {selectedUnit.name}
              </h2>
            </div>

            <button
              type="button"
              onClick={() => onTogglePluginBypass(selectedUnit.id)}
              className={`flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 font-mono text-[10px] transition-colors whitespace-nowrap ${
                selectedUnit.bypassed
                  ? 'border-[#333842] bg-[#0e1014] text-[#6d7480]'
                  : 'border-[#969fae]/60 bg-[#232730] text-[#e6e9ef]'
              }`}
            >
              <Power className="h-3 w-3" />
              <span>{selectedUnit.bypassed ? 'BYPASSED' : 'ACTIVE'}</span>
            </button>
          </div>

          {/* Selectable Parameters Row (Click any parameter to attach directly to active LFO) */}
          <div className="mb-4 flex flex-wrap items-center gap-2 rounded-[4px] border border-[#2a2f38] bg-[#101217] px-3 py-2.5">
            <span className="font-mono text-[10px] font-semibold tracking-wider text-[#8d95a3] whitespace-nowrap">
              SELECT PARAMETER FOR LFO 0{activeLfo.id}:
            </span>
            <div className="flex flex-wrap items-center gap-1.5">
              {selectedUnit.params.map((pm) => {
                const isLinkedToActive = activeLfo.targetParamId === pm.id;
                return (
                  <button
                    key={pm.id}
                    type="button"
                    onClick={() => {
                      if (isLinkedToActive) {
                        onClearModulation(activeLfo.id);
                      } else {
                        onAssignLfoTarget(activeLfo.id, pm.id);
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
                    className={`flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                      isLinkedToActive
                        ? ''
                        : 'border-[#333945] bg-[#161920] text-[#cfd5de] hover:border-[#8e96a3] hover:text-white'
                    }`}
                  >
                    {isLinkedToActive && <Check className="h-3 w-3 shrink-0" />}
                    <span>{pm.name}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Synth Pattern & Playable Chords Bar (only when Instrument is selected) */}
          {selectedUnit.category === 'instrument' && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-[3px] border border-white/[0.05] bg-[#0e1014] px-3 py-2">
              <div className="flex items-center gap-1">
                {(
                  [
                    { id: 'chords', label: 'Chords' },
                    { id: 'arp', label: 'Arp' },
                    { id: 'drone', label: 'Drone' },
                    { id: 'manual', label: 'Keys' },
                  ] as const
                ).map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onPatternChange(m.id)}
                    className={`rounded-[2px] px-2.5 py-1 text-[11px] font-medium transition-colors whitespace-nowrap ${
                      pattern === m.id
                        ? 'bg-[#c9cfd8] text-[#111317]'
                        : 'text-[#8c93a0] hover:bg-[#1e2128] hover:text-[#e5e8ee]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5">
                {CHORD_PROGRESSION.map((ch, idx) => (
                  <button
                    key={ch.name}
                    type="button"
                    onPointerDown={() => onTriggerChord(idx)}
                    className="rounded-[2px] border border-[#3c424e] bg-[#191c22] px-2.5 py-1 font-mono text-[10px] text-[#cfd5de] transition-colors hover:border-[#aeb6c2] hover:bg-[#272b34] active:bg-[#d2d7df] active:text-[#111317]"
                  >
                    {ch.name}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Machined Silver Knobs for the Selected Instrument or FX */}
          <div className="flex flex-wrap items-center justify-around gap-4 py-1">
            {selectedUnit.params.map((meta) => {
              const val = params[meta.id] ?? meta.defaultValue;
              return (
                <RotaryKnob
                  key={meta.id}
                  paramId={meta.id}
                  midiLabel={`${meta.pluginName}: ${meta.name}`}
                  label={meta.name}
                  value={val}
                  defaultValue={meta.defaultValue}
                  displayValue={meta.formatValue(val)}
                  size="md"
                  bipolar={meta.id === 'synth.vibrato' || meta.id === 'preamp.tilt'}
                  disabled={selectedUnit.bypassed}
                  assignedLfos={getLfoBadgesForParam(lfos, meta.id)}
                  isDropCandidate={isDraggingMod}
                  isDropHovered={hoveredParamId === meta.id}
                  learnActive={learnActive}
                  onChange={(v) => onParamChange(meta.id, v)}
                  onGestureStart={() => onBeginGesture(`${meta.pluginName}: ${meta.name}`)}
                  onGestureEnd={onEndGesture}
                  onLearnCapture={onLearnCapture}
                  onClearModulation={onClearModulation}
                />
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
};
