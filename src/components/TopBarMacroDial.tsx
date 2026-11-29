import React from 'react';
import { useMidiLearn } from '../context/MidiLearnContext';
import {
  describeArc,
  KNOB_MAX_ANGLE,
  KNOB_MIN_ANGLE,
  polarToCartesian,
} from '../utils/svgArc';
import { useKnobInteraction } from '../hooks/useKnobInteraction';
import { clamp } from '../utils/math';

interface TopBarMacroDialProps {
  value: number; // 0..2 multiplier (1.0 = 100% unity)
  defaultValue?: number;
  onChange: (nextMultiplier: number) => void;
  onGestureStart?: () => void;
  onGestureEnd?: () => void;
}

const DIMS = 30;
const CX = DIMS / 2;
const CY = DIMS / 2;
const RING_R = 13;
const TRACK_PATH = describeArc(CX, CY, RING_R, KNOB_MIN_ANGLE, KNOB_MAX_ANGLE);
const UNITY_TICK_START = polarToCartesian(CX, CY, RING_R - 1.5, 0);
const UNITY_TICK_END = polarToCartesian(CX, CY, RING_R + 2, 0);

export const TopBarMacroDial: React.FC<TopBarMacroDialProps> = ({
  value,
  defaultValue = 1.0,
  onChange,
  onGestureStart,
  onGestureEnd,
}) => {
  const midi = useMidiLearn();
  const midiId = 'global.modDepth';
  const isMidiLearnActive = Boolean(midi?.midiLearnActive);
  const isMidiArmed = Boolean(isMidiLearnActive && midi?.armedControl?.controlId === midiId);
  const midiMapping = midi?.mappings[midiId];

  const norm = clamp(value / 2, 0, 1);
  const angle = KNOB_MIN_ANGLE + norm * (KNOB_MAX_ANGLE - KNOB_MIN_ANGLE);
  const pct = Math.round(value * 100);
  const isUnity = Math.abs(value - 1.0) < 0.015;
  const isBoosted = value > 1.015;
  const isZero = value <= 0.01;

  const commitNorm = (nextNorm: number) => {
    const clamped = clamp(nextNorm, 0, 1);
    // Soft magnetic snap near 100% unity for quick live-performance return
    const rawMult = clamped * 2;
    const snapped = Math.abs(rawMult - 1.0) < 0.025 ? 1.0 : Number(rawMult.toFixed(2));
    onChange(snapped);
  };

  const { handlers } = useKnobInteraction({
    normValue: norm,
    defaultNorm: clamp(defaultValue / 2, 0, 1),
    dragSensitivity: 140,
    fineDragSensitivity: 400,
    keyStep: 0.05,
    fineKeyStep: 0.01,
    onChangeNorm: commitNorm,
    onReset: () => onChange(defaultValue),
    onGestureStart,
    onGestureEnd,
    onPointerDownOverride: (e) => {
      if (isMidiLearnActive && midi) {
        e.preventDefault();
        e.stopPropagation();
        midi.armControl(midiId, 'Global Mod Depth');
        return true;
      }
      return false;
    },
  });

  const activeArcPath = describeArc(CX, CY, RING_R, KNOB_MIN_ANGLE, angle);

  return (
    <div
      onClick={() => {
        if (isMidiLearnActive && midi) {
          midi.armControl(midiId, 'Global Mod Depth');
        }
      }}
      className={`steel-cutout flex items-center gap-2 rounded-[3px] border px-2.5 py-1 text-[#e8ebf0] select-none transition-colors ${
        isMidiArmed
          ? 'cursor-crosshair border-[#5ec9e6] bg-[#10222b] ring-2 ring-[#5ec9e6]/70'
          : isMidiLearnActive
            ? 'cursor-crosshair border-[#5ec9e6]/65 bg-[#121c22] hover:border-[#7cd8f0]'
            : 'border-[#12161d]/70 bg-[#15171c]'
      }`}
      title="Global Modulation Depth Multiplier (0%–200%) — scales all active LFO assignments proportionally. Drag vertically, Shift for fine, double-click for 100% unity."
    >
      <span className="font-mono text-[10px] font-semibold tracking-wider text-[#aeb6c2] whitespace-nowrap">
        MOD DEPTH
      </span>
      {(midiMapping || isMidiArmed) && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (isMidiLearnActive && midiMapping) {
              midi?.removeMapping(midiId);
            }
          }}
          title={
            midiMapping
              ? `MIDI Ch ${midiMapping.channel} CC ${midiMapping.cc}${isMidiLearnActive ? ' — click to unlink' : ''}`
              : 'Waiting for MIDI CC input'
          }
          className="rounded-[2px] border border-[#5ec9e6]/70 bg-[#0b1921] px-1 py-0.5 font-mono text-[8px] font-semibold leading-none tabular-nums text-[#8de0f5]"
        >
          {isMidiArmed ? 'CC?' : `CC${midiMapping?.cc}`}
        </button>
      )}

      <div
        role="slider"
        tabIndex={0}
        aria-label="Global Modulation Depth Multiplier"
        aria-valuemin={0}
        aria-valuemax={200}
        aria-valuenow={pct}
        aria-valuetext={`${pct}%`}
        {...handlers}
        style={{ width: DIMS, height: DIMS }}
        className="relative flex shrink-0 cursor-ns-resize items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-amber-400/80"
      >
        <svg
          width={DIMS}
          height={DIMS}
          viewBox={`0 0 ${DIMS} ${DIMS}`}
          className="pointer-events-none absolute inset-0 overflow-visible"
        >
          {/* Base recessed arc */}
          <path
            d={TRACK_PATH}
            fill="none"
            stroke="#2a2e37"
            strokeWidth={2}
            strokeLinecap="round"
          />
          {/* 100% Unity 12-o'clock calibration notch */}
          <line
            x1={UNITY_TICK_START.x}
            y1={UNITY_TICK_START.y}
            x2={UNITY_TICK_END.x}
            y2={UNITY_TICK_END.y}
            stroke="#8e95a3"
            strokeWidth={1.2}
            strokeLinecap="round"
          />
          {/* Active intensity arc */}
          <path
            d={activeArcPath}
            fill="none"
            stroke={isBoosted ? '#f59e0b' : isZero ? '#565d6a' : '#d5dbe3'}
            strokeWidth={2}
            strokeLinecap="round"
          />
        </svg>

        {/* Machined brushed silver miniature dial cap */}
        <div
          style={{
            width: 20,
            height: 20,
            transform: `rotate(${angle}deg)`,
          }}
          className="knob-metal-cap pointer-events-none relative rounded-full border border-white/30"
        >
          <div className="absolute left-1/2 top-[2px] h-[7px] w-[2px] -translate-x-1/2 rounded-full bg-[#14161a]" />
        </div>
      </div>

      <button
        type="button"
        onClick={() => onChange(defaultValue)}
        title="Click to reset Modulation Depth Multiplier to 100%"
        className={`min-w-[38px] text-right font-mono text-[11px] font-semibold tabular-nums transition-colors ${
          isBoosted
            ? 'text-amber-400'
            : isZero
              ? 'text-[#6c7380]'
              : isUnity
                ? 'text-[#f3f5f8]'
                : 'text-[#cfd5de]'
        } hover:text-white`}
      >
        {pct}%
      </button>
    </div>
  );
};
