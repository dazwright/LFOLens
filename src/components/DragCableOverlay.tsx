import React from 'react';
import type { DragModState } from '../types/plugin';
import { ALL_PARAMS_MAP } from '../data/stripPlugins';

interface DragCableOverlayProps {
  dragState: DragModState | null;
}

export const DragCableOverlay: React.FC<DragCableOverlayProps> = ({ dragState }) => {
  if (!dragState) return null;

  const { startX, startY, currentX, currentY, accentHex, lfoId, hoveredParamId } = dragState;
  const dx = currentX - startX;
  const dy = currentY - startY;
  const sag = Math.min(90, Math.max(28, Math.hypot(dx, dy) * 0.24));
  const cx1 = startX + dx * 0.35;
  const cy1 = startY + dy * 0.15 + sag;
  const cx2 = startX + dx * 0.65;
  const cy2 = currentY - dy * 0.1 + sag * 0.45;

  const pathD = `M ${startX} ${startY} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${currentX} ${currentY}`;
  const hoveredMeta = hoveredParamId ? ALL_PARAMS_MAP[hoveredParamId] : null;

  return (
    <div className="pointer-events-none fixed inset-0 z-50">
      <svg className="h-full w-full overflow-visible">
        {/* Soft shadow cable */}
        <path
          d={pathD}
          fill="none"
          stroke="rgba(0,0,0,0.65)"
          strokeWidth={5}
          strokeLinecap="round"
        />
        {/* Luminous metallic/phosphor patch cable */}
        <path
          d={pathD}
          fill="none"
          stroke={accentHex}
          strokeWidth={2.5}
          strokeDasharray={hoveredParamId ? undefined : '6 4'}
          strokeLinecap="round"
        />
        {/* Origin jack ring */}
        <circle cx={startX} cy={startY} r={5} fill="#0e1013" stroke={accentHex} strokeWidth={2.2} />
        {/* Cursor lens reticle */}
        <circle
          cx={currentX}
          cy={currentY}
          r={hoveredParamId ? 11 : 7}
          fill="none"
          stroke={hoveredParamId ? '#ffffff' : accentHex}
          strokeWidth={2}
        />
        <circle cx={currentX} cy={currentY} r={3} fill={accentHex} />
      </svg>

      {/* Floating readout label near cursor */}
      <div
        style={{
          left: Math.min(window.innerWidth - 220, currentX + 18),
          top: Math.max(16, currentY - 26),
          borderColor: accentHex,
        }}
        className="fixed rounded-[4px] border bg-[#101216]/95 px-2.5 py-1 text-xs shadow-2xl"
      >
        <div className="font-mono text-[10px] font-semibold" style={{ color: accentHex }}>
          LFO 0{lfoId} PATCH
        </div>
        <div className="text-[11px] text-[#e5e8ee] whitespace-nowrap">
          {hoveredMeta
            ? `Drop → ${hoveredMeta.pluginName}: ${hoveredMeta.name}`
            : 'Drop onto any Filter, Gate, Pan, Synth, or FX knob'}
        </div>
      </div>
    </div>
  );
};
