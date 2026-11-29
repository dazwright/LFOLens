import React, { useEffect, useState } from 'react';

interface CollapsibleBayProps {
  isOpen: boolean;
  children: React.ReactNode;
  /** Spacing applied inside the animated inner drawer so closed height collapses cleanly to 0px */
  topSpacingClass?: string;
  /** Unmount children after the collapse transition completes to release live telemetry subscriptions */
  unmountWhenClosed?: boolean;
  className?: string;
}

const CLOSE_UNMOUNT_MS = 260;

/**
 * Hardware-damped collapsible drawer using CSS Grid row animation (0fr ↔ 1fr),
 * subtle vertical glide, and clean unmount-on-close so rapid toggling stays glitch-free.
 */
export const CollapsibleBay: React.FC<CollapsibleBayProps> = ({
  isOpen,
  children,
  topSpacingClass = 'pt-4',
  unmountWhenClosed = true,
  className = '',
}) => {
  const [shouldRender, setShouldRender] = useState<boolean>(isOpen || !unmountWhenClosed);
  const [expanded, setExpanded] = useState<boolean>(isOpen);

  useEffect(() => {
    let raf1: number | null = null;
    let raf2: number | null = null;
    let closeTimer: ReturnType<typeof setTimeout> | null = null;

    if (isOpen) {
      setShouldRender(true);
      raf1 = requestAnimationFrame(() => {
        raf2 = requestAnimationFrame(() => {
          setExpanded(true);
        });
      });
    } else {
      setExpanded(false);
      if (unmountWhenClosed) {
        closeTimer = setTimeout(() => {
          setShouldRender(false);
        }, CLOSE_UNMOUNT_MS);
      }
    }

    return () => {
      if (raf1 !== null) cancelAnimationFrame(raf1);
      if (raf2 !== null) cancelAnimationFrame(raf2);
      if (closeTimer !== null) clearTimeout(closeTimer);
    };
  }, [isOpen, unmountWhenClosed]);

  if (!shouldRender && unmountWhenClosed) {
    return null;
  }

  return (
    <div
      data-open={expanded ? 'true' : 'false'}
      aria-hidden={!isOpen}
      className={`hw-bay-collapse ${expanded ? '' : 'pointer-events-none'} ${className}`}
    >
      <div className="hw-bay-inner">
        <div className={topSpacingClass}>{children}</div>
      </div>
    </div>
  );
};
