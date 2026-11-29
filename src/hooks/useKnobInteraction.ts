import { useRef, useState } from 'react';
import { clamp } from '../utils/math';

interface UseKnobInteractionOptions {
  normValue: number;
  defaultNorm: number;
  disabled?: boolean;
  dragSensitivity?: number;
  fineDragSensitivity?: number;
  wheelStep?: number;
  fineWheelStep?: number;
  keyStep?: number;
  fineKeyStep?: number;
  onChangeNorm: (nextNorm: number) => void;
  onReset?: () => void;
  onGestureStart?: () => void;
  onGestureEnd?: () => void;
  onPointerDownOverride?: (e: React.PointerEvent<HTMLDivElement>) => boolean;
}

/**
 * Shared pointer-drag, mouse-wheel, keyboard, and double-click interaction hook
 * for machined rotary hardware dials (RotaryKnob & TopBarMacroDial).
 */
export function useKnobInteraction({
  normValue,
  defaultNorm,
  disabled = false,
  dragSensitivity = 155,
  fineDragSensitivity = 420,
  wheelStep = 0.025,
  fineWheelStep = 0.005,
  keyStep = 0.04,
  fineKeyStep = 0.01,
  onChangeNorm,
  onReset,
  onGestureStart,
  onGestureEnd,
  onPointerDownOverride,
}: UseKnobInteractionOptions) {
  const [isDragging, setIsDragging] = useState(false);
  const startYRef = useRef(0);
  const startNormRef = useRef(normValue);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (onPointerDownOverride?.(e)) return;
    if (disabled) return;
    e.preventDefault();
    e.stopPropagation();

    setIsDragging(true);
    startYRef.current = e.clientY;
    startNormRef.current = normValue;
    onGestureStart?.();
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    const sensitivity = e.shiftKey ? fineDragSensitivity : dragSensitivity;
    const delta = (startYRef.current - e.clientY) / sensitivity;
    onChangeNorm(clamp(startNormRef.current + delta, 0, 1));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isDragging) return;
    setIsDragging(false);
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    onGestureEnd?.();
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.preventDefault();
    const step = e.shiftKey ? fineWheelStep : wheelStep;
    onChangeNorm(clamp(normValue + (e.deltaY < 0 ? step : -step), 0, 1));
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const step = e.shiftKey ? fineKeyStep : keyStep;
    if (e.key === 'ArrowUp' || e.key === 'ArrowRight') {
      e.preventDefault();
      onChangeNorm(clamp(normValue + step, 0, 1));
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') {
      e.preventDefault();
      onChangeNorm(clamp(normValue - step, 0, 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      if (onReset) onReset();
      else onChangeNorm(defaultNorm);
    }
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    if (onReset) onReset();
    else onChangeNorm(defaultNorm);
  };

  return {
    isDragging,
    handlers: {
      onPointerDown: handlePointerDown,
      onPointerMove: handlePointerMove,
      onPointerUp: handlePointerUp,
      onPointerCancel: handlePointerUp,
      onWheel: handleWheel,
      onKeyDown: handleKeyDown,
      onDoubleClick: handleDoubleClick,
    },
  };
}
