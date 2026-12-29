import React, { useState } from 'react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { Download, Smartphone, Share2, PlusSquare, CheckCircle2, X } from 'lucide-react';
import { APP_NAME } from '../utils/brandLogos';
import SafeModalPortal from './SafeModalPortal';

interface PWAInstallButtonProps {
  variant?: 'compact' | 'sidebar' | 'banner';
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ 
  variant = 'compact',
  className = '' 
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [isInstalling, setIsInstalling] = useState(false);

  // If already installed and running as standalone app, suppress the button
  if (isInstalled) {
    return null;
  }

  // If neither Chromium prompt is ready nor iOS device, we can still show a friendly helper or keep it available
  const handleInstallClick = async () => {
    if (isIOS) {
      setShowIOSGuide(true);
      return;
    }

    if (isInstallable) {
      setIsInstalling(true);
      try {
        await install();
      } finally {
        setIsInstalling(false);
      }
    } else {
      // Fallback instructions if browser hasn't fired beforeinstallprompt yet
      setShowIOSGuide(true);
    }
  };

  const renderButtonContent = () => {
    if (variant === 'sidebar') {
      return (
        <button
          onClick={handleInstallClick}
          disabled={isInstalling}
          className={`w-full flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl border transition-all text-xs font-medium group shadow-sm cursor-pointer ${className}`}
          style={{
            backgroundColor: 'var(--color-info-bg)',
            borderColor: 'var(--color-info-border)',
            color: 'var(--color-info-text)',
          }}
          title={`Install ${APP_NAME} PWA App`}
        >
          <div className="flex items-center gap-2.5">
            <div
              className="p-1.5 rounded-lg transition"
              style={{
                backgroundColor: 'var(--color-surface-card)',
                color: 'var(--color-gold-accent)',
              }}
            >
              <Download className="w-4 h-4" />
            </div>
            <div className="text-left">
              <div className="font-semibold" style={{ color: 'var(--color-text-primary)' }}>
                অ্যাপ ইনস্টল করুন
              </div>
              <div className="text-[10px]" style={{ color: 'var(--color-text-muted)' }}>
                PWA App Install
              </div>
            </div>
          </div>
          <span
            className="text-[10px] uppercase font-bold tracking-wider px-2 py-0.5 rounded-md border"
            style={{
              backgroundColor: 'var(--color-surface-card)',
              borderColor: 'var(--color-border-primary)',
              color: 'var(--color-gold-accent)',
            }}
          >
            PWA
          </span>
        </button>
      );
    }

    if (variant === 'banner') {
      return (
        <div
          className={`sm-glass-card p-4 rounded-2xl border flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 ${className}`}
        >
          <div className="flex items-center gap-3.5">
            <div
              className="w-12 h-12 rounded-xl p-2.5 flex items-center justify-center shadow-lg shrink-0"
              style={{
                backgroundColor: 'var(--color-gold-accent)',
                color: 'var(--color-gold-text-on-accent)',
              }}
            >
              <Smartphone className="w-full h-full" />
            </div>
            <div>
              <h4
                className="text-sm font-bold flex items-center gap-2 flex-wrap"
                style={{ color: 'var(--color-text-primary)' }}
              >
                {APP_NAME} Mobile / Desktop App
                <span
                  className="px-2 py-0.5 text-[10px] font-semibold rounded-md border"
                  style={{
                    backgroundColor: 'var(--color-success-bg)',
                    color: 'var(--color-success-text)',
                    borderColor: 'var(--color-success-border)',
                  }}
                >
                  PWA Ready
                </span>
              </h4>
              <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-secondary)' }}>
                আপনার ফোন বা কম্পিউটারে এক ক্লিকে ইনস্টল করে সরাসরি অ্যাপের মতো ব্যবহার করুন (অফলাইন সাপোর্ট সহ)।
              </p>
            </div>
          </div>
          <button
            onClick={handleInstallClick}
            disabled={isInstalling}
            className="cs-btn-primary whitespace-nowrap cursor-pointer"
          >
            <Download className="w-4 h-4" />
            {isInstalling ? 'ইনস্টল হচ্ছে...' : 'ইনস্টল করুন (Install)'}
          </button>
        </div>
      );
    }

    // Default 'compact' button (for Header / Navbar)
    return (
      <button
        onClick={handleInstallClick}
        disabled={isInstalling}
        className={`cs-btn-primary text-xs px-3.5 py-1.5 cursor-pointer ${className}`}
        title={`Install ${APP_NAME} Application`}
      >
        <Download className="w-3.5 h-3.5" />
        <span>Install App</span>
      </button>
    );
  };

  return (
    <>
      {renderButtonContent()}

      {/* iOS or Manual Installation Guide Modal */}
      {showIOSGuide && (
        <SafeModalPortal
          isOpen={showIOSGuide}
          onClose={() => setShowIOSGuide(false)}
          fallbackTitle="ইনস্টলেশন গাইড দেখানো যায়নি"
        >
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-[110] flex items-center justify-center backdrop-blur-sm p-4"
          style={{ backgroundColor: 'var(--color-overlay)' }}
          onClick={() => setShowIOSGuide(false)}
        >
          <div
            className="sm-glass-card sm-modal-enter w-full max-w-md rounded-2xl p-6 shadow-2xl relative"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              onClick={() => setShowIOSGuide(false)}
              className="absolute top-4 right-4 p-1.5 rounded-lg transition cursor-pointer"
              style={{ color: 'var(--color-text-muted)' }}
              aria-label="Close installation guide"
            >
              <X className="w-5 h-5" />
            </button>

            <div className="flex items-center gap-3 mb-4">
              <div
                className="w-10 h-10 rounded-xl border flex items-center justify-center"
                style={{
                  backgroundColor: 'var(--color-surface-card-hover)',
                  borderColor: 'var(--color-border-primary)',
                  color: 'var(--color-gold-accent)',
                }}
              >
                <Smartphone className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-base font-bold" style={{ color: 'var(--color-text-primary)' }}>
                  অ্যাপ ইনস্টলেশন গাইড (PWA)
                </h3>
                <p className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                  {APP_NAME}
                </p>
              </div>
            </div>

            {isIOS ? (
              <div className="space-y-3 text-sm" style={{ color: 'var(--color-text-secondary)' }}>
                <p
                  className="text-xs p-2.5 rounded-lg border"
                  style={{
                    backgroundColor: 'var(--color-warning-bg)',
                    borderColor: 'var(--color-warning-border)',
                    color: 'var(--color-warning-text)',
                  }}
                >
                  iOS Safari ব্রাউজারে নিচের ৩টি সহজ ধাপে অ্যাপটি হোম স্ক্রিনে ইনস্টল করুন:
                </p>

                <div className="cs-sub-surface flex items-start gap-3 p-3 rounded-xl">
                  <div
                    className="p-2 rounded-lg shrink-0"
                    style={{
                      backgroundColor: 'var(--color-info-bg)',
                      color: 'var(--color-info-text)',
                    }}
                  >
                    <Share2 className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="font-semibold text-xs block" style={{ color: 'var(--color-text-primary)' }}>
                      ধাপ ১: Share বাটনে চাপুন
                    </span>
                    <span className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                      Safari ব্রাউজারের নিচে থাকা Share (শেয়ার) আইকনে ট্যাপ করুন।
                    </span>
                  </div>
                </div>

                <div className="cs-sub-surface flex items-start gap-3 p-3 rounded-xl">
                  <div
                    className="p-2 rounded-lg shrink-0"
                    style={{
                      backgroundColor: 'var(--color-surface-card-hover)',
                      color: 'var(--color-gold-accent)',
                    }}
                  >
                    <PlusSquare className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="font-semibold text-xs block" style={{ color: 'var(--color-text-primary)' }}>
                      ধাপ ২: Add to Home Screen
                    </span>
                    <span className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                      মেনুটি স্ক্রোল করে <strong>"Add to Home Screen"</strong> নির্বাচন করুন।
                    </span>
                  </div>
                </div>

                <div className="cs-sub-surface flex items-start gap-3 p-3 rounded-xl">
                  <div
                    className="p-2 rounded-lg shrink-0"
                    style={{
                      backgroundColor: 'var(--color-success-bg)',
                      color: 'var(--color-success-text)',
                    }}
                  >
                    <CheckCircle2 className="w-5 h-5" />
                  </div>
                  <div>
                    <span className="font-semibold text-xs block" style={{ color: 'var(--color-text-primary)' }}>
                      ধাপ ৩: Add সম্পন্ন করুন
                    </span>
                    <span className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                      উপরের ডান কোণে থাকা <strong>"Add"</strong> চাপলে হোম স্ক্রিনে অ্যাপ আইকন চলে আসবে।
                    </span>
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-4 text-sm" style={{ color: 'var(--color-text-secondary)' }}>
                <p className="text-xs">
                  ব্রাউজারের অ্যাড্রেস বারের ডানপাশে থাকা{' '}
                  <strong style={{ color: 'var(--color-gold-accent)' }}>Install App</strong> আইকন অথবা ব্রাউজার মেনু (তিনটি ডট{' '}
                  <strong style={{ color: 'var(--color-text-primary)' }}>⋮</strong>) থেকে{' '}
                  <strong>"Install {APP_NAME}"</strong> বা <strong>"Add to Home Screen"</strong> এ ক্লিক করুন।
                </p>
                <div
                  className="p-3 rounded-xl border text-xs space-y-1"
                  style={{
                    backgroundColor: 'var(--color-info-bg)',
                    borderColor: 'var(--color-info-border)',
                    color: 'var(--color-info-text)',
                  }}
                >
                  <div>✓ সরাসরি ফুলস্ক্রিন অ্যাপ উইন্ডোতে চলবে</div>
                  <div>✓ অফলাইনেও ক্যাশ ডাটা দেখা যাবে</div>
                  <div>✓ দ্রুত লোডিং ও লাইটওয়েট</div>
                </div>
              </div>
            )}

            <button
              onClick={() => setShowIOSGuide(false)}
              className="cs-btn-primary mt-5 w-full justify-center py-2.5 text-xs font-bold cursor-pointer"
            >
              বুঝেছি (Got It)
            </button>
          </div>
        </div>
        </SafeModalPortal>
      )}
    </>
  );
};
