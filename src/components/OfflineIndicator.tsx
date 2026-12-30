import React, { useEffect, useRef, useState } from 'react';
import { Wifi, WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

type ConnectionBannerState = 'hidden' | 'offline' | 'back-online';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  const [bannerState, setBannerState] = useState<ConnectionBannerState>(() =>
    isOnline ? 'hidden' : 'offline'
  );
  const [isVisible, setIsVisible] = useState<boolean>(() => !isOnline);
  const wasOfflineRef = useRef<boolean>(!isOnline);

  useEffect(() => {
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    let unmountTimer: ReturnType<typeof setTimeout> | undefined;

    if (!isOnline) {
      wasOfflineRef.current = true;
      setBannerState('offline');
      setIsVisible(true);
    } else if (wasOfflineRef.current) {
      wasOfflineRef.current = false;
      setBannerState('back-online');
      setIsVisible(true);

      hideTimer = setTimeout(() => {
        setIsVisible(false);
        unmountTimer = setTimeout(() => {
          setBannerState('hidden');
        }, 250);
      }, 2000);
    } else {
      setBannerState('hidden');
      setIsVisible(false);
    }

    return () => {
      if (hideTimer) clearTimeout(hideTimer);
      if (unmountTimer) clearTimeout(unmountTimer);
    };
  }, [isOnline]);

  if (bannerState === 'hidden') return null;

  const isBackOnline = bannerState === 'back-online';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-none fixed left-1/2 -translate-x-1/2 top-[calc(0.5rem+env(safe-area-inset-top))] sm:top-auto sm:left-4 sm:translate-x-0 sm:bottom-[calc(1rem+env(safe-area-inset-bottom))] z-50 flex items-center gap-2 rounded-full bg-[#0f172b]/90 backdrop-blur-md px-3.5 py-1.5 text-[11px] font-semibold tracking-wide shadow-lg border transition-opacity duration-200 motion-reduce:transition-none motion-reduce:animate-none ${
        isVisible ? 'opacity-100' : 'opacity-0'
      } ${
        isBackOnline
          ? 'text-emerald-200 border-emerald-400/35'
          : 'text-amber-100 border-[#d4af37]/40'
      }`}
    >
      {isBackOnline ? (
        <Wifi className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
      ) : (
        <WifiOff className="w-3.5 h-3.5 text-[#d4af37] shrink-0" />
      )}
      <span className="whitespace-nowrap">
        {isBackOnline ? 'আবার অনলাইন' : 'ইন্টারনেট নেই'}
      </span>
    </div>
  );
};
