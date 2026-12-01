import { useCallback, useReducer } from 'react';
import type { CrossModRouting, FilterMode, LfoSlot, PlayPattern } from '../types/plugin';
import { cloneLfoSlot, pointsEqual } from '../utils/lfo';

export interface PluginStateSlice {
  id: string;
  installed: boolean;
  bypassed: boolean;
}

export interface DesignSnapshot {
  lfos: LfoSlot[];
  crossMod: CrossModRouting;
  params: Record<string, number>;
  pluginStates: PluginStateSlice[];
  bpm: number;
  filterMode: FilterMode;
  pattern: PlayPattern;
  masterVolume: number;
  wetDryMix: number;
  modDepthMultiplier: number;
  lfoLensBypassed: boolean;
  activePresetId: string;
}

export interface HistoryEntry {
  snapshot: DesignSnapshot;
  label: string;
}

interface PendingGesture {
  startSnapshot: DesignSnapshot;
  label: string;
}

interface LastCoalesce {
  key: string;
  timestamp: number;
}

interface HistoryState {
  past: HistoryEntry[];
  present: DesignSnapshot;
  future: HistoryEntry[];
  pendingGesture: PendingGesture | null;
  lastCoalesce: LastCoalesce | null;
  lastActionNotice: { id: number; text: string } | null;
}

const MAX_HISTORY_STEPS = 60;
const COALESCE_WINDOW_MS = 650;

export function cloneSnapshot(s: DesignSnapshot): DesignSnapshot {
  return {
    ...s,
    crossMod: { ...s.crossMod },
    params: { ...s.params },
    pluginStates: s.pluginStates.map((p) => ({ ...p })),
    lfos: s.lfos.map(cloneLfoSlot),
  };
}

function snapshotsEqual(a: DesignSnapshot, b: DesignSnapshot): boolean {
  if (a === b) return true;
  if (
    a.bpm !== b.bpm ||
    a.filterMode !== b.filterMode ||
    a.pattern !== b.pattern ||
    a.masterVolume !== b.masterVolume ||
    a.wetDryMix !== b.wetDryMix ||
    a.modDepthMultiplier !== b.modDepthMultiplier ||
    a.lfoLensBypassed !== b.lfoLensBypassed ||
    a.activePresetId !== b.activePresetId
  ) {
    return false;
  }

  if (a.crossMod !== b.crossMod) {
    if (
      a.crossMod.enabled !== b.crossMod.enabled ||
      a.crossMod.sourceLfoId !== b.crossMod.sourceLfoId ||
      a.crossMod.targetLfoId !== b.crossMod.targetLfoId ||
      a.crossMod.targetParam !== b.crossMod.targetParam ||
      a.crossMod.rateAmount !== b.crossMod.rateAmount ||
      a.crossMod.depthAmount !== b.crossMod.depthAmount
    ) {
      return false;
    }
  }

  if (a.params !== b.params) {
    const aParamKeys = Object.keys(a.params);
    const bParamKeys = Object.keys(b.params);
    if (aParamKeys.length !== bParamKeys.length) return false;
    for (let i = 0; i < aParamKeys.length; i++) {
      const k = aParamKeys[i];
      if (a.params[k] !== b.params[k]) return false;
    }
  }

  if (a.pluginStates !== b.pluginStates) {
    if (a.pluginStates.length !== b.pluginStates.length) return false;
    for (let i = 0; i < a.pluginStates.length; i++) {
      const pa = a.pluginStates[i];
      const pb = b.pluginStates[i];
      if (pa === pb) continue;
      if (pa.id !== pb.id || pa.installed !== pb.installed || pa.bypassed !== pb.bypassed) {
        return false;
      }
    }
  }

  if (a.lfos !== b.lfos) {
    if (a.lfos.length !== b.lfos.length) return false;
    for (let i = 0; i < a.lfos.length; i++) {
      const la = a.lfos[i];
      const lb = b.lfos[i];
      if (la === lb) continue;
      if (
        la.id !== lb.id ||
        la.enabled !== lb.enabled ||
        la.waveform !== lb.waveform ||
        la.rateHz !== lb.rateHz ||
        la.syncMode !== lb.syncMode ||
        la.syncDivision !== lb.syncDivision ||
        la.depth !== lb.depth ||
        la.phase !== lb.phase ||
        la.smooth !== lb.smooth ||
        la.bipolar !== lb.bipolar ||
        la.direction !== lb.direction ||
        la.delay !== lb.delay ||
        la.rise !== lb.rise ||
        la.envRetrig !== lb.envRetrig ||
        la.internalFunction !== lb.internalFunction ||
        la.targetParamId !== lb.targetParamId ||
        la.morph !== lb.morph ||
        la.quantize !== lb.quantize ||
        la.quantizeSteps !== lb.quantizeSteps ||
        la.humanize !== lb.humanize ||
        la.phaseLock !== lb.phaseLock ||
        la.crossfadeSourceId !== lb.crossfadeSourceId ||
        la.crossfadeAmount !== lb.crossfadeAmount ||
        la.stepSeqEnabled !== lb.stepSeqEnabled ||
        la.stepSeqLength !== lb.stepSeqLength ||
        la.frozen !== lb.frozen ||
        la.morphTarget.waveform !== lb.morphTarget.waveform
      ) {
        return false;
      }
      if (la.stepSeqSteps !== lb.stepSeqSteps) {
        if (la.stepSeqSteps.length !== lb.stepSeqSteps.length) return false;
        for (let j = 0; j < la.stepSeqSteps.length; j++) {
          const sa = la.stepSeqSteps[j];
          const sb = lb.stepSeqSteps[j];
          if (sa === sb) continue;
          if (sa.waveform !== sb.waveform || sa.duration !== sb.duration || sa.morph !== sb.morph) {
            return false;
          }
        }
      }
      if (
        !pointsEqual(la.customNodes, lb.customNodes) ||
        !pointsEqual(la.warpNodes, lb.warpNodes) ||
        !pointsEqual(la.morphTarget.customNodes, lb.morphTarget.customNodes) ||
        !pointsEqual(la.morphTarget.warpNodes, lb.morphTarget.warpNodes)
      ) {
        return false;
      }
    }
  }

  return true;
}

type HistoryAction =
  | {
      type: 'COMMIT';
      label: string;
      coalesceKey?: string;
      now: number;
      updater: (prev: DesignSnapshot) => DesignSnapshot;
    }
  | {
      type: 'BEGIN_GESTURE';
      label: string;
    }
  | {
      type: 'LIVE_UPDATE';
      updater: (prev: DesignSnapshot) => DesignSnapshot;
    }
  | {
      type: 'END_GESTURE';
    }
  | {
      type: 'UNDO';
      noticeId: number;
    }
  | {
      type: 'REDO';
      noticeId: number;
    };

function trimPast(past: HistoryEntry[]): HistoryEntry[] {
  if (past.length <= MAX_HISTORY_STEPS) return past;
  return past.slice(past.length - MAX_HISTORY_STEPS);
}

/**
 * Uses structural sharing across immutable React state snapshots — untouched LFO slots,
 * node arrays, step sequences, and parameter maps share memory across all 60 undo steps.
 */
function historyReducer(state: HistoryState, action: HistoryAction): HistoryState {
  switch (action.type) {
    case 'BEGIN_GESTURE': {
      return {
        ...state,
        pendingGesture: {
          startSnapshot: state.present,
          label: action.label,
        },
        lastCoalesce: null,
      };
    }

    case 'LIVE_UPDATE': {
      const nextPresent = action.updater(state.present);
      if (nextPresent === state.present) return state;
      return {
        ...state,
        present: nextPresent,
      };
    }

    case 'END_GESTURE': {
      const pending = state.pendingGesture;
      if (!pending) return state;

      if (snapshotsEqual(pending.startSnapshot, state.present)) {
        return {
          ...state,
          pendingGesture: null,
        };
      }

      return {
        ...state,
        past: trimPast([
          ...state.past,
          { snapshot: pending.startSnapshot, label: pending.label },
        ]),
        future: [],
        pendingGesture: null,
        lastCoalesce: null,
      };
    }

    case 'COMMIT': {
      if (state.pendingGesture) {
        const nextPresent = action.updater(state.present);
        if (nextPresent === state.present) return state;
        return {
          ...state,
          present: nextPresent,
        };
      }

      const prevSnapshot = state.present;
      const nextPresent = action.updater(prevSnapshot);
      if (nextPresent === prevSnapshot || snapshotsEqual(prevSnapshot, nextPresent)) {
        return state;
      }

      const canCoalesce =
        Boolean(action.coalesceKey) &&
        state.lastCoalesce !== null &&
        state.lastCoalesce.key === action.coalesceKey &&
        action.now - state.lastCoalesce.timestamp <= COALESCE_WINDOW_MS &&
        state.past.length > 0;

      if (canCoalesce) {
        return {
          ...state,
          present: nextPresent,
          future: [],
          lastCoalesce: {
            key: action.coalesceKey!,
            timestamp: action.now,
          },
        };
      }

      return {
        ...state,
        past: trimPast([
          ...state.past,
          { snapshot: prevSnapshot, label: action.label },
        ]),
        present: nextPresent,
        future: [],
        lastCoalesce: action.coalesceKey
          ? { key: action.coalesceKey, timestamp: action.now }
          : null,
      };
    }

    case 'UNDO': {
      if (
        state.pendingGesture &&
        !snapshotsEqual(state.pendingGesture.startSnapshot, state.present)
      ) {
        const undoneLabel = state.pendingGesture.label;
        return {
          ...state,
          present: state.pendingGesture.startSnapshot,
          future: [{ snapshot: state.present, label: undoneLabel }, ...state.future],
          pendingGesture: null,
          lastCoalesce: null,
          lastActionNotice: { id: action.noticeId, text: `Undid: ${undoneLabel}` },
        };
      }

      if (state.past.length === 0) return state;
      const entry = state.past[state.past.length - 1];
      const nextPast = state.past.slice(0, -1);

      return {
        ...state,
        past: nextPast,
        present: entry.snapshot,
        future: [
          { snapshot: state.present, label: entry.label },
          ...state.future,
        ].slice(0, MAX_HISTORY_STEPS),
        pendingGesture: null,
        lastCoalesce: null,
        lastActionNotice: { id: action.noticeId, text: `Undid: ${entry.label}` },
      };
    }

    case 'REDO': {
      if (state.future.length === 0) return state;
      const [entry, ...restFuture] = state.future;

      return {
        ...state,
        past: trimPast([
          ...state.past,
          { snapshot: state.present, label: entry.label },
        ]),
        present: entry.snapshot,
        future: restFuture,
        pendingGesture: null,
        lastCoalesce: null,
        lastActionNotice: { id: action.noticeId, text: `Redid: ${entry.label}` },
      };
    }

    default:
      return state;
  }
}

let noticeCounter = 1;

export function useDesignHistory(createInitial: () => DesignSnapshot) {
  const [state, dispatch] = useReducer(
    historyReducer,
    undefined,
    (): HistoryState => ({
      past: [],
      present: createInitial(),
      future: [],
      pendingGesture: null,
      lastCoalesce: null,
      lastActionNotice: null,
    })
  );

  const commit = useCallback(
    (
      label: string,
      updater: (prev: DesignSnapshot) => DesignSnapshot,
      coalesceKey?: string
    ) => {
      dispatch({
        type: 'COMMIT',
        label,
        updater,
        coalesceKey,
        now: performance.now(),
      });
    },
    []
  );

  const beginGesture = useCallback((label: string) => {
    dispatch({ type: 'BEGIN_GESTURE', label });
  }, []);

  const updateLive = useCallback((updater: (prev: DesignSnapshot) => DesignSnapshot) => {
    dispatch({ type: 'LIVE_UPDATE', updater });
  }, []);

  const endGesture = useCallback(() => {
    dispatch({ type: 'END_GESTURE' });
  }, []);

  const undo = useCallback(() => {
    dispatch({ type: 'UNDO', noticeId: ++noticeCounter });
  }, []);

  const redo = useCallback(() => {
    dispatch({ type: 'REDO', noticeId: ++noticeCounter });
  }, []);

  const canUndo = state.past.length > 0;
  const canRedo = state.future.length > 0;
  const nextUndoLabel = state.past.length > 0 ? state.past[state.past.length - 1].label : null;
  const nextRedoLabel = state.future.length > 0 ? state.future[0].label : null;

  return {
    snapshot: state.present,
    canUndo,
    canRedo,
    undoCount: state.past.length,
    redoCount: state.future.length,
    nextUndoLabel,
    nextRedoLabel,
    lastActionNotice: state.lastActionNotice,
    commit,
    beginGesture,
    updateLive,
    endGesture,
    undo,
    redo,
  };
}
