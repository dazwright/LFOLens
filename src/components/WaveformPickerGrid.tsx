import React, { useMemo } from 'react';
import type { ControlPoint, WaveformType } from '../types/plugin';
import {
  buildWaveformSvgPath,
  getStaticWaveformSvgPath,
  WAVEFORM_OPTIONS,
  type WaveformOption,
} from '../engine/waveforms';

interface WaveformPickerGridProps {
  selectedWaveform: WaveformType;
  customNodes: ControlPoint[];
  seed: number;
  accentHex: string;
  onSelect: (option: WaveformOption) => void;
  disabled?: boolean;
  compact?: boolean;
  titlePrefix?: string;
  className?: string;
}

/**
 * Shared 12-waveform hardware selector grid.
 * Uses precomputed static SVG path strings for all 11 standard waveforms and memoizes
 * only the custom pointer waveform path so rapid re-renders do zero redundant DSP math.
 */
export const WaveformPickerGrid: React.FC<WaveformPickerGridProps> = React.memo(
  ({
    selectedWaveform,
    customNodes,
    seed,
    accentHex,
    onSelect,
    disabled = false,
    compact = false,
    titlePrefix = 'Assign',
    className,
  }) => {
    const svgW = compact ? 32 : 44;
    const svgH = compact ? 14 : 18;
    const samples = compact ? 20 : 28;

    const customIconPath = useMemo(
      () => buildWaveformSvgPath('custom', svgW, svgH, 0, customNodes, samples, seed),
      [svgW, svgH, customNodes, samples, seed]
    );

    const gridClass =
      className ??
      (compact
        ? 'grid grid-cols-4 gap-1 sm:grid-cols-6'
        : 'grid grid-cols-4 gap-1.5 sm:grid-cols-6 lg:grid-cols-12');

    return (
      <div className={gridClass}>
        {WAVEFORM_OPTIONS.map((w) => {
          const active = selectedWaveform === w.id;
          const iconPath =
            w.id === 'custom'
              ? customIconPath
              : getStaticWaveformSvgPath(w.id, svgW, svgH, samples, seed);

          return (
            <button
              key={w.id}
              type="button"
              disabled={disabled}
              data-tip-title={w.label}
              data-tip={`${titlePrefix} ${w.label} waveform shape.`}
              onClick={() => onSelect(w)}
              className={
                compact
                  ? `flex flex-col items-center gap-0.5 rounded-[2px] border px-1.5 py-1 transition-colors ${
                      active
                        ? 'border-[#cfd6e0]/80 bg-[#252a35] text-[#f3f5f8]'
                        : 'border-[#232730] bg-[#14171d] text-[#838b98] hover:border-[#4b5362] hover:text-[#e5e8ee]'
                    }`
                  : `flex flex-col items-center justify-center gap-1 rounded-[3px] border px-1.5 py-1.5 transition-colors ${
                      active
                        ? 'border-[#c5ccd6] bg-[#242830] text-[#f3f5f8]'
                        : 'border-[#262a32] bg-[#0e1014] text-[#828996] hover:border-[#4c525f] hover:text-[#d1d5db]'
                    }`
              }
            >
              <svg
                viewBox={`0 0 ${svgW} ${svgH}`}
                className={compact ? 'h-3.5 w-7 overflow-visible' : 'h-3.5 w-9 overflow-visible'}
              >
                <path
                  d={iconPath}
                  fill="none"
                  stroke={active ? accentHex : compact ? 'currentColor' : '#7e8592'}
                  strokeWidth={compact ? 1.5 : active ? 1.8 : 1.3}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
              <span
                className={
                  compact
                    ? 'font-mono text-[8.5px] font-semibold tracking-wider'
                    : 'font-mono text-[9px] font-medium tracking-wider whitespace-nowrap'
                }
              >
                {w.shortLabel}
              </span>
            </button>
          );
        })}
      </div>
    );
  }
);
