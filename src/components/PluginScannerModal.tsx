import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Loader2, Plus, Radar, RefreshCw, X } from 'lucide-react';
import type { LfoSlot, PluginUnit } from '../types/plugin';

interface PluginScannerModalProps {
  open: boolean;
  plugins: PluginUnit[];
  lfos: LfoSlot[];
  params: Record<string, number>;
  isNativeHost?: boolean;
  nativeScanning?: boolean;
  nativeScanProgress?: number;
  nativeScanCurrent?: string;
  loadingPluginId?: string | null;
  onClose: () => void;
  onAssignLfo: (lfoId: number, paramId: string) => void;
  onInstallPlugin: (pluginId: string) => void;
  onTriggerNativeScan?: (forceRescan: boolean) => void;
  onLoadNativePlugin?: (pluginId: string) => void;
}

export const PluginScannerModal: React.FC<PluginScannerModalProps> = ({
  open,
  plugins,
  lfos,
  params,
  isNativeHost = false,
  nativeScanning = false,
  nativeScanProgress = 0,
  nativeScanCurrent = '',
  loadingPluginId = null,
  onClose,
  onAssignLfo,
  onInstallPlugin,
  onTriggerNativeScan,
  onLoadNativePlugin,
}) => {
  const [previewScanning, setPreviewScanning] = useState(false);
  const [previewScanProgress, setPreviewScanProgress] = useState(100);
  const [filterQuery, setFilterQuery] = useState('');
  const scanTimersRef = useRef<number[]>([]);

  const clearScanTimers = useCallback(() => {
    for (const id of scanTimersRef.current) {
      window.clearTimeout(id);
    }
    scanTimersRef.current = [];
  }, []);

  const runPreviewScan = useCallback(() => {
    clearScanTimers();
    setPreviewScanning(true);
    setPreviewScanProgress(12);
    const t1 = window.setTimeout(() => setPreviewScanProgress(48), 160);
    const t2 = window.setTimeout(() => setPreviewScanProgress(84), 340);
    const t3 = window.setTimeout(() => {
      setPreviewScanProgress(100);
      setPreviewScanning(false);
      scanTimersRef.current = [];
    }, 540);
    scanTimersRef.current = [t1, t2, t3];
  }, [clearScanTimers]);

  useEffect(() => {
    if (!open || isNativeHost) {
      clearScanTimers();
      return;
    }
    runPreviewScan();
    return clearScanTimers;
  }, [open, isNativeHost, runPreviewScan, clearScanTimers]);

  if (!open) return null;

  const scanning = isNativeHost ? nativeScanning : previewScanning;
  const scanProgress = isNativeHost
    ? Math.max(4, Math.min(100, Math.round(nativeScanProgress)))
    : previewScanProgress;

  const handleRescan = () => {
    if (isNativeHost) {
      onTriggerNativeScan?.(true);
    } else {
      runPreviewScan();
    }
  };

  const q = filterQuery.trim().toLowerCase();

  const sortedPlugins = isNativeHost
    ? [...plugins].sort((a, b) => {
        if (a.installed !== b.installed) return a.installed ? -1 : 1;
        return a.name.localeCompare(b.name);
      })
    : plugins;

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
              {isNativeHost
                ? 'INSTALLED AU / VST3 PLUGIN SCANNER'
                : 'CHANNEL STRIP PARAMETER SCANNER'}
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleRescan}
              disabled={scanning}
              className="flex items-center gap-1.5 rounded-[3px] border border-black/25 bg-black/10 px-2.5 py-1 text-xs font-semibold text-[#121418] transition-colors hover:bg-black/20 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${scanning ? 'animate-spin' : ''}`} />
              <span>
                {scanning ? 'Scanning...' : isNativeHost ? 'Rescan Plugins' : 'Rescan Host'}
              </span>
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
              placeholder={
                isNativeHost
                  ? 'Filter installed AU/VST3 plugins, vendors, or parameters...'
                  : 'Filter parameters (e.g. Cutoff, Time, Reverb, Detune)...'
              }
              className="w-full max-w-sm rounded-[3px] border border-[#323742] bg-[#0a0b0e] px-3 py-1.5 text-xs text-[#e5e8ee] placeholder-[#6b7280] outline-none focus:border-[#aeb6c2]"
            />

            <div className="flex items-center gap-3 font-mono text-[11px] text-[#969da8]">
              <span>
                {plugins.length} {isNativeHost ? 'Installed Plugins' : 'Host Units Discovered'}
              </span>
              <span className="text-[#4a505b]" aria-hidden="true">
                ·
              </span>
              <span>
                {isNativeHost ? 'Load a plugin to route LFO 1–6' : 'Click LFO 1–6 to route'}
              </span>
            </div>
          </div>

          {scanning && (
            <div className="mt-2.5 space-y-1.5">
              <div className="h-1 w-full overflow-hidden rounded-full bg-[#1c1f26]">
                <div
                  className="h-full bg-amber-400 transition-all duration-150"
                  style={{ width: `${scanProgress}%` }}
                />
              </div>
              {isNativeHost && nativeScanCurrent && (
                <p className="truncate font-mono text-[10px] text-[#8d95a3]">
                  Scanning: {nativeScanCurrent} ({scanProgress}%)
                </p>
              )}
            </div>
          )}
        </div>

        {/* Discovered Plugins & Automatable Parameters List */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {isNativeHost && plugins.length === 0 && !scanning && (
            <div className="rounded-[4px] border border-[#2c313a] bg-[#13151a] p-6 text-center">
              <p className="text-sm font-medium text-[#e5e8ee]">
                No AU or VST3 plugins found yet
              </p>
              <p className="mt-1 text-xs text-[#8a919e]">
                Click Rescan Plugins to scan your system Audio Unit and VST3 plugin directories.
              </p>
              <button
                type="button"
                onClick={handleRescan}
                className="brushed-silver mt-4 inline-flex items-center gap-1.5 rounded-[3px] px-3 py-1.5 text-xs font-bold text-[#121418] hover:brightness-105"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>Rescan Plugins</span>
              </button>
            </div>
          )}

          {sortedPlugins.map((plugin) => {
            const pluginMatchesQuery =
              !q ||
              plugin.name.toLowerCase().includes(q) ||
              plugin.description.toLowerCase().includes(q) ||
              plugin.category.toLowerCase().includes(q);

            const matchingParams = plugin.params.filter(
              (pm) => !q || pm.name.toLowerCase().includes(q) || pluginMatchesQuery
            );

            if (isNativeHost) {
              if (!pluginMatchesQuery && matchingParams.length === 0) return null;
            } else {
              if (matchingParams.length === 0) return null;
            }

            const isLoadingThis = loadingPluginId === plugin.id;

            return (
              <div
                key={plugin.id}
                className="rounded-[4px] border border-[#2c313a] bg-[#13151a] overflow-hidden"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] bg-[#181b21] px-4 py-2.5">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[10px] text-[#878f9c]">
                        {isNativeHost
                          ? plugin.category === 'instrument'
                            ? 'INSTRUMENT'
                            : 'EFFECT'
                          : `SLOT 0${plugin.slotIndex}`}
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
                      disabled={Boolean(loadingPluginId)}
                      onClick={() =>
                        isNativeHost
                          ? onLoadNativePlugin?.(plugin.id)
                          : onInstallPlugin(plugin.id)
                      }
                      className="brushed-silver flex items-center gap-1 rounded-[3px] px-2.5 py-1 text-[11px] font-bold text-[#121418] hover:brightness-105 disabled:opacity-50"
                    >
                      {isLoadingThis ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Plus className="h-3.5 w-3.5" />
                      )}
                      <span>
                        {isLoadingThis
                          ? 'Loading...'
                          : isNativeHost
                            ? 'Load in Strip'
                            : 'Insert in Strip'}
                      </span>
                    </button>
                  ) : (
                    <span className="flex items-center gap-1 font-mono text-[10px] text-[#6BD4A8]">
                      <Check className="h-3 w-3" />
                      <span>{isNativeHost ? 'LOADED' : 'MOUNTED'}</span>
                    </span>
                  )}
                </div>

                {matchingParams.length > 0 && (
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
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};
