import React, { useState } from 'react';
import { Cable, ChevronDown, ChevronUp, RefreshCw, Trash2, X } from 'lucide-react';
import { useMidiActivity, useMidiLearn } from '../context/MidiLearnContext';

export const MidiLearnBar: React.FC = () => {
  const midi = useMidiLearn();
  const lastActivity = useMidiActivity();
  const [showTable, setShowTable] = useState(false);
  const [manualChannel, setManualChannel] = useState(1);
  const [manualCc, setManualCc] = useState(74);

  if (!midi || !midi.midiLearnActive) return null;

  const mappingList = Object.values(midi.mappings);

  const statusText =
    midi.connectionStatus === 'connected'
      ? `MIDI Input: ${midi.devices.map((d) => d.name).join(', ')}`
      : midi.connectionStatus === 'no-devices'
        ? 'Web MIDI Ready · No hardware controller detected'
        : midi.connectionStatus === 'unsupported'
          ? 'Web MIDI unavailable in this browser (use Manual CC below)'
          : midi.connectionStatus === 'denied'
            ? 'MIDI permission blocked by host frame (use Manual CC below)'
            : 'Initializing Web MIDI...';

  return (
    <div className="border-b border-[#5ec9e6]/35 bg-[#0f171d] px-5 py-2.5 text-xs text-[#d6eef7] sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-1.5 font-mono text-[11px] font-semibold tracking-wider text-[#7cd8f0]">
            <Cable className="h-3.5 w-3.5 shrink-0" />
            <span>MIDI LEARN</span>
          </div>

          <span className="text-[#355362]" aria-hidden="true">
            ·
          </span>

          {midi.armedControl ? (
            <span className="text-[#eef9fd]">
              Listening for hardware CC →{' '}
              <strong className="font-semibold text-[#7cd8f0]">{midi.armedControl.label}</strong>
              <span className="ml-1.5 text-[#8eb2c0]">
                (turn any physical MIDI knob or fader)
              </span>
            </span>
          ) : (
            <span className="text-[#b5d2dd]">
              Click any knob or dial on LFO Lens, then move a control on your MIDI controller.
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Manual CC Fallback / Direct Assignment when a control is armed */}
          {midi.armedControl && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!midi.armedControl) return;
                midi.assignManualCc(
                  midi.armedControl.controlId,
                  midi.armedControl.label,
                  manualChannel,
                  manualCc
                );
              }}
              className="flex items-center gap-1.5 rounded-[3px] border border-[#5ec9e6]/35 bg-[#0b1116] px-2 py-1 font-mono text-[10px]"
            >
              <label className="flex items-center gap-1 text-[#8eb2c0]">
                <span>CH</span>
                <input
                  type="number"
                  min={1}
                  max={16}
                  value={manualChannel}
                  onChange={(e) => setManualChannel(Number(e.target.value) || 1)}
                  className="w-9 rounded-[2px] border border-white/15 bg-[#121a21] px-1 py-0.5 text-center tabular-nums text-white outline-none focus:border-[#5ec9e6]"
                />
              </label>
              <label className="flex items-center gap-1 text-[#8eb2c0]">
                <span>CC</span>
                <input
                  type="number"
                  min={0}
                  max={127}
                  value={manualCc}
                  onChange={(e) => setManualCc(Number(e.target.value) || 0)}
                  className="w-11 rounded-[2px] border border-white/15 bg-[#121a21] px-1 py-0.5 text-center tabular-nums text-white outline-none focus:border-[#5ec9e6]"
                />
              </label>
              <button
                type="submit"
                data-tip-title="Manual CC Link"
                data-tip="Bind the armed LFO Lens knob to the entered MIDI Channel and CC number."
                className="rounded-[2px] bg-[#5ec9e6] px-2 py-0.5 font-semibold text-[#091217] transition-colors hover:bg-[#82daf0] whitespace-nowrap"
              >
                LINK CC
              </button>
            </form>
          )}

          {lastActivity && (
            <span className="hidden lg:inline font-mono text-[10px] tabular-nums text-[#8ab4c4]">
              IN: Ch {lastActivity.channel} · CC {lastActivity.cc} ({lastActivity.value})
            </span>
          )}

          <button
            type="button"
            onClick={() => void midi.reconnectMidi()}
            data-tip-title="Rescan Hardware MIDI"
            data-tip="Refresh connected USB or Bluetooth MIDI controllers so you can map physical knobs to LFO Lens."
            className="flex items-center gap-1 rounded-[2px] border border-[#3a5563] bg-[#121d24] px-2 py-1 font-mono text-[10px] text-[#b4d4e0] transition-colors hover:border-[#6ccfe8] hover:text-white whitespace-nowrap"
          >
            <RefreshCw className="h-3 w-3" />
            <span>RESCAN</span>
          </button>

          <button
            type="button"
            onClick={() => setShowTable((prev) => !prev)}
            data-tip-title="Hardware MIDI CC Map"
            data-tip="Show or hide all hardware MIDI controller knobs currently mapped to LFO Lens controls."
            className="flex items-center gap-1 rounded-[2px] border border-[#3a5563] bg-[#121d24] px-2 py-1 font-mono text-[10px] tabular-nums text-[#cde6f0] transition-colors hover:border-[#6ccfe8] hover:text-white whitespace-nowrap"
          >
            <span>CC MAP ({mappingList.length})</span>
            {showTable ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          </button>

          <button
            type="button"
            onClick={() => midi.setMidiLearnActive(false)}
            data-tip-title="Exit Hardware MIDI Learn"
            data-tip="Finish mapping your physical MIDI controller and return to normal knob control."
            className="flex items-center gap-1 rounded-[2px] border border-[#5ec9e6]/50 bg-[#14242d] px-2 py-1 font-mono text-[10px] font-semibold text-[#d6f2fa] transition-colors hover:bg-[#1c323e] whitespace-nowrap"
          >
            <X className="h-3 w-3" />
            <span>DONE</span>
          </button>
        </div>
      </div>

      {/* Hardware MIDI Device Status Line */}
      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[#7ea1b0]">
        <span>{statusText}</span>
        {mappingList.length > 0 && !showTable && (
          <span>Click any CC tag on a knob to unlink, or open CC MAP to manage all routes.</span>
        )}
      </div>

      {/* Expandable MIDI CC Mapping Table */}
      {showTable && (
        <div className="mt-2.5 rounded-[3px] border border-[#2c4350] bg-[#0a1015] p-2.5">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-[10px] font-semibold tracking-wider text-[#9ac2d2]">
              ACTIVE MIDI CC MAPPINGS ({mappingList.length})
            </span>
            {mappingList.length > 0 && (
              <button
                type="button"
                onClick={midi.clearAllMappings}
                data-tip-title="Clear All Hardware MIDI Maps"
                data-tip="Remove every hardware MIDI CC mapping on LFO Lens."
                className="flex items-center gap-1 rounded-[2px] border border-[#6e3a32] bg-[#241614] px-2 py-0.5 font-mono text-[10px] text-[#efb4a8] hover:bg-[#331d1a]"
              >
                <Trash2 className="h-2.5 w-2.5" />
                <span>CLEAR ALL</span>
              </button>
            )}
          </div>

          {mappingList.length === 0 ? (
            <p className="py-2 font-mono text-[10px] text-[#6d8a96]">
              No hardware MIDI CC mappings assigned yet. Click any knob on LFO Lens to bind it.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {mappingList.map((m) => (
                <div
                  key={m.controlId}
                  className="flex items-center justify-between gap-2 rounded-[2px] border border-[#223540] bg-[#101920] px-2.5 py-1.5 font-mono text-[10px]"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate font-semibold text-[#e6f4f9]">{m.label}</span>
                    <span className="truncate text-[9px] text-[#7ea1b0]">
                      Ch {m.channel} · CC {m.cc} · {m.deviceName}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => midi.removeMapping(m.controlId)}
                    data-tip-title="Unlink Hardware CC"
                    data-tip={`Remove CC ${m.cc} from ${m.label}.`}
                    className="shrink-0 rounded-[2px] border border-[#3a4f5c] px-1.5 py-0.5 text-[9px] text-[#9ec0ce] hover:border-[#efb4a8] hover:text-[#efb4a8]"
                  >
                    UNLINK
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
