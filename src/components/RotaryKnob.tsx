import React, { useEffect, useMemo, useRef } from 'react';
import { audioEngine } from '../engine/AudioEngine';
import { useMidiLearn } from '../context/MidiLearnContext';
import {
  describeArc,
  KNOB_MAX_ANGLE,
  KNOB_MIN_ANGLE,
  polarToCartesian,
} from '../utils/svgArc';
import { useKnobInteraction } from '../hooks/useKnobInteraction';

export interface AssignedLfoBadge {
  lfoId: number;
  accentHex: string;
  enabled: boolean;
}

interface RotaryKnobProps {
  paramId?: string; // If provided, knob acts as a live modulation target
  midiId?: string; // Optional explicit MIDI CC mappable ID (defaults to paramId)
  midiLabel?: string; // Human-readable label shown in MIDI Learn bar & mapping table
  label: string;
  value: number; // normalized 0..1
  defaultValue?: number;
  displayValue: string;
  size?: 'sm' | 'md' | 'lg';
  bipolar?: boolean;
  onChange: (nextVal: number) => void;
  onGestureStart?: () => void;
  onGestureEnd?: () => void;
  // Modulation & Learn interactions
  assignedLfos?: AssignedLfoBadge[];
  isDropCandidate?: boolean;
  isDropHovered?: boolean;
  learnActive?: boolean;
  onLearnCapture?: (paramId: string) => void;
  onClearModulation?: (lfoId: number) => void;
  disabled?: boolean;
  tooltipTitle?: string;
  tooltip?: string;
}



export const RotaryKnob: React.FC<RotaryKnobProps> = ({
  paramId,
  midiId,
  midiLabel,
  label,
  value,
  defaultValue = 0.5,
  displayValue,
  size = 'md',
  bipolar = false,
  onChange,
  onGestureStart,
  onGestureEnd,
  assignedLfos = [],
  isDropCandidate = false,
  isDropHovered = false,
  learnActive = false,
  onLearnCapture,
  onClearModulation,
  disabled = false,
  tooltipTitle,
  tooltip,
}) => {
  const midi = useMidiLearn();
  const resolvedMidiId = midiId ?? paramId;
  const resolvedMidiLabel = midiLabel ?? label;
  const isMidiLearnActive = Boolean(midi?.midiLearnActive && resolvedMidiId);
  const isMidiArmed = Boolean(
    isMidiLearnActive && midi?.armedControl?.controlId === resolvedMidiId
  );
  const midiMapping = resolvedMidiId ? midi?.mappings[resolvedMidiId] : undefined;

  const modArcRef = useRef<SVGPathElement | null>(null);
  const modDotRef = useRef<SVGCircleElement | null>(null);

  const dims = size === 'lg' ? 68 : size === 'md' ? 54 : 44;
  const knobPx = size === 'lg' ? 46 : size === 'md' ? 36 : 29;
  const cx = dims / 2;
  const cy = dims / 2;
  const ringR = dims / 2 - 4;
  const tickR1 = dims / 2 - 1;
  const tickR2 = dims / 2 - 5;

  const baseAngle = KNOB_MIN_ANGLE + value * (KNOB_MAX_ANGLE - KNOB_MIN_ANGLE);
  const activeAssigned = assignedLfos.filter((a) => a.enabled);
  const primaryAccent = activeAssigned[0]?.accentHex ?? assignedLfos[0]?.accentHex ?? '#F2A93B';

  // 60fps DOM-direct update of the modulation arc & live sweep marker (zero React re-renders)
  useEffect(() => {
    if (!paramId || activeAssigned.length === 0) {
      if (modArcRef.current) modArcRef.current.setAttribute('d', '');
      if (modDotRef.current) modDotRef.current.setAttribute('opacity', '0');
      return;
    }

    return audioEngine.subscribe(() => {
      const eff = audioEngine.telemetry.effectiveParams[paramId];
      if (eff === undefined) return;
      const effAngle = KNOB_MIN_ANGLE + eff * (KNOB_MAX_ANGLE - KNOB_MIN_ANGLE);

      if (modArcRef.current) {
        modArcRef.current.setAttribute('d', describeArc(cx, cy, ringR, baseAngle, effAngle));
      }
      if (modDotRef.current) {
        const pt = polarToCartesian(cx, cy, ringR, effAngle);
        modDotRef.current.setAttribute('cx', pt.x.toFixed(2));
        modDotRef.current.setAttribute('cy', pt.y.toFixed(2));
        modDotRef.current.setAttribute('opacity', '1');
      }
    });
  }, [paramId, activeAssigned.length, baseAngle, cx, cy, ringR]);

  const { isDragging, handlers } = useKnobInteraction({
    normValue: value,
    defaultNorm: defaultValue,
    disabled,
    onChangeNorm: onChange,
    onGestureStart,
    onGestureEnd,
    onPointerDownOverride: (e) => {
      if (isMidiLearnActive && resolvedMidiId && midi) {
        e.preventDefault();
        e.stopPropagation();
        midi.armControl(resolvedMidiId, resolvedMidiLabel);
        return true;
      }
      if (!disabled && learnActive && paramId && onLearnCapture) {
        e.preventDefault();
        e.stopPropagation();
        onLearnCapture(paramId);
        return true;
      }
      return false;
    },
  });

  // Memoize static silkscreen ticks and recessed base track per knob size
  const { ticks, baseTrackPath } = useMemo(() => {
    const generatedTicks = Array.from({ length: 11 }, (_, i) => {
      const deg = KNOB_MIN_ANGLE + (i / 10) * (KNOB_MAX_ANGLE - KNOB_MIN_ANGLE);
      const p1 = polarToCartesian(cx, cy, tickR1, deg);
      const p2 = polarToCartesian(cx, cy, tickR2, deg);
      const isMajor = i === 0 || i === 5 || i === 10;
      return { p1, p2, isMajor, key: i };
    });
    return {
      ticks: generatedTicks,
      baseTrackPath: describeArc(cx, cy, ringR, KNOB_MIN_ANGLE, KNOB_MAX_ANGLE),
    };
  }, [cx, cy, ringR, tickR1, tickR2]);

  const valueArcPath = bipolar
    ? describeArc(cx, cy, ringR, 0, baseAngle)
    : describeArc(cx, cy, ringR, KNOB_MIN_ANGLE, baseAngle);

  return (
    <div
      className={`group relative flex flex-col items-center select-none ${
        disabled ? 'opacity-45' : ''
      }`}
      data-param-id={paramId}
      data-tip-title={tooltipTitle}
      data-tip={tooltip}
    >
      {/* Knob dial housing */}
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value * 100)}
        {...handlers}
        style={{ width: dims, height: dims }}
        className={`relative flex items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-amber-400/80 transition-transform duration-150 ${
          isMidiArmed
            ? 'cursor-crosshair ring-2 ring-[#5ec9e6] bg-[#5ec9e6]/15 scale-105'
            : isMidiLearnActive
              ? 'cursor-crosshair ring-1 ring-[#5ec9e6]/60 bg-[#5ec9e6]/[0.06] hover:ring-2 hover:ring-[#7cd8f0]'
              : learnActive && paramId
                ? 'cursor-crosshair ring-2 ring-amber-400/90 bg-amber-500/10'
                : isDropHovered
                  ? 'cursor-copy scale-105 ring-2 ring-[#e5e8ee] bg-white/10'
                  : isDropCandidate
                    ? 'ring-1 ring-[#c4cbd4]/45 bg-white/[0.03]'
                    : 'cursor-ns-resize'
        }`}
      >
        <svg
          width={dims}
          height={dims}
          viewBox={`0 0 ${dims} ${dims}`}
          className="pointer-events-none absolute inset-0 overflow-visible"
        >
          {/* Silkscreen calibration ticks */}
          {ticks.map((t) => (
            <line
              key={t.key}
              x1={t.p1.x}
              y1={t.p1.y}
              x2={t.p2.x}
              y2={t.p2.y}
              stroke={t.isMajor ? '#8e95a0' : '#4a4f59'}
              strokeWidth={t.isMajor ? 1.25 : 0.9}
              strokeLinecap="round"
            />
          ))}

          {/* Recessed base track */}
          <path
            d={baseTrackPath}
            fill="none"
            stroke="#22252b"
            strokeWidth={2.2}
            strokeLinecap="round"
          />

          {/* Base parameter silver arc */}
          <path
            d={valueArcPath}
            fill="none"
            stroke="#c6ccd4"
            strokeWidth={2.2}
            strokeLinecap="round"
            opacity={0.75}
          />

          {/* Live 60fps LFO modulation sweep arc */}
          <path
            ref={modArcRef}
            d=""
            fill="none"
            stroke={primaryAccent}
            strokeWidth={3}
            strokeLinecap="round"
          />

          {/* Live 60fps glowing modulation head */}
          <circle
            ref={modDotRef}
            cx={cx}
            cy={cy}
            r={2.8}
            fill={primaryAccent}
            opacity={0}
          />
        </svg>

        {/* Matte black potentiometer skirt */}
        <div
          style={{ width: knobPx + 4, height: knobPx + 4 }}
          className="knob-skirt pointer-events-none flex items-center justify-center rounded-full"
        >
          {/* Turned Brushed Silver Aluminum Cap */}
          <div
            style={{
              width: knobPx,
              height: knobPx,
              transform: `rotate(${baseAngle}deg)`,
            }}
            className={`knob-metal-cap relative rounded-full border border-white/30 ${
              isDragging ? 'transition-shadow' : 'knob-cap-glide'
            }`}
          >
            {/* Inner subtle machined chamfer ring */}
            <div className="absolute inset-[3px] rounded-full border border-black/15" />
            {/* Machined dark pointer notch */}
            <div
              className="absolute left-1/2 top-[3px] w-[2.5px] -translate-x-1/2 rounded-full bg-[#15171a] shadow-[0_0_1px_rgba(255,255,255,0.65)]"
              style={{ height: Math.max(8, Math.round(knobPx * 0.34)) }}
            />
          </div>
        </div>

        {/* Assigned MIDI CC tag (top-left of knob housing) */}
        {(midiMapping || isMidiArmed) && (
          <div className="absolute -left-1.5 -top-1 z-10">
            {isMidiArmed ? (
              <span className="flex h-4 items-center justify-center rounded-[2px] border border-[#7cd8f0] bg-[#0b1921] px-1 font-mono text-[8px] font-bold leading-none text-[#a3e6f7]">
                CC?
              </span>
            ) : (
              midiMapping && (
                <button
                  type="button"
                  data-tip-title={`MIDI CC ${midiMapping.cc}`}
                  data-tip={
                    isMidiLearnActive
                      ? `Linked to MIDI Ch ${midiMapping.channel} · CC ${midiMapping.cc}. Click to unlink this hardware control.`
                      : `Controlled by hardware MIDI Ch ${midiMapping.channel} · CC ${midiMapping.cc} (${midiMapping.deviceName}).`
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (isMidiLearnActive && resolvedMidiId) {
                      midi?.removeMapping(resolvedMidiId);
                    }
                  }}
                  className={`flex h-4 items-center justify-center rounded-[2px] border border-[#5ec9e6]/75 bg-[#0a151c] px-1 font-mono text-[8px] font-semibold leading-none tabular-nums text-[#8de0f5] transition-opacity ${
                    isMidiLearnActive
                      ? 'opacity-100 hover:border-[#efb4a8] hover:text-[#efb4a8]'
                      : 'opacity-85 hover:opacity-100'
                  }`}
                >
                  CC{midiMapping.cc}
                </button>
              )
            )}
          </div>
        )}

        {/* Assigned LFO index tags (crisp miniature metal/silkscreen indicator at top-right) */}
        {assignedLfos.length > 0 && (
          <div className="absolute -right-1 -top-1 flex items-center gap-0.5">
            {assignedLfos.slice(0, 2).map((badge) => (
                <button
                  key={badge.lfoId}
                  type="button"
                  data-tip-title={`LFO 0${badge.lfoId} Assigned`}
                  data-tip={`This parameter is modulated by LFO 0${badge.lfoId}. Click this badge to unlink it.`}
                onClick={(e) => {
                  e.stopPropagation();
                  onClearModulation?.(badge.lfoId);
                }}
                style={{
                  borderColor: badge.enabled ? badge.accentHex : '#525864',
                  color: badge.enabled ? badge.accentHex : '#7d8491',
                }}
                className="flex h-4 min-w-4 items-center justify-center rounded-[3px] border bg-[#0d0e11] px-1 font-mono text-[9px] font-semibold leading-none transition-colors hover:bg-[#1e2127]"
              >
                {badge.lfoId}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Silkscreen label & live tabular value */}
      <span className="mt-1.5 text-[11px] font-medium tracking-[0.04em] text-[#c7ccd4] whitespace-nowrap">
        {label}
      </span>
      <span className="font-mono text-[10px] tabular-nums text-[#838a96] whitespace-nowrap">
        {displayValue}
      </span>
    </div>
  );
};
