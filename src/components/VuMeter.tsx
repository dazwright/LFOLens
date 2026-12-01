import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../engine/AudioEngine';
import { clamp } from '../utils/math';

interface SingleMeterProps {
  channel: 'L' | 'R';
}

interface VuScaleTick {
  db: number;
  label?: string;
  tier: 'major' | 'medium' | 'minor';
}

// ViewBox geometry: exact 160x62 aspect ratio matching inner meter glass (zero distortion)
const VB_W = 160;
const VB_H = 62;
const PIVOT_X = 80;
const PIVOT_Y = 102;
const MIN_DEG = -46;
const MAX_DEG = 46;
const SWEEP_DEG = MAX_DEG - MIN_DEG;

// Concentric scale radii centered strictly on (PIVOT_X, PIVOT_Y)
const R_INNER_ARC = 72.2;
const R_MAIN_ARC = 75.0;
const R_RED_BAND = 75.85;
const R_TICK_MINOR = 77.8;
const R_TICK_MEDIUM = 79.3;
const R_TICK_MAJOR = 81.0;
const R_LABEL = 88.8;
const R_NEEDLE_TIP = 82.4;
const R_PIVOT_HOOD = 44.0;

// Full-scale +3 VU voltage ratio per ANSI C16.5 / IEC 60268-17 standard
const FULL_SCALE_VOLTAGE = Math.pow(10, 3 / 20);

/**
 * Converts a decibel value (-20..+3 VU) to its standardized ANSI C16.5
 * linear-voltage needle deflection fraction in [0, 1].
 */
function dbToVuFraction(db: number): number {
  return clamp(Math.pow(10, db / 20) / FULL_SCALE_VOLTAGE, 0, 1);
}

/**
 * Maps a normalized VU meter deflection [0, 1] to needle angle in degrees
 * (0 deg = straight up at 12 o'clock, negative = left, positive = right).
 */
function fractionToAngleDeg(fraction: number): number {
  return MIN_DEG + fraction * SWEEP_DEG;
}

/**
 * Converts polar coordinates relative to the VU needle pivot into SVG (x, y) coordinates.
 */
function polarToCartesian(radius: number, angleDeg: number): { x: number; y: number } {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: PIVOT_X + radius * Math.cos(rad),
    y: PIVOT_Y + radius * Math.sin(rad),
  };
}

/**
 * Builds an exact circular SVG arc path centered on the VU meter pivot so arcs,
 * ticks, and needle sweep share identical curvature with zero discontinuities.
 */
function describePivotArc(radius: number, startDeg: number, endDeg: number): string {
  const start = polarToCartesian(radius, startDeg);
  const end = polarToCartesian(radius, endDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${radius.toFixed(2)} ${radius.toFixed(2)} 0 ${largeArc} 1 ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

// Calibrated ANSI C16.5 analog VU scale graduations (-20 dB to +3 dB)
const VU_SCALE_TICKS: VuScaleTick[] = [
  { db: -20, label: '-20', tier: 'major' },
  { db: -15, tier: 'minor' },
  { db: -10, label: '-10', tier: 'major' },
  { db: -8, tier: 'minor' },
  { db: -7, label: '-7', tier: 'major' },
  { db: -6, tier: 'minor' },
  { db: -5, label: '-5', tier: 'major' },
  { db: -4, tier: 'minor' },
  { db: -3, label: '-3', tier: 'major' },
  { db: -2, tier: 'medium' },
  { db: -1, label: '-1', tier: 'major' },
  { db: -0.5, tier: 'minor' },
  { db: 0, label: '0', tier: 'major' },
  { db: 0.5, tier: 'minor' },
  { db: 1, label: '+1', tier: 'major' },
  { db: 1.5, tier: 'minor' },
  { db: 2, label: '+2', tier: 'major' },
  { db: 2.5, tier: 'minor' },
  { db: 3, label: '+3', tier: 'major' },
];

const ZERO_VU_DEG = fractionToAngleDeg(dbToVuFraction(0));
const NORMAL_ARC_PATH = describePivotArc(R_MAIN_ARC, MIN_DEG, ZERO_VU_DEG);
const INNER_GUIDE_ARC_PATH = describePivotArc(R_INNER_ARC, MIN_DEG, ZERO_VU_DEG);
const OVERLOAD_BAND_PATH = describePivotArc(R_RED_BAND, ZERO_VU_DEG, MAX_DEG);

// Precompute tick and label coordinates once at module load for zero per-render trig cost
const COMPUTED_TICKS = VU_SCALE_TICKS.map((tick) => {
  const deg = fractionToAngleDeg(dbToVuFraction(tick.db));
  const isOverload = tick.db > 0;
  const isZero = tick.db === 0;
  const outerR =
    tick.tier === 'major' ? R_TICK_MAJOR : tick.tier === 'medium' ? R_TICK_MEDIUM : R_TICK_MINOR;
  const innerR = tick.tier === 'major' && !isOverload ? R_INNER_ARC : R_MAIN_ARC;
  const p1 = polarToCartesian(innerR, deg);
  const p2 = polarToCartesian(outerR, deg);
  const lblPos = tick.label ? polarToCartesian(R_LABEL, deg) : null;

  return {
    key: String(tick.db),
    db: tick.db,
    label: tick.label,
    isOverload,
    isZero,
    tier: tick.tier,
    x1: p1.x,
    y1: p1.y,
    x2: p2.x,
    y2: p2.y,
    tx: lblPos?.x ?? 0,
    ty: lblPos?.y ?? 0,
  };
});

// Tapered precision metallic pointer geometry (vertical at 0 deg, rotated around pivot)
const NEEDLE_TIP_Y = PIVOT_Y - R_NEEDLE_TIP;
const NEEDLE_BASE_Y = PIVOT_Y - R_PIVOT_HOOD + 4;
const NEEDLE_POLYGON_POINTS = `${PIVOT_X - 0.35},${NEEDLE_TIP_Y} ${PIVOT_X + 0.35},${NEEDLE_TIP_Y} ${PIVOT_X + 1.15},${NEEDLE_BASE_Y} ${PIVOT_X - 1.15},${NEEDLE_BASE_Y}`;

/**
 * Renders a single backlit 1970s Hi-Fi analog VU meter dial with calibrated
 * ANSI C16.5 scale markings, precision tapered needle, and overload peak lamp.
 */
const SingleVuDial: React.FC<SingleMeterProps> = ({ channel }) => {
  const needleGroupRef = useRef<SVGGElement | null>(null);
  const peakLampRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return audioEngine.subscribe(() => {
      const level = channel === 'L' ? audioEngine.telemetry.vuLeft : audioEngine.telemetry.vuRight;
      const peak = channel === 'L' ? audioEngine.telemetry.peakLeft : audioEngine.telemetry.peakRight;

      // Map normalized 0..1 audio level linearly onto the ANSI C16.5 scale (-46° to +46°)
      const clampedLevel = clamp(level, 0, 1.03);
      const angle = fractionToAngleDeg(clampedLevel);

      if (needleGroupRef.current) {
        needleGroupRef.current.setAttribute(
          'transform',
          `rotate(${angle.toFixed(2)} ${PIVOT_X} ${PIVOT_Y})`
        );
      }
      if (peakLampRef.current) {
        peakLampRef.current.style.opacity = peak ? '1' : '0.16';
      }
    });
  }, [channel]);

  return (
    <div className="relative flex flex-col">
      {/* Machined recessed aluminum meter bezel */}
      <div className="relative h-[66px] w-[164px] overflow-hidden rounded-[3px] border border-[#5a616d]/75 bg-[#090a0c] p-[2px] shadow-[inset_0_1px_2px_rgba(0,0,0,0.9),0_1px_0_rgba(255,255,255,0.08)]">
        <div className="vu-glass relative h-full w-full overflow-hidden rounded-[2px]">
          <svg
            viewBox={`0 0 ${VB_W} ${VB_H}`}
            className="block h-full w-full select-none"
            shapeRendering="geometricPrecision"
            aria-label={`Channel ${channel} Analog VU Meter (-20 to +3 dB)`}
          >
            {/* Precision Concentric Scale Arcs (exact pivot center) */}
            <path
              d={INNER_GUIDE_ARC_PATH}
              fill="none"
              stroke="#2a2012"
              strokeWidth="0.55"
              opacity="0.52"
            />
            <path
              d={NORMAL_ARC_PATH}
              fill="none"
              stroke="#1a140b"
              strokeWidth="1.05"
              strokeLinecap="butt"
            />
            {/* Red Overload Band (0 VU to +3 VU), bottom edge flush with main black arc */}
            <path
              d={OVERLOAD_BAND_PATH}
              fill="none"
              stroke="#b62418"
              strokeWidth="2.8"
              strokeLinecap="butt"
            />

            {/* Calibrated Radial Tick Marks & Tabular dB Numerals */}
            {COMPUTED_TICKS.map((t) => {
              const strokeColor = t.isOverload ? '#a61e13' : '#1b140b';
              const strokeW = t.isZero
                ? 1.35
                : t.tier === 'major'
                  ? 0.95
                  : t.tier === 'medium'
                    ? 0.75
                    : 0.55;

              return (
                <g key={t.key}>
                  <line
                    x1={t.x1}
                    y1={t.y1}
                    x2={t.x2}
                    y2={t.y2}
                    stroke={strokeColor}
                    strokeWidth={strokeW}
                    strokeLinecap="butt"
                  />
                  {t.label && (
                    <text
                      x={t.tx}
                      y={t.ty}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={t.isOverload ? '#9d1b12' : '#1b140b'}
                      fontSize={t.isZero ? '7.0' : '6.1'}
                      fontFamily="IBM Plex Mono, monospace"
                      fontWeight={t.isZero ? '700' : '600'}
                    >
                      {t.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Printed Meter Legend & Channel Designation */}
            <text
              x={PIVOT_X}
              y="40.5"
              textAnchor="middle"
              fill="#261c0e"
              fontSize="7.4"
              fontFamily="Barlow, sans-serif"
              fontWeight="700"
              letterSpacing="1.6"
            >
              VU
            </text>
            <text
              x={PIVOT_X}
              y="48.5"
              textAnchor="middle"
              fill="#3d2e17"
              fontSize="5.4"
              fontFamily="IBM Plex Mono, monospace"
              fontWeight="600"
              letterSpacing="0.8"
            >
              CH {channel} · dB
            </text>

            {/* Tapered Metallic Needle + Subtle Scale-Card Cast Shadow */}
            <g ref={needleGroupRef} transform={`rotate(${MIN_DEG} ${PIVOT_X} ${PIVOT_Y})`}>
              <polygon
                points={NEEDLE_POLYGON_POINTS}
                fill="#000000"
                opacity="0.22"
                transform="translate(1.2, 1.3)"
              />
              <polygon points={NEEDLE_POLYGON_POINTS} fill="#14110e" />
            </g>

            {/* Lower Dark Machined Pivot Hood */}
            <circle
              cx={PIVOT_X}
              cy={PIVOT_Y}
              r={R_PIVOT_HOOD}
              fill="#141311"
              stroke="#3b362e"
              strokeWidth="0.9"
            />
          </svg>

          {/* Subtle top beveled glass highlight & inner shadow rim */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[14px] bg-gradient-to-b from-white/25 to-transparent" />
          <div className="pointer-events-none absolute inset-0 rounded-[2px] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.45)]" />

          {/* Recessed Peak Overload Indicator Lamp */}
          <div
            ref={peakLampRef}
            style={{ opacity: 0.16 }}
            title={`Channel ${channel} Peak Overload`}
            className="pointer-events-none absolute right-1.5 bottom-1.5 h-[6px] w-[6px] rounded-full bg-[#ef3626] shadow-[0_0_6px_#ff4a3a] ring-1 ring-black/60 transition-opacity duration-75"
          />
        </div>
      </div>
    </div>
  );
};

/**
 * Renders the matched Left / Right analog stereo output VU meter pair.
 */
export const VuMeterPair: React.FC = () => {
  return (
    <div className="flex items-center gap-2.5">
      <SingleVuDial channel="L" />
      <SingleVuDial channel="R" />
    </div>
  );
};
