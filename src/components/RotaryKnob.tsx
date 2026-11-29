import React, { useEffect, useRef, useState } from 'react';
import { audioEngine } from '../engine/AudioEngine';

export interface AssignedLfoBadge {
  lfoId: number;
  accentHex: string;
  enabled: boolean;
}

interface RotaryKnobProps {
  paramId?: string; // If provided, knob acts as a live modulation target
  label: string;
  value: number; // normalized 0..1
  defaultValue?: number;
  displayValue: string;
  size?: 'sm' | 'md' | 'lg';
  bipolar?: boolean;
  onChange: (nextVal: number) => void;
  // Modulation & Learn interactions
  assignedLfos?: AssignedLfoBadge[];
  isDropCandidate?: boolean;
  isDropHovered?: boolean;
  learnActive?: boolean;
  onLearnCapture?: (paramId: string) => void;
  onClearModulation?: (lfoId: number) => void;
  disabled?: boolean;
}

const MIN_ANGLE = -135;
const MAX_ANGLE = 135;

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad),
  };
}

function describeArc(cx: number, cy: number, r: number, startAngle: number, endAngle: number) {
  if (Math.abs(endAngle - startAngle) < 0.5) return '';
  const start = polarToCartesian(cx, cy, r, Math.min(startAngle, endAngle));
  const end = polarToCartesian(cx, cy, r, Math.max(startAngle, endAngle));
  const largeArc = Math.abs(endAngle - startAngle) > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

export const RotaryKnob: React.FC<RotaryKnobProps> = ({
  paramId,
  label,
  value,
  defaultValue = 0.5,
  displayValue,
  size = 'md',
  bipolar = false,
  onChange,
  assignedLfos = [],
  isDropCandidate = false,
  isDropHovered = false,
  learnActive = false,
  onLearnCapture,
  onClearModulation,
  disabled = false,
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const startYRef = useRef(0);
  const startValRef = useRef(value);
  const modArcRef = useRef<SVGPathElement | null>(null);
  const modDotRef = useRef<SVGCircleElement | null>(null);

  const dims = size === 'lg' ? 68 : size === 'md' ? 54 : 44;
  const knobPx = size === 'lg' ? 46 : size === 'md' ? 36 : 29;
  const cx = dims / 2;
  const cy = dims / 2;
  const ringR = dims / 2 - 4;
  const tickR1 = dims / 2 - 1;
  const tickR2 = dims / 2 - 5;

  const baseAngle = MIN_ANGLE + value * (MAX_ANGLE - MIN_ANGLE);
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
      const effAngle = MIN_ANGLE + eff * (MAX_ANGLE - MIN_ANGLE);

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

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();

    if (learnActive && paramId && onLearnCapture) {
      onLearnCapture(paramId);
      return;
    }

    setIsDragging(true);
    startYRef.current = e.clientY;
    startValRef.current = value;
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    const sensitivity = e.shiftKey ? 420 : 155;
    const delta = (startYRef.current - e.clientY) / sensitivity;
    const next = Math.max(0, Math.min(1, startValRef.current + delta));
    onChange(next);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    const step = e.shiftKey ? 0.005 : 0.025;
    const next = Math.max(0, Math.min(1, value + (e.deltaY < 0 ? step : -step)));
    onChange(next);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step = e.shiftKey ? 0.01 : 0.04;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChange(Math.min(1, value + step));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChange(Math.max(0, value - step));
    } else if (e.key === 'Home') {
      e.preventDefault();
      onChange(defaultValue);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    onChange(defaultValue);
  };

  // Generate 11 crisp silkscreen tick marks around the potentiometer
  const ticks = Array.from({ length: 11 }, (_, i) => {
    const deg = MIN_ANGLE + (i / 10) * (MAX_ANGLE - MIN_ANGLE);
    const p1 = polarToCartesian(cx, cy, tickR1, deg);
    const p2 = polarToCartesian(cx, cy, tickR2, deg);
    const isMajor = i === 0 || i === 5 || i === 10;
    return { p1, p2, isMajor, key: i };
  });

  const baseTrackPath = describeArc(cx, cy, ringR, MIN_ANGLE, MAX_ANGLE);
  const valueArcPath = bipolar
    ? describeArc(cx, cy, ringR, 0, baseAngle)
    : describeArc(cx, cy, ringR, MIN_ANGLE, baseAngle);

  return (
    <div
      className={`group relative flex flex-col items-center select-none ${
        disabled ? 'opacity-45' : ''
      }`}
      data-param-id={paramId}
    >
      {/* Knob dial housing */}
      <div
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(value * 100)}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onWheel={handleWheel}
        onKeyDown={handleKeyDown}
        onDoubleClick={handleDoubleClick}
        style={{ width: dims, height: dims }}
        className={`relative flex items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-amber-400/80 transition-transform duration-150 ${
          learnActive && paramId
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
            className="knob-metal-cap relative rounded-full border border-white/30 transition-shadow"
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

        {/* Assigned LFO index tags (crisp miniature metal/silkscreen indicator at top-right) */}
        {assignedLfos.length > 0 && (
          <div className="absolute -right-1 -top-1 flex items-center gap-0.5">
            {assignedLfos.slice(0, 2).map((badge) => (
              <button
                key={badge.lfoId}
                type="button"
                title={`Modulated by LFO ${badge.lfoId} — click to unassign`}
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
