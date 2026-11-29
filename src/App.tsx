/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Play, Power, Radar, Radio, Square, X } from 'lucide-react';
import type {
  DragModState,
  FactoryPreset,
  FilterMode,
  InternalFunctionType,
  LfoSlot,
  PlayPattern,
  PluginUnit,
} from './types/plugin';
import {
  ALL_PARAMS_MAP,
  createDefaultParams,
  createInitialLfos,
  FACTORY_PRESETS,
  inferInternalFunctionFromParam,
  INITIAL_PLUGINS,
  INTERNAL_FUNCTION_DEFAULT_PARAM,
} from './data/stripPlugins';
import { audioEngine } from './engine/AudioEngine';
import { LfoWorkspace } from './components/LfoWorkspace';
import { ChannelStripRack } from './components/ChannelStripRack';
import { PluginScannerModal } from './components/PluginScannerModal';
import { DragCableOverlay } from './components/DragCableOverlay';

export default function App() {
  const [plugins, setPlugins] = useState<PluginUnit[]>(() => INITIAL_PLUGINS);
  const [params, setParams] = useState<Record<string, number>>(() => createDefaultParams());
  const [lfos, setLfos] = useState<LfoSlot[]>(() => createInitialLfos());
  const [selectedLfoId, setSelectedLfoId] = useState<number>(1);
  const [activePresetId, setActivePresetId] = useState<string>(FACTORY_PRESETS[0].id);

  // Host DAW Tempo (all Tempo-Synced LFOs phase-lock directly to this DAW clock)
  const [bpm, setBpm] = useState<number>(108);
  const tapTimesRef = useRef<number[]>([]);

  const [filterMode, setFilterMode] = useState<FilterMode>('lowpass');
  const [pattern, setPattern] = useState<PlayPattern>('chords');
  const [masterVolume, setMasterVolume] = useState<number>(0.78);
  const [wetDryMix, setWetDryMix] = useState<number>(1.0);
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [lfoLensBypassed, setLfoLensBypassed] = useState<boolean>(false);

  const [learnLfoId, setLearnLfoId] = useState<number | null>(null);
  const [dragState, setDragState] = useState<DragModState | null>(null);
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

  useEffect(() => {
    audioEngine.setLfos(lfos);
  }, [lfos]);

  useEffect(() => {
    audioEngine.setBaseParams(params);
  }, [params]);

  useEffect(() => {
    audioEngine.setBpm(bpm);
  }, [bpm]);

  useEffect(() => {
    audioEngine.setFilterMode(filterMode);
  }, [filterMode]);

  useEffect(() => {
    audioEngine.setPattern(pattern);
  }, [pattern]);

  useEffect(() => {
    audioEngine.setMasterVolume(masterVolume);
  }, [masterVolume]);

  useEffect(() => {
    audioEngine.setWetDryMix(wetDryMix);
  }, [wetDryMix]);

  useEffect(() => {
    audioEngine.setLfoLensBypass(lfoLensBypassed);
  }, [lfoLensBypassed]);

  useEffect(() => {
    const preamp = plugins.find((p) => p.id === 'ph-76-preamp');
    audioEngine.setPreampInstalled(Boolean(preamp?.installed));
    plugins.forEach((p) => audioEngine.setPluginBypass(p.id, p.bypassed));
  }, [plugins]);

  const showNotice = useCallback((msg: string) => {
    setFeedbackNotice(msg);
  }, []);

  useEffect(() => {
    if (!feedbackNotice) return;
    const t = window.setTimeout(() => setFeedbackNotice(null), 2600);
    return () => window.clearTimeout(t);
  }, [feedbackNotice]);

  const handleTapTempo = () => {
    const now = performance.now();
    const recent = tapTimesRef.current.filter((t) => now - t < 2200);
    recent.push(now);
    tapTimesRef.current = recent.slice(-5);
    if (recent.length >= 2) {
      let sum = 0;
      for (let i = 1; i < recent.length; i++) {
        sum += recent[i] - recent[i - 1];
      }
      const avgMs = sum / (recent.length - 1);
      const nextBpm = Math.round(Math.max(40, Math.min(240, 60000 / avgMs)));
      setBpm(nextBpm);
    }
  };

  const applyPreset = useCallback(
    (preset: FactoryPreset) => {
      setActivePresetId(preset.id);
      setBpm(preset.bpm);
      setFilterMode(preset.filterMode);
      setPattern(preset.pattern);
      setParams((prev) => ({
        ...createDefaultParams(),
        ...prev,
        ...preset.params,
      }));
      setLfos((prev) =>
        prev.map((slot) => {
          const override = preset.lfos.find((o) => o.id === slot.id);
          if (!override) return slot;
          const nextTarget =
            override.targetParamId !== undefined ? override.targetParamId : slot.targetParamId;
          const nextFn =
            override.internalFunction !== undefined
              ? override.internalFunction
              : inferInternalFunctionFromParam(nextTarget);
          return { ...slot, ...override, internalFunction: nextFn };
        })
      );
      showNotice(`Loaded preset: ${preset.name}`);
    },
    [showNotice]
  );

  const handleTogglePlay = async () => {
    const playing = await audioEngine.togglePlay();
    setIsPlaying(playing);
  };

  const handleParamChange = useCallback((id: string, value: number) => {
    setParams((prev) => ({ ...prev, [id]: value }));
    audioEngine.setParam(id, value);
  }, []);

  const handleUpdateLfo = useCallback((id: number, patch: Partial<LfoSlot>) => {
    setLfos((prev) => prev.map((slot) => (slot.id === id ? { ...slot, ...patch } : slot)));
  }, []);

  const handleSetInternalFunction = useCallback(
    (lfoId: number, fn: InternalFunctionType) => {
      setLfos((prev) =>
        prev.map((slot) => {
          if (slot.id !== lfoId) return slot;
          if (fn === 'none') {
            const wasInternal = inferInternalFunctionFromParam(slot.targetParamId) !== 'none';
            return {
              ...slot,
              internalFunction: 'none',
              targetParamId: wasInternal ? null : slot.targetParamId,
            };
          }
          const defaultPid = INTERNAL_FUNCTION_DEFAULT_PARAM[fn];
          return {
            ...slot,
            internalFunction: fn,
            targetParamId: defaultPid,
            enabled: true,
            depth: Math.abs(slot.depth) < 0.08 ? 0.5 : slot.depth,
          };
        })
      );
      if (fn !== 'none') {
        showNotice(`Assigned Internal ${fn.toUpperCase()} module to LFO 0${lfoId}`);
      }
    },
    [showNotice]
  );

  const handleAssignLfoTarget = useCallback(
    (lfoId: number, paramId: string) => {
      const inferredFn = inferInternalFunctionFromParam(paramId);
      setLfos((prev) =>
        prev.map((slot) =>
          slot.id === lfoId
            ? {
                ...slot,
                internalFunction: inferredFn,
                targetParamId: paramId,
                enabled: true,
                depth: Math.abs(slot.depth) < 0.08 ? 0.45 : slot.depth,
              }
            : slot
        )
      );
      setSelectedLfoId(lfoId);
      const meta = ALL_PARAMS_MAP[paramId];
      if (meta) {
        showNotice(`LFO 0${lfoId} linked → ${meta.pluginName}: ${meta.name}`);
      }
    },
    [showNotice]
  );

  const handleClearModulation = useCallback((lfoId: number) => {
    setLfos((prev) =>
      prev.map((slot) =>
        slot.id === lfoId
          ? { ...slot, targetParamId: null, internalFunction: 'none' }
          : slot
      )
    );
  }, []);

  const handleToggleLearn = useCallback((lfoId: number) => {
    setLearnLfoId((curr) => (curr === lfoId ? null : lfoId));
  }, []);

  const handleLearnCapture = useCallback(
    (paramId: string) => {
      if (learnLfoId === null) return;
      handleAssignLfoTarget(learnLfoId, paramId);
      setLearnLfoId(null);
    },
    [learnLfoId, handleAssignLfoTarget]
  );

  const handleStartDragMod = useCallback(
    (lfo: LfoSlot, e: React.PointerEvent<HTMLButtonElement>) => {
      e.preventDefault();
      setLearnLfoId(null);
      const rect = e.currentTarget.getBoundingClientRect();
      const startX = rect.left + rect.width / 2;
      const startY = rect.top + rect.height / 2;

      setDragState({
        lfoId: lfo.id,
        accentHex: lfo.accentHex,
        startX,
        startY,
        currentX: e.clientX,
        currentY: e.clientY,
        hoveredParamId: null,
      });
    },
    []
  );

  useEffect(() => {
    if (!dragState) return;

    const findTargetUnderPoint = (
      x: number,
      y: number
    ): { id: string; cx: number; cy: number } | null => {
      const elements = document.elementsFromPoint(x, y);
      for (const el of elements) {
        const host = el.closest('[data-param-id]') as HTMLElement | null;
        if (host) {
          const pid = host.getAttribute('data-param-id');
          if (pid) {
            const r = host.getBoundingClientRect();
            return { id: pid, cx: r.left + r.width / 2, cy: r.top + r.height * 0.42 };
          }
        }
      }
      return null;
    };

    const onPointerMove = (e: PointerEvent) => {
      const hit = findTargetUnderPoint(e.clientX, e.clientY);
      setDragState((prev) =>
        prev
          ? {
              ...prev,
              currentX: hit ? hit.cx : e.clientX,
              currentY: hit ? hit.cy : e.clientY,
              hoveredParamId: hit ? hit.id : null,
            }
          : null
      );
    };

    const onPointerUp = (e: PointerEvent) => {
      const hit = findTargetUnderPoint(e.clientX, e.clientY);
      if (hit) {
        handleAssignLfoTarget(dragState.lfoId, hit.id);
      }
      setDragState(null);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDragState(null);
    };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [dragState !== null, dragState?.lfoId, handleAssignLfoTarget]);

  useEffect(() => {
    if (learnLfoId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setLearnLfoId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [learnLfoId]);

  const handleTogglePluginBypass = useCallback((pluginId: string) => {
    setPlugins((prev) =>
      prev.map((p) => (p.id === pluginId ? { ...p, bypassed: !p.bypassed } : p))
    );
  }, []);

  const handleInstallPlugin = useCallback(
    (pluginId: string) => {
      setPlugins((prev) =>
        prev.map((p) => (p.id === pluginId ? { ...p, installed: true, bypassed: false } : p))
      );
      const found = plugins.find((p) => p.id === pluginId);
      if (found) showNotice(`Inserted ${found.name} on Channel Strip Slot 0${found.slotIndex}`);
    },
    [plugins, showNotice]
  );

  return (
    <div className="min-h-screen bg-[#0a0b0e] text-[#e5e8ee] px-3 py-4 sm:px-6 sm:py-6">
      <div className="mx-auto flex max-w-[1320px] flex-col gap-5">
        {/* MAIN 1970s HI-FI STEREO PLUGIN CHASSIS */}
        <main className="relative flex overflow-hidden rounded-[8px] border border-[#3e434e] shadow-[0_30px_80px_rgba(0,0,0,0.85)]">
          {/* Left Smoked Walnut Side Panel */}
          <div className="walnut-cheek hidden w-3.5 shrink-0 xl:block" aria-hidden="true" />

          {/* Matte Black Anodized Faceplate Core */}
          <div className="chassis-matte-black relative flex-1">
            {/* Corner Machined Silver Rack Fasteners */}
            <div className="rack-screw pointer-events-none absolute left-2.5 top-2.5 h-2.5 w-2.5 rounded-full" />
            <div className="rack-screw pointer-events-none absolute right-2.5 top-2.5 h-2.5 w-2.5 rounded-full" />
            <div className="rack-screw pointer-events-none absolute bottom-2.5 left-2.5 h-2.5 w-2.5 rounded-full" />
            <div className="rack-screw pointer-events-none absolute bottom-2.5 right-2.5 h-2.5 w-2.5 rounded-full" />

            {/* TOP BRUSHED SILVER HI-FI CONTROL BAR */}
            <header className="brushed-silver flex flex-wrap items-center justify-between gap-4 border-b border-black/45 px-5 py-3 text-[#14161a] sm:px-7">
              <div className="flex items-baseline gap-3 whitespace-nowrap shrink-0">
                <h1 className="text-xl font-bold tracking-[0.16em] text-[#111317]">LFO LENS</h1>
                <span className="font-mono text-[11px] font-semibold tracking-[0.12em] text-[#3a3f4a]">
                  VST3 · AU
                </span>
              </div>

              {/* Center Host Calibration: Preset, DAW Tempo Sync Clock, Scan Strip */}
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#232730]">
                  <span className="hidden sm:inline tracking-wider text-[10px]">PRESET</span>
                  <select
                    aria-label="Select Factory Preset"
                    value={activePresetId}
                    onChange={(e) => {
                      const preset = FACTORY_PRESETS.find((p) => p.id === e.target.value);
                      if (preset) applyPreset(preset);
                    }}
                    className="rounded-[3px] border border-[#22252b]/45 bg-[#15171c] px-2.5 py-1.5 font-sans text-xs font-medium text-[#e8ebf0] outline-none focus:ring-2 focus:ring-amber-500/70"
                  >
                    {FACTORY_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>

                {/* Host DAW Tempo Clock */}
                <div className="flex items-center rounded-[3px] border border-[#22252b]/45 bg-[#15171c] text-[#e8ebf0]">
                  <span className="border-r border-white/10 px-2 py-1 font-mono text-[10px] font-semibold tracking-wider text-amber-400 whitespace-nowrap">
                    DAW
                  </span>
                  <button
                    type="button"
                    aria-label="Decrease DAW Tempo"
                    onClick={() => setBpm((b) => Math.max(40, b - 1))}
                    className="px-2 py-1 font-mono text-xs text-[#9ca3af] hover:text-white"
                  >
                    −
                  </button>
                  <input
                    type="number"
                    aria-label="Host DAW Tempo BPM"
                    min={40}
                    max={240}
                    value={bpm}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isNaN(v)) setBpm(Math.max(40, Math.min(240, v)));
                    }}
                    className="w-12 bg-transparent text-center font-mono text-xs font-semibold tabular-nums text-[#f3f5f8] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                  <span className="pr-1 font-mono text-[10px] text-[#8d95a3]">BPM</span>
                  <button
                    type="button"
                    aria-label="Increase DAW Tempo"
                    onClick={() => setBpm((b) => Math.min(240, b + 1))}
                    className="px-2 py-1 font-mono text-xs text-[#9ca3af] hover:text-white"
                  >
                    +
                  </button>
                  <button
                    type="button"
                    onClick={handleTapTempo}
                    title="Tap to set Host DAW Tempo"
                    className="border-l border-white/10 px-2 py-1 font-mono text-[10px] font-semibold text-[#cfd5de] hover:bg-white/10 hover:text-white"
                  >
                    TAP
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => setScannerOpen(true)}
                  className="flex items-center gap-1.5 rounded-[3px] border border-[#191c22]/50 bg-[#181b21] px-3 py-1.5 text-xs font-semibold tracking-wide text-[#e8ebf0] transition-colors hover:bg-[#242832] whitespace-nowrap"
                >
                  <Radar className="h-3.5 w-3.5 text-amber-400" />
                  <span>Scan Strip</span>
                </button>
              </div>

              {/* Right Transport & Bypass */}
              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setLfoLensBypassed((b) => !b)}
                  title={lfoLensBypassed ? 'Engage LFO Lens' : 'Bypass LFO Lens'}
                  className={`flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1.5 font-mono text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    lfoLensBypassed
                      ? 'border-black/40 bg-[#4b515d] text-[#e5e8ee]'
                      : 'border-black/40 bg-[#15171c] text-[#d8dce3] hover:bg-[#232730]'
                  }`}
                >
                  <Power className="h-3.5 w-3.5" />
                  <span>{lfoLensBypassed ? 'BYPASSED' : 'ACTIVE'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleTogglePlay}
                  className={`flex items-center gap-1.5 rounded-[3px] border px-3.5 py-1.5 text-xs font-bold tracking-wider transition-colors whitespace-nowrap ${
                    isPlaying
                      ? 'border-[#8f2d1b] bg-[#b53a24] text-white hover:bg-[#c8432b]'
                      : 'border-[#121418] bg-[#14161b] text-[#f4f6f9] hover:bg-[#232730]'
                  }`}
                >
                  {isPlaying ? (
                    <>
                      <Square className="h-3.5 w-3.5 fill-current" />
                      <span>STOP AUDIO</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5 fill-current text-amber-400" />
                      <span>AUDITION</span>
                    </>
                  )}
                </button>
              </div>
            </header>

            {/* ACTIVE LEARN MODE OR ROUTING CONFIRMATION STRIP */}
            {(learnLfoId !== null || feedbackNotice) && (
              <div
                className={`flex items-center justify-between gap-3 border-b px-6 py-2 text-xs ${
                  learnLfoId !== null
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-100'
                    : 'border-white/[0.08] bg-[#181b22] text-[#d6dbe3]'
                }`}
              >
                <div className="flex items-center gap-2">
                  {learnLfoId !== null && <Radio className="h-3.5 w-3.5 text-amber-400" />}
                  <span>
                    {learnLfoId !== null
                      ? `Learn Armed for LFO 0${learnLfoId} — click or turn any knob on the Instrument, selected Chain FX, or active internal module.`
                      : feedbackNotice}
                  </span>
                </div>
                {learnLfoId !== null && (
                  <button
                    type="button"
                    onClick={() => setLearnLfoId(null)}
                    className="flex items-center gap-1 rounded-[2px] border border-amber-400/40 px-2 py-0.5 font-mono text-[10px] hover:bg-amber-400/15"
                  >
                    <X className="h-3 w-3" />
                    <span>CANCEL</span>
                  </button>
                )}
              </div>
            )}

            {/* FACEPLATE BODY: OPTICAL LENS AT TOP, LFO TABS + STEREO OUTPUT + WET/DRY BELOW */}
            <div className="p-5 sm:p-6">
              <LfoWorkspace
                lfos={lfos}
                selectedLfoId={selectedLfoId}
                bpm={bpm}
                params={params}
                filterMode={filterMode}
                masterVolume={masterVolume}
                wetDryMix={wetDryMix}
                lfoLensBypassed={lfoLensBypassed}
                learnLfoId={learnLfoId}
                draggingLfoId={dragState?.lfoId ?? null}
                hoveredParamId={dragState?.hoveredParamId ?? null}
                onSelectLfo={setSelectedLfoId}
                onUpdateLfo={handleUpdateLfo}
                onSetInternalFunction={handleSetInternalFunction}
                onToggleLearn={handleToggleLearn}
                onStartDragMod={handleStartDragMod}
                onParamChange={handleParamChange}
                onFilterModeChange={setFilterMode}
                onMasterVolumeChange={setMasterVolume}
                onWetDryMixChange={setWetDryMix}
                onLearnCapture={handleLearnCapture}
                onClearModulation={handleClearModulation}
              />
            </div>
          </div>

          {/* Right Smoked Walnut Side Panel */}
          <div className="walnut-cheek hidden w-3.5 shrink-0 xl:block" aria-hidden="true" />
        </main>

        {/* HOST INSTRUMENT ABOVE SELECTABLE CHAIN FX DROPDOWN */}
        <ChannelStripRack
          plugins={plugins}
          params={params}
          lfos={lfos}
          selectedLfoId={selectedLfoId}
          pattern={pattern}
          isDraggingMod={dragState !== null}
          hoveredParamId={dragState?.hoveredParamId ?? null}
          learnActive={learnLfoId !== null}
          onParamChange={handleParamChange}
          onAssignLfoTarget={handleAssignLfoTarget}
          onTogglePluginBypass={handleTogglePluginBypass}
          onInstallPlugin={handleInstallPlugin}
          onPatternChange={setPattern}
          onTriggerChord={(idx) => audioEngine.triggerManualChord(idx)}
          onLearnCapture={handleLearnCapture}
          onClearModulation={handleClearModulation}
          onOpenScanner={() => setScannerOpen(true)}
        />
      </div>

      <DragCableOverlay dragState={dragState} />

      <PluginScannerModal
        open={scannerOpen}
        plugins={plugins}
        lfos={lfos}
        params={params}
        onClose={() => setScannerOpen(false)}
        onAssignLfo={(lfoId, paramId) => handleAssignLfoTarget(lfoId, paramId)}
        onInstallPlugin={handleInstallPlugin}
      />
    </div>
  );
}
