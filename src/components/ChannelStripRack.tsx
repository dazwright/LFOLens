import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  ChevronDown,
  ExternalLink,
  Loader2,
  Power,
  Radar,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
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
  isNativeHost?: boolean;
  isScanning?: boolean;
  scanProgress?: number;
  loadingPluginId?: string | null;
  activeHostedHasEditor?: boolean;
  onParamChange: (id: string, value: number) => void;
  onAssignLfoTarget: (lfoId: number, paramId: string) => void;
  onTogglePluginBypass: (pluginId: string) => void;
  onInstallPlugin: (pluginId: string) => void;
  onSelectNativePlugin?: (pluginId: string) => void;
  onOpenHostedEditor?: () => void;
  onTriggerNativeScan?: (forceRescan: boolean) => void;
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
  isNativeHost = false,
  isScanning = false,
  scanProgress = 0,
  loadingPluginId = null,
  activeHostedHasEditor = false,
  onParamChange,
  onAssignLfoTarget,
  onTogglePluginBypass,
  onInstallPlugin,
  onSelectNativePlugin,
  onOpenHostedEditor,
  onTriggerNativeScan,
  onPatternChange,
  onTriggerChord,
  onLearnCapture,
  onClearModulation,
  onOpenScanner,
  onBeginGesture,
  onEndGesture,
}) => {
  const instrumentUnits = useMemo(
    () =>
      plugins
        .filter((p) => p.category === 'instrument')
        .sort((a, b) => (isNativeHost ? a.name.localeCompare(b.name) : a.slotIndex - b.slotIndex)),
    [plugins, isNativeHost]
  );

  const fxUnits = useMemo(
    () =>
      plugins
        .filter((p) => p.category === 'effect')
        .sort((a, b) => (isNativeHost ? a.name.localeCompare(b.name) : a.slotIndex - b.slotIndex)),
    [plugins, isNativeHost]
  );

  const selectableUnits = useMemo(
    () => [...instrumentUnits, ...fxUnits],
    [instrumentUnits, fxUnits]
  );

  const activeLfo = lfos.find((l) => l.id === selectedLfoId) ?? lfos[0];

  const resolveAttachedUnitId = (enabled: boolean, targetParamId: string | null): string => {
    if (!enabled || !targetParamId) return '';
    const match = selectableUnits.find((u) => u.params.some((p) => p.id === targetParamId));
    return match ? match.id : '';
  };

  const [previewSelectedUnitId, setPreviewSelectedUnitId] = useState<string>(() =>
    resolveAttachedUnitId(activeLfo.enabled, activeLfo.targetParamId)
  );
  const [paramSearch, setParamSearch] = useState<string>('');

  // In browser preview mode, sync bottom panel when switching LFO tabs or targets
  useEffect(() => {
    if (isNativeHost) return;
    setPreviewSelectedUnitId(resolveAttachedUnitId(activeLfo.enabled, activeLfo.targetParamId));
  }, [isNativeHost, activeLfo.id, activeLfo.enabled, activeLfo.targetParamId]);

  // In native host mode, the active strip unit is always the currently hosted AU/VST3 plugin
  const nativeLoadedUnit = useMemo(
    () => (isNativeHost ? selectableUnits.find((p) => p.installed) ?? null : null),
    [isNativeHost, selectableUnits]
  );

  const selectedUnitId = isNativeHost ? (nativeLoadedUnit?.id ?? '') : previewSelectedUnitId;
  const selectedUnit = isNativeHost
    ? nativeLoadedUnit
    : (selectableUnits.find((p) => p.id === previewSelectedUnitId) ?? null);

  // Reset search query when loaded plugin changes
  useEffect(() => {
    setParamSearch('');
  }, [selectedUnit?.id]);

  const filteredParams = useMemo(() => {
    if (!selectedUnit) return [];
    const q = paramSearch.trim().toLowerCase();
    if (!q) return selectedUnit.params;
    return selectedUnit.params.filter((pm) => pm.name.toLowerCase().includes(q));
  }, [selectedUnit, paramSearch]);

  const displayedKnobParams = useMemo(() => {
    if (!isNativeHost) return filteredParams;
    return filteredParams.slice(0, 16);
  }, [isNativeHost, filteredParams]);

  const formatOptionLabel = (unit: PluginUnit) => {
    const modCount = lfos.filter(
      (l) =>
        l.enabled &&
        l.targetParamId &&
        unit.params.some((p) => p.id === l.targetParamId)
    ).length;
    const status = modCount > 0 ? ` · ${modCount} LFO` : unit.bypassed ? ' · Off' : '';
    if (isNativeHost) {
      return `${unit.name} — ${unit.description}${status}`;
    }
    return `Slot 0${unit.slotIndex} — ${unit.name} (${unit.format})${status}`;
  };

  const handleSelectUnit = (unitId: string) => {
    if (isNativeHost) {
      onSelectNativePlugin?.(unitId);
      return;
    }
    setPreviewSelectedUnitId(unitId);
    if (unitId) {
      const found = selectableUnits.find((u) => u.id === unitId);
      if (found && !found.installed) {
        onInstallPlugin(unitId);
      }
    }
  };

  const scanPct = Math.max(0, Math.min(100, Math.round(scanProgress)));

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
              disabled={Boolean(loadingPluginId)}
              onChange={(e) => handleSelectUnit(e.target.value)}
              className="max-w-[360px] appearance-none rounded-[3px] border border-[#4a515e] bg-[#0e1014] py-1.5 pl-3 pr-9 text-xs font-medium text-[#eceff4] outline-none focus:border-[#c8cfd8] disabled:opacity-60"
            >
              <option value="">
                {isNativeHost
                  ? plugins.length === 0
                    ? isScanning
                      ? `Scanning installed plugins (${scanPct}%)...`
                      : 'No installed AU/VST3 plugins found...'
                    : 'Select Installed Instrument or FX...'
                  : 'Select Instrument or FX...'}
              </option>
              {instrumentUnits.length > 0 && (
                <optgroup label={`Instruments (${instrumentUnits.length})`}>
                  {instrumentUnits.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {formatOptionLabel(unit)}
                    </option>
                  ))}
                </optgroup>
              )}
              {fxUnits.length > 0 && (
                <optgroup label={`Effects (${fxUnits.length})`}>
                  {fxUnits.map((unit) => (
                    <option key={unit.id} value={unit.id}>
                      {formatOptionLabel(unit)}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
            <ChevronDown className="pointer-events-none absolute right-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9ca3af]" />
          </div>

          {loadingPluginId ? (
            <span className="flex items-center gap-1.5 font-mono text-[11px] text-amber-300">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              <span>Loading plugin...</span>
            </span>
          ) : (
            <span className="hidden md:inline font-mono text-[11px] text-[#7e8592]">
              Target for{' '}
              <strong style={{ color: activeLfo.accentHex }}>LFO 0{activeLfo.id}</strong>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2.5">
          {selectedUnit && (
            <button
              type="button"
              onClick={() => handleSelectUnit('')}
              className="flex items-center gap-1 rounded-[3px] border border-[#343a46] bg-[#12151a] px-2.5 py-1.5 font-mono text-[10px] text-[#969da8] transition-colors hover:border-[#6c7482] hover:text-[#eceff4] whitespace-nowrap"
            >
              <X className="h-3 w-3" />
              <span>{isNativeHost ? 'Unload' : 'Close'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenScanner}
            className="flex items-center gap-1.5 rounded-[3px] border border-[#4b5260] bg-[#191c22] px-3 py-1.5 text-xs font-medium text-[#e5e8ee] transition-colors hover:border-[#aeb6c2] whitespace-nowrap"
          >
            <Radar className={`h-3.5 w-3.5 text-amber-400 ${isScanning ? 'animate-spin' : ''}`} />
            <span>{isScanning ? `Scanning ${scanPct}%` : 'Scan Strip'}</span>
          </button>
        </div>
      </div>

      {/* Native Empty / Initial Scan State */}
      {isNativeHost && plugins.length === 0 && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-[4px] border border-[#2a2f38] bg-[#101217] px-4 py-3">
          <div className="flex-1 min-w-[220px]">
            <p className="text-xs font-medium text-[#d6dbe3]">
              {isScanning
                ? `Scanning system AU & VST3 plugins... ${scanPct}%`
                : 'No installed AU or VST3 plugins indexed yet.'}
            </p>
            {isScanning && (
              <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-[#1c1f26]">
                <div
                  className="h-full bg-amber-400 transition-all duration-150"
                  style={{ width: `${Math.max(4, scanPct)}%` }}
                />
              </div>
            )}
          </div>

          {!isScanning && (
            <button
              type="button"
              onClick={() => onTriggerNativeScan?.(true)}
              className="brushed-silver flex items-center gap-1.5 rounded-[3px] px-3 py-1.5 text-xs font-bold text-[#121418] hover:brightness-105"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>Scan Installed Plugins</span>
            </button>
          )}
        </div>
      )}

      {/* Selected Instrument or FX Title & Selectable Parameters */}
      {selectedUnit && (
        <div className="mt-4 border-t border-white/[0.08] pt-4">
          {/* Selected Unit Title Row */}
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="font-mono text-[10px] font-semibold tracking-wider text-[#89919e]">
                  {isNativeHost
                    ? `${selectedUnit.category === 'instrument' ? 'INSTRUMENT' : 'EFFECT'} · ${selectedUnit.description}`
                    : `${selectedUnit.category === 'instrument' ? 'INSTRUMENT' : 'EFFECT'} · SLOT 0${selectedUnit.slotIndex}`}
                </span>
                {!isNativeHost && (
                  <>
                    <span className="text-[#4a505b]" aria-hidden="true">
                      ·
                    </span>
                    <span className="font-mono text-[10px] text-[#7c838f]">
                      {selectedUnit.format}
                    </span>
                  </>
                )}
              </div>
              <h2 className="mt-0.5 text-base font-semibold tracking-wide text-[#f0f2f6]">
                {selectedUnit.name}
              </h2>
            </div>

            <div className="flex items-center gap-2">
              {isNativeHost && activeHostedHasEditor && (
                <button
                  type="button"
                  onClick={() => onOpenHostedEditor?.()}
                  className="flex items-center gap-1.5 rounded-[3px] border border-[#566070] bg-[#1b2029] px-2.5 py-1 font-mono text-[10px] font-semibold text-[#e6e9ef] transition-colors hover:border-[#aeb6c2] hover:bg-[#252b36] whitespace-nowrap"
                >
                  <ExternalLink className="h-3 w-3" />
                  <span>OPEN UI</span>
                </button>
              )}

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
          </div>

          {/* Selectable Parameters Row (Click any parameter to attach directly to active LFO) */}
          <div className="mb-4 rounded-[4px] border border-[#2a2f38] bg-[#101217] px-3 py-2.5">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[10px] font-semibold tracking-wider text-[#8d95a3] whitespace-nowrap">
                SELECT PARAMETER FOR LFO 0{activeLfo.id} ({filteredParams.length}
                {selectedUnit.params.length !== filteredParams.length
                  ? ` / ${selectedUnit.params.length}`
                  : ''}
                ):
              </span>

              {selectedUnit.params.length > 8 && (
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-[#6b7280]" />
                  <input
                    type="text"
                    value={paramSearch}
                    onChange={(e) => setParamSearch(e.target.value)}
                    placeholder={`Filter ${selectedUnit.params.length} parameters...`}
                    className="w-48 rounded-[3px] border border-[#323742] bg-[#0a0b0e] py-1 pl-7 pr-2 text-[11px] text-[#e5e8ee] placeholder-[#6b7280] outline-none focus:border-[#aeb6c2]"
                  />
                </div>
              )}
            </div>

            {filteredParams.length === 0 ? (
              <p className="py-1 font-mono text-[11px] text-[#7c838f]">
                {selectedUnit.params.length === 0
                  ? 'This plugin exposes no automatable parameters.'
                  : 'No parameters match your filter.'}
              </p>
            ) : (
              <div className="flex max-h-28 flex-wrap items-center gap-1.5 overflow-y-auto pr-1">
                {filteredParams.map((pm) => {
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
            )}
          </div>

          {/* Synth Pattern & Playable Chords Bar (Browser Preview Only) */}
          {!isNativeHost && selectedUnit.category === 'instrument' && (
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
          {displayedKnobParams.length > 0 && (
            <div>
              <div className="flex flex-wrap items-center justify-around gap-4 py-1">
                {displayedKnobParams.map((meta) => {
                  const val = params[meta.id] ?? meta.defaultValue;
                  return (
                    <RotaryKnob
                      key={meta.id}
                      paramId={meta.id}
                      midiLabel={`${meta.pluginName}: ${meta.name}`}
                      label={meta.shortName}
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
              {isNativeHost && filteredParams.length > displayedKnobParams.length && (
                <p className="mt-2 text-center font-mono text-[10px] text-[#7c838f]">
                  Showing first {displayedKnobParams.length} of {filteredParams.length} parameters —
                  use the filter above to inspect other knobs.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
