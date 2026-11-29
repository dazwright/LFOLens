/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cable, Play, Power, Radar, Radio, Redo2, Square, Undo2, X } from 'lucide-react';
import type {
  CrossModRouting,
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
import { useDesignHistory, type DesignSnapshot } from './hooks/useDesignHistory';
import {
  MidiLearnProvider,
  useMidiActivity,
  useMidiLearn,
} from './context/MidiLearnContext';
import { cloneControlPoints, normToFreeRateHz, normToSyncDivision } from './utils/lfo';
import { clamp } from './utils/math';
import { MidiLearnBar } from './components/MidiLearnBar';
import { LfoWorkspace } from './components/LfoWorkspace';
import { ChannelStripRack } from './components/ChannelStripRack';
import { PluginScannerModal } from './components/PluginScannerModal';
import { DragCableOverlay } from './components/DragCableOverlay';
import { TopBarMacroDial } from './components/TopBarMacroDial';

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

function createInitialSnapshot(): DesignSnapshot {
  return {
    lfos: createInitialLfos(),
    crossMod: {
      enabled: false,
      sourceLfoId: 1,
      targetLfoId: 2,
      targetParam: 'rate',
      rateAmount: 0.55,
      depthAmount: 0.45,
    },
    params: createDefaultParams(),
    pluginStates: INITIAL_PLUGINS.map((p) => ({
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
  } = useDesignHistory(createInitialSnapshot);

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
    activePresetId,
  } = snapshot;

  const plugins: PluginUnit[] = useMemo(() => {
    const stateMap = new Map(pluginStates.map((s) => [s.id, s]));
    return INITIAL_PLUGINS.map((p) => {
      const st = stateMap.get(p.id);
      return st ? { ...p, installed: st.installed, bypassed: st.bypassed } : p;
    });
  }, [pluginStates]);

  const [selectedLfoId, setSelectedLfoId] = useState<number>(1);
  const tapTimesRef = useRef<number[]>([]);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [learnLfoId, setLearnLfoId] = useState<number | null>(null);
  const [dragState, setDragState] = useState<DragModState | null>(null);
  const [scannerOpen, setScannerOpen] = useState<boolean>(false);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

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
    audioEngine.setModDepthMultiplier(modDepthMultiplier);
  }, [modDepthMultiplier]);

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

  const handleSetBpm = useCallback(
    (nextOrUpdater: number | ((prevBpm: number) => number)) => {
      commit(
        'DAW Tempo',
        (prev) => {
          const raw =
            typeof nextOrUpdater === 'function' ? nextOrUpdater(prev.bpm) : nextOrUpdater;
          const clamped = Math.max(40, Math.min(240, Math.round(raw)));
          return clamped === prev.bpm ? prev : { ...prev, bpm: clamped };
        },
        'global:bpm'
      );
    },
    [commit]
  );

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
      handleSetBpm(nextBpm);
    }
  };

  const applyPreset = useCallback(
    (preset: FactoryPreset) => {
      commit(`Load Preset: ${preset.name}`, (prev) => ({
        ...prev,
        activePresetId: preset.id,
        crossMod: { ...prev.crossMod, enabled: false },
        bpm: preset.bpm,
        filterMode: preset.filterMode,
        pattern: preset.pattern,
        params: {
          ...createDefaultParams(),
          ...prev.params,
          ...preset.params,
        },
        lfos: prev.lfos.map((slot) => {
          const override = preset.lfos.find((o) => o.id === slot.id);
          if (!override) return slot;
          const nextTarget =
            override.targetParamId !== undefined ? override.targetParamId : slot.targetParamId;
          const nextFn =
            override.internalFunction !== undefined
              ? override.internalFunction
              : inferInternalFunctionFromParam(nextTarget);
          return {
            ...slot,
            ...override,
            internalFunction: nextFn,
            warpNodes: override.warpNodes ? cloneControlPoints(override.warpNodes) : [],
            morph: override.morph !== undefined ? override.morph : 0,
            quantize: override.quantize !== undefined ? override.quantize : false,
            quantizeSteps: override.quantizeSteps !== undefined ? override.quantizeSteps : 8,
            humanize: override.humanize !== undefined ? override.humanize : false,
            phaseLock:
              override.phaseLock !== undefined
                ? override.phaseLock
                : override.syncMode !== undefined
                  ? override.syncMode
                  : slot.phaseLock,
            crossfadeSourceId:
              override.crossfadeSourceId !== undefined ? override.crossfadeSourceId : null,
            crossfadeAmount:
              override.crossfadeAmount !== undefined ? override.crossfadeAmount : 0,
            stepSeqEnabled:
              override.stepSeqEnabled !== undefined ? override.stepSeqEnabled : false,
            stepSeqLength:
              override.stepSeqLength !== undefined ? override.stepSeqLength : slot.stepSeqLength,
            stepSeqSteps: override.stepSeqSteps
              ? override.stepSeqSteps.map((s) => ({ ...s }))
              : slot.stepSeqSteps,
            frozen: override.frozen !== undefined ? override.frozen : false,
            randomSeed: undefined,
          };
        }),
      }));
      showNotice(`Loaded preset: ${preset.name}`);
    },
    [commit, showNotice]
  );

  const handleTogglePlay = async () => {
    const playing = await audioEngine.togglePlay();
    setIsPlaying(playing);
  };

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
    },
    [commit]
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

  const handleToggleLfoLensBypass = useCallback(() => {
    commit(
      lfoLensBypassed ? 'Engage LFO Lens' : 'Bypass LFO Lens',
      (prev) => ({ ...prev, lfoLensBypassed: !prev.lfoLensBypassed })
    );
  }, [commit, lfoLensBypassed]);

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
      }
    },
    [commit]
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

  const handleTogglePluginBypass = useCallback(
    (pluginId: string) => {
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
    [commit, plugins]
  );

  const handleInstallPlugin = useCallback(
    (pluginId: string) => {
      const found = plugins.find((p) => p.id === pluginId);
      commit(found ? `Insert ${found.name}` : 'Insert Strip Plugin', (prev) => ({
        ...prev,
        pluginStates: prev.pluginStates.map((p) =>
          p.id === pluginId ? { ...p, installed: true, bypassed: false } : p
        ),
      }));
      if (found) showNotice(`Inserted ${found.name} on Channel Strip Slot 0${found.slotIndex}`);
    },
    [commit, plugins, showNotice]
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
                  VST3 · AU
                </span>
              </div>

              {/* Center Host Calibration: Preset, Undo/Redo, Mod Depth, DAW Tempo Sync Clock, Scan Strip */}
              <div className="flex flex-wrap items-center gap-2.5">
                <label className="flex items-center gap-2 text-xs font-semibold text-[#1c212a]">
                  <span className="steel-engraved hidden sm:inline tracking-wider text-[10px]">
                    PRESET
                  </span>
                  <select
                    aria-label="Select Factory Preset"
                    value={activePresetId}
                    onChange={(e) => {
                      const preset = FACTORY_PRESETS.find((p) => p.id === e.target.value);
                      if (preset) applyPreset(preset);
                    }}
                    className="steel-cutout rounded-[3px] border border-[#12161d]/70 bg-[#15171c] px-2.5 py-1.5 font-sans text-xs font-medium text-[#e8ebf0] outline-none focus:ring-2 focus:ring-amber-500/70"
                  >
                    {FACTORY_PRESETS.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>

                {/* Undo / Redo Hardware Rocker Pair */}
                <div
                  className="steel-cutout flex items-center rounded-[3px] border border-[#12161d]/70 bg-[#15171c] text-[#e8ebf0]"
                  role="group"
                  aria-label="Undo and Redo History"
                >
                  <button
                    type="button"
                    onClick={undo}
                    disabled={!canUndo}
                    aria-label={nextUndoLabel ? `Undo: ${nextUndoLabel}` : 'Undo'}
                    title={
                      nextUndoLabel
                        ? `Undo: ${nextUndoLabel} (⌘Z / Ctrl+Z)`
                        : 'Nothing to undo (⌘Z / Ctrl+Z)'
                    }
                    className="flex items-center gap-1 border-r border-white/10 px-2 py-1.5 font-mono text-[10px] font-semibold text-[#d8dce3] transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">UNDO</span>
                  </button>
                  <button
                    type="button"
                    onClick={redo}
                    disabled={!canRedo}
                    aria-label={nextRedoLabel ? `Redo: ${nextRedoLabel}` : 'Redo'}
                    title={
                      nextRedoLabel
                        ? `Redo: ${nextRedoLabel} (⇧⌘Z / Ctrl+Y)`
                        : 'Nothing to redo (⇧⌘Z / Ctrl+Y)'
                    }
                    className="flex items-center gap-1 px-2 py-1.5 font-mono text-[10px] font-semibold text-[#d8dce3] transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
                  >
                    <Redo2 className="h-3.5 w-3.5" />
                    <span className="hidden md:inline">REDO</span>
                  </button>
                </div>

                {/* Global Modulation Depth Multiplier Performance Dial */}
                <TopBarMacroDial
                  value={modDepthMultiplier}
                  defaultValue={1.0}
                  onChange={handleModDepthMultiplierChange}
                  onGestureStart={() => beginGesture('Global Mod Depth Multiplier')}
                  onGestureEnd={endGesture}
                />

                {/* Host DAW Tempo Clock */}
                <div className="steel-cutout flex items-center rounded-[3px] border border-[#12161d]/70 bg-[#15171c] text-[#e8ebf0]">
                  <span className="border-r border-white/10 px-2 py-1 font-mono text-[10px] font-semibold tracking-wider text-amber-400 whitespace-nowrap">
                    DAW
                  </span>
                  <button
                    type="button"
                    aria-label="Decrease DAW Tempo"
                    onClick={() => handleSetBpm((b) => Math.max(40, b - 1))}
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
                      if (!Number.isNaN(v)) handleSetBpm(v);
                    }}
                    className="w-12 bg-transparent text-center font-mono text-xs font-semibold tabular-nums text-[#f3f5f8] outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                  <span className="pr-1 font-mono text-[10px] text-[#8d95a3]">BPM</span>
                  <button
                    type="button"
                    aria-label="Increase DAW Tempo"
                    onClick={() => handleSetBpm((b) => Math.min(240, b + 1))}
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
                  className="steel-cutout flex items-center gap-1.5 rounded-[3px] border border-[#12161d]/70 bg-[#181b21] px-3 py-1.5 text-xs font-semibold tracking-wide text-[#e8ebf0] transition-colors hover:bg-[#242832] whitespace-nowrap"
                >
                  <Radar className="h-3.5 w-3.5 text-amber-400" />
                  <span>Scan Strip</span>
                </button>

                <MidiLearnHeaderButton />
              </div>

              {/* Right Transport & Bypass */}
              <div className="flex items-center gap-2.5 shrink-0">
                <button
                  type="button"
                  onClick={handleToggleLfoLensBypass}
                  title={lfoLensBypassed ? 'Engage LFO Lens' : 'Bypass LFO Lens'}
                  className={`steel-cutout flex items-center gap-1.5 rounded-[3px] border px-2.5 py-1.5 font-mono text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    lfoLensBypassed
                      ? 'border-[#12161d]/70 bg-[#4b515d] text-[#e5e8ee]'
                      : 'border-[#12161d]/70 bg-[#15171c] text-[#d8dce3] hover:bg-[#232730]'
                  }`}
                >
                  <Power className="h-3.5 w-3.5" />
                  <span>{lfoLensBypassed ? 'BYPASSED' : 'ACTIVE'}</span>
                </button>

                <button
                  type="button"
                  onClick={handleTogglePlay}
                  className={`steel-cutout flex items-center gap-1.5 rounded-[3px] border px-3.5 py-1.5 text-xs font-bold tracking-wider transition-colors whitespace-nowrap ${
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
                bpm={bpm}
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
          onParamChange={handleParamChange}
          onAssignLfoTarget={handleAssignLfoTarget}
          onTogglePluginBypass={handleTogglePluginBypass}
          onInstallPlugin={handleInstallPlugin}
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
        onClose={() => setScannerOpen(false)}
        onAssignLfo={(lfoId, paramId) => handleAssignLfoTarget(lfoId, paramId)}
        onInstallPlugin={handleInstallPlugin}
      />
    </div>
    </MidiLearnProvider>
  );
}
