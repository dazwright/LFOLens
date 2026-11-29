import React, { useEffect, useRef, useState } from 'react';
import { audioEngine } from '../engine/AudioEngine';

interface MiniSpectrumAnalyzerProps {
  accentHex?: string;
}

const BAND_COUNT = 28;
const MIN_FREQ = 45;
const MAX_FREQ = 16000;
const LOG_RATIO = MAX_FREQ / MIN_FREQ;

const FREQ_MARKERS: Array<{ hz: number; label: string }> = [
  { hz: 100, label: '100' },
  { hz: 1000, label: '1k' },
  { hz: 8000, label: '8k' },
];

export const MiniSpectrumAnalyzer: React.FC<MiniSpectrumAnalyzerProps> = ({
  accentHex = '#6BD4A8',
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [mode, setMode] = useState<'bars' | 'curve'>('bars');
  const modeRef = useRef<'bars' | 'curve'>(mode);
  const accentRef = useRef(accentHex);

  const bandsRef = useRef<Float32Array>(new Float32Array(BAND_COUNT));
  const smoothedRef = useRef<Float32Array>(new Float32Array(BAND_COUNT));
  const peaksRef = useRef<Float32Array>(new Float32Array(BAND_COUNT));

  useEffect(() => {
    modeRef.current = mode;
  }, [mode]);

  useEffect(() => {
    accentRef.current = accentHex;
  }, [accentHex]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const padX = 6;
    const padTop = 7;
    const padBottom = 11;

    let cachedW = 228;
    let cachedH = 54;
    let barGrad: CanvasGradient | null = null;
    let barGradH = -1;
    let fillGrad: CanvasGradient | null = null;
    let fillGradH = -1;
    let fillGradAccent = '';

    const syncSize = (width: number, height: number) => {
      cachedW = Math.max(120, Math.floor(width));
      cachedH = Math.max(40, Math.floor(height));
    };

    const initialRect = canvas.getBoundingClientRect();
    syncSize(initialRect.width, initialRect.height);

    const resizeObserver =
      typeof ResizeObserver !== 'undefined'
        ? new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry) {
              syncSize(entry.contentRect.width, entry.contentRect.height);
            }
          })
        : null;
    resizeObserver?.observe(canvas);

    const renderFrame = () => {
      const dpr = window.devicePixelRatio || 1;
      const w = cachedW;
      const h = cachedH;
      const targetW = Math.floor(w * dpr);
      const targetH = Math.floor(h * dpr);

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const rawBands = bandsRef.current;
      const smoothed = smoothedRef.current;
      const peaks = peaksRef.current;
      const hasSignal = audioEngine.readSpectrumBands(rawBands);

      for (let i = 0; i < BAND_COUNT; i++) {
        const target = rawBands[i];
        const prev = smoothed[i];
        // Fast attack, smooth vintage phosphor decay
        smoothed[i] = target > prev ? prev + (target - prev) * 0.55 : prev + (target - prev) * 0.18;
        if (smoothed[i] > peaks[i]) {
          peaks[i] = smoothed[i];
        } else {
          peaks[i] = Math.max(0, peaks[i] - 0.011);
        }
      }

      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, w, h);

      const plotW = w - padX * 2;
      const plotH = h - padTop - padBottom;
      const baseY = padTop + plotH;

      // Subtle CRT graticule horizontal reference lines (-24dB, -12dB)
      ctx.strokeStyle = 'rgba(160, 200, 180, 0.08)';
      ctx.lineWidth = 1;
      for (let row = 0; row <= 2; row++) {
        const y = Math.round(padTop + (plotH * row) / 2) + 0.5;
        ctx.beginPath();
        ctx.moveTo(padX, y);
        ctx.lineTo(padX + plotW, y);
        ctx.stroke();
      }

      // Logarithmic frequency marker verticals & crisp bottom ticks
      ctx.font = '600 7.5px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'alphabetic';
      for (const m of FREQ_MARKERS) {
        const normX = Math.log(m.hz / MIN_FREQ) / Math.log(LOG_RATIO);
        const x = padX + normX * plotW;
        ctx.strokeStyle = 'rgba(160, 200, 180, 0.1)';
        ctx.beginPath();
        ctx.moveTo(Math.round(x) + 0.5, padTop);
        ctx.lineTo(Math.round(x) + 0.5, baseY);
        ctx.stroke();

        ctx.fillStyle = 'rgba(145, 175, 160, 0.58)';
        ctx.fillText(m.label, x, h - 2);
      }

      if (modeRef.current === 'bars') {
        const slotW = plotW / BAND_COUNT;
        const barW = Math.max(2, slotW - 1.5);

        if (!barGrad || barGradH !== h) {
          barGrad = ctx.createLinearGradient(0, baseY, 0, padTop);
          barGrad.addColorStop(0, '#3ca37c');
          barGrad.addColorStop(0.55, '#6BD4A8');
          barGrad.addColorStop(0.84, '#F2A93B');
          barGrad.addColorStop(1, '#E07A5F');
          barGradH = h;
        }

        for (let i = 0; i < BAND_COUNT; i++) {
          const val = smoothed[i];
          const x = padX + i * slotW + (slotW - barW) * 0.5;
          const barH = Math.max(1.2, val * plotH);
          const y = baseY - barH;

          ctx.fillStyle = val > 0.015 ? barGrad : 'rgba(107, 212, 168, 0.14)';
          ctx.fillRect(x, y, barW, barH);

          // Falling phosphor peak-hold cap
          const pk = peaks[i];
          if (pk > 0.03) {
            const pkY = baseY - pk * plotH;
            ctx.fillStyle = pk > 0.8 ? '#f5b864' : 'rgba(220, 245, 232, 0.82)';
            ctx.fillRect(x, Math.max(padTop, pkY - 1.5), barW, 1.4);
          }
        }
      } else {
        // Continuous analog phosphor FFT curve mode
        const accent = accentRef.current;
        ctx.beginPath();
        for (let i = 0; i < BAND_COUNT; i++) {
          const x = padX + (i / (BAND_COUNT - 1)) * plotW;
          const y = baseY - smoothed[i] * plotH;
          if (i === 0) {
            ctx.moveTo(x, y);
          } else {
            const prevX = padX + ((i - 1) / (BAND_COUNT - 1)) * plotW;
            const prevY = baseY - smoothed[i - 1] * plotH;
            const cx = (prevX + x) * 0.5;
            ctx.quadraticCurveTo(prevX, prevY, cx, (prevY + y) * 0.5);
            if (i === BAND_COUNT - 1) {
              ctx.lineTo(x, y);
            }
          }
        }

        ctx.strokeStyle = hasSignal ? accent : 'rgba(107, 212, 168, 0.35)';
        ctx.lineWidth = 1.6;
        ctx.shadowColor = hasSignal ? accent : 'transparent';
        ctx.shadowBlur = hasSignal ? 7 : 0;
        ctx.stroke();

        ctx.shadowBlur = 0;
        ctx.lineTo(padX + plotW, baseY);
        ctx.lineTo(padX, baseY);
        ctx.closePath();

        if (!fillGrad || fillGradH !== h || fillGradAccent !== accent) {
          fillGrad = ctx.createLinearGradient(0, padTop, 0, baseY);
          fillGrad.addColorStop(0, `${accent}44`);
          fillGrad.addColorStop(1, `${accent}04`);
          fillGradH = h;
          fillGradAccent = accent;
        }
        ctx.fillStyle = fillGrad;
        ctx.fill();
      }

      ctx.restore();
    };

    const unsubscribe = audioEngine.subscribe(renderFrame);
    return () => {
      unsubscribe();
      resizeObserver?.disconnect();
    };
  }, []);

  return (
    <button
      type="button"
      onClick={() => setMode((m) => (m === 'bars' ? 'curve' : 'bars'))}
      title="Real-time stereo output spectrum analyzer (45 Hz – 16 kHz). Click to switch between RTA bars and FFT curve."
      aria-label={`Stereo output spectral analyzer in ${mode === 'bars' ? 'RTA bars' : 'FFT curve'} mode. Click to toggle view.`}
      className="group relative h-[58px] w-[212px] overflow-hidden rounded-[3px] border border-[#565c67]/70 bg-[#0a0b0d] p-[2px] text-left outline-none focus-visible:ring-2 focus-visible:ring-amber-400/80 sm:w-[232px]"
    >
      <div className="lens-crt-glass relative h-full w-full overflow-hidden rounded-[2px]">
        <canvas ref={canvasRef} className="block h-full w-full" />

        {/* Subtle curved CRT glass reflection */}
        <div className="pointer-events-none absolute inset-x-0 top-0 h-4 bg-gradient-to-b from-white/[0.06] to-transparent" />

        {/* Quiet corner readout */}
        <span className="pointer-events-none absolute left-1.5 top-1 font-mono text-[8px] font-semibold tracking-[0.12em] text-[#8da398]/85">
          SPEC
        </span>
        <span className="pointer-events-none absolute right-1.5 top-1 font-mono text-[8px] font-semibold tracking-[0.1em] text-[#8da398]/75 transition-colors group-hover:text-[#dce8e1]">
          {mode === 'bars' ? 'RTA' : 'FFT'}
        </span>
      </div>
    </button>
  );
};
