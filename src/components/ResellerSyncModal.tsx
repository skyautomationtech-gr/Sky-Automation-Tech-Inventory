import React, { useState, useEffect } from 'react';
import { resolveDefaultSellingSubBrand } from '../utils/subBrands';
import SafeModalPortal from './SafeModalPortal';
import { 
  X, 
  RefreshCw, 
  CheckCircle2, 
  AlertCircle, 
  ShieldCheck, 
  Database, 
  Globe, 
  Sparkles, 
  ArrowRight,
  Package,
  Layers,
  Settings,
  Sliders,
  Check
} from 'lucide-react';
import { Product } from '../types';
import { useToast } from '../design-system';
import { 
  getResellerSyncConfig, 
  saveResellerSyncConfig, 
  ResellerSyncConfig, 
  pushProductToReseller, 
  bulkSyncAllProductsToReseller 
} from '../services/resellerSync';

interface ResellerSyncModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
}

export const ResellerSyncModal: React.FC<ResellerSyncModalProps> = ({
  isOpen,
  onClose,
  products
}) => {
  const { showToast } = useToast();
  const [config, setConfig] = useState<ResellerSyncConfig>(getResellerSyncConfig());
  const [isSaving, setIsSaving] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncProgress, setSyncProgress] = useState({ current: 0, total: 0 });
  const [testStatus, setTestStatus] = useState<{ type: 'idle' | 'success' | 'error'; message: string }>({
    type: 'idle',
    message: ''
  });
  const [savedSuccess, setSavedSuccess] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setConfig(getResellerSyncConfig());
      setTestStatus({ type: 'idle', message: '' });
      setSavedSuccess(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleSave = () => {
    setIsSaving(true);
    saveResellerSyncConfig(config);
    setIsSaving(false);
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 3000);
  };

  const handleTestConnection = async () => {
    if (!config.secondaryProjectId && !config.webhookUrl) {
      setTestStatus({
        type: 'error',
        message: 'অনুগ্রহ করে Sky App-এর Firebase Project ID অথবা Webhook URL ইনপুট দিন।'
      });
      return;
    }

    setTestStatus({ type: 'idle', message: 'কানেকশন টেস্ট করা হচ্ছে...' });

    // Pick a test product or dummy payload
    const testProd: Product = products[0] || {
      id: 'test-sync-probe',
      name: 'Sky App Test Sync Product',
      sku: 'TEST-SKU-001',
      category: 'Test Category',
      brand: 'Test Brand',
      subBrand: resolveDefaultSellingSubBrand(),
      costPrice: 500,
      sellingPrice: 850,
      variants: [{ id: 'tv1', color: 'Black', model: 'Standard', stock: 10 }],
      archived: false,
      createdAt: Date.now()
    };

    // Temporarily save to test
    saveResellerSyncConfig(config);
    const result = await pushProductToReseller(testProd, 'update');

    if (result.success) {
      setTestStatus({
        type: 'success',
        message: `সংযোগ সফল! ${result.message}`
      });
    } else {
      setTestStatus({
        type: 'error',
        message: `সংযোগ ব্যর্থ: ${result.message}`
      });
    }
  };

  const handleBulkSyncNow = async () => {
    if (isSyncing) return;
    if (!config.enabled) {
      showToast('অনুগ্রহ করে প্রথমে "Sky App-এ প্রোডাক্ট অটো-সিঙ্ক চালু করুন" অপশনটি অন (Enable) করুন এবং সেভ করুন।', 'warning');
      return;
    }

    setIsSyncing(true);
    setSyncProgress({ current: 0, total: products.length });

    try {
      saveResellerSyncConfig(config);

      const res = await bulkSyncAllProductsToReseller(products, (current, total) => {
        setSyncProgress({ current, total });
      });

      setTestStatus({
        type: 'success',
        message: `সম্পূর্ণ সিঙ্ক সম্পন্ন! মোট ${res.syncedCount} টি প্রোডাক্ট Sky App Firebase প্রজেক্টে সফলভাবে সিঙ্ক হয়েছে। (ব্যর্থ: ${res.errorsCount})`
      });
    } catch (err: any) {
      setTestStatus({
        type: 'error',
        message: `সিঙ্ক ব্যর্থ: ${err?.message || 'অজানা ত্রুটি হয়েছে। অনুগ্রহ করে আবার চেষ্টা করুন।'}`
      });
    } finally {
      setIsSyncing(false);
    }
  };

  const approvedProductsCount = products.filter(p => !p.archived && p.status !== 'pending').length;

  return (
    <SafeModalPortal isOpen={isOpen} onClose={onClose} disableClose={isSyncing}>
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--color-overlay)] backdrop-blur-sm p-4 overflow-y-auto"
      onClick={() => { if (!isSyncing) onClose(); }}
    >
      <div
        className="sm-modal-enter sm-glass-card w-full max-w-2xl rounded-2xl border border-[var(--glass-border)] shadow-2xl overflow-hidden my-8"
        onClick={(e) => e.stopPropagation()}
      >

        {/* Header */}
        <div className="relative p-5 sm:p-6 bg-gradient-to-r from-[var(--color-surface-card)] via-[var(--color-surface-muted)] to-[var(--color-surface-card)] border-b border-[var(--color-border-primary)]">
          <button
            onClick={onClose}
            className="absolute top-4 right-4 p-2 rounded-xl bg-[var(--color-surface-muted)] hover:bg-[var(--color-surface-card-hover)] border border-[var(--color-border-subtle)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors cursor-pointer sm-btn-press"
            aria-label="Close"
          >
            <X size={18} />
          </button>

          <div className="flex items-center gap-3 pr-10">
            <div className="p-2.5 bg-gold-500/15 border border-gold-500/30 rounded-xl text-gold-500">
              <RefreshCw size={22} className={isSyncing ? 'animate-spin' : ''} />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg sm:text-xl font-black tracking-tight text-[var(--color-text-primary)]">
                  Sky Inventory App Sync Integration
                </h2>
                <span className="bg-[var(--color-success-bg)] text-[var(--color-success-text)] text-[10px] font-bold px-2 py-0.5 rounded-full border border-[var(--color-success-border)]">
                  Product-Only Channel
                </span>
              </div>
              <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                আলাদা Firebase প্রজেক্টের সাথে ইনভেন্টরির প্রোডাক্ট অটো-সিঙ্ক সেটিং
              </p>
            </div>
          </div>
        </div>

        {/* Strict Scope Guarantee Notice */}
        <div className="bg-[var(--color-warning-bg)] p-4 border-b border-[var(--color-warning-border)] flex items-start gap-3">
          <ShieldCheck size={18} className="text-[var(--color-warning-text)] shrink-0 mt-0.5" />
          <div className="text-xs text-[var(--color-warning-text)] space-y-1">
            <p className="font-bold">🔒 শুধুমাত্র প্রোডাক্ট ডাটা সিঙ্ক গ্যারান্টি (Strict Product-Only Privacy):</p>
            <p className="opacity-90 leading-relaxed">
              এই ফিচারটি সক্রিয় করা হলে <strong>শুধুমাত্র প্রোডাক্টের তথ্য</strong> (নাম, ছবি, বিক্রয় মূল্য, পাইকারি মূল্য, কালার/সাইজ ভ্যারিয়েন্ট ও স্টক সংখ্যা) আপনার এক্সটার্নাল অ্যাপের ডাটাবেজে যাবে।
              <span className="font-bold underline ml-1">আপনার কোনো ক্যাশ বিক্রয়, কাস্টমার লিস্ট, অর্ডার ভলিউম, ইনভয়েস বা ইনকাম-এক্সপেন্সের ডাটা পাঠানো হবে না।</span>
            </p>
          </div>
        </div>

        {/* Modal Body */}
        <div className="p-5 sm:p-6 space-y-5 max-h-[70vh] overflow-y-auto">

          {/* Master Enable Toggle */}
          <div className="flex items-center justify-between gap-4 bg-[var(--color-surface-muted)] p-4 rounded-xl border border-[var(--color-border-primary)]">
            <div>
              <h3 className="text-sm font-bold text-[var(--color-text-primary)]">Sky App-এ প্রোডাক্ট অটো-সিঙ্ক চালুকরণ</h3>
              <p className="text-xs text-[var(--color-text-secondary)] mt-0.5">
                ইনভেন্টরিতে নতুন প্রোডাক্ট এড বা আপডেট করলে সাথে সাথে এক্সটার্নাল অ্যাপে আপডেট হয়ে যাবে
              </p>
            </div>
            <label className="relative inline-flex items-center cursor-pointer shrink-0">
              <input
                type="checkbox"
                checked={config.enabled}
                onChange={(e) => setConfig({ ...config, enabled: e.target.checked })}
                className="sr-only peer"
              />
              <div className="w-11 h-6 bg-[var(--color-border-primary)] peer-focus:outline-hidden rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-gold-500 after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-[var(--color-text-primary)] after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-gold-500 peer-checked:after:bg-dark-bg"></div>
            </label>
          </div>

          {/* Configuration Settings Form */}
          <div className="space-y-4">
            <div className="flex items-center gap-2 border-b border-[var(--color-border-subtle)] pb-2">
              <Database size={15} className="text-gold-500" />
              <h4 className="text-[11px] font-black uppercase tracking-wider text-[var(--color-text-secondary)]">
                Sky App Firebase Project Config
              </h4>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                  Secondary Firebase Project ID <span className="text-[var(--color-danger-text)]">*</span>
                </label>
                <input
                  type="text"
                  placeholder="e.g. sky-inventory-app-123"
                  value={config.secondaryProjectId}
                  onChange={(e) => setConfig({ ...config, secondaryProjectId: e.target.value })}
                  className="w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 text-xs text-[var(--color-input-text)] placeholder-[var(--color-placeholder)] font-mono focus:border-[var(--color-focus-ring)] focus:ring-1 focus:ring-[var(--color-focus-ring)] focus:outline-hidden"
                />
                <p className="text-[10px] text-[var(--color-text-muted)] mt-1">
                  আপনার Sky App-এর Firebase Project ID
                </p>
              </div>

              <div>
                <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                  External App Firestore Collection Name
                </label>
                <input
                  type="text"
                  placeholder="default: products"
                  value={config.secondaryCollectionName || 'products'}
                  onChange={(e) => setConfig({ ...config, secondaryCollectionName: e.target.value })}
                  className="w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 text-xs text-[var(--color-input-text)] placeholder-[var(--color-placeholder)] font-mono focus:border-[var(--color-focus-ring)] focus:ring-1 focus:ring-[var(--color-focus-ring)] focus:outline-hidden"
                />
                <p className="text-[10px] text-[var(--color-text-muted)] mt-1">
                  ডিফল্ট কালেকশন: <code className="bg-[var(--color-surface-muted)] border border-[var(--color-border-subtle)] px-1 py-0.5 rounded text-[var(--color-text-primary)]">products</code>
                </p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--color-text-secondary)] mb-1">
                (Optional) Custom Webhook / REST Endpoint URL
              </label>
              <input
                type="url"
                placeholder="https://sky-reseller.com/api/webhooks/product-sync"
                value={config.webhookUrl || ''}
                onChange={(e) => setConfig({ ...config, webhookUrl: e.target.value })}
                className="w-full h-9 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl px-3 text-xs text-[var(--color-input-text)] placeholder-[var(--color-placeholder)] font-mono focus:border-[var(--color-focus-ring)] focus:ring-1 focus:ring-[var(--color-focus-ring)] focus:outline-hidden"
              />
              <p className="text-[10px] text-[var(--color-text-muted)] mt-1">
                আপনার Reseller অ্যাপে যদি আলাদা REST API বা Webhook লিঙ্ক থাকে
              </p>
            </div>

            {/* Sync Options Toggles */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
              <label className="flex items-center gap-2.5 p-3 bg-[var(--color-surface-muted)] rounded-xl border border-[var(--color-border-subtle)] hover:border-[var(--color-border-primary)] cursor-pointer transition-colors">
                <input
                  type="checkbox"
                  checked={config.syncPrices}
                  onChange={(e) => setConfig({ ...config, syncPrices: e.target.checked })}
                  className="rounded accent-gold-500"
                />
                <span className="text-xs font-semibold text-[var(--color-text-primary)]">বিক্রয় ও পাইকারি মূল্য সিঙ্ক করুন</span>
              </label>

              <label className="flex items-center gap-2.5 p-3 bg-[var(--color-surface-muted)] rounded-xl border border-[var(--color-border-subtle)] hover:border-[var(--color-border-primary)] cursor-pointer transition-colors">
                <input
                  type="checkbox"
                  checked={config.syncStock}
                  onChange={(e) => setConfig({ ...config, syncStock: e.target.checked })}
                  className="rounded accent-gold-500"
                />
                <span className="text-xs font-semibold text-[var(--color-text-primary)]">লাইভ স্টক সংখ্যা ও ভ্যারিয়েন্ট সিঙ্ক করুন</span>
              </label>
            </div>
          </div>

          {/* Test connection & Feedback status */}
          {testStatus.message && (
            <div className={`p-3.5 rounded-xl border text-xs flex items-center gap-2.5 ${
              testStatus.type === 'success'
                ? 'bg-[var(--color-success-bg)] border-[var(--color-success-border)] text-[var(--color-success-text)]'
                : testStatus.type === 'error'
                ? 'bg-[var(--color-danger-bg)] border-[var(--color-danger-border)] text-[var(--color-danger-text)]'
                : 'bg-[var(--color-info-bg)] border-[var(--color-info-border)] text-[var(--color-info-text)]'
            }`}>
              {testStatus.type === 'success' ? (
                <CheckCircle2 size={16} className="shrink-0" />
              ) : testStatus.type === 'error' ? (
                <AlertCircle size={16} className="shrink-0" />
              ) : (
                <RefreshCw size={16} className="animate-spin shrink-0" />
              )}
              <span className="font-medium">{testStatus.message}</span>
            </div>
          )}

          {/* Sync Actions Bar */}
          <div className="bg-[var(--color-surface-muted)] border border-[var(--color-border-primary)] p-4 rounded-xl flex flex-col sm:flex-row items-center justify-between gap-4">
            <div>
              <div className="flex items-center gap-2">
                <Package size={15} className="text-gold-500" />
                <span className="text-xs font-black uppercase tracking-wider text-[var(--color-text-primary)]">
                  Bulk Product Synchronization
                </span>
              </div>
              <p className="text-[11px] text-[var(--color-text-secondary)] mt-0.5">
                আপনার সিস্টেমে বর্তমানে মোট <strong className="text-[var(--color-text-primary)]">{approvedProductsCount}</strong> টি একটিভ প্রোডাক্ট রয়েছে
              </p>
            </div>

            <div className="flex items-center gap-2 w-full sm:w-auto">
              <button
                type="button"
                onClick={handleTestConnection}
                className="px-3.5 py-2 bg-[var(--color-surface-card)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-primary)] rounded-xl text-xs font-bold border border-[var(--color-border-primary)] transition-colors flex items-center gap-1.5 cursor-pointer sm-btn-press"
              >
                <span>test কানেকশন</span>
              </button>

              <button
                type="button"
                onClick={handleBulkSyncNow}
                disabled={isSyncing || !config.enabled}
                className={`px-4 py-2 rounded-xl text-xs font-black flex items-center gap-2 transition-all sm-btn-press ${
                  isSyncing
                    ? 'bg-gold-500/20 text-gold-500 border border-gold-500/30 cursor-not-allowed'
                    : !config.enabled
                    ? 'bg-[var(--color-surface-card)] text-[var(--color-text-disabled)] border border-[var(--color-border-subtle)] cursor-not-allowed'
                    : 'bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg shadow-lg shadow-gold-500/20 cursor-pointer'
                }`}
              >
                <Sparkles size={14} />
                <span>{isSyncing ? `সিঙ্ক হচ্ছে (${syncProgress.current}/${syncProgress.total})...` : 'সকল প্রোডাক্ট সিঙ্ক করুন 🚀'}</span>
              </button>
            </div>
          </div>

        </div>

        {/* Modal Footer */}
        <div className="bg-[var(--color-surface-muted)] p-4 border-t border-[var(--color-border-primary)] flex items-center justify-between gap-3">
          <div className="text-[11px] text-[var(--color-text-secondary)] flex items-center gap-1">
            {savedSuccess && (
              <span className="text-[var(--color-success-text)] font-bold flex items-center gap-1">
                <Check size={14} /> সেটিংস সংরক্ষিত হয়েছে!
              </span>
            )}
            {config.lastSyncedAt && !savedSuccess && (
              <span>সর্বশেষ অল প্রোডাক্ট সিঙ্ক: {new Date(config.lastSyncedAt).toLocaleString()}</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="px-4 py-2 bg-[var(--color-surface-card)] border border-[var(--color-border-primary)] hover:bg-[var(--color-surface-card-hover)] text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] rounded-xl text-xs font-bold transition-colors cursor-pointer sm-btn-press"
            >
              বন্ধ করুন
            </button>
            <button
              onClick={handleSave}
              disabled={isSaving}
              className="px-5 py-2 bg-gold-500 hover:bg-[var(--color-app-gold-hover)] text-dark-bg rounded-xl text-xs font-bold shadow-md shadow-gold-500/20 transition-all cursor-pointer flex items-center gap-1.5 sm-btn-press disabled:opacity-60"
            >
              <Check size={14} />
              <span>সেটিংস সেভ করুন</span>
            </button>
          </div>
        </div>

      </div>
    </div>
    </SafeModalPortal>
  );
};
