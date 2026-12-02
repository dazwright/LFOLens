import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

const TOOLTIPS_STORAGE_KEY = 'lfolens.tooltips.v1';

interface TooltipContextValue {
  tooltipsEnabled: boolean;
  setTooltipsEnabled: (enabled: boolean) => void;
  toggleTooltips: () => void;
}

interface ActiveTooltip {
  title: string | null;
  body: string;
  x: number;
  y: number;
  placement: 'top' | 'bottom';
}

const TooltipContext = createContext<TooltipContextValue>({
  tooltipsEnabled: true,
  setTooltipsEnabled: () => {},
  toggleTooltips: () => {},
});

/** Loads the persisted tooltip toggle preference from localStorage (defaults to enabled). */
function loadSavedTooltipsEnabled(): boolean {
  try {
    const raw = window.localStorage.getItem(TOOLTIPS_STORAGE_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

/**
 * Single event-delegated global tooltip provider and floating overlay.
 * Avoids per-control wrapper nodes and detaches all document listeners when disabled.
 */
export const TooltipProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [tooltipsEnabled, setTooltipsEnabledState] = useState<boolean>(() =>
    loadSavedTooltipsEnabled()
  );
  const [activeTip, setActiveTip] = useState<ActiveTooltip | null>(null);

  const hoverTargetRef = useRef<HTMLElement | null>(null);
  const showTimerRef = useRef<number | null>(null);
  const isVisibleRef = useRef<boolean>(false);

  /** Updates tooltip preference and persists it across plugin/browser sessions. */
  const setTooltipsEnabled = useCallback((enabled: boolean) => {
    setTooltipsEnabledState(enabled);
    try {
      window.localStorage.setItem(TOOLTIPS_STORAGE_KEY, enabled ? '1' : '0');
    } catch {
      // Ignore storage errors inside restricted WebViews
    }
  }, []);

  /** Toggles the global tooltips setting on or off. */
  const toggleTooltips = useCallback(() => {
    setTooltipsEnabled(!tooltipsEnabled);
  }, [tooltipsEnabled, setTooltipsEnabled]);

  useEffect(() => {
    const clearPending = () => {
      if (showTimerRef.current !== null) {
        window.clearTimeout(showTimerRef.current);
        showTimerRef.current = null;
      }
    };

    if (!tooltipsEnabled) {
      clearPending();
      hoverTargetRef.current = null;
      isVisibleRef.current = false;
      setActiveTip(null);
      return;
    }

    /** Computes a viewport-clamped floating tooltip position anchored to the target element. */
    const showForElement = (el: HTMLElement) => {
      const body = el.getAttribute('data-tip');
      if (!body) return;
      const title = el.getAttribute('data-tip-title');
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const estimatedWidth = 264;
      const margin = 10;

      const centerX = rect.left + rect.width / 2;
      const clampedX = Math.max(
        margin + estimatedWidth / 2,
        Math.min(vw - margin - estimatedWidth / 2, centerX)
      );

      // Prefer placing above the hovered control; flip below if close to the top edge
      const showBelow = rect.top < 92;
      const y = showBelow ? rect.bottom + 8 : rect.top - 8;

      isVisibleRef.current = true;
      setActiveTip({
        title: title && title.trim().length > 0 ? title : null,
        body,
        x: clampedX,
        y,
        placement: showBelow ? 'bottom' : 'top',
      });
    };

    const hideTooltip = () => {
      clearPending();
      hoverTargetRef.current = null;
      isVisibleRef.current = false;
      setActiveTip(null);
    };

    const scheduleForElement = (el: HTMLElement) => {
      if (hoverTargetRef.current === el) return;
      clearPending();
      hoverTargetRef.current = el;

      // Instant switch when gliding between adjacent controls; short delay on initial hover
      const delayMs = isVisibleRef.current ? 45 : 220;
      showTimerRef.current = window.setTimeout(() => {
        showTimerRef.current = null;
        if (hoverTargetRef.current === el && document.contains(el)) {
          showForElement(el);
        }
      }, delayMs);
    };

    const onPointerOver = (e: PointerEvent) => {
      if (e.buttons !== 0) return; // Never pop tooltips while actively dragging knobs or nodes
      const target = e.target as HTMLElement | null;
      const tipHost = target?.closest?.('[data-tip]') as HTMLElement | null;
      if (tipHost) {
        scheduleForElement(tipHost);
      } else if (hoverTargetRef.current) {
        hideTooltip();
      }
    };

    const onPointerOut = (e: PointerEvent) => {
      const current = hoverTargetRef.current;
      if (!current) return;
      const related = e.relatedTarget as HTMLElement | null;
      if (!related || !current.contains(related)) {
        const nextTipHost = related?.closest?.('[data-tip]') as HTMLElement | null;
        if (nextTipHost) {
          scheduleForElement(nextTipHost);
        } else {
          hideTooltip();
        }
      }
    };

    const onFocusIn = (e: FocusEvent) => {
      const target = e.target as HTMLElement | null;
      const tipHost = target?.closest?.('[data-tip]') as HTMLElement | null;
      if (tipHost) {
        scheduleForElement(tipHost);
      }
    };

    const onPointerDown = () => hideTooltip();
    const onScroll = () => {
      if (isVisibleRef.current) hideTooltip();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hideTooltip();
    };

    document.addEventListener('pointerover', onPointerOver, true);
    document.addEventListener('pointerout', onPointerOut, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('focusin', onFocusIn, true);
    document.addEventListener('focusout', hideTooltip, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKeyDown);

    return () => {
      clearPending();
      document.removeEventListener('pointerover', onPointerOver, true);
      document.removeEventListener('pointerout', onPointerOut, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('focusin', onFocusIn, true);
      document.removeEventListener('focusout', hideTooltip, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [tooltipsEnabled]);

  return (
    <TooltipContext.Provider value={{ tooltipsEnabled, setTooltipsEnabled, toggleTooltips }}>
      {children}

      {tooltipsEnabled && activeTip && (
        <div
          role="tooltip"
          style={{
            left: `${activeTip.x}px`,
            top: `${activeTip.y}px`,
            transform:
              activeTip.placement === 'top'
                ? 'translate(-50%, -100%)'
                : 'translate(-50%, 0%)',
          }}
          className="pointer-events-none fixed z-50 w-[264px] rounded-[4px] border border-[#566075] bg-[#10141c]/95 px-2.5 py-2 text-left shadow-[0_12px_28px_rgba(0,0,0,0.85)] backdrop-blur-sm"
        >
          {activeTip.title && (
            <div className="mb-0.5 font-mono text-[10px] font-bold tracking-[0.08em] text-amber-300">
              {activeTip.title}
            </div>
          )}
          <p className="text-[11px] leading-[1.38] text-[#dfe5ee]">{activeTip.body}</p>
        </div>
      )}
    </TooltipContext.Provider>
  );
};

/** Returns the global tooltip visibility state and toggle helpers. */
export function useTooltips(): TooltipContextValue {
  return useContext(TooltipContext);
}
