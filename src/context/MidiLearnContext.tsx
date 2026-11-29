import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { clamp } from '../utils/math';

export interface MidiCcMapping {
  controlId: string;
  label: string;
  channel: number; // 1..16
  cc: number; // 0..127
  deviceName: string;
}

export interface MidiDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: string;
}

export interface MidiCcActivity {
  channel: number;
  cc: number;
  value: number; // 0..127
  deviceName: string;
  timestamp: number;
}

export type MidiConnectionStatus =
  | 'idle'
  | 'connected'
  | 'no-devices'
  | 'unsupported'
  | 'denied';

interface ArmedMidiControl {
  controlId: string;
  label: string;
}

const STORAGE_KEY = 'lfo-lens-midi-cc-mappings-v1';

function loadSavedMappings(): Record<string, MidiCcMapping> {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, MidiCcMapping>;
    if (!parsed || typeof parsed !== 'object') return {};
    const valid: Record<string, MidiCcMapping> = {};
    for (const [key, m] of Object.entries(parsed)) {
      if (
        m &&
        typeof m.controlId === 'string' &&
        typeof m.label === 'string' &&
        typeof m.channel === 'number' &&
        typeof m.cc === 'number'
      ) {
        valid[key] = {
          controlId: m.controlId,
          label: m.label,
          channel: clamp(Math.round(m.channel), 1, 16),
          cc: clamp(Math.round(m.cc), 0, 127),
          deviceName: typeof m.deviceName === 'string' ? m.deviceName : 'MIDI Controller',
        };
      }
    }
    return valid;
  } catch {
    return {};
  }
}

export interface MidiLearnContextValue {
  midiLearnActive: boolean;
  armedControl: ArmedMidiControl | null;
  mappings: Record<string, MidiCcMapping>;
  devices: MidiDeviceInfo[];
  connectionStatus: MidiConnectionStatus;
  toggleMidiLearn: () => void;
  setMidiLearnActive: (active: boolean) => void;
  armControl: (controlId: string, label: string) => void;
  disarmControl: () => void;
  assignManualCc: (controlId: string, label: string, channel: number, cc: number) => void;
  removeMapping: (controlId: string) => void;
  clearAllMappings: () => void;
  reconnectMidi: () => Promise<void>;
}

const MidiLearnContext = createContext<MidiLearnContextValue | null>(null);

/**
 * Isolated high-frequency context for incoming MIDI CC activity LED / readout.
 * Splitting this from MidiLearnContext prevents every RotaryKnob (~20+) from re-rendering
 * on every incoming hardware MIDI CC tick.
 */
const MidiActivityContext = createContext<MidiCcActivity | null>(null);

interface MidiLearnProviderProps {
  children: React.ReactNode;
  onApplyMidiValue: (controlId: string, norm01: number) => void;
  onNotice?: (message: string) => void;
  onEnterMidiLearn?: () => void;
}

export const MidiLearnProvider: React.FC<MidiLearnProviderProps> = ({
  children,
  onApplyMidiValue,
  onNotice,
  onEnterMidiLearn,
}) => {
  const [midiLearnActive, setMidiLearnActiveState] = useState(false);
  const [armedControl, setArmedControl] = useState<ArmedMidiControl | null>(null);
  const [mappings, setMappings] = useState<Record<string, MidiCcMapping>>(loadSavedMappings);
  const [devices, setDevices] = useState<MidiDeviceInfo[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<MidiConnectionStatus>('idle');
  const [lastActivity, setLastActivity] = useState<MidiCcActivity | null>(null);

  const midiAccessRef = useRef<MIDIAccess | null>(null);
  const midiLearnRef = useRef(midiLearnActive);
  const armedRef = useRef(armedControl);
  const mappingsRef = useRef(mappings);
  const applyRef = useRef(onApplyMidiValue);
  const noticeRef = useRef(onNotice);

  useEffect(() => {
    midiLearnRef.current = midiLearnActive;
  }, [midiLearnActive]);

  useEffect(() => {
    armedRef.current = armedControl;
  }, [armedControl]);

  useEffect(() => {
    mappingsRef.current = mappings;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(mappings));
    } catch {
      // Ignore storage quota / privacy mode errors
    }
  }, [mappings]);

  useEffect(() => {
    applyRef.current = onApplyMidiValue;
  }, [onApplyMidiValue]);

  useEffect(() => {
    noticeRef.current = onNotice;
  }, [onNotice]);

  const handleIncomingCc = useCallback(
    (channel: number, cc: number, rawValue: number, deviceName: string) => {
      const now = Date.now();
      const norm = clamp(rawValue / 127, 0, 1);
      setLastActivity({ channel, cc, value: rawValue, deviceName, timestamp: now });

      // 1. If a control is currently armed in MIDI Learn mode, bind this hardware CC to it
      const armed = armedRef.current;
      if (midiLearnRef.current && armed) {
        const nextMapping: MidiCcMapping = {
          controlId: armed.controlId,
          label: armed.label,
          channel,
          cc,
          deviceName,
        };
        setMappings((prev) => ({
          ...prev,
          [armed.controlId]: nextMapping,
        }));
        setArmedControl(null);
        applyRef.current(armed.controlId, norm);
        noticeRef.current?.(`MIDI Linked: Ch ${channel} · CC ${cc} (${deviceName}) → ${armed.label}`);
        return;
      }

      // 2. Otherwise route incoming hardware CC to every linked LFO Lens control
      const currentMappings = mappingsRef.current;
      for (const mapping of Object.values(currentMappings)) {
        if (mapping.channel === channel && mapping.cc === cc) {
          applyRef.current(mapping.controlId, norm);
        }
      }
    },
    []
  );

  const bindMidiInputs = useCallback(
    (access: MIDIAccess) => {
      const list: MidiDeviceInfo[] = [];
      access.inputs.forEach((input) => {
        const devName = input.name || 'MIDI Controller';
        list.push({
          id: input.id,
          name: devName,
          manufacturer: input.manufacturer || '',
          state: input.state,
        });

        input.onmidimessage = (event: MIDIMessageEvent) => {
          const data = event.data;
          if (!data || data.length < 3) return;
          const status = data[0];
          if ((status & 0xf0) === 0xb0) {
            const channel = (status & 0x0f) + 1;
            const cc = data[1] & 0x7f;
            const value = data[2] & 0x7f;
            handleIncomingCc(channel, cc, value, devName);
          }
        };
      });

      setDevices(list);
      setConnectionStatus(list.length > 0 ? 'connected' : 'no-devices');
    },
    [handleIncomingCc]
  );

  const reconnectMidi = useCallback(async () => {
    if (typeof navigator.requestMIDIAccess !== 'function') {
      setConnectionStatus('unsupported');
      return;
    }

    try {
      const access = await navigator.requestMIDIAccess({ sysex: false });
      midiAccessRef.current = access;
      bindMidiInputs(access);
      access.onstatechange = () => {
        bindMidiInputs(access);
      };
    } catch {
      setConnectionStatus('denied');
    }
  }, [bindMidiInputs]);

  useEffect(() => {
    void reconnectMidi();
    return () => {
      const access = midiAccessRef.current;
      if (access) {
        access.onstatechange = null;
        access.inputs.forEach((input) => {
          input.onmidimessage = null;
        });
      }
    };
  }, [reconnectMidi]);

  const setMidiLearnActive = useCallback(
    (active: boolean) => {
      setMidiLearnActiveState(active);
      if (active) {
        onEnterMidiLearn?.();
        if (connectionStatus === 'idle' || connectionStatus === 'denied') {
          void reconnectMidi();
        }
      } else {
        setArmedControl(null);
      }
    },
    [connectionStatus, onEnterMidiLearn, reconnectMidi]
  );

  const toggleMidiLearn = useCallback(() => {
    setMidiLearnActive(!midiLearnRef.current);
  }, [setMidiLearnActive]);

  useEffect(() => {
    if (!midiLearnActive) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (armedRef.current) {
          setArmedControl(null);
        } else {
          setMidiLearnActiveState(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [midiLearnActive]);

  const armControl = useCallback((controlId: string, label: string) => {
    setArmedControl((prev) =>
      prev && prev.controlId === controlId ? null : { controlId, label }
    );
  }, []);

  const disarmControl = useCallback(() => {
    setArmedControl(null);
  }, []);

  const assignManualCc = useCallback(
    (controlId: string, label: string, channel: number, cc: number) => {
      const ch = clamp(Math.round(channel), 1, 16);
      const ccNum = clamp(Math.round(cc), 0, 127);
      setMappings((prev) => ({
        ...prev,
        [controlId]: {
          controlId,
          label,
          channel: ch,
          cc: ccNum,
          deviceName: devices[0]?.name ?? 'Manual CC',
        },
      }));
      setArmedControl(null);
      noticeRef.current?.(`MIDI Linked: Ch ${ch} · CC ${ccNum} → ${label}`);
    },
    [devices]
  );

  const removeMapping = useCallback((controlId: string) => {
    setMappings((prev) => {
      const existing = prev[controlId];
      if (!existing) return prev;
      const next = { ...prev };
      delete next[controlId];
      noticeRef.current?.(`Removed MIDI CC ${existing.cc} from ${existing.label}`);
      return next;
    });
  }, []);

  const clearAllMappings = useCallback(() => {
    setMappings({});
    setArmedControl(null);
    noticeRef.current?.('Cleared all MIDI CC hardware mappings');
  }, []);

  const value = useMemo<MidiLearnContextValue>(
    () => ({
      midiLearnActive,
      armedControl,
      mappings,
      devices,
      connectionStatus,
      toggleMidiLearn,
      setMidiLearnActive,
      armControl,
      disarmControl,
      assignManualCc,
      removeMapping,
      clearAllMappings,
      reconnectMidi,
    }),
    [
      midiLearnActive,
      armedControl,
      mappings,
      devices,
      connectionStatus,
      toggleMidiLearn,
      setMidiLearnActive,
      armControl,
      disarmControl,
      assignManualCc,
      removeMapping,
      clearAllMappings,
      reconnectMidi,
    ]
  );

  return (
    <MidiLearnContext.Provider value={value}>
      <MidiActivityContext.Provider value={lastActivity}>
        {children}
      </MidiActivityContext.Provider>
    </MidiLearnContext.Provider>
  );
};

export function useMidiLearn(): MidiLearnContextValue | null {
  return useContext(MidiLearnContext);
}

export function useMidiActivity(): MidiCcActivity | null {
  return useContext(MidiActivityContext);
}
