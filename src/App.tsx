/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cable, Radio, X } from 'lucide-react';
import type {
  CrossModRouting,
  DragModState,
  FilterMode,
  InternalFunctionType,
  LfoSlot,
  ParamMeta,
  PlayPattern,
  PluginUnit,
} from './types/plugin';
import {
  ALL_PARAMS_MAP,
  clearDynamicHostedParams,
  createDefaultParams,
  createInitialLfos,
  FACTORY_PRESETS,
  inferInternalFunctionFromParam,
  INITIAL_PLUGINS,
  INTERNAL_FUNCTION_DEFAULT_PARAM,
  registerDynamicHostedParams,
} from './data/stripPlugins';
import { audioEngine } from './engine/AudioEngine';
import { useDesignHistory, type DesignSnapshot } from './hooks/useDesignHistory';
import {
  MidiLearnProvider,
  useMidiActivity,
  useMidiLearn,
} from './context/MidiLearnContext';
import { normToFreeRateHz, normToSyncDivision } from './utils/lfo';
import { clamp } from './utils/math';
import {
  getNativeHostInfo,
  isNativeJuceHost,
  nativeLoadPlugin,
  nativeOpenPluginEditor,
  nativeReady,
  nativeSetBypass,
  nativeSetDspConfig,
  nativeSetHostedParam,
  nativeStartScan,
  nativeUnloadPlugin,
  subscribeNativeScanProgress,
  subscribeNativeTelemetry,
  type NativeHostedPlugin,
  type NativePluginSummary,
} from './bridge/nativeBridge';
import { MidiLearnBar } from './components/MidiLearnBar';
import { LfoWorkspace } from './components/LfoWorkspace';
import { ChannelStripRack } from './components/ChannelStripRack';
import { PluginScannerModal } from './components/PluginScannerModal';
import { DragCableOverlay } from './components/DragCableOverlay';

const MidiLearnHeaderButton: React.FC = () => {
  const midi = useMidiLearn();
  const lastActivity = useMidiActivity();
  const [activityFlash, setActivityFlash] = useState(false);

  useEffect(() => {
    if (!lastActivity) return;
    setActivityFlash(true);
    const timer = window.setTimeout(() => {
      setActivityFlash(false);
    }, 160);
    return () => window.clearTimeout(timer);
  }, [lastActivity]);

  if (!midi) return null;
  const count = Object.keys(midi.mappings).length;
  const last = lastActivity;
  const activityTooltip = last
    ? `MIDI Activity — Last input: Ch ${last.channel} · CC ${last.cc} (${last.value}) via ${last.deviceName}`
    : midi.connectionStatus === 'connected'
      ? `MIDI Activity — Connected (${midi.devices.length} input${midi.devices.length === 1 ? '' : 's'}), flashes on incoming CC`
      : 'MIDI Activity — Flashes when incoming MIDI CC data is detected';

  return (
    <div className="steel-cutout flex items-center overflow-hidden rounded-[3px] border border-[#12161d]/70 bg-[#15181e]">
      <button
        type="button"
        aria-pressed={midi.midiLearnActive}
        onClick={midi.toggleMidiLearn}
        title="Global MIDI Learn — click any knob or dial on LFO Lens, then move a physical MIDI controller CC to link"
        className={`flex items-center gap-1.5 px-2.5 py-1.5 font-mono text-[11px] font-semibold tracking-wide transition-colors whitespace-nowrap ${
          midi.midiLearnActive
            ? 'bg-[#10242e] text-[#8ee3f8]'
            : count > 0
              ? 'bg-[#152027] text-[#a5e1f2] hover:bg-[#1b2b34]'
              : 'bg-[#181b21] text-[#e8ebf0] hover:bg-[#242832]'
        }`}
      >
        <Cable
          className={`h-3.5 w-3.5 ${
            midi.midiLearnActive || count > 0 ? 'text-[#5ec9e6]' : 'text-[#9aa4b2]'
          }`}
        />
        <span>
          {midi.midiLearnActive
            ? 'MIDI LEARN'
            : count > 0
              ? `MIDI · ${count}`
              : 'MIDI'}
        </span>
      </button>

      {/* Recessed Vintage Hardware MIDI Activity Indicator Light */}
      <div
        role="status"
        aria-live="off"
        aria-label={activityFlash ? 'MIDI CC activity detected' : 'MIDI activity idle'}
        title={activityTooltip}
        className="flex items-center gap-1.5 border-l border-white/10 bg-[#101318] px-2 py-1.5 select-none"
      >
        <span
          className="relative inline-flex h-2.5 w-2.5 items-center justify-center rounded-full border border-[#323946] bg-[#090c10] shadow-[inset_0_1px_2px_rgba(0,0,0,0.9)]"
          aria-hidden="true"
        >
          <span
            className="h-1.5 w-1.5 rounded-full transition-[background-color,box-shadow] duration-75"
            style={
              activityFlash
                ? {
                    backgroundColor: '#8cf0ff',
                    boxShadow: '0 0 6px #5ec9e6, 0 0 11px rgba(94, 201, 230, 0.85)',
                  }
                : {
                    backgroundColor:
                      midi.connectionStatus === 'connected' ? '#244552' : '#1b2229',
                    boxShadow: 'inset 0 1px 1px rgba(0, 0, 0, 0.75)',
                  }
            }
          />
        </span>
        <span
          className={`font-mono text-[8.5px] font-semibold tracking-[0.12em] transition-colors duration-75 ${
            activityFlash ? 'text-[#8ee3f8]' : 'text-[#6c7583]'
          }`}
        >
          IN
        </span>
      </div>
    </div>
  );
};

function createInitialSnapshot(isNativeHost: boolean): DesignSnapshot {
  return {
    lfos: createInitialLfos(isNativeHost),
    crossMod: {
      enabled: false,
      sourceLfoId: 1,
      targetLfoId: 2,
      targetParam: 'rate',
      rateAmount: 0.55,
      depthAmount: 0.45,
    },
    params: createDefaultParams(),
    pluginStates: isNativeHost
      ? []
      : INITIAL_PLUGINS.map((p) => ({
          id: p.id,
          installed: p.installed,
          bypassed: p.bypassed,
        })),
    bpm: 108,
    filterMode: 'lowpass',
    pattern: 'chords',
    masterVolume: 0.78,
    wetDryMix: 1.0,
    modDepthMultiplier: 1.0,
    lfoLensBypassed: false,
    activePresetId: FACTORY_PRESETS[0].id,
  };
}

export default function App() {
  const isNativeHost = useMemo(() => isNativeJuceHost(), []);
  const nativeHostInfo = useMemo(() => getNativeHostInfo(), []);
  const manufacturerLabel = (nativeHostInfo?.manufacturer || 'Daz Corp').toUpperCase();

  const {
    snapshot,
    canUndo,
    canRedo,
    nextUndoLabel,
    nextRedoLabel,
    lastActionNotice,
    commit,
    beginGesture,
    endGesture,
    undo,
    redo,
  } = useDesignHistory(() => createInitialSnapshot(isNativeHost));

  const {
    lfos,
    crossMod,
    params,
    pluginStates,
    bpm,
    filterMode,
    pattern,
    masterVolume,
    wetDryMix,
    modDepthMultiplier,
    lfoLensBypassed,
  } = snapshot;

  // Real JUCE 8 hosted AU/VST3 state (used exclusively when isNativeHost === true)
  const [nativePlugins, setNativePlugins] = useState<NativePluginSummary[]>([]);
  const [activeHostedPlugin, setActiveHostedPlugin] = useState<NativeHostedPlugin | null>(null);
  const [nativeScanning, setNativeScanning] = useState<boolean>(false);
  const [nativeScanProgress, setNativeScanProgress] = useState<number>(0);
  const [nativeScanCurrent, setNativeScanCurrent] = useState<string>('');
  const [nativeLoadingPluginId, setNativeLoadingPluginId] = useState<string | null>(null);
  const [nativeHostBpm, setNativeHostBpm] = useState<number | null>(null);
  const nativeParamTextsRef = useRef<Record<string, string>>({});
  const latestParamsRef = useRef<Record<string, number>>(params);
  latestParamsRef.current = params;
  const effectiveBpm = isNativeHost && nativeHostBpm !== null ? nativeHostBpm : bpm;

  const activeHostedParamMetas: ParamMeta[] = useMemo(() => {
    if (!isNativeHost || !activeHostedPlugin) return [];
    return activeHostedPlugin.params.map((p) => {
      const shortName = p.name.length > 14 ? `${p.name.slice(0, 13)}…` : p.name;
      return {
        id: p.id,
        pluginId: activeHostedPlugin.id,
        pluginName: activeHostedPlugin.name,
        name: p.name,
        shortName,
        unit: p.label || '%',
        defaultValue: clamp(p.defaultValue, 0, 1),
        formatValue: (v: number) => {
          const cached = nativeParamTextsRef.current[p.id];
          const base = latestParamsRef.current[p.id] ?? p.value;
          if (cached && Math.abs(v - base) < 0.004) {
            return cached;
          }
          return `${Math.round(clamp(v, 0, 1) * 100)}%`;
        },
      };
    });
  }, [isNativeHost, activeHostedPlugin]);

  // Keep dynamic hosted parameter registry synced with ALL_PARAMS_MAP
  useEffect(() => {
    if (!isNativeHost) return;
    clearDynamicHostedParams();
    if (activeHostedParamMetas.length > 0) {
      registerDynamicHostedParams(activeHostedParamMetas);
    }
    return () => {
      clearDynamicHostedParams();
    };
  }, [isNativeHost, activeHostedParamMetas]);

  const plugins: PluginUnit[] = useMemo(() => {
    if (isNativeHost) {
      return nativePlugins.map((p, idx) => {
        const isLoaded = activeHostedPlugin?.id === p.id;
        const descParts = [p.manufacturer, p.format];
        if (p.pluginCategory && p.pluginCategory !== 'Unknown') {
          descParts.push(p.pluginCategory);
        }
        const fmt: 'AU' | 'VST3' = p.format === 'AU' ? 'AU' : 'VST3';
        return {
          id: p.id,
          name: p.name,
          modelCode: fmt,
          category: p.category,
          format: fmt,
          slotIndex: idx + 1,
          installed: isLoaded,
          bypassed: isLoaded ? activeHostedPlugin.bypassed : false,
          description: descParts.join(' · '),
          params: isLoaded ? activeHostedParamMetas : [],
        };
      });
    }

    const stateMap = new Map(pluginStates.map((s) => [s.id, s]));
    return INITIAL_PLUGINS.map((p) => {
      const st = stateMap.get(p.id);
      return st ? { ...p, installed: st.installed, bypassed: st.bypassed } : p;
    });
  }, [isNativeHost, nativePlugins, activeHostedPlugin, activeHostedParamMetas, pluginStates]);

  const [selectedLfoId, setSelectedLfoId] = useState<number>(1);
  const [learnLfoId, setLearnLfoId] = useState<number | null>(null);
  const [dragState, setDragState] = useState<DragModState | null>(null);
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

  const showNotice = useCallback((msg: string) => {
    setFeedbackNotice(msg);
  }, []);

  const syncLoadedHostedPlugin = useCallback(
    (hosted: NativeHostedPlugin | null, clearStaleTargets: boolean) => {
      nativeParamTextsRef.current = {};
      if (hosted) {
        for (const p of hosted.params) {
          nativeParamTextsRef.current[p.id] = p.text;
        }
      }
      setActiveHostedPlugin(hosted);

      commit(
        hosted ? `Load ${hosted.name}` : 'Unload Hosted Plugin',
        (prev) => {
          const nextParams: Record<string, number> = {};
          for (const [k, v] of Object.entries(prev.params)) {
            if (!k.startsWith('hosted.')) {
              nextParams[k] = v;
            }
          }
          if (hosted) {
            for (const p of hosted.params) {
              nextParams[p.id] = clamp(p.value, 0, 1);
            }
          }
          const nextLfos = clearStaleTargets
            ? prev.lfos.map((slot) =>
                slot.targetParamId?.startsWith('hosted.')
                  ? { ...slot, targetParamId: null }
                  : slot
              )
            : prev.lfos;
          return {
            ...prev,
            params: nextParams,
            lfos: nextLfos,
          };
        },
        hosted ? `native:load:${hosted.id}` : 'native:unload'
      );
    },
    [commit]
  );

  // Native JUCE 8 handshake, plugin scan subscription, and DAW telemetry subscription
  useEffect(() => {
    if (!isNativeHost) return;
    let cancelled = false;

    const unsubScan = subscribeNativeScanProgress((progress) => {
      if (cancelled) return;
      setNativeScanning(progress.scanning);
      setNativeScanProgress(progress.progress);
      setNativeScanCurrent(progress.currentPlugin || '');
      if (Array.isArray(progress.plugins)) {
        setNativePlugins(progress.plugins);
      }
    });

    const unsubTelemetry = subscribeNativeTelemetry((t) => {
      if (cancelled) return;
      audioEngine.applyNativeTelemetry(t);
      if (t.bpm >= 40 && t.bpm <= 240) {
        const rounded = Math.round(t.bpm * 10) / 10;
        setNativeHostBpm((prev) => (prev === null || Math.abs(prev - rounded) >= 0.5 ? rounded : prev));
      }
    });

    nativeReady()
      .then((res) => {
        if (cancelled) return;
        const discovered = Array.isArray(res.plugins) ? res.plugins : [];
        setNativePlugins(discovered);
        setNativeScanning(Boolean(res.scanning));
        if (res.bpm >= 40 && res.bpm <= 240) {
          setNativeHostBpm(Math.round(res.bpm * 10) / 10);
        }
        if (res.activePlugin) {
          syncLoadedHostedPlugin(res.activePlugin, false);
        }
        if (discovered.length === 0 && !res.scanning) {
          setNativeScanning(true);
          void nativeStartScan(false).catch(() => {
            if (!cancelled) setNativeScanning(false);
          });
        }
      })
      .catch(() => {
        // Ignore transient startup error if host is still initializing
      });

    return () => {
      cancelled = true;
      unsubScan();
      unsubTelemetry();
    };
  }, [isNativeHost, syncLoadedHostedPlugin]);

  // Sync internal Filter/Gate/Pan/Mix/Output configuration to native JUCE DSP
  useEffect(() => {
    if (!isNativeHost) return;
    let filterEnabled = false;
    let gateEnabled = false;
    let panEnabled = false;
    if (!lfoLensBypassed) {
      for (const l of lfos) {
        if (!l.enabled) continue;
        if (l.internalFunction === 'filter') filterEnabled = true;
        else if (l.internalFunction === 'gate') gateEnabled = true;
        else if (l.internalFunction === 'pan') panEnabled = true;
      }
    }
    const modeInt = filterMode === 'bandpass' ? 1 : filterMode === 'highpass' ? 2 : 0;
    void nativeSetDspConfig({
      filterEnabled,
      filterMode: modeInt,
      gateEnabled,
      panEnabled,
      wetDryMix: lfoLensBypassed ? 0 : wetDryMix,
      outputGain: masterVolume,
    }).catch(() => {});
  }, [isNativeHost, lfos, filterMode, wetDryMix, masterVolume, lfoLensBypassed]);

  useEffect(() => {
    audioEngine.setLfos(lfos);
  }, [lfos]);

  useEffect(() => {
    audioEngine.setCrossMod(crossMod);
  }, [crossMod]);

  useEffect(() => {
    audioEngine.setBaseParams(params);
  }, [params]);

  useEffect(() => {
    audioEngine.setBpm(effectiveBpm);
  }, [effectiveBpm]);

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
    audioEngine.setModDepthMultiplier(modDepthMultiplier);
  }, [modDepthMultiplier]);

  useEffect(() => {
    audioEngine.setLfoLensBypass(lfoLensBypassed);
  }, [lfoLensBypassed]);

  useEffect(() => {
    if (isNativeHost) return;
    const preamp = plugins.find((p) => p.id === 'ph-76-preamp');
    audioEngine.setPreampInstalled(Boolean(preamp?.installed));
    plugins.forEach((p) => audioEngine.setPluginBypass(p.id, p.bypassed));
  }, [isNativeHost, plugins]);

  useEffect(() => {
    if (lastActionNotice) {
      showNotice(lastActionNotice.text);
    }
  }, [lastActionNotice, showNotice]);

  useEffect(() => {
    if (!feedbackNotice) return;
    const t = window.setTimeout(() => setFeedbackNotice(null), 2600);
    return () => window.clearTimeout(t);
  }, [feedbackNotice]);

  // Global DAW-standard Undo / Redo keyboard shortcuts (Cmd/Ctrl+Z, Shift+Cmd+Z, Ctrl+Y)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)
      ) {
        return;
      }

      const mod = e.metaKey || e.ctrlKey;
      if (!mod || e.altKey) return;

      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if ((key === 'z' && e.shiftKey) || (key === 'y' && e.ctrlKey && !e.metaKey)) {
        e.preventDefault();
        redo();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [undo, redo]);

  const handleParamChange = useCallback(
    (id: string, value: number) => {
      const meta = ALL_PARAMS_MAP[id];
      const label = meta ? `${meta.pluginName}: ${meta.name}` : `Parameter ${id}`;
      commit(
        label,
        (prev) => ({
          ...prev,
          params: { ...prev.params, [id]: value },
        }),
        `param:${id}`
      );
      audioEngine.setParam(id, value);
      if (isNativeHost && id.startsWith('hosted.')) {
        const idx = Number(id.slice(7));
        if (Number.isInteger(idx) && idx >= 0) {
          void nativeSetHostedParam(idx, value)
            .then((res) => {
              if (res?.text) {
                nativeParamTextsRef.current[id] = res.text;
              }
            })
            .catch(() => {});
        }
      }
    },
    [commit, isNativeHost]
  );

  const handleUpdateLfo = useCallback(
    (id: number, patch: Partial<LfoSlot>, historyLabel?: string, coalesceKey?: string) => {
      commit(
        historyLabel ?? `Update LFO 0${id}`,
        (prev) => ({
          ...prev,
          lfos: prev.lfos.map((slot) => (slot.id === id ? { ...slot, ...patch } : slot)),
        }),
        coalesceKey
      );
    },
    [commit]
  );

  const handleUpdateCrossMod = useCallback(
    (patch: Partial<CrossModRouting>, historyLabel?: string, coalesceKey?: string) => {
      commit(
        historyLabel ?? 'Cross-Modulation Routing',
        (prev) => ({
          ...prev,
          crossMod: { ...prev.crossMod, ...patch },
        }),
        coalesceKey
      );
    },
    [commit]
  );

  const handleSetInternalFunction = useCallback(
    (lfoId: number, fn: InternalFunctionType) => {
      commit(
        fn === 'none'
          ? `Remove Internal FX from LFO 0${lfoId}`
          : `Assign ${fn.toUpperCase()} to LFO 0${lfoId}`,
        (prev) => ({
          ...prev,
          lfos: prev.lfos.map((slot) => {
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
          }),
        })
      );
      if (fn !== 'none') {
        showNotice(`Assigned Internal ${fn.toUpperCase()} module to LFO 0${lfoId}`);
      }
    },
    [commit, showNotice]
  );

  const handleAssignLfoTarget = useCallback(
    (lfoId: number, paramId: string) => {
      if (paramId === `lfo.${lfoId}.morph` || paramId === `lfo.${lfoId}.xfade`) {
        showNotice(`Use a different LFO channel to automate LFO 0${lfoId} modulation controls`);
        return;
      }
      const inferredFn = inferInternalFunctionFromParam(paramId);
      const meta = ALL_PARAMS_MAP[paramId];
      const label = meta
        ? `Link LFO 0${lfoId} → ${meta.pluginName}: ${meta.name}`
        : `Link LFO 0${lfoId}`;

      commit(label, (prev) => ({
        ...prev,
        lfos: prev.lfos.map((slot) =>
          slot.id === lfoId
            ? {
                ...slot,
                internalFunction: inferredFn,
                targetParamId: paramId,
                enabled: true,
                depth: Math.abs(slot.depth) < 0.08 ? 0.45 : slot.depth,
              }
            : slot
        ),
      }));
      setSelectedLfoId(lfoId);
      if (meta) {
        showNotice(`LFO 0${lfoId} linked → ${meta.pluginName}: ${meta.name}`);
      }
    },
    [commit, showNotice]
  );

  const handleClearModulation = useCallback(
    (lfoId: number) => {
      const currentTarget = lfos.find((l) => l.id === lfoId)?.targetParamId;
      const meta = currentTarget ? ALL_PARAMS_MAP[currentTarget] : null;
      const label = meta
        ? `Unlink LFO 0${lfoId} (${meta.shortName})`
        : `Unlink LFO 0${lfoId}`;

      commit(label, (prev) => ({
        ...prev,
        lfos: prev.lfos.map((slot) =>
          slot.id === lfoId
            ? { ...slot, targetParamId: null, internalFunction: 'none' }
            : slot
        ),
      }));
    },
    [commit, lfos]
  );

  const handleFilterModeChange = useCallback(
    (mode: FilterMode) => {
      commit(`Filter Mode: ${mode.toUpperCase()}`, (prev) => ({
        ...prev,
        filterMode: mode,
      }));
    },
    [commit]
  );

  const handlePatternChange = useCallback(
    (nextPattern: PlayPattern) => {
      commit(`Synth Pattern: ${nextPattern.toUpperCase()}`, (prev) => ({
        ...prev,
        pattern: nextPattern,
      }));
    },
    [commit]
  );

  const handleMasterVolumeChange = useCallback(
    (vol: number) => {
      commit(
        'Stereo Output Level',
        (prev) => ({ ...prev, masterVolume: vol }),
        'global:masterVolume'
      );
    },
    [commit]
  );

  const handleWetDryMixChange = useCallback(
    (mix: number) => {
      commit('Wet / Dry Mix', (prev) => ({ ...prev, wetDryMix: mix }), 'global:wetDryMix');
    },
    [commit]
  );

  const handleModDepthMultiplierChange = useCallback(
    (mult: number) => {
      commit(
        'Global Mod Depth Multiplier',
        (prev) => ({ ...prev, modDepthMultiplier: mult }),
        'global:modDepthMultiplier'
      );
    },
    [commit]
  );

  // Global MIDI CC Dispatcher: routes physical MIDI CC 0..1 values to any knob/dial on LFO Lens
  const handleApplyMidiControlValue = useCallback(
    (controlId: string, norm01: number) => {
      const clamped = clamp(norm01, 0, 1);

      if (controlId === 'global.modDepth') {
        const mult = Number((clamped * 2).toFixed(2));
        commit(
          'MIDI: Global Mod Depth',
          (prev) => ({ ...prev, modDepthMultiplier: mult }),
          'midi:global.modDepth'
        );
        return;
      }

      if (controlId === 'global.wetDry') {
        const val = Number(clamped.toFixed(3));
        commit(
          'MIDI: Wet / Dry Mix',
          (prev) => ({ ...prev, wetDryMix: val }),
          'midi:global.wetDry'
        );
        return;
      }

      if (controlId === 'global.output') {
        const val = Number(clamped.toFixed(3));
        commit(
          'MIDI: Stereo Output',
          (prev) => ({ ...prev, masterVolume: val }),
          'midi:global.output'
        );
        return;
      }

      if (controlId === 'global.xmod.rate') {
        const val = Number((clamped * 2 - 1).toFixed(2));
        commit(
          'MIDI: Cross-Mod Rate (FM)',
          (prev) => ({ ...prev, crossMod: { ...prev.crossMod, rateAmount: val } }),
          'midi:global.xmod.rate'
        );
        return;
      }

      if (controlId === 'global.xmod.depth') {
        const val = Number((clamped * 2 - 1).toFixed(2));
        commit(
          'MIDI: Cross-Mod Depth (AM)',
          (prev) => ({ ...prev, crossMod: { ...prev.crossMod, depthAmount: val } }),
          'midi:global.xmod.depth'
        );
        return;
      }

      const lfoMatch =
        /^lfo\.([1-6])\.(attack|decay|sustain|rate|depth|phase|smooth|morph|xfade)$/.exec(
          controlId
        );
      if (lfoMatch) {
        const lfoId = Number(lfoMatch[1]);
        const field = lfoMatch[2];
        commit(
          `MIDI: LFO 0${lfoId} ${field === 'xfade' ? 'Channel Crossfade' : field.charAt(0).toUpperCase() + field.slice(1)}`,
          (prev) => ({
            ...prev,
            lfos: prev.lfos.map((slot) => {
              if (slot.id !== lfoId) return slot;
              switch (field) {
                case 'attack':
                  return { ...slot, attack: Number(clamped.toFixed(3)) };
                case 'decay':
                  return { ...slot, decay: Number(clamped.toFixed(3)) };
                case 'sustain':
                  return { ...slot, sustain: Number(clamped.toFixed(3)) };
                case 'rate': {
                  if (slot.syncMode) {
                    return { ...slot, syncDivision: normToSyncDivision(clamped) };
                  }
                  return { ...slot, rateHz: normToFreeRateHz(clamped) };
                }
                case 'depth':
                  return { ...slot, depth: Number((clamped * 2 - 1).toFixed(2)) };
                case 'phase':
                  return { ...slot, phase: Math.round(clamped * 360) };
                case 'smooth':
                  return { ...slot, smooth: Number(clamped.toFixed(2)) };
                case 'morph':
                  return { ...slot, morph: Number(clamped.toFixed(3)) };
                case 'xfade':
                  return { ...slot, crossfadeAmount: Number(clamped.toFixed(3)) };
                default:
                  return slot;
              }
            }),
          }),
          `midi:${controlId}`
        );
        return;
      }

      // Internal module or external Channel Strip Instrument / FX parameter
      if (ALL_PARAMS_MAP[controlId]) {
        const meta = ALL_PARAMS_MAP[controlId];
        commit(
          `MIDI: ${meta.pluginName}: ${meta.name}`,
          (prev) => ({
            ...prev,
            params: { ...prev.params, [controlId]: clamped },
          }),
          `midi:${controlId}`
        );
        audioEngine.setParam(controlId, clamped);
        if (isNativeHost && controlId.startsWith('hosted.')) {
          const idx = Number(controlId.slice(7));
          if (Number.isInteger(idx) && idx >= 0) {
            void nativeSetHostedParam(idx, clamped)
              .then((res) => {
                if (res?.text) {
                  nativeParamTextsRef.current[controlId] = res.text;
                }
              })
              .catch(() => {});
          }
        }
      }
    },
    [commit, isNativeHost]
  );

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

  const handleSelectNativePlugin = useCallback(
    async (pluginId: string) => {
      if (!isNativeHost) return;
      if (!pluginId) {
        try {
          await nativeUnloadPlugin();
          syncLoadedHostedPlugin(null, true);
          showNotice('Unloaded hosted plugin');
        } catch (err) {
          showNotice(err instanceof Error ? err.message : 'Failed to unload plugin');
        }
        return;
      }

      setNativeLoadingPluginId(pluginId);
      try {
        const res = await nativeLoadPlugin(pluginId);
        if (res.activePlugin) {
          syncLoadedHostedPlugin(res.activePlugin, true);
          showNotice(
            `Loaded ${res.activePlugin.name} (${res.activePlugin.params.length} parameters)`
          );
        } else {
          showNotice('Could not instantiate selected plugin');
        }
      } catch (err) {
        showNotice(err instanceof Error ? err.message : 'Failed to load plugin');
      } finally {
        setNativeLoadingPluginId(null);
      }
    },
    [isNativeHost, syncLoadedHostedPlugin, showNotice]
  );

  const handleOpenHostedEditor = useCallback(() => {
    if (!isNativeHost || !activeHostedPlugin) return;
    void nativeOpenPluginEditor().catch((err) => {
      showNotice(err instanceof Error ? err.message : 'Could not open plugin window');
    });
  }, [isNativeHost, activeHostedPlugin, showNotice]);

  const handleTriggerNativeScan = useCallback(
    (forceRescan: boolean) => {
      if (!isNativeHost) return;
      setNativeScanning(true);
      setNativeScanProgress(0);
      void nativeStartScan(forceRescan).catch((err) => {
        setNativeScanning(false);
        showNotice(err instanceof Error ? err.message : 'Plugin scan failed');
      });
    },
    [isNativeHost, showNotice]
  );

  const handleTogglePluginBypass = useCallback(
    (pluginId: string) => {
      if (isNativeHost) {
        if (!activeHostedPlugin || activeHostedPlugin.id !== pluginId) return;
        const nextBypass = !activeHostedPlugin.bypassed;
        setActiveHostedPlugin((prev) => (prev ? { ...prev, bypassed: nextBypass } : null));
        void nativeSetBypass(nextBypass).catch(() => {});
        return;
      }
      const found = plugins.find((p) => p.id === pluginId);
      const label = found
        ? `${found.bypassed ? 'Engage' : 'Bypass'} ${found.name}`
        : 'Toggle Plugin Bypass';
      commit(label, (prev) => ({
        ...prev,
        pluginStates: prev.pluginStates.map((p) =>
          p.id === pluginId ? { ...p, bypassed: !p.bypassed } : p
        ),
      }));
    },
    [isNativeHost, activeHostedPlugin, commit, plugins]
  );

  const handleInstallPlugin = useCallback(
    (pluginId: string) => {
      if (isNativeHost) {
        void handleSelectNativePlugin(pluginId);
        return;
      }
      const found = plugins.find((p) => p.id === pluginId);
      commit(found ? `Insert ${found.name}` : 'Insert Strip Plugin', (prev) => ({
        ...prev,
        pluginStates: prev.pluginStates.map((p) =>
          p.id === pluginId ? { ...p, installed: true, bypassed: false } : p
        ),
      }));
      if (found) showNotice(`Inserted ${found.name} on Channel Strip Slot 0${found.slotIndex}`);
    },
    [isNativeHost, handleSelectNativePlugin, commit, plugins, showNotice]
  );

  return (
    <MidiLearnProvider
      onApplyMidiValue={handleApplyMidiControlValue}
      onNotice={showNotice}
      onEnterMidiLearn={() => setLearnLfoId(null)}
    >
    <div className="min-h-screen bg-[#0a0b0e] text-[#e5e8ee] px-3 py-4 sm:px-6 sm:py-6">
      <div className="mx-auto flex max-w-[1320px] flex-col gap-5">
        {/* MAIN 1970s HI-FI STEREO PLUGIN CHASSIS */}
        <main className="relative flex overflow-hidden rounded-[8px] border border-[#3e434e] shadow-[0_30px_80px_rgba(0,0,0,0.85)]">
          {/* Left Smoked Walnut Side Panel */}
          <div className="walnut-cheek hidden w-3.5 shrink-0 xl:block" aria-hidden="true" />

          {/* Matte Black Anodized Faceplate Core */}
          <div className="chassis-matte-black relative flex-1">
            {/* Corner Machined Silver Rack Fasteners */}
            <div className="rack-screw pointer-events-none absolute left-2.5 top-2.5 z-10 h-2.5 w-2.5 rounded-full" />
            <div className="rack-screw pointer-events-none absolute right-2.5 top-2.5 z-10 h-2.5 w-2.5 rounded-full" />
            <div className="rack-screw pointer-events-none absolute bottom-2.5 left-2.5 z-10 h-2.5 w-2.5 rounded-full" />
            <div className="rack-screw pointer-events-none absolute bottom-2.5 right-2.5 z-10 h-2.5 w-2.5 rounded-full" />

            {/* TOP BRUSHED STAINLESS STEEL HI-FI CONTROL PANEL */}
            <header className="brushed-steel-panel relative flex flex-wrap items-center justify-between gap-3 border-b-2 border-[#090b0e] px-5 py-3.5 text-[#101318] sm:px-7">
              <div className="flex items-baseline gap-3 whitespace-nowrap shrink-0">
                <h1 className="steel-engraved text-xl font-bold tracking-[0.17em] text-[#0d1015]">
                  LFO LENS
                </h1>
                <span className="steel-engraved font-mono text-[11px] font-semibold tracking-[0.12em] text-[#282e38]">
                  VST3 · AU · {manufacturerLabel}
                </span>
              </div>

              {/* Top-Right MIDI Learn & MIDI IN Activity Lamp */}
              <div className="flex items-center shrink-0">
                <MidiLearnHeaderButton />
              </div>
            </header>

            {/* GLOBAL MIDI LEARN CONTROL BAR (SHOWN WHEN MIDI LEARN IS ACTIVE) */}
            <MidiLearnBar />

            {/* ACTIVE LEARN MODE OR ROUTING / HISTORY CONFIRMATION STRIP */}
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

            {/* FACEPLATE BODY: OPTICAL LENS AT TOP, ENVELOPE + CALIBRATION, THEN LFO TABS */}
            <div className="p-5 sm:p-6">
              <LfoWorkspace
                lfos={lfos}
                crossMod={crossMod}
                selectedLfoId={selectedLfoId}
                bpm={effectiveBpm}
                params={params}
                filterMode={filterMode}
                masterVolume={masterVolume}
                wetDryMix={wetDryMix}
                modDepthMultiplier={modDepthMultiplier}
                lfoLensBypassed={lfoLensBypassed}
                learnLfoId={learnLfoId}
                draggingLfoId={dragState?.lfoId ?? null}
                hoveredParamId={dragState?.hoveredParamId ?? null}
                onSelectLfo={setSelectedLfoId}
                onUpdateLfo={handleUpdateLfo}
                onUpdateCrossMod={handleUpdateCrossMod}
                onSetInternalFunction={handleSetInternalFunction}
                onToggleLearn={handleToggleLearn}
                onStartDragMod={handleStartDragMod}
                onParamChange={handleParamChange}
                onFilterModeChange={handleFilterModeChange}
                onMasterVolumeChange={handleMasterVolumeChange}
                onWetDryMixChange={handleWetDryMixChange}
                onModDepthMultiplierChange={handleModDepthMultiplierChange}
                canUndo={canUndo}
                canRedo={canRedo}
                nextUndoLabel={nextUndoLabel}
                nextRedoLabel={nextRedoLabel}
                onUndo={undo}
                onRedo={redo}
                onLearnCapture={handleLearnCapture}
                onClearModulation={handleClearModulation}
                onBeginGesture={beginGesture}
                onEndGesture={endGesture}
                onNotice={showNotice}
              />
            </div>
          </div>

          {/* Right Smoked Walnut Side Panel */}
          <div className="walnut-cheek hidden w-3.5 shrink-0 xl:block" aria-hidden="true" />
        </main>

        {/* UNIFIED INSTRUMENT / FX SELECTOR PANEL */}
        <ChannelStripRack
          plugins={plugins}
          params={params}
          lfos={lfos}
          selectedLfoId={selectedLfoId}
          pattern={pattern}
          isDraggingMod={dragState !== null}
          hoveredParamId={dragState?.hoveredParamId ?? null}
          learnActive={learnLfoId !== null}
          isNativeHost={isNativeHost}
          isScanning={nativeScanning}
          scanProgress={nativeScanProgress}
          loadingPluginId={nativeLoadingPluginId}
          activeHostedHasEditor={Boolean(activeHostedPlugin?.hasEditor)}
          onParamChange={handleParamChange}
          onAssignLfoTarget={handleAssignLfoTarget}
          onTogglePluginBypass={handleTogglePluginBypass}
          onInstallPlugin={handleInstallPlugin}
          onSelectNativePlugin={(id) => {
            void handleSelectNativePlugin(id);
          }}
          onOpenHostedEditor={handleOpenHostedEditor}
          onTriggerNativeScan={handleTriggerNativeScan}
          onPatternChange={handlePatternChange}
          onTriggerChord={(idx) => audioEngine.triggerManualChord(idx)}
          onLearnCapture={handleLearnCapture}
          onClearModulation={handleClearModulation}
          onOpenScanner={() => setScannerOpen(true)}
          onBeginGesture={beginGesture}
          onEndGesture={endGesture}
        />
      </div>

      <DragCableOverlay dragState={dragState} />

      <PluginScannerModal
        open={scannerOpen}
        plugins={plugins}
        lfos={lfos}
        params={params}
        isNativeHost={isNativeHost}
        nativeScanning={nativeScanning}
        nativeScanProgress={nativeScanProgress}
        nativeScanCurrent={nativeScanCurrent}
        loadingPluginId={nativeLoadingPluginId}
        onClose={() => setScannerOpen(false)}
        onAssignLfo={(lfoId, paramId) => handleAssignLfoTarget(lfoId, paramId)}
        onInstallPlugin={handleInstallPlugin}
        onTriggerNativeScan={handleTriggerNativeScan}
        onLoadNativePlugin={(id) => {
          void handleSelectNativePlugin(id);
        }}
      />
    </div>
    </MidiLearnProvider>
  );
}
