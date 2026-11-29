import React, { useEffect, useRef, useState } from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import type { ControlPoint, LfoSlot } from '../types/plugin';
import { audioEngine } from '../engine/AudioEngine';
import {
  DEFAULT_CUSTOM_NODES,
  divisionToHz,
  evaluateWaveform,
  sampleWaveformToNodes,
  WAVEFORM_OPTIONS,
} from '../engine/waveforms';
import { ALL_PARAMS_MAP } from '../data/stripPlugins';

interface LensOscilloscopeProps {
  lfos: LfoSlot[];
  selectedLfoId: number;
  bpm: number;
  onUpdateNodes: (lfoId: number, nodes: ControlPoint[]) => void;
  onConvertToCustom: (lfoId: number, nodes: ControlPoint[]) => void;
}

const PAD_X = 24;
const PAD_Y = 24;
const GRAB_RADIUS_PX = 14;
const DRAG_DEADZONE_PX = 4;
const DRAG_SENSITIVITY = 0.65; // Calm, weighted precision movement (less sensitive)
const MAX_POINTERS = 12;

export const LensOscilloscope: React.FC<LensOscilloscopeProps> = ({
  lfos,
  selectedLfoId,
  bpm,
  onUpdateNodes,
  onConvertToCustom,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [showAllOverlay, setShowAllOverlay] = useState(false);
  const [hoveredNodeIdx, setHoveredNodeIdx] = useState<number | null>(null);
  const [selectedNodeIdx, setSelectedNodeIdx] = useState<number | null>(null);
  const [draggingIdx, setDraggingIdx] = useState<number | null>(null);

  const dragOriginRef = useRef<{
    clientX: number;
    clientY: number;
    nodeX: number;
    nodeY: number;
    activated: boolean;
  } | null>(null);

  const selectedLfo = lfos.find((l) => l.id === selectedLfoId) ?? lfos[0];
  const targetMeta = selectedLfo.targetParamId ? ALL_PARAMS_MAP[selectedLfo.targetParamId] : null;
  const waveInfo = WAVEFORM_OPTIONS.find((w) => w.id === selectedLfo.waveform);
  const effHz = selectedLfo.syncMode
    ? divisionToHz(selectedLfo.syncDivision, bpm)
    : selectedLfo.rateHz;

  const lfosRef = useRef(lfos);
  const selectedIdRef = useRef(selectedLfoId);
  const overlayRef = useRef(showAllOverlay);
  const hoveredNodeRef = useRef(hoveredNodeIdx);
  const selectedNodeRef = useRef(selectedNodeIdx);
  const draggingNodeRef = useRef(draggingIdx);

  useEffect(() => {
    lfosRef.current = lfos;
  }, [lfos]);
  useEffect(() => {
    selectedIdRef.current = selectedLfoId;
    setSelectedNodeIdx(null);
    setHoveredNodeIdx(null);
    setDraggingIdx(null);
  }, [selectedLfoId]);
  useEffect(() => {
    overlayRef.current = showAllOverlay;
  }, [showAllOverlay]);
  useEffect(() => {
    hoveredNodeRef.current = hoveredNodeIdx;
  }, [hoveredNodeIdx]);
  useEffect(() => {
    selectedNodeRef.current = selectedNodeIdx;
  }, [selectedNodeIdx]);
  useEffect(() => {
    draggingNodeRef.current = draggingIdx;
  }, [draggingIdx]);

  const getPlotMetrics = (rect: DOMRect) => {
    const plotW = Math.max(100, rect.width - PAD_X * 2);
    const plotH = Math.max(80, rect.height - PAD_Y * 2);
    const midY = PAD_Y + plotH / 2;
    return { plotW, plotH, midY };
  };

  const nodeToCanvas = (node: ControlPoint, rect: DOMRect) => {
    const { plotW, plotH, midY } = getPlotMetrics(rect);
    return {
      cx: PAD_X + node.x * plotW,
      cy: midY - node.y * (plotH * 0.44),
    };
  };

  const findNearestNode = (
    localX: number,
    localY: number,
    rect: DOMRect,
    nodes: ControlPoint[]
  ): number | null => {
    let bestIdx: number | null = null;
    let bestDist = GRAB_RADIUS_PX;
    nodes.forEach((n, idx) => {
      const { cx, cy } = nodeToCanvas(n, rect);
      const d = Math.hypot(localX - cx, localY - cy);
      if (d <= bestDist) {
        bestDist = d;
        bestIdx = idx;
      }
    });
    return bestIdx;
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const renderFrame = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      const w = Math.max(240, Math.floor(rect.width));
      const h = Math.max(180, Math.floor(rect.height));

      if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
        canvas.width = Math.floor(w * dpr);
        canvas.height = Math.floor(h * dpr);
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const plotW = w - PAD_X * 2;
      const plotH = h - PAD_Y * 2;
      const midY = PAD_Y + plotH / 2;

      // 1. Calibrated Tektronix / Hi-Fi CRT Graticule
      ctx.strokeStyle = 'rgba(160, 200, 180, 0.08)';
      ctx.lineWidth = 1;
      for (let i = 0; i <= 8; i++) {
        const x = PAD_X + (plotW * i) / 8;
        ctx.beginPath();
        ctx.moveTo(x, PAD_Y);
        ctx.lineTo(x, PAD_Y + plotH);
        ctx.stroke();
      }
      for (let j = 0; j <= 4; j++) {
        const y = PAD_Y + (plotH * j) / 4;
        ctx.beginPath();
        ctx.moveTo(PAD_X, y);
        ctx.lineTo(PAD_X + plotW, y);
        ctx.stroke();
      }

      // Center zero-axis with fine tick notches
      ctx.strokeStyle = 'rgba(185, 220, 200, 0.22)';
      ctx.beginPath();
      ctx.moveTo(PAD_X, midY);
      ctx.lineTo(PAD_X + plotW, midY);
      ctx.stroke();

      const allLfos = lfosRef.current;
      const selId = selectedIdRef.current;
      const current = allLfos.find((l) => l.id === selId) ?? allLfos[0];
      const liveEnv = audioEngine.telemetry.lfoEnvLevels[current.id] ?? 1;

      // 2. Optional faint ghost traces of other active LFOs
      if (overlayRef.current) {
        for (const lfo of allLfos) {
          if (lfo.id === current.id || !lfo.enabled) continue;
          const phaseOff = (lfo.phase % 360) / 360;
          ctx.beginPath();
          ctx.strokeStyle = lfo.accentHex;
          ctx.globalAlpha = 0.2;
          ctx.lineWidth = 1.25;
          const steps = 120;
          for (let i = 0; i <= steps; i++) {
            const t = i / steps;
            const v = evaluateWaveform(
              lfo.waveform,
              t + phaseOff,
              0,
              lfo.id * 17,
              lfo.customNodes
            );
            const x = PAD_X + t * plotW;
            const y = midY - v * lfo.depth * (plotH * 0.44);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.stroke();
        }
      }

      // 3. Reference full-depth wave outline (faint dashed) when ADS envelope is shaping depth
      ctx.globalAlpha = 1;
      const phaseOffset = (current.phase % 360) / 360;
      const steps = 200;

      // Full-amplitude wave curve (base shape reference)
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const v = evaluateWaveform(
          current.waveform,
          t + phaseOffset,
          0,
          current.id * 17,
          current.customNodes
        );
        const x = PAD_X + t * plotW;
        const y = midY - v * (plotH * 0.44);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = `${current.accentHex}38`;
      ctx.lineWidth = 1.2;
      ctx.setLineDash([4, 4]);
      ctx.stroke();
      ctx.setLineDash([]);

      // 4. Primary Effective Phosphor Trace (scaled by Depth & live ADS Envelope)
      const effScale = current.depth * liveEnv;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const t = i / steps;
        const v = evaluateWaveform(
          current.waveform,
          t + phaseOffset,
          0,
          current.id * 17,
          current.customNodes
        );
        const x = PAD_X + t * plotW;
        const y = midY - v * effScale * (plotH * 0.44);
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }

      ctx.strokeStyle = current.enabled ? current.accentHex : '#7d8592';
      ctx.lineWidth = 2.6;
      ctx.shadowColor = current.enabled ? current.accentHex : 'transparent';
      ctx.shadowBlur = current.enabled ? 12 : 0;
      ctx.stroke();

      ctx.shadowBlur = 0;
      ctx.lineTo(PAD_X + plotW, midY);
      ctx.lineTo(PAD_X, midY);
      ctx.closePath();
      ctx.fillStyle = current.enabled ? `${current.accentHex}18` : 'rgba(130,140,155,0.06)';
      ctx.fill();

      // 5. Adjustable Pointer Handles (shown cleanly when in Custom Pointers mode)
      if (current.waveform === 'custom') {
        const nodes = current.customNodes;
        nodes.forEach((n, idx) => {
          const x = PAD_X + n.x * plotW;
          const y = midY - n.y * (plotH * 0.44);
          const isHov = hoveredNodeRef.current === idx;
          const isSel = selectedNodeRef.current === idx;
          const isDrg = draggingNodeRef.current === idx;

          // Subtle vertical anchor guide when hovering/dragging
          if (isHov || isDrg || isSel) {
            ctx.strokeStyle = 'rgba(220, 228, 238, 0.25)';
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(x, PAD_Y);
            ctx.lineTo(x, PAD_Y + plotH);
            ctx.stroke();
          }

          // Outer machined silver ring
          ctx.beginPath();
          ctx.arc(x, y, isDrg ? 8.5 : isHov || isSel ? 7.5 : 5.5, 0, Math.PI * 2);
          ctx.fillStyle = '#0e1311';
          ctx.fill();
          ctx.lineWidth = isDrg || isSel ? 2.2 : 1.6;
          ctx.strokeStyle = isDrg || isSel ? '#ffffff' : current.accentHex;
          ctx.stroke();

          // Inner core dot
          ctx.beginPath();
          ctx.arc(x, y, 2.2, 0, Math.PI * 2);
          ctx.fillStyle = isDrg ? '#ffffff' : '#dce2ea';
          ctx.fill();
        });
      }

      // 6. Live Phase Playhead & Optical Reticle
      const livePhase = audioEngine.telemetry.lfoPhases[current.id] ?? 0;
      const liveOut = (audioEngine.telemetry.lfoOutputs[current.id] ?? 0) * current.depth;
      const playX = PAD_X + livePhase * plotW;
      const playY = midY - liveOut * (plotH * 0.44);

      ctx.strokeStyle = `${current.accentHex}48`;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(playX, PAD_Y);
      ctx.lineTo(playX, PAD_Y + plotH);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath();
      ctx.strokeStyle = current.enabled ? current.accentHex : '#828a97';
      ctx.lineWidth = 1.6;
      ctx.arc(playX, playY, 8.5, 0, Math.PI * 2);
      ctx.stroke();

      ctx.beginPath();
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = current.accentHex;
      ctx.shadowBlur = 12;
      ctx.arc(playX, playY, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;

      // 7. Live ADS Envelope Bar along bottom-right graticule
      const barW = 86;
      const barH = 4;
      const barX = w - PAD_X - barW;
      const barY = h - 13;
      ctx.fillStyle = 'rgba(255,255,255,0.08)';
      ctx.fillRect(barX, barY, barW, barH);
      ctx.fillStyle = current.accentHex;
      ctx.fillRect(barX, barY, barW * Math.max(0.02, liveEnv), barH);

      ctx.restore();
    };

    return audioEngine.subscribe(renderFrame);
  }, []);

  // Intentional Pointer Interactions (Low-Sensitivity, Deadzone-Gated)
  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button === 2) return; // Handled by context menu for removal
    if (selectedLfo.waveform !== 'custom') return; // Single click never hijacks standard waves!

    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;

    const hitIdx = findNearestNode(localX, localY, rect, selectedLfo.customNodes);
    if (hitIdx !== null) {
      e.preventDefault();
      const targetNode = selectedLfo.customNodes[hitIdx];
      setSelectedNodeIdx(hitIdx);
      setDraggingIdx(hitIdx);
      dragOriginRef.current = {
        clientX: e.clientX,
        clientY: e.clientY,
        nodeX: targetNode.x,
        nodeY: targetNode.y,
        activated: false,
      };
      e.currentTarget.setPointerCapture(e.pointerId);
    } else {
      setSelectedNodeIdx(null);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;

    if (draggingIdx !== null && dragOriginRef.current) {
      const origin = dragOriginRef.current;
      const dxPx = e.clientX - origin.clientX;
      const dyPx = e.clientY - origin.clientY;

      if (!origin.activated) {
        if (Math.hypot(dxPx, dyPx) < DRAG_DEADZONE_PX) return;
        origin.activated = true;
      }

      const { plotW, plotH } = getPlotMetrics(rect);
      const scale = e.shiftKey ? 0.28 : DRAG_SENSITIVITY;
      const nextNodes = selectedLfo.customNodes.map((n) => ({ ...n }));
      const isFirst = draggingIdx === 0;
      const isLast = draggingIdx === nextNodes.length - 1;

      const minX = isFirst ? 0 : nextNodes[draggingIdx - 1].x + 0.035;
      const maxX = isLast ? 1 : nextNodes[draggingIdx + 1].x - 0.035;

      const rawX = isFirst ? 0 : isLast ? 1 : origin.nodeX + (dxPx / plotW) * scale;
      const rawY = origin.nodeY - (dyPx / (plotH * 0.44)) * scale;

      nextNodes[draggingIdx] = {
        x: Number(Math.max(minX, Math.min(maxX, rawX)).toFixed(3)),
        y: Number(Math.max(-1, Math.min(1, rawY)).toFixed(3)),
      };
      onUpdateNodes(selectedLfo.id, nextNodes);
      return;
    }

    if (selectedLfo.waveform === 'custom') {
      const hitIdx = findNearestNode(localX, localY, rect, selectedLfo.customNodes);
      if (hitIdx !== hoveredNodeIdx) {
        setHoveredNodeIdx(hitIdx);
      }
    } else if (hoveredNodeIdx !== null) {
      setHoveredNodeIdx(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (draggingIdx !== null) {
      setDraggingIdx(null);
      dragOriginRef.current = null;
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    }
  };

  // Deliberate Double-Click to add a new adjustable pointer
  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const { plotW, plotH, midY } = getPlotMetrics(rect);
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;

    const normX = Math.max(0.04, Math.min(0.96, (localX - PAD_X) / plotW));
    const normY = Math.max(-1, Math.min(1, (midY - localY) / (plotH * 0.44)));

    const baseNodes =
      selectedLfo.waveform === 'custom'
        ? selectedLfo.customNodes
        : sampleWaveformToNodes(selectedLfo.waveform, selectedLfo.id * 17, 6);

    if (baseNodes.length >= MAX_POINTERS) return;

    // Prevent cluttering right on top of an existing pointer
    const tooClose = baseNodes.some((n) => Math.abs(n.x - normX) < 0.045);
    if (tooClose) return;

    const nextNodes = [
      ...baseNodes,
      { x: Number(normX.toFixed(3)), y: Number(normY.toFixed(3)) },
    ].sort((a, b) => a.x - b.x);

    if (selectedLfo.waveform !== 'custom') {
      onConvertToCustom(selectedLfo.id, nextNodes);
    } else {
      onUpdateNodes(selectedLfo.id, nextNodes);
    }
    const insertedIdx = nextNodes.findIndex((n) => n.x === Number(normX.toFixed(3)));
    setSelectedNodeIdx(insertedIdx >= 0 ? insertedIdx : null);
  };

  const handleContextMenu = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (selectedLfo.waveform !== 'custom') return;
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const hitIdx = findNearestNode(
      e.clientX - rect.left,
      e.clientY - rect.top,
      rect,
      selectedLfo.customNodes
    );
    if (
      hitIdx !== null &&
      hitIdx > 0 &&
      hitIdx < selectedLfo.customNodes.length - 1 &&
      selectedLfo.customNodes.length > 3
    ) {
      const nextNodes = selectedLfo.customNodes.filter((_, i) => i !== hitIdx);
      onUpdateNodes(selectedLfo.id, nextNodes);
      setSelectedNodeIdx(null);
    }
  };

  const handleAddPointerButton = () => {
    const baseNodes =
      selectedLfo.waveform === 'custom'
        ? selectedLfo.customNodes
        : sampleWaveformToNodes(selectedLfo.waveform, selectedLfo.id * 17, 5);

    if (baseNodes.length >= MAX_POINTERS) return;

    // Insert a pointer cleanly in the middle of the widest gap
    let widestIdx = 0;
    let widestSpan = 0;
    for (let i = 0; i < baseNodes.length - 1; i++) {
      const span = baseNodes[i + 1].x - baseNodes[i].x;
      if (span > widestSpan) {
        widestSpan = span;
        widestIdx = i;
      }
    }
    const a = baseNodes[widestIdx];
    const b = baseNodes[widestIdx + 1];
    const midX = Number(((a.x + b.x) / 2).toFixed(3));
    const midY = Number(((a.y + b.y) / 2).toFixed(3));

    const nextNodes = [...baseNodes, { x: midX, y: midY }].sort((p1, p2) => p1.x - p2.x);
    if (selectedLfo.waveform !== 'custom') {
      onConvertToCustom(selectedLfo.id, nextNodes);
    } else {
      onUpdateNodes(selectedLfo.id, nextNodes);
    }
    setSelectedNodeIdx(widestIdx + 1);
  };

  const handleRemoveSelectedPointer = () => {
    if (
      selectedLfo.waveform !== 'custom' ||
      selectedNodeIdx === null ||
      selectedNodeIdx === 0 ||
      selectedNodeIdx === selectedLfo.customNodes.length - 1 ||
      selectedLfo.customNodes.length <= 3
    ) {
      return;
    }
    const nextNodes = selectedLfo.customNodes.filter((_, i) => i !== selectedNodeIdx);
    onUpdateNodes(selectedLfo.id, nextNodes);
    setSelectedNodeIdx(null);
  };

  const canRemoveSelected =
    selectedLfo.waveform === 'custom' &&
    selectedNodeIdx !== null &&
    selectedNodeIdx > 0 &&
    selectedNodeIdx < selectedLfo.customNodes.length - 1 &&
    selectedLfo.customNodes.length > 3;

  return (
    <div className="flex flex-col gap-2.5">
      {/* Top optical readout & deliberate pointer controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-0.5 text-xs">
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className="font-mono text-xs font-semibold tracking-wider"
            style={{ color: selectedLfo.accentHex }}
          >
            OPTICAL LENS · LFO 0{selectedLfo.id}
          </span>
          <span className="text-[#4a505b]" aria-hidden="true">
            /
          </span>
          <span className="font-medium text-[#e0e4eb]">{waveInfo?.label}</span>
          <span className="text-[#4a505b]" aria-hidden="true">
            ·
          </span>
          <span className="font-mono tabular-nums text-[#969da8]">
            {selectedLfo.syncMode
              ? `DAW ${selectedLfo.syncDivision} @ ${bpm} BPM (${effHz.toFixed(2)} Hz)`
              : `${effHz.toFixed(2)} Hz`}
          </span>
          <span className="text-[#4a505b]" aria-hidden="true">
            ·
          </span>
          <span className="text-[11px] text-[#8d95a3]">
            Target:{' '}
            <strong className="font-medium text-[#eceff4]">
              {targetMeta ? `${targetMeta.pluginName} — ${targetMeta.name}` : 'Unassigned'}
            </strong>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleAddPointerButton}
            disabled={
              selectedLfo.waveform === 'custom' && selectedLfo.customNodes.length >= MAX_POINTERS
            }
            className="flex items-center gap-1 rounded-[3px] border border-[#3e4450] bg-[#181b21] px-2 py-1 font-mono text-[10px] font-medium text-[#d8dce3] transition-colors hover:border-[#aeb6c2] hover:text-white disabled:opacity-40 whitespace-nowrap"
          >
            <Plus className="h-3 w-3" />
            <span>Add Pointer</span>
          </button>

          {canRemoveSelected && (
            <button
              type="button"
              onClick={handleRemoveSelectedPointer}
              className="flex items-center gap-1 rounded-[3px] border border-[#6e3a32] bg-[#241614] px-2 py-1 font-mono text-[10px] font-medium text-[#efb4a8] transition-colors hover:bg-[#331d1a] whitespace-nowrap"
            >
              <Trash2 className="h-3 w-3" />
              <span>Remove</span>
            </button>
          )}

          {selectedLfo.waveform === 'custom' && (
            <button
              type="button"
              title="Reset custom pointers"
              onClick={() => {
                onUpdateNodes(
                  selectedLfo.id,
                  DEFAULT_CUSTOM_NODES.map((p) => ({ ...p }))
                );
                setSelectedNodeIdx(null);
              }}
              className="flex items-center gap-1 rounded-[3px] border border-[#333842] bg-[#14161a] px-2 py-1 font-mono text-[10px] text-[#969da8] transition-colors hover:text-[#e6e9ef] whitespace-nowrap"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowAllOverlay((prev) => !prev)}
            className={`rounded-[3px] border px-2 py-1 font-mono text-[10px] tracking-wide transition-colors whitespace-nowrap ${
              showAllOverlay
                ? 'border-[#b9c0ca]/60 bg-[#252931] text-[#e6e9ef]'
                : 'border-[#333842] bg-[#14161a] text-[#7c838f] hover:text-[#c7ccd4]'
            }`}
          >
            {showAllOverlay ? 'ALL TRACES' : 'SOLO TRACE'}
          </button>
        </div>
      </div>

      {/* Large Main Recessed Machined Silver Bezel + CRT Glass */}
      <div className="rounded-[6px] border border-[#68707e]/65 bg-gradient-to-b from-[#454a54] via-[#1c1f25] to-[#2e333c] p-[4px] shadow-[0_12px_32px_rgba(0,0,0,0.72)]">
        <div className="lens-crt-glass relative h-[270px] w-full overflow-hidden rounded-[3px] sm:h-[304px]">
          <canvas
            ref={canvasRef}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onDoubleClick={handleDoubleClick}
            onContextMenu={handleContextMenu}
            className={`h-full w-full touch-none ${
              draggingIdx !== null
                ? 'cursor-grabbing'
                : hoveredNodeIdx !== null
                  ? 'cursor-grab'
                  : 'cursor-default'
            }`}
          />

          {/* Subtle vintage curved glass highlight */}
          <div className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-white/[0.045] to-transparent" />

          {/* Calm pointer instruction caption */}
          <div className="pointer-events-none absolute bottom-2 left-3.5 font-mono text-[10px] text-[#839c90]/85">
            {selectedLfo.waveform === 'custom'
              ? 'Drag pointers slowly to sculpt (Shift = ultra-fine) · Double-click to add · Right-click pointer to remove'
              : 'Double-click glass or click "Add Pointer" to place adjustable pointers on this wave'}
          </div>

          <div className="pointer-events-none absolute bottom-2 right-28 font-mono text-[10px] tabular-nums text-[#8da398]/90">
            ADS ENV
          </div>
        </div>
      </div>
    </div>
  );
};
