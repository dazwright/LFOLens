import React, { useEffect, useRef } from 'react';
import { audioEngine } from '../engine/AudioEngine';

interface SingleMeterProps {
  channel: 'L' | 'R';
}

const SingleVuDial: React.FC<SingleMeterProps> = ({ channel }) => {
  const needleRef = useRef<SVGLineElement | null>(null);
  const peakLampRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    return audioEngine.subscribe(() => {
      const level = channel === 'L' ? audioEngine.telemetry.vuLeft : audioEngine.telemetry.vuRight;
      const peak = channel === 'L' ? audioEngine.telemetry.peakLeft : audioEngine.telemetry.peakRight;

      // Sweep from -46 deg (resting left) to +42 deg (+3 dB overload)
      const angle = -46 + Math.min(1.06, level) * 86;
      if (needleRef.current) {
        needleRef.current.setAttribute('transform', `rotate(${angle.toFixed(1)} 72 78)`);
      }
      if (peakLampRef.current) {
        peakLampRef.current.style.opacity = peak ? '1' : '0.18';
      }
    });
  }, [channel]);

  return (
    <div className="relative flex flex-col">
      {/* Brushed metal recessed bezel */}
      <div className="relative h-[58px] w-[144px] overflow-hidden rounded-[3px] border border-[#565c67]/70 p-[2px] bg-[#0a0b0d]">
        <div className="vu-glass relative h-full w-full overflow-hidden rounded-[2px]">
          <svg
            viewBox="0 0 144 64"
            className="h-full w-full select-none"
            aria-label={`Channel ${channel} VU Meter`}
          >
            {/* Main dB Scale Arc */}
            <path
              d="M 18 48 A 66 66 0 0 1 102 27"
              fill="none"
              stroke="#1b150c"
              strokeWidth="1.2"
            />
            {/* Overload Red Scale Arc (0 to +3 dB) */}
            <path
              d="M 102 27 A 66 66 0 0 1 128 38"
              fill="none"
              stroke="#a8261a"
              strokeWidth="2.4"
            />

            {/* Scale Tick Marks */}
            {[
              { deg: -44, lbl: '-20', red: false },
              { deg: -28, lbl: '-10', red: false },
              { deg: -14, lbl: '-5', red: false },
              { deg: 0, lbl: '-3', red: false },
              { deg: 16, lbl: '0', red: false },
              { deg: 34, lbl: '+3', red: true },
            ].map((t) => {
              const rad = ((t.deg - 90) * Math.PI) / 180;
              const x1 = 72 + 54 * Math.cos(rad);
              const y1 = 78 + 54 * Math.sin(rad);
              const x2 = 72 + 60 * Math.cos(rad);
              const y2 = 78 + 60 * Math.sin(rad);
              const tx = 72 + 45 * Math.cos(rad);
              const ty = 78 + 45 * Math.sin(rad);
              return (
                <g key={t.lbl}>
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke={t.red ? '#a8261a' : '#1b150c'}
                    strokeWidth={t.lbl === '0' ? 1.6 : 1}
                  />
                  <text
                    x={tx}
                    y={ty}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    fill={t.red ? '#9c1f15' : '#1f170c'}
                    fontSize="6.8"
                    fontFamily="IBM Plex Mono, monospace"
                    fontWeight="600"
                  >
                    {t.lbl}
                  </text>
                </g>
              );
            })}

            {/* Printed VU Channel Designation */}
            <text
              x="72"
              y="47"
              textAnchor="middle"
              fill="#2a1e0f"
              fontSize="7.5"
              fontFamily="Barlow, sans-serif"
              fontWeight="700"
              letterSpacing="1.2"
            >
              VU · {channel}
            </text>

            {/* Pivoting Needle */}
            <line
              ref={needleRef}
              x1="72"
              y1="78"
              x2="72"
              y2="16"
              stroke="#14110e"
              strokeWidth="1.5"
              strokeLinecap="round"
              transform="rotate(-46 72 78)"
            />

            {/* Lower Pivot Mask */}
            <circle cx="72" cy="78" r="14" fill="#171411" />
          </svg>

          {/* Subtle curved glass specular reflection */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-[18px] bg-gradient-to-b from-white/25 to-transparent" />

          {/* Peak Overload Lamp */}
          <div
            ref={peakLampRef}
            style={{ opacity: 0.18 }}
            className="pointer-events-none absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-[#e5392a] shadow-[0_0_6px_#ff4b3a] transition-opacity duration-75"
          />
        </div>
      </div>
    </div>
  );
};

export const VuMeterPair: React.FC = () => {
  return (
    <div className="flex items-center gap-2">
      <SingleVuDial channel="L" />
      <SingleVuDial channel="R" />
    </div>
  );
};
