import React, { useState, useEffect } from 'react';
import { Clock, Calendar, Activity } from 'lucide-react';

interface LiveClockWidgetProps {
  variant?: 'header' | 'compact' | 'full' | 'topbar';
  className?: string;
}

export const LiveClockWidget: React.FC<LiveClockWidgetProps> = ({ 
  variant = 'header',
  className = '' 
}) => {
  const [currentTime, setCurrentTime] = useState<Date>(new Date());

  useEffect(() => {
    // 1-second interval for real-time accurate clock
    const timer = setInterval(() => {
      setCurrentTime(new Date());
    }, 1000);

    return () => clearInterval(timer);
  }, []);

  // Format Time
  const hours = currentTime.getHours();
  const minutes = currentTime.getMinutes();
  const seconds = currentTime.getSeconds();
  const ampm = hours >= 12 ? 'PM' : 'AM';
  const displayHours = hours % 12 || 12;
  const formattedHours = String(displayHours).padStart(2, '0');
  const formattedMinutes = String(minutes).padStart(2, '0');
  const formattedSeconds = String(seconds).padStart(2, '0');

  // Format Date
  const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const shortDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  
  const dayName = days[currentTime.getDay()];
  const shortDayName = shortDays[currentTime.getDay()];
  const dateNum = String(currentTime.getDate()).padStart(2, '0');
  const monthName = months[currentTime.getMonth()];
  const year = currentTime.getFullYear();

  if (variant === 'topbar') {
    return (
      <div className={`hidden sm:flex h-9.5 px-2.5 rounded-xl bg-[var(--color-surface-card-hover)] border border-[var(--color-border-primary)] text-xs items-center gap-2 shrink-0 whitespace-nowrap text-[var(--color-text-primary)] shadow-2xs ${className}`}>
        <Clock size={14} className="text-[var(--color-gold-accent)] shrink-0" />
        <span className="font-mono font-bold tracking-tight tabular-nums">
          {formattedHours}:{formattedMinutes} {ampm}
        </span>
        <span className="hidden 2xl:inline text-[var(--color-text-muted)] text-[11px] font-medium border-l border-[var(--color-border-primary)] pl-2">
          {shortDayName}, {dateNum} {monthName} {year}
        </span>
      </div>
    );
  }

  if (variant === 'compact') {
    return (
      <div 
        className={`inline-flex items-center gap-2 px-2.5 py-1.5 rounded-xl sm-glass-card text-[var(--color-text-primary)] ${className}`}
      >
        <span className="relative flex h-2 w-2">
          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
          <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
        </span>
        <span className="font-mono tabular-nums font-bold text-xs text-[var(--color-text-primary)]">
          {formattedHours}:{formattedMinutes}
        </span>
        <span className="text-[10px] font-mono font-semibold px-1 py-0.2 rounded bg-[var(--color-gold-accent)]/15 text-[var(--color-gold-accent)] border border-[var(--color-gold-accent)]/30">
          {ampm}
        </span>
        <span className="text-[var(--color-text-muted)] text-[10px]">&bull;</span>
        <span className="text-[var(--color-text-secondary)] text-xs font-medium">
          {shortDayName}, {dateNum} {monthName}
        </span>
      </div>
    );
  }

  // Premium Fluid & Glassmorphic UI
  return (
    <div 
      className={`relative group overflow-hidden rounded-2xl sm-glass-card transition-all duration-300 ${className}`}
    >
      {/* Fluid animated ambient gradient top border */}
      <div className="absolute inset-x-0 top-0 h-[2.5px] bg-gradient-to-r from-[#d4af37] via-emerald-400 to-[#e6c35a]" />

      <div className="flex items-center gap-3 px-3.5 py-2">
        {/* Real-time Status Icon */}
        <div className="flex items-center justify-center w-8 h-8 rounded-xl bg-[var(--color-surface-card-hover)] text-[var(--color-gold-accent)] border border-[var(--color-border-primary)] shrink-0">
          <Clock size={16} className="text-[var(--color-gold-accent)]" />
        </div>

        {/* Time HUD */}
        <div className="flex flex-col justify-center">
          <div className="flex items-center gap-1.5">
            {/* Live pulsing dot */}
            <span className="relative flex h-2 w-2">
              <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
              <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
            </span>

            {/* Digital Clock */}
            <span className="font-mono tabular-nums font-black text-[var(--color-text-primary)] text-sm tracking-wider">
              {formattedHours}:{formattedMinutes}
              <span className="text-[var(--color-text-muted)] font-medium text-xs">:{formattedSeconds}</span>
            </span>

            {/* AM / PM Badge */}
            <span className="font-mono font-extrabold text-[10px] uppercase px-1.5 py-0.5 rounded-md bg-[var(--color-gold-accent)]/12 text-[var(--color-gold-accent)] border border-[var(--color-gold-accent)]/25">
              {ampm}
            </span>
          </div>

          {/* Date Row */}
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--color-text-secondary)] font-medium mt-0.5">
            <Calendar size={12} className="text-[var(--color-gold-accent)] shrink-0" />
            <span className="font-sans font-semibold text-[var(--color-text-primary)]">
              {dayName}, {dateNum} {monthName} {year}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
