import React, { useState, useRef, useEffect } from 'react';

// Tooltip Component
export interface TooltipProps {
  content: React.ReactNode;
  children: React.ReactElement;
  position?: 'top' | 'bottom' | 'left' | 'right';
  delay?: number;
}

export const Tooltip: React.FC<TooltipProps> = ({
  content,
  children,
  position = 'top',
  delay = 150,
}) => {
  const [isVisible, setIsVisible] = useState(false);
  const timeoutRef = useRef<any>(null);

  const show = () => {
    timeoutRef.current = setTimeout(() => setIsVisible(true), delay);
  };

  const hide = () => {
    if (timeoutRef.current) clearTimeout(timeoutRef.current);
    setIsVisible(false);
  };

  const positionClasses = {
    top: 'bottom-full left-1/2 -translate-x-1/2 mb-1.5',
    bottom: 'top-full left-1/2 -translate-x-1/2 mt-1.5',
    left: 'right-full top-1/2 -translate-y-1/2 mr-1.5',
    right: 'left-full top-1/2 -translate-y-1/2 ml-1.5',
  };

  return (
    <div className="relative inline-flex" onMouseEnter={show} onMouseLeave={hide} onFocus={show} onBlur={hide}>
      {children}
      {isVisible && (
        <div
          role="tooltip"
          className={`
            sm-dropdown-enter absolute z-[1080] px-2.5 py-1 text-xs font-semibold font-sans
            bg-[#151f36] text-[#e8ecf5] border border-white/10 rounded-md shadow-xl whitespace-nowrap pointer-events-none
            ${positionClasses[position]}
          `}
        >
          {content}
        </div>
      )}
    </div>
  );
};

// Popover Component
export interface PopoverProps {
  trigger: React.ReactNode;
  children: React.ReactNode;
  title?: string;
  className?: string;
  width?: string;
}

export const Popover: React.FC<PopoverProps> = ({
  trigger,
  children,
  title,
  className = '',
  width = 'w-72',
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [isOpen]);

  return (
    <div ref={popoverRef} className="relative inline-block">
      <div onClick={() => setIsOpen(!isOpen)} className="cursor-pointer inline-flex">
        {trigger}
      </div>

      {isOpen && (
        <div
          className={`
            sm-dropdown-enter absolute right-0 mt-2 z-[1060] ${width}
            glass-surface rounded-2xl shadow-[0_18px_46px_rgba(2,6,23,0.55)] p-3.5
            bg-white/95 dark:bg-[#151f36]/94 backdrop-blur-xl
            border border-slate-200/90 dark:border-white/10
            ${className}
          `}
        >
          {title && (
            <div className="pb-2 mb-2 border-b border-slate-100 dark:border-white/8 text-xs font-bold text-slate-800 dark:text-[#e8ecf5] font-display">
              {title}
            </div>
          )}
          <div className="text-xs text-slate-600 dark:text-[#94a3b8]">
            {children}
          </div>
        </div>
      )}
    </div>
  );
};
