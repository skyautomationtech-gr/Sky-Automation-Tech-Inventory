import React, { useState } from 'react';
import SafeModalPortal from './SafeModalPortal';
import { 
  Sparkles, 
  PanelLeftClose, 
  Search, 
  Bell, 
  SunMoon, 
  CheckCircle2, 
  X, 
  ArrowRight, 
  ArrowLeft 
} from 'lucide-react';

interface WelcomeTourProps {
  userName?: string;
  onClose: () => void;
}

interface TourStep {
  title: string;
  badge: string;
  description: string;
  icon: React.ComponentType<{ size?: number; className?: string }>;
  tips: string[];
}

const TOUR_STEPS: TourStep[] = [
  {
    title: 'Grouped Navigation & Modules',
    badge: 'Step 1 of 3 • Workspace',
    description: 'The redesigned left sidebar organizes all system functions into clear operational domains: Inventory, Pre-Order Management, Sales, People & CRM, and Administration.',
    icon: PanelLeftClose,
    tips: [
      'Click the collapse icon at the top of the sidebar to shrink to icon-only mode.',
      'Active tab is highlighted with an elegant SAT gold accent.',
      'Switch selling sub-brand scope (GadgetZu, RTX Gadget, or future brands) directly from the sidebar.',
    ],
  },
  {
    title: 'Global Search & Command Bar (⌘K)',
    badge: 'Step 2 of 3 • Speed & Search',
    description: 'Instantly jump to any module, product, invoice, or supplier from anywhere in the platform without clicking through menus.',
    icon: Search,
    tips: [
      'Press ⌘K (Mac) or Ctrl+K (Windows) anytime to open the Command Palette.',
      'Search products by SKU, name, or category in real time.',
      'Use arrow keys and Enter to immediately switch pages.',
    ],
  },
  {
    title: 'Real-time Alerts & Dark Mode',
    badge: 'Step 3 of 3 • Comfort & Notifications',
    description: 'Stay on top of low stock thresholds, order approvals, and system events with instant alerts, and choose your preferred viewing theme.',
    icon: SunMoon,
    tips: [
      'Click the notification bell in the top bar to inspect unread stock alerts.',
      'Switch between Dark and Light mode anytime with the top bar theme toggle.',
      'Your theme preference is saved to your account and synced across sessions.',
    ],
  },
];

const STORAGE_KEY = 'sat_welcome_tour_dismissed';

export const WelcomeTour: React.FC<WelcomeTourProps> = ({ userName, onClose }) => {
  const [currentStepIndex, setCurrentStepIndex] = useState(0);
  const [dontShowAgain, setDontShowAgain] = useState(true);

  const step = TOUR_STEPS[currentStepIndex];
  const StepIcon = step.icon;
  const isLast = currentStepIndex === TOUR_STEPS.length - 1;

  const handleFinish = () => {
    if (dontShowAgain) {
      try {
        localStorage.setItem(STORAGE_KEY, 'true');
      } catch (e) {}
    }
    onClose();
  };

  const handleSkip = () => {
    if (dontShowAgain) {
      try {
        localStorage.setItem(STORAGE_KEY, 'true');
      } catch (e) {}
    }
    onClose();
  };

  return (
    <SafeModalPortal isOpen onClose={handleSkip} fallbackTitle="ওয়েলকাম ট্যুর দেখানো যায়নি">
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center p-4 bg-[var(--color-overlay)] backdrop-blur-md animate-fade-in"
      onClick={handleSkip}
    >
      <div 
        className="relative w-full max-w-xl sm-glass-card rounded-3xl border border-[var(--color-border-primary)] shadow-2xl overflow-hidden p-6 sm:p-8 sm-modal-enter"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Header Badge & Close Button */}
        <div className="flex items-center justify-between pb-4 border-b border-[var(--color-border-subtle)]">
          <div className="flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-[var(--color-gold-accent)]/15 text-[var(--color-gold-accent)]">
              <Sparkles size={16} />
            </span>
            <span className="text-[11px] font-mono font-bold text-[var(--color-gold-accent)] uppercase tracking-widest">
              {step.badge}
            </span>
          </div>

          <button
            type="button"
            onClick={handleSkip}
            className="p-1.5 text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] rounded-lg hover:bg-[var(--color-surface-card-hover)] transition-colors cursor-pointer"
            title="Skip Tour"
          >
            <X size={18} />
          </button>
        </div>

        {/* Tour Step Content */}
        <div className="py-6 space-y-4">
          <div className="flex items-center gap-3">
            <div className="p-3 rounded-2xl bg-[var(--color-gold-accent)]/10 border border-[var(--color-gold-accent)]/25 text-[var(--color-gold-accent)] shrink-0">
              <StepIcon size={24} />
            </div>
            <div>
              <h2 id="tour-title" className="text-xl sm:text-2xl font-black text-[var(--color-text-primary)] tracking-tight">
                {step.title}
              </h2>
              {currentStepIndex === 0 && userName && (
                <p className="text-xs text-[var(--color-gold-accent)] font-semibold mt-0.5">
                  Welcome to the platform, {userName}!
                </p>
              )}
            </div>
          </div>

          <p className="text-sm text-[var(--color-text-secondary)] leading-relaxed">
            {step.description}
          </p>

          {/* Quick tips list */}
          <div className="space-y-2 pt-2 cs-sub-surface p-4 rounded-2xl">
            <p className="text-[11px] font-mono font-bold uppercase tracking-wider text-[var(--color-text-muted)]">
              Key Features:
            </p>
            {step.tips.map((tip, idx) => (
              <div key={idx} className="flex items-start gap-2.5 text-xs text-[var(--color-text-secondary)]">
                <CheckCircle2 size={15} className="text-[var(--color-success-text)] shrink-0 mt-0.5" />
                <span>{tip}</span>
              </div>
            ))}
          </div>
        </div>

        {/* Step Progress Indicators */}
        <div className="flex items-center justify-between pt-4 border-t border-[var(--color-border-subtle)]">
          <div className="flex items-center gap-1.5">
            {TOUR_STEPS.map((_, idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setCurrentStepIndex(idx)}
                className={`h-2 rounded-full transition-all cursor-pointer ${
                  idx === currentStepIndex
                    ? 'w-6 bg-[var(--color-gold-accent)]'
                    : 'w-2 bg-[var(--color-surface-muted)] hover:bg-[var(--color-text-muted)]'
                }`}
                aria-label={`Jump to step ${idx + 1}`}
              />
            ))}
          </div>

          {/* Controls */}
          <div className="flex items-center gap-2">
            {currentStepIndex > 0 && (
              <button
                type="button"
                onClick={() => setCurrentStepIndex(prev => prev - 1)}
                className="cs-btn-secondary"
              >
                <ArrowLeft size={14} />
                <span>Back</span>
              </button>
            )}

            <button
              type="button"
              onClick={isLast ? handleFinish : () => setCurrentStepIndex(prev => prev + 1)}
              className="cs-btn-primary"
            >
              <span>{isLast ? 'Get Started' : 'Next'}</span>
              {!isLast && <ArrowRight size={14} />}
            </button>
          </div>
        </div>

        {/* Don't show again toggle */}
        <div className="mt-3 flex items-center justify-between text-xs text-[var(--color-text-muted)]">
          <label className="flex items-center gap-2 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={dontShowAgain}
              onChange={e => setDontShowAgain(e.target.checked)}
              className="rounded text-[var(--color-gold-accent)] focus:ring-[var(--color-focus-ring)] w-3.5 h-3.5"
            />
            <span>Don't show this welcome tour again</span>
          </label>

          <button
            type="button"
            onClick={handleSkip}
            className="hover:underline text-[var(--color-text-muted)] hover:text-[var(--color-text-primary)] cursor-pointer"
          >
            Skip
          </button>
        </div>
      </div>
    </div>
    </SafeModalPortal>
  );
};
