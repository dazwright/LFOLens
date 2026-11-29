import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Plus, Radar, RefreshCw, X } from 'lucide-react';
import type { LfoSlot, PluginUnit } from '../types/plugin';

interface PluginScannerModalProps {
  open: boolean;
  plugins: PluginUnit[];
  lfos: LfoSlot[];
  params: Record<string, number>;
  onClose: () => void;
  onAssignLfo: (lfoId: number, paramId: string) => void;
  onInstallPlugin: (pluginId: string) => void;
}

export const PluginScannerModal: React.FC<PluginScannerModalProps> = ({
  open,
  plugins,
  lfos,
  params,
  onClose,
  onAssignLfo,
  onInstallPlugin,
}) => {
  const [scanning, setScanning] = useState(false);
  const [scanProgress, setScanProgress] = useState(100);
  const [filterQuery, setFilterQuery] = useState('');
  const scanTimersRef = useRef<number[]>([]);

  const clearScanTimers = useCallback(() => {
    for (const id of scanTimersRef.current) {
      window.clearTimeout(id);
    }
    scanTimersRef.current = [];
  }, []);

  const runScan = useCallback(() => {
    clearScanTimers();
    setScanning(true);
    setScanProgress(12);
    const t1 = window.setTimeout(() => setScanProgress(48), 160);
    const t2 = window.setTimeout(() => setScanProgress(84), 340);
    const t3 = window.setTimeout(() => {
      setScanProgress(100);
      setScanning(false);
      scanTimersRef.current = [];
    }, 540);
    scanTimersRef.current = [t1, t2, t3];
  }, [clearScanTimers]);

  useEffect(() => {
    if (!open) {
      clearScanTimers();
      return;
    }
    runScan();
    return clearScanTimers;
  }, [open, runScan, clearScanTimers]);

  if (!open) return null;

  const q = filterQuery.trim().toLowerCase();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="chassis-matte-black flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-[6px] border border-[#565d6a]"
      >
        {/* Brushed Silver Hardware Header */}
        <div className="brushed-silver flex items-center justify-between px-5 py-3 text-[#121418]">
          <div className="flex items-center gap-2.5">
            <Radar className="h-4 w-4" />
            <h2 className="text-sm font-bold tracking-[0.08em]">
              CHANNEL STRIP PARAMETER SCANNER
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={runScan}
              disabled={scanning}
              className="flex items-center gap-1.5 rounded-[3px] border border-black/25 bg-black/10 px-2.5 py-1 text-xs font-semibold text-[#121418] transition-colors hover:bg-black/20 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
              <span>{scanning ? 'Scanning...' : 'Rescan Host'}</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close scanner"
              className="rounded-[3px] p-1 text-[#1a1d22] hover:bg-black/15"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Scan Progress & Filter Bar */}
        <div className="border-b border-white/[0.08] bg-[#101216] px-5 py-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input
              type="text"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              placeholder="Filter parameters (e.g. Cutoff, Time, Reverb, Detune)..."
              className="w-full max-w-sm rounded-[3px] border border-[#323742] bg-[#0a0b0e] px-3 py-1.5 text-xs text-[#e5e8ee] placeholder-[#6b7280] outline-none focus:border-[#aeb6c2]"
            />

            <div className="flex items-center gap-3 font-mono text-[11px] text-[#969da8]">
              <span>{plugins.length} Host Units Discovered</span>
              <span className="text-[#4a505b]" aria-hidden="true">
                ·
              </span>
              <span>Click LFO 1–6 to route</span>
            </div>
          </div>

          {scanning && (
            <div className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-[#1c1f26]">
              <div
                className="h-full bg-amber-400 transition-all duration-150"
                style={{ width: `${scanProgress}%` }}
              />
            </div>
          )}
        </div>

        {/* Discovered Plugins & Automatable Parameters List */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {plugins.map((plugin) => {
            const matchingParams = plugin.params.filter(
              (pm) =>
                !q ||
                pm.name.toLowerCase().includes(q) ||
                plugin.name.toLowerCase().includes(q)
            );
            if (matchingParams.length === 0) return null;

            return (
              <div
                key={plugin.id}
                className="rounded-[4px] border border-[#2c313a] bg-[#13151a] overflow-hidden"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#181b21] px-4 py-2.5">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[10px] text-[#878f9c]">
                        SLOT 0{plugin.slotIndex}
                      </span>
                      <span className="text-[#4b515d]" aria-hidden="true">
                        /
                      </span>
                      <span className="text-xs font-semibold text-[#eaedf2]">{plugin.name}</span>
                      <span className="font-mono text-[10px] text-[#7c838f]">
                        ({plugin.format})
                      </span>
                    </div>
                    <p className="text-[11px] text-[#838a96]">{plugin.description}</p>
                  </div>

                  {!plugin.installed ? (
                    <button
                      type="button"
                      onClick={() => onInstallPlugin(plugin.id)}
                      className="brushed-silver flex items-center gap-1 rounded-[3px] px-2.5 py-1 text-[11px] font-bold text-[#121418] hover:brightness-105"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Insert in Strip</span>
                    </button>
                  ) : (
                    <span className="flex items-center gap-1 font-mono text-[10px] text-[#6BD4A8]">
                      <Check className="h-3 w-3" />
                      <span>MOUNTED</span>
                    </span>
                  )}
                </div>

                <div className="divide-y divide-white/[0.04]">
                  {matchingParams.map((param) => {
                    const currentVal = params[param.id] ?? param.defaultValue;
                    return (
                      <div
                        key={param.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-2 text-xs hover:bg-white/[0.02]"
                      >
                        <div className="flex items-center gap-3 min-w-[190px]">
                          <span className="font-medium text-[#d8dce3]">{param.name}</span>
                          <span className="font-mono text-[11px] tabular-nums text-[#7e8592]">
                            {param.formatValue(currentVal)}
                          </span>
                        </div>

                        <div className="flex items-center gap-1">
                          {lfos.map((lfo) => {
                            const isAssigned = lfo.targetParamId === param.id;
                            return (
                              <button
                                key={lfo.id}
                                type="button"
                                disabled={!plugin.installed}
                                onClick={() => onAssignLfo(lfo.id, param.id)}
                                style={{
                                  borderColor: isAssigned ? lfo.accentHex : undefined,
                                  color: isAssigned ? lfo.accentHex : undefined,
                                  backgroundColor: isAssigned ? `${lfo.accentHex}1c` : undefined,
                                }}
                                className={`h-6 w-7 rounded-[2px] border font-mono text-[10px] font-semibold transition-colors disabled:opacity-35 ${
                                  isAssigned
                                    ? ''
                                    : 'border-[#2f343e] bg-[#0e1014] text-[#7c838f] hover:border-[#78808e] hover:text-[#e6e9ef]'
                                }`}
                                title={`Assign LFO 0${lfo.id} to ${param.name}`}
                              >
                                {lfo.id}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
