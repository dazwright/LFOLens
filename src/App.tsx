/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Cable, Check, Radio, X } from 'lucide-react';
import type {
  CrossModRouting,
  DragModState,
  LfoSlot,
  ParamMeta,
  PlayPattern,
  StripCcTarget,
} from './types/plugin';
import {
  ALL_PARAMS_MAP,
  clearDynamicHostedParams,
  createDefaultParams,
  createInitialLfos,
  registerDynamicHostedParams,
} from './data/stripPlugins';
import { audioEngine } from './engine/AudioEngine';
import { useDesignHistory, type DesignSnapshot } from './hooks/useDesignHistory';
import {
  MidiLearnProvider,
  useMidiActivity,
  useMidiLearn,
} from './context/MidiLearnContext';
import { TooltipProvider, useTooltips } from './context/TooltipContext';
import { normToFreeRateHz, normToSyncDivision } from './utils/lfo';
import { clamp } from './utils/math';
import {
  getNativeHostInfo,
  isNativeJuceHost,
  nativeReady,
  nativeSetManualCc,
  nativeTriggerCcPulse,
  subscribeNativeTelemetry,
  type NativeIncomingMidi,
} from './bridge/nativeBridge';
import { MidiLearnBar } from './components/MidiLearnBar';
import { LfoWorkspace } from './components/LfoWorkspace';
import { NativeStripRouter } from './components/NativeStripRouter';
import {
  DEMO_SYNTH_CONTROLS,
  DemoTargetInstrument,
  type DemoCcMapping,
} from './components/DemoTargetInstrument';
import { DragCableOverlay } from './components/DragCableOverlay';

const STRIP_CC_STORAGE_KEY = 'lfolens.stripCcTargets.v2';
const LFO_STORAGE_KEY = 'lfolens.lfos.v1';

/** Loads previously saved external MIDI CC Strip Parameter Targets, defaulting to an empty list. */
function loadSavedStripCcTargets(): StripCcTarget[] {
  try {
    const raw = window.localStorage.getItem(STRIP_CC_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: StripCcTarget[] = [];
    for (const t of parsed) {
      if (!t || typeof t.id !== 'string' || typeof t.name !== 'string') continue;
      if (t.kind === 'internal') continue;
      if (typeof t.channel !== 'number' || typeof t.cc !== 'number') continue;
      valid.push({
        id: t.id,
        kind: 'external',
        name: t.name,
        channel: t.channel,
        cc: t.cc,
        defaultValue: typeof t.defaultValue === 'number' ? clamp(t.defaultValue, 0, 1) : 0.5,
      });
    }
    return valid.slice(0, 12);
  } catch {
    return [];
  }
}

/**
 * Loads saved per-LFO envelope, oscillator, and waveform positions for all 6 LFOs,
 * falling back to clean unassigned MIDI FX defaults on first load.
 */
function loadSavedLfos(initialCcTargets: StripCcTarget[]): LfoSlot[] {
  const defaults = createInitialLfos();
  const validExternalIds = new Set(
    initialCcTargets.filter((t) => t.kind === 'external').map((t) => t.id)
  );

  try {
    const raw = window.localStorage.getItem(LFO_STORAGE_KEY);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return defaults;

    return defaults.map((base) => {
      const saved = parsed.find((item) => item && item.id === base.id) as
        | Partial<LfoSlot>
        | undefined;
      if (!saved) return base;

      let targetParamId: string | null = null;
      if (typeof saved.targetParamId === 'string') {
        const isInternalLfoMod = /^lfo\.([1-6])\.(morph|xfade)$/.test(saved.targetParamId);
        if (validExternalIds.has(saved.targetParamId) || isInternalLfoMod) {
          targetParamId = saved.targetParamId;
        }
      }

      return {
        ...base,
        enabled: typeof saved.enabled === 'boolean' ? saved.enabled : base.enabled,
        waveform: typeof saved.waveform === 'string' ? saved.waveform : base.waveform,
        rateHz: typeof saved.rateHz === 'number' ? clamp(saved.rateHz, 0.05, 20) : base.rateHz,
        syncMode: typeof saved.syncMode === 'boolean' ? saved.syncMode : base.syncMode,
        syncDivision:
          typeof saved.syncDivision === 'string' ? saved.syncDivision : base.syncDivision,
        depth: typeof saved.depth === 'number' ? clamp(saved.depth, -1, 1) : base.depth,
        phase: typeof saved.phase === 'number' ? clamp(saved.phase, 0, 360) : base.phase,
        smooth: typeof saved.smooth === 'number' ? clamp(saved.smooth, 0, 1) : base.smooth,
        bipolar: typeof saved.bipolar === 'boolean' ? saved.bipolar : base.bipolar,
        direction:
          saved.direction === 'forward' ||
          saved.direction === 'reverse' ||
          saved.direction === 'pingpong'
            ? saved.direction
            : base.direction,
        delay: typeof saved.delay === 'number' ? clamp(saved.delay, 0, 1) : base.delay,
        rise: typeof saved.rise === 'number' ? clamp(saved.rise, 0, 1) : base.rise,
        envRetrig: typeof saved.envRetrig === 'boolean' ? saved.envRetrig : base.envRetrig,
        targetParamId,
        customNodes:
          Array.isArray(saved.customNodes) && saved.customNodes.length >= 2
            ? saved.customNodes
            : base.customNodes,
        warpNodes: Array.isArray(saved.warpNodes) ? saved.warpNodes : base.warpNodes,
        morphTarget:
          saved.morphTarget && typeof saved.morphTarget === 'object'
            ? saved.morphTarget
            : base.morphTarget,
        morph: typeof saved.morph === 'number' ? clamp(saved.morph, 0, 1) : base.morph,
        quantize: typeof saved.quantize === 'boolean' ? saved.quantize : base.quantize,
        quantizeSteps:
          typeof saved.quantizeSteps === 'number' ? saved.quantizeSteps : base.quantizeSteps,
        humanize: typeof saved.humanize === 'boolean' ? saved.humanize : base.humanize,
        phaseLock: typeof saved.phaseLock === 'boolean' ? saved.phaseLock : base.phaseLock,
        crossfadeSourceId:
          saved.crossfadeSourceId === null ||
          (typeof saved.crossfadeSourceId === 'number' &&
            saved.crossfadeSourceId >= 1 &&
            saved.crossfadeSourceId <= 6 &&
            saved.crossfadeSourceId !== base.id)
            ? saved.crossfadeSourceId
            : base.crossfadeSourceId,
        crossfadeAmount:
          typeof saved.crossfadeAmount === 'number'
            ? clamp(saved.crossfadeAmount, 0, 1)
            : base.crossfadeAmount,
        stepSeqEnabled:
          typeof saved.stepSeqEnabled === 'boolean' ? saved.stepSeqEnabled : base.stepSeqEnabled,
        stepSeqLength:
          typeof saved.stepSeqLength === 'number'
            ? clamp(Math.round(saved.stepSeqLength), 2, 16)
            : base.stepSeqLength,
        stepSeqSteps:
          Array.isArray(saved.stepSeqSteps) && saved.stepSeqSteps.length === 16
            ? saved.stepSeqSteps
            : base.stepSeqSteps,
        frozen: typeof saved.frozen === 'boolean' ? saved.frozen : base.frozen,
      };
    });
  } catch {
    return defaults;
  }
}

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
        data-tip-title="Hardware MIDI Controller Learn"
        data-tip="Maps a physical USB/MIDI controller knob to control LFO Lens's own knobs (like Rate or Depth). Click this, click any knob on LFO Lens, then turn your controller."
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
        data-tip-title="MIDI IN Activity"
        data-tip={activityTooltip}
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

/** Compact brushed-steel header checkbox with high-contrast custom tick box for toggling tooltips. */
const TooltipsHeaderCheckbox: React.FC = () => {
  const { tooltipsEnabled, setTooltipsEnabled } = useTooltips();

  return (
    <label
      data-tip-title="Tooltips"
      data-tip="Show plain-English explanations when hovering over buttons, knobs, and controls."
      className={`steel-cutout flex cursor-pointer items-center gap-2 rounded-[3px] border px-2.5 py-1.5 font-mono text-[10.5px] font-semibold tracking-wide transition-colors select-none whitespace-nowrap ${
        tooltipsEnabled
          ? 'border-amber-400/70 bg-[#211b12] text-[#fce7bc] hover:bg-[#2a2216]'
          : 'border-[#12161d]/70 bg-[#181b21] text-[#8f98a6] hover:bg-[#232731] hover:text-[#cfd6e2]'
      }`}
    >
      <input
        type="checkbox"
        checked={tooltipsEnabled}
        onChange={(e) => setTooltipsEnabled(e.target.checked)}
        className="sr-only"
      />
      <span
        aria-hidden="true"
        className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[2px] border transition-colors ${
          tooltipsEnabled
            ? 'border-amber-300 bg-amber-400 text-[#0d1015] shadow-[0_0_7px_rgba(245,158,11,0.55)]'
            : 'border-[#5a6373] bg-[#0b0d11] text-transparent'
        }`}
      >
        <Check className="h-2.5 w-2.5" strokeWidth={3.5} />
      </span>
      <span>TOOLTIPS</span>
    </label>
  );
};

/** Builds the initial undo-history snapshot using identical MIDI FX defaults in preview and DAW. */
function createInitialSnapshot(initialCcTargets: StripCcTarget[]): DesignSnapshot {
  const baseParams = createDefaultParams();
  for (const t of initialCcTargets) {
    baseParams[t.id] = clamp(t.defaultValue, 0, 1);
  }

  return {
    lfos: loadSavedLfos(initialCcTargets),
    crossMod: {
      enabled: false,
      sourceLfoId: 1,
      targetLfoId: 2,
      targetParam: 'rate',
      rateAmount: 0.55,
      depthAmount: 0.45,
    },
    params: baseParams,
    bpm: 108,
    pattern: 'chords',
    modDepthMultiplier: 1.0,
    lfoLensBypassed: false,
  };
}

export default function App() {
  const isNativeHost = useMemo(() => isNativeJuceHost(), []);
  const initialHostInfo = useMemo(() => getNativeHostInfo(), []);
  const manufacturerLabel = (initialHostInfo?.manufacturer || 'Daz Corp').toUpperCase();

  const [stripCcTargets, setStripCcTargets] = useState<StripCcTarget[]>(() =>
    loadSavedStripCcTargets()
  );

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
  } = useDesignHistory(() => createInitialSnapshot(stripCcTargets));

  const {
    lfos,
    crossMod,
    params,
    bpm,
    pattern,
    modDepthMultiplier,
    lfoLensBypassed,
  } = snapshot;

  const [nativeHostBpm, setNativeHostBpm] = useState<number | null>(null);
  const [lastIncomingMidi, setLastIncomingMidi] = useState<NativeIncomingMidi | null>(null);
  const effectiveBpm = isNativeHost && nativeHostBpm !== null ? nativeHostBpm : bpm;

  // Preview-only demonstration target synth MIDI CC mappings & learn arm state
  const [demoMappings, setDemoMappings] = useState<Record<string, DemoCcMapping>>({});
  const [demoLearnParamId, setDemoLearnParamId] = useState<string | null>(null);
  const demoMidiSeqRef = useRef<number>(1);

  // Register external MIDI CC targets into ALL_PARAMS_MAP synchronously so render #1 has metadata
  const stripCcParamMetas: ParamMeta[] = useMemo(() => {
    const metas: ParamMeta[] = stripCcTargets
      .filter((t) => t.kind === 'external')
      .map((t) => {
        const cleanName = t.name.trim() || `CC ${t.cc}`;
        const shortName = cleanName.length > 14 ? `${cleanName.slice(0, 13)}…` : cleanName;
        return {
          id: t.id,
          pluginId: 'strip-cc',
          pluginName: `MIDI Ch ${t.channel} · CC ${t.cc}`,
          name: cleanName,
          shortName,
          unit: 'CC',
          defaultValue: clamp(t.defaultValue, 0, 1),
          formatValue: (v: number) => `${Math.round(clamp(v, 0, 1) * 127)}`,
        };
      });
    clearDynamicHostedParams();
    registerDynamicHostedParams(metas);
    return metas;
  }, [stripCcTargets]);

  useEffect(() => {
    audioEngine.setStripCcTargets(stripCcTargets);
    try {
      window.localStorage.setItem(STRIP_CC_STORAGE_KEY, JSON.stringify(stripCcTargets));
    } catch {
      // Ignore storage errors inside restricted WebViews
    }
  }, [stripCcTargets, stripCcParamMetas]);

  // Persist all 6 LFOs' independent envelope, oscillator, and waveform positions across sessions
  useEffect(() => {
    try {
      window.localStorage.setItem(LFO_STORAGE_KEY, JSON.stringify(lfos));
    } catch {
      // Ignore storage errors inside restricted WebViews
    }
  }, [lfos]);

  // Forward learned CC strip targets onto the browser preview Example Target Synth at 60fps
  useEffect(() => {
    if (isNativeHost) return;
    const bindings: Array<{ targetParamId: string; ccParamId: string }> = [];
    for (const [demoParamId, mapping] of Object.entries(demoMappings)) {
      const matchingTarget = stripCcTargets.find(
        (t) =>
          t.kind === 'external' &&
          t.channel === mapping.channel &&
          t.cc === mapping.cc
      );
      if (matchingTarget) {
        bindings.push({
          targetParamId: demoParamId,
          ccParamId: matchingTarget.id,
        });
      }
    }
    audioEngine.setPreviewCcBindings(bindings);
  }, [isNativeHost, demoMappings, stripCcTargets]);

  useEffect(() => {
    return () => {
      clearDynamicHostedParams();
    };
  }, []);

  const [selectedLfoId, setSelectedLfoId] = useState<number>(1);
  const [learnLfoId, setLearnLfoId] = useState<number | null>(null);
  const [dragState, setDragState] = useState<DragModState | null>(null);
  const [feedbackNotice, setFeedbackNotice] = useState<string | null>(null);

  const showNotice = useCallback((msg: string) => {
    setFeedbackNotice(msg);
  }, []);

  // Native JUCE 8 handshake & DAW telemetry subscription (zero plugin scanning!)
  useEffect(() => {
    if (!isNativeHost) return;
    let cancelled = false;

    const unsubTelemetry = subscribeNativeTelemetry((t) => {
      if (cancelled) return;
      if (t.bpm >= 40 && t.bpm <= 240) {
        const rounded = Math.round(t.bpm * 10) / 10;
        setNativeHostBpm((prev) =>
          prev === null || Math.abs(prev - rounded) >= 0.5 ? rounded : prev
        );
      }
      if (t.incomingMidi) {
        setLastIncomingMidi(t.incomingMidi);
      }
    });

    nativeReady()
      .then((res) => {
        if (cancelled) return;
        if (res.bpm >= 40 && res.bpm <= 240) {
          setNativeHostBpm(Math.round(res.bpm * 10) / 10);
        }
      })
      .catch(() => {
        // Ignore transient startup error if host is still initializing
      });

    return () => {
      cancelled = true;
      unsubTelemetry();
    };
  }, [isNativeHost]);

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
    audioEngine.setPattern(pattern);
  }, [pattern]);

  useEffect(() => {
    audioEngine.setModDepthMultiplier(modDepthMultiplier);
  }, [modDepthMultiplier]);

  useEffect(() => {
    audioEngine.setLfoLensBypass(lfoLensBypassed);
  }, [lfoLensBypassed]);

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

  /** Adds a new unassigned MIDI CC strip parameter target with the next unused CC. */
  const handleAddExternalTarget = useCallback(() => {
    setStripCcTargets((prev) => {
      if (prev.length >= 12) return prev;
      const usedCcs = new Set(prev.map((t) => t.cc));
      const preferredOrder = [74, 1, 71, 73, 72, 91, 93, 11, 10, 7];
      let nextCc = preferredOrder.find((cc) => !usedCcs.has(cc)) ?? 20;
      while (usedCcs.has(nextCc) && nextCc < 119) nextCc++;
      const newId = `cc.${Date.now().toString(36)}`;
      const nextTarget: StripCcTarget = {
        id: newId,
        kind: 'external',
        name: `Parameter ${prev.length + 1}`,
        channel: 1,
        cc: nextCc,
        defaultValue: 0.5,
      };
      commit(
        `Add ${nextTarget.name}`,
        (snap) => ({
          ...snap,
          params: { ...snap.params, [newId]: 0.5 },
        }),
        `strip:add:${newId}`
      );
      return [...prev, nextTarget];
    });
  }, [commit]);

  /** Removes a strip parameter target (allowing deletion down to 0) and unlinks any LFO targeting it. */
  const handleRemoveStripCcTarget = useCallback(
    (targetId: string) => {
      setStripCcTargets((prev) => prev.filter((t) => t.id !== targetId));
      commit('Remove Strip Parameter Target', (prev) => ({
        ...prev,
        lfos: prev.lfos.map((slot) =>
          slot.targetParamId === targetId ? { ...slot, targetParamId: null } : slot
        ),
      }));
    },
    [commit]
  );

  /** Updates metadata (name, CC number, or MIDI channel) on a strip parameter target. */
  const handleUpdateStripCcTarget = useCallback(
    (targetId: string, patch: Partial<Omit<StripCcTarget, 'id'>>) => {
      setStripCcTargets((prev) =>
        prev.map((t) => (t.id === targetId ? { ...t, ...patch } : t))
      );
    },
    []
  );

  /** Assigns strictly one LFO (or None) to control a specific strip parameter target. */
  const handleSelectTargetLfo = useCallback(
    (paramId: string, lfoId: number | null) => {
      if (
        lfoId !== null &&
        (paramId === `lfo.${lfoId}.morph` || paramId === `lfo.${lfoId}.xfade`)
      ) {
        showNotice(`Use a different LFO channel to automate LFO 0${lfoId} modulation controls`);
        return;
      }
      const meta = ALL_PARAMS_MAP[paramId];
      const historyLabel =
        lfoId === null
          ? `Unassign LFO from ${meta?.name ?? paramId}`
          : `Assign LFO 0${lfoId} → ${meta?.name ?? paramId}`;

      commit(historyLabel, (prev) => ({
        ...prev,
        lfos: prev.lfos.map((slot) => {
          if (slot.id === lfoId) {
            return {
              ...slot,
              targetParamId: paramId,
              enabled: true,
              depth: Math.abs(slot.depth) < 0.08 ? 0.5 : slot.depth,
            };
          }
          // Ensure no other LFO remains routed to the same parameter
          if (slot.targetParamId === paramId) {
            return {
              ...slot,
              targetParamId: null,
            };
          }
          return slot;
        }),
      }));

      if (lfoId !== null) {
        setSelectedLfoId(lfoId);
        showNotice(`LFO 0${lfoId} now controls ${meta?.name ?? paramId}`);
      } else {
        showNotice(`Cleared LFO control on ${meta?.name ?? paramId}`);
      }
    },
    [commit, showNotice]
  );

  /**
   * Sends an isolated 1.2s MIDI CC sweep on the native processor for DAW MIDI Learn,
   * or links an armed Example Target Synth knob when running in browser preview.
   */
  const handleTriggerCcPulse = useCallback(
    (target: StripCcTarget) => {
      if (target.kind !== 'external') return;
      if (isNativeHost) {
        void nativeTriggerCcPulse(target.channel, target.cc).catch(() => {});
        showNotice(
          `Sending isolated MIDI Learn pulse on Ch ${target.channel} · CC ${target.cc} (${target.name})`
        );
        return;
      }

      if (demoLearnParamId) {
        const ctrl = DEMO_SYNTH_CONTROLS.find((c) => c.paramId === demoLearnParamId);
        const ctrlName = ctrl?.label ?? demoLearnParamId;
        setDemoMappings((prev) => ({
          ...prev,
          [demoLearnParamId]: { channel: target.channel, cc: target.cc },
        }));
        setDemoLearnParamId(null);
        showNotice(
          `Example Synth "${ctrlName}" learned Ch ${target.channel} · CC ${target.cc} — select an LFO in the dropdown to modulate it`
        );
        return;
      }

      showNotice(
        `Pulsing Ch ${target.channel} · CC ${target.cc} (${target.name}) — click LEARN on a knob in Example Target Synth above first to link`
      );
    },
    [demoLearnParamId, isNativeHost, showNotice]
  );

  /** Emits a simulated incoming MIDI CC from the browser preview Example Target Synth for DETECT. */
  const handleEmitDemoIncomingCc = useCallback((channel: number, cc: number, value01: number) => {
    setLastIncomingMidi({
      seq: ++demoMidiSeqRef.current,
      channel,
      cc,
      value: Math.round(clamp(value01, 0, 1) * 127),
    });
  }, []);

  /** Clears a learned MIDI CC link from an Example Target Synth control in browser preview. */
  const handleClearDemoMapping = useCallback(
    (paramId: string) => {
      const ctrl = DEMO_SYNTH_CONTROLS.find((c) => c.paramId === paramId);
      setDemoMappings((prev) => {
        const next = { ...prev };
        delete next[paramId];
        return next;
      });
      showNotice(`Cleared MIDI CC link from Example Synth "${ctrl?.label ?? paramId}"`);
    },
    [showNotice]
  );

  /** Updates a strip/internal/LFO parameter value and forwards manual external CC edits to JUCE or preview synth. */
  const handleParamChange = useCallback(
    (id: string, value: number) => {
      const lfoMatch = /^lfo\.([1-6])\.(morph|xfade)$/.exec(id);
      if (lfoMatch) {
        const lfoId = Number(lfoMatch[1]);
        const field = lfoMatch[2];
        commit(
          `LFO 0${lfoId} ${field === 'morph' ? 'Shape Morph' : 'Channel Crossfade'}`,
          (prev) => ({
            ...prev,
            lfos: prev.lfos.map((slot) =>
              slot.id === lfoId
                ? field === 'morph'
                  ? { ...slot, morph: Number(clamp(value, 0, 1).toFixed(3)) }
                  : { ...slot, crossfadeAmount: Number(clamp(value, 0, 1).toFixed(3)) }
                : slot
            ),
          }),
          `lfo:${lfoId}:${field}`
        );
        return;
      }

      const meta = ALL_PARAMS_MAP[id];
      const label = meta ? `${meta.pluginName}: ${meta.name}` : `Parameter ${id}`;
      const linkedDemoParamIds: string[] = [];
      if (!isNativeHost && id.startsWith('cc.')) {
        const target = stripCcTargets.find((t) => t.id === id && t.kind === 'external');
        if (target) {
          for (const [demoParamId, mapping] of Object.entries(demoMappings)) {
            if (mapping.channel === target.channel && mapping.cc === target.cc) {
              linkedDemoParamIds.push(demoParamId);
            }
          }
        }
      }

      commit(
        label,
        (prev) => {
          const nextParams = { ...prev.params, [id]: value };
          for (const demoId of linkedDemoParamIds) {
            nextParams[demoId] = value;
          }
          return { ...prev, params: nextParams };
        },
        `param:${id}`
      );
      audioEngine.setParam(id, value);
      for (const demoId of linkedDemoParamIds) {
        audioEngine.setParam(demoId, value);
      }

      if (isNativeHost && id.startsWith('cc.')) {
        const target = stripCcTargets.find((t) => t.id === id && t.kind === 'external');
        if (target) {
          void nativeSetManualCc(target.channel, target.cc, value).catch(() => {});
        }
      }
    },
    [commit, demoMappings, isNativeHost, stripCcTargets]
  );

  /** Updates only the specified LFO slot so all 6 LFOs retain independent envelope and oscillator positions. */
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

  /** Routes an LFO to a target parameter via drag-cable or Learn using unified 1-to-1 LFO ownership. */
  const handleAssignLfoTarget = useCallback(
    (lfoId: number, paramId: string) => {
      handleSelectTargetLfo(paramId, lfoId);
    },
    [handleSelectTargetLfo]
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
          slot.id === lfoId ? { ...slot, targetParamId: null } : slot
        ),
      }));
    },
    [commit, lfos]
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
        /^lfo\.([1-6])\.(delay|rise|rate|depth|phase|smooth|morph|xfade)$/.exec(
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
                case 'delay':
                  return { ...slot, delay: Number(clamped.toFixed(3)) };
                case 'rise':
                  return { ...slot, rise: Number(clamped.toFixed(3)) };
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
        if (isNativeHost && controlId.startsWith('cc.')) {
          const target = stripCcTargets.find((t) => t.id === controlId);
          if (target) {
            void nativeSetManualCc(target.channel, target.cc, clamped).catch(() => {});
          }
        }
      }
    },
    [commit, isNativeHost, stripCcTargets]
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

  return (
    <TooltipProvider>
      <MidiLearnProvider
        onApplyMidiValue={handleApplyMidiControlValue}
        onNotice={showNotice}
        onEnterMidiLearn={() => setLearnLfoId(null)}
      >
      <div
        className={
          isNativeHost
            ? 'min-h-screen bg-[#0a0b0e] text-[#e5e8ee] p-1.5'
            : 'min-h-screen bg-[#0a0b0e] text-[#e5e8ee] px-3 py-3 sm:px-5 sm:py-4'
        }
      >
        <div
          className={
            isNativeHost
              ? 'mx-auto flex w-full flex-col gap-2.5'
              : 'mx-auto flex max-w-[1120px] flex-col gap-3'
          }
        >
          {/* PREVIEW-ONLY EXAMPLE TARGET SYNTH (DEMONSTRATION BAR ABOVE LFO LENS) */}
          {!isNativeHost && (
            <DemoTargetInstrument
              params={params}
              pattern={pattern}
              lfos={lfos}
              stripTargets={stripCcTargets}
              demoMappings={demoMappings}
              armedLearnParamId={demoLearnParamId}
              onArmLearn={setDemoLearnParamId}
              onClearMapping={handleClearDemoMapping}
              onParamChange={handleParamChange}
              onPatternChange={handlePatternChange}
              onEmitDemoIncomingCc={handleEmitDemoIncomingCc}
              onBeginGesture={beginGesture}
              onEndGesture={endGesture}
            />
          )}

          {/* MAIN 1970s HI-FI STEREO MIDI FX PLUGIN CHASSIS (IDENTICAL IN PREVIEW & DAW) */}
          <main className="relative flex overflow-hidden rounded-[6px] border border-[#3e434e] shadow-[0_20px_60px_rgba(0,0,0,0.85)]">
            {/* Matte Black Anodized Faceplate Core */}
            <div className="chassis-matte-black relative flex-1 min-w-0">
              {/* Corner Machined Silver Rack Fasteners */}
              <div className="rack-screw pointer-events-none absolute left-2 top-2 z-10 h-2 w-2 rounded-full" />
              <div className="rack-screw pointer-events-none absolute right-2 top-2 z-10 h-2 w-2 rounded-full" />
              <div className="rack-screw pointer-events-none absolute bottom-2 left-2 z-10 h-2 w-2 rounded-full" />
              <div className="rack-screw pointer-events-none absolute bottom-2 right-2 z-10 h-2 w-2 rounded-full" />

              {/* TOP BRUSHED STAINLESS STEEL HI-FI CONTROL PANEL */}
              <header className="brushed-steel-panel relative flex flex-wrap items-center justify-between gap-2 border-b-2 border-[#090b0e] px-4 py-2 text-[#101318] sm:px-5">
                <div className="flex items-baseline gap-2.5 whitespace-nowrap shrink-0">
                  <h1 className="steel-engraved text-lg font-bold tracking-[0.17em] text-[#0d1015]">
                    LFO LENS
                  </h1>
                  <span className="steel-engraved font-mono text-[10.5px] font-semibold tracking-[0.12em] text-[#282e38]">
                    AU MIDI FX · VST3 · {manufacturerLabel}
                  </span>
                </div>

                {/* Top-Right Tooltips Toggle, MIDI Learn & MIDI IN Activity Lamp */}
                <div className="flex items-center gap-2 shrink-0">
                  <TooltipsHeaderCheckbox />
                  <MidiLearnHeaderButton />
                </div>
              </header>

              {/* GLOBAL MIDI LEARN CONTROL BAR (SHOWN WHEN MIDI LEARN IS ACTIVE) */}
              <MidiLearnBar />

              {/* ACTIVE LEARN MODE OR ROUTING / HISTORY CONFIRMATION STRIP */}
              {(learnLfoId !== null || feedbackNotice) && (
                <div
                  className={`flex items-center justify-between gap-3 border-b px-4 py-1.5 text-[11px] ${
                    learnLfoId !== null
                      ? 'border-amber-500/40 bg-amber-500/10 text-amber-100'
                      : 'border-white/[0.08] bg-[#181b22] text-[#d6dbe3]'
                  }`}
                >
                  <div className="flex items-center gap-2">
                    {learnLfoId !== null && <Radio className="h-3.5 w-3.5 text-amber-400" />}
                    <span>
                      {learnLfoId !== null
                        ? `Learn Armed for LFO 0${learnLfoId} — click or turn any knob on a Strip Parameter Target or active internal module.`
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

              {/* FACEPLATE BODY */}
              <div className="p-2.5 sm:p-3">
                <LfoWorkspace
                  lfos={lfos}
                  crossMod={crossMod}
                  selectedLfoId={selectedLfoId}
                  bpm={effectiveBpm}
                  modDepthMultiplier={modDepthMultiplier}
                  lfoLensBypassed={lfoLensBypassed}
                  learnLfoId={learnLfoId}
                  draggingLfoId={dragState?.lfoId ?? null}
                  hoveredParamId={dragState?.hoveredParamId ?? null}
                  onSelectLfo={setSelectedLfoId}
                  onUpdateLfo={handleUpdateLfo}
                  onUpdateCrossMod={handleUpdateCrossMod}
                  onToggleLearn={handleToggleLearn}
                  onStartDragMod={handleStartDragMod}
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
          </main>

          {/* BOTTOM PANEL: UNIFIED MIDI FX STRIP PARAMETER ROUTER (IDENTICAL IN PREVIEW & DAW) */}
          <NativeStripRouter
            targets={stripCcTargets}
            params={params}
            lfos={lfos}
            selectedLfoId={selectedLfoId}
            isDraggingMod={dragState !== null}
            hoveredParamId={dragState?.hoveredParamId ?? null}
            learnActive={learnLfoId !== null}
            lastIncomingMidi={lastIncomingMidi}
            onAddExternalTarget={handleAddExternalTarget}
            onRemoveTarget={handleRemoveStripCcTarget}
            onUpdateTarget={handleUpdateStripCcTarget}
            onSelectTargetLfo={handleSelectTargetLfo}
            onTriggerPulse={handleTriggerCcPulse}
            onParamChange={handleParamChange}
            onLearnCapture={handleLearnCapture}
            onClearModulation={handleClearModulation}
            onBeginGesture={beginGesture}
            onEndGesture={endGesture}
          />
        </div>

        <DragCableOverlay dragState={dragState} />
      </div>
    </MidiLearnProvider>
    </TooltipProvider>
  );
}
