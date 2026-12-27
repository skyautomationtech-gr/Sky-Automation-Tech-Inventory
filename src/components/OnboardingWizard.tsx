import React, { useState } from 'react';
import { CompanySettings } from '../types';
import { saveCompanySettings, updateUserProfile } from '../firebase/db';
import { Building2, Plus, Sparkles, Check, CheckCircle2, Ticket } from 'lucide-react';

interface OnboardingWizardProps {
  onComplete: (settings: CompanySettings) => void;
  userId: string;
}

export default function OnboardingWizard({ onComplete, userId }: OnboardingWizardProps) {
  const [step, setStep] = useState(1);
  const [companyName, setCompanyName] = useState('Sky Automation Tech');
  const [logoUrl, setLogoUrl] = useState('');
  
  // Custom Prefixes state (Selling Sub-Brands only)
  const [gzPrefix, setGzPrefix] = useState('GZ-INV');
  const [rtxPrefix, setRtxPrefix] = useState('RTX-INV');
  
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleNextStep = () => {
    if (step === 1 && !companyName.trim()) {
      setError('Please provide a company name.');
      return;
    }
    setError('');
    setStep(step + 1);
  };

  const handlePrevStep = () => {
    setError('');
    setStep(step - 1);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!companyName.trim()) {
      setError('Company Name is required.');
      return;
    }

    setLoading(true);
    setError('');

    const newSettings: CompanySettings = {
      companyName,
      legalName: companyName,
      isParent: true,
      isSellingBrand: false,
      parentCreditLine: `A concern of ${companyName}`,
      showParentCreditLine: true,
      subBrands: ['GZ', 'RTX'],
      logoUrl: logoUrl || undefined,
      prefixes: {
        GZ: gzPrefix || 'GZ-INV',
        RTX: rtxPrefix || 'RTX-INV'
      },
      onboarded: true
    };

    try {
      await saveCompanySettings(newSettings);
      await updateUserProfile(userId, { 
        role: 'superadmin',
        subBrandAccess: ['GZ', 'RTX']
      });
      
      onComplete(newSettings);
    } catch (err: any) {
      console.error('Finalize setup error:', err);
      try {
        const errorInfo = JSON.parse(err.message);
        setError(errorInfo.error || 'Error saving company configuration.');
      } catch (parseError) {
        setError(err.message || 'Error saving company configuration.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen sm-app-canvas sm-dot-grid flex flex-col justify-center items-center py-12 px-4 sm:px-6 lg:px-8 relative overflow-hidden">
      <div className="sm-ambient-orb-blue pointer-events-none absolute -top-32 -left-24 w-[480px] h-[480px] rounded-full" />
      <div className="sm-ambient-orb-gold pointer-events-none absolute -bottom-32 -right-24 w-[520px] h-[520px] rounded-full" />

      <div className="w-full max-w-xl sm-glass-card rounded-3xl border border-[var(--color-border-primary)] shadow-2xl p-8 md:p-10 z-10 sm-modal-enter">
        
        {/* Step Indicator Header */}
        <div className="flex justify-between items-center mb-8 border-b border-[var(--color-border-subtle)] pb-5">
          <div>
            <span className="text-xs font-mono text-[var(--color-gold-accent)] tracking-widest uppercase">System Initialization</span>
            <h1 className="text-xl font-bold text-[var(--color-text-primary)] font-display mt-0.5">Stock Mate Setup Wizard</h1>
          </div>
          <div className="flex gap-2">
            {[1, 2, 3].map((s) => (
              <div
                key={s}
                className={`w-8 h-8 rounded-full flex items-center justify-center font-mono text-sm font-semibold border transition-all duration-200 ${
                  s === step
                    ? 'bg-[var(--color-gold-accent)] border-[var(--color-gold-accent)] text-[var(--color-gold-text-on-accent)] shadow-[0_0_12px_rgba(212,175,55,0.3)]'
                    : s < step
                    ? 'bg-[var(--color-success-bg)] border-[var(--color-success-border)] text-[var(--color-success-text)]'
                    : 'bg-[var(--color-surface-card-hover)] border-[var(--color-border-primary)] text-[var(--color-text-muted)]'
                }`}
              >
                {s < step ? <Check size={12} /> : s}
              </div>
            ))}
          </div>
        </div>

        {error && (
          <div className="mb-6 bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-[var(--color-danger-text)] p-4 rounded-xl text-sm">
            {error}
          </div>
        )}

        {/* STEP 1: Company Info */}
        {step === 1 && (
          <div className="space-y-6">
            <div className="space-y-2">
              <h2 className="text-lg font-bold text-[var(--color-text-primary)]">Company Identity</h2>
              <p className="text-sm text-[var(--color-text-secondary)] leading-relaxed">
                Provide your main registered business details. This will brand the dashboard console.
              </p>
            </div>

            <div className="space-y-4">
              <div>
                <label className="cs-label">
                  Business Name
                </label>
                <div className="mt-1 relative">
                  <Building2 className="absolute top-3 left-3 text-[var(--color-text-muted)]" size={17} />
                  <input
                    type="text"
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    className="cs-input !pl-10 !py-2.5 !text-sm font-semibold"
                    placeholder="e.g. Sky Automation Tech"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="cs-label">
                  Business Logo URL (Optional)
                </label>
                <input
                  type="url"
                  value={logoUrl}
                  onChange={(e) => setLogoUrl(e.target.value)}
                  className="cs-input !py-2.5 !text-sm"
                  placeholder="e.g. https://yourdomain.com/logo.png"
                />
                <p className="cs-help mt-1.5">
                  Leave empty to use the default high-tech visual logo.
                </p>
              </div>
            </div>

            <div className="pt-4 flex justify-end">
              <button
                type="button"
                onClick={handleNextStep}
                className="cs-btn-primary !py-2.5 !px-6 !text-sm !rounded-xl"
              >
                Configure Brands & Prefixes →
              </button>
            </div>
          </div>
        )}

        {/* STEP 2: Configure Brands & Invoice Prefix */}
        {step === 2 && (
          <div className="space-y-6">
            <div className="space-y-2">
              <h2 className="text-lg font-bold text-[var(--color-text-primary)]">Selling Sub-Brands & Invoice Prefixes</h2>
              <p className="text-sm text-[var(--color-text-secondary)] leading-relaxed">
                {companyName} operates as the Parent / Importer company (no customer invoices). Configure your active selling sub-brands below; more can be added later in Settings.
              </p>
            </div>

            <div className="space-y-4">
              <div className="p-4 cs-sub-surface rounded-2xl flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--color-text-primary)] font-sans">{companyName} (SAT)</h3>
                  <p className="text-xs text-[var(--color-text-muted)]">Parent / Importer Company — Imports &amp; shared HQ operations</p>
                </div>
                <span className="px-2.5 py-1 rounded-lg bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] text-[11px] font-mono text-[var(--color-text-muted)] shrink-0">
                  Non-Selling HQ
                </span>
              </div>

              <div className="p-4 cs-sub-surface rounded-2xl flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--color-text-primary)] font-sans">GadgetZu (GZ)</h3>
                  <p className="text-xs text-[var(--color-text-muted)]">Retail Accessories Segment</p>
                </div>
                <div className="w-28">
                  <input
                    type="text"
                    value={gzPrefix}
                    onChange={(e) => setGzPrefix(e.target.value)}
                    className="cs-input text-center font-mono font-bold text-[var(--color-gold-accent)]"
                  />
                </div>
              </div>

              <div className="p-4 cs-sub-surface rounded-2xl flex items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--color-text-primary)] font-sans">RTX Gadget (RTX)</h3>
                  <p className="text-xs text-[var(--color-text-muted)]">Premium High-End Gadgets</p>
                </div>
                <div className="w-28">
                  <input
                    type="text"
                    value={rtxPrefix}
                    onChange={(e) => setRtxPrefix(e.target.value)}
                    className="cs-input text-center font-mono font-bold text-[var(--color-gold-accent)]"
                  />
                </div>
              </div>
            </div>

            <div className="pt-4 flex justify-between">
              <button
                type="button"
                onClick={handlePrevStep}
                className="cs-btn-secondary !py-2.5 !px-6 !text-sm !rounded-xl"
              >
                ← Back
              </button>
              <button
                type="button"
                onClick={handleNextStep}
                className="cs-btn-primary !py-2.5 !px-6 !text-sm !rounded-xl"
              >
                Review Configuration →
              </button>
            </div>
          </div>
        )}

        {/* STEP 3: Final Confirmation */}
        {step === 3 && (
          <div className="space-y-6">
            <div className="text-center py-4 space-y-3">
              <div className="w-20 h-20 bg-[var(--color-success-bg)] border-2 border-[var(--color-success-border)] text-[var(--color-success-text)] rounded-full flex items-center justify-center mx-auto">
                <CheckCircle2 size={40} />
              </div>
              <h2 className="text-xl font-bold text-[var(--color-text-primary)]">Enterprise Initialized!</h2>
              <p className="text-sm text-[var(--color-text-secondary)] max-w-sm mx-auto leading-relaxed">
                Your database schemas and sub-brand credentials for {companyName} are ready for live operations.
              </p>
            </div>

            <div className="p-4 cs-sub-surface rounded-2xl text-sm space-y-2">
              <div className="flex justify-between border-b border-[var(--color-border-subtle)] pb-2">
                <span className="text-[var(--color-text-muted)] font-semibold font-sans">Parent Importer HQ</span>
                <span className="text-[var(--color-text-primary)] font-bold">{companyName}</span>
              </div>
              <div className="flex justify-between border-b border-[var(--color-border-subtle)] pb-2">
                <span className="text-[var(--color-text-muted)] font-semibold font-sans">Company Role</span>
                <span className="text-[var(--color-text-secondary)] font-mono text-xs">Non-Selling Parent / Importer</span>
              </div>
              <div className="flex justify-between border-b border-[var(--color-border-subtle)] pb-2">
                <span className="text-[var(--color-text-muted)] font-semibold font-sans">GadgetZu Prefix</span>
                <span className="text-[var(--color-gold-accent)] font-mono font-bold">{gzPrefix}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[var(--color-text-muted)] font-semibold font-sans">RTX Gadget Prefix</span>
                <span className="text-[var(--color-gold-accent)] font-mono font-bold">{rtxPrefix}</span>
              </div>
            </div>

            <div className="pt-4 flex justify-between">
              <button
                type="button"
                onClick={handlePrevStep}
                className="cs-btn-secondary !py-2.5 !px-6 !text-sm !rounded-xl"
                disabled={loading}
              >
                ← Edit
              </button>
              <button
                type="button"
                onClick={handleSubmit}
                disabled={loading}
                className="cs-btn-primary !py-2.5 !px-8 !text-sm !rounded-xl shadow-[0_4px_20px_rgba(212,175,55,0.28)]"
              >
                {loading ? 'Finalizing Setup...' : 'Launch Console Now'}
              </button>
            </div>
          </div>
        )}

      </div>
    </div>
  );
}
