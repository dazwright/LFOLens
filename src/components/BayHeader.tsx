import React from 'react';
import { X } from 'lucide-react';

interface BayHeaderProps {
  title: React.ReactNode;
  subtitle?: React.ReactNode;
  leftExtra?: React.ReactNode;
  rightExtra?: React.ReactNode;
  closeTitle: string;
  onClose: () => void;
  className?: string;
}

export const BayHeader: React.FC<BayHeaderProps> = ({
  title,
  subtitle,
  leftExtra,
  rightExtra,
  closeTitle,
  onClose,
  className = 'mb-3.5 pb-2.5',
}) => {
  return (
    <div
      className={`flex flex-wrap items-center justify-between gap-2 border-b border-white/[0.06] ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2.5">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-[0.12em] text-[#d6dbe3]">
          {title}
        </span>
        {subtitle && (
          <>
            <span className="text-[#4a505b]" aria-hidden="true">
              ·
            </span>
            <span className="font-mono text-[10px] text-[#8d95a3]">{subtitle}</span>
          </>
        )}
        {leftExtra}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {rightExtra}
        <button
          type="button"
          onClick={onClose}
          data-tip-title="Close Panel"
          data-tip={closeTitle}
          className="flex items-center gap-1 rounded-[2px] border border-[#303540] bg-[#0e1014] px-2 py-0.5 font-mono text-[10px] text-[#8e95a3] transition-colors hover:border-[#626a79] hover:text-white whitespace-nowrap"
        >
          <X className="h-3 w-3" />
          <span>CLOSE</span>
        </button>
      </div>
    </div>
  );
};
