import React, { useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CreditCard,
  ImageOff,
  Link2,
  Pencil,
  Plus,
  QrCode,
  Save,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import SafeModalPortal from './SafeModalPortal';
import { Button, useToast } from '../design-system';
import { uploadImage, validateImageUploadFile } from '../utils/mediaUpload';
import type {
  WebPaymentAccountType,
  WebPaymentMethod,
  WebPaymentMethodType,
  WebStoreSettings,
} from '../types/webStore';
import {
  PAYMENT_ACCOUNT_TYPE_LABELS,
  PAYMENT_METHOD_TYPE_LABELS,
  WEB_BANGLA_QR_CAPTION_MAX_LEN,
  WEB_MAX_PAYMENT_METHODS,
  WEB_METHOD_INSTRUCTIONS_MAX_LEN,
  isValidHttpsUrl,
  reorderPaymentMethods,
  validatePaymentMethod,
} from '../utils/webStoreValidation';

interface WebsiteSettingsPaymentTabProps {
  draft: WebStoreSettings;
  onChange: (next: WebStoreSettings) => void;
  onSave: () => Promise<void>;
  saving: boolean;
}

const METHOD_TYPES: WebPaymentMethodType[] = ['bkash', 'nagad', 'rocket', 'upay', 'bank', 'other'];
const ACCOUNT_TYPES: WebPaymentAccountType[] = ['personal', 'merchant', 'agent'];

function ToggleSwitch({
  checked,
  onChange,
  label,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-gold-500 disabled:opacity-50 ${
        checked ? 'bg-[#d4af37]' : 'bg-[var(--color-border-primary)]'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 transform rounded-full bg-white shadow-xs transition-transform ${
          checked ? 'translate-x-6' : 'translate-x-1'
        }`}
      />
    </button>
  );
}

export const WebsiteSettingsPaymentTab: React.FC<WebsiteSettingsPaymentTabProps> = ({
  draft,
  onChange,
  onSave,
  saving,
}) => {
  const { showToast } = useToast();
  const [editingMethod, setEditingMethod] = useState<WebPaymentMethod | null>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [modalErrors, setModalErrors] = useState<string[]>([]);
  const [deleteIndex, setDeleteIndex] = useState<number | null>(null);

  // Bangla QR upload & link input state
  const [qrUploading, setQrUploading] = useState(false);
  const [qrProgress, setQrProgress] = useState(0);
  const [qrDragOver, setQrDragOver] = useState(false);
  const [qrLinkInput, setQrLinkInput] = useState('');
  const [qrShowLinkInput, setQrShowLinkInput] = useState(false);
  const [qrImgBroken, setQrImgBroken] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const openAddMethod = () => {
    if (draft.methods.length >= WEB_MAX_PAYMENT_METHODS) {
      showToast(`সর্বোচ্চ ${WEB_MAX_PAYMENT_METHODS}টি পেমেন্ট পদ্ধতি যোগ করা যাবে।`, 'error');
      return;
    }
    setEditingIndex(null);
    setModalErrors([]);
    setEditingMethod({
      id: `m_${Date.now().toString(36)}`,
      type: 'bkash',
      label: 'bKash',
      accountNumber: '',
      accountType: 'personal',
      instructions: 'Send Money করুন, Reference-এ আপনার নাম লিখুন',
      enabled: true,
    });
  };

  const openEditMethod = (method: WebPaymentMethod, idx: number) => {
    setEditingIndex(idx);
    setModalErrors([]);
    setEditingMethod({ ...method });
  };

  const closeMethodModal = () => {
    setEditingMethod(null);
    setEditingIndex(null);
    setModalErrors([]);
  };

  const saveMethodFromModal = () => {
    if (!editingMethod) return;
    const cleaned: WebPaymentMethod = {
      ...editingMethod,
      label: editingMethod.label.trim(),
      accountNumber: editingMethod.accountNumber.trim(),
      instructions: editingMethod.instructions.trim(),
    };
    const errs = validatePaymentMethod(cleaned);
    if (errs.length > 0) {
      setModalErrors(errs);
      return;
    }
    const nextMethods = [...draft.methods];
    if (editingIndex === null) {
      nextMethods.push(cleaned);
    } else {
      nextMethods[editingIndex] = cleaned;
    }
    onChange({ ...draft, methods: nextMethods });
    closeMethodModal();
  };

  const handleMove = (idx: number, direction: 'up' | 'down') => {
    onChange({
      ...draft,
      methods: reorderPaymentMethods(draft.methods, idx, direction),
    });
  };

  const handleToggleMethod = (idx: number, enabled: boolean) => {
    const nextMethods = draft.methods.map((m, i) => (i === idx ? { ...m, enabled } : m));
    onChange({ ...draft, methods: nextMethods });
  };

  const confirmDeleteMethod = () => {
    if (deleteIndex === null) return;
    const nextMethods = draft.methods.filter((_, i) => i !== deleteIndex);
    onChange({ ...draft, methods: nextMethods });
    setDeleteIndex(null);
  };

  const handleQrFile = async (file: File | undefined | null) => {
    if (!file) return;
    const err = validateImageUploadFile(file);
    if (err) {
      showToast('অনুগ্রহ করে বৈধ JPG, PNG বা WebP ছবি (সর্বোচ্চ ৮ MB) নির্বাচন করুন।', 'error');
      return;
    }
    setQrUploading(true);
    setQrProgress(8);
    setQrImgBroken(false);
    try {
      const url = await uploadImage(file, '/misc', {
        maxDimension: 1200,
        quality: 0.85,
        onProgress: (pct) => setQrProgress(pct),
      });
      onChange({
        ...draft,
        banglaQr: { ...draft.banglaQr, imageUrl: url },
      });
      showToast('Bangla QR ছবি আপলোড হয়েছে।', 'success');
    } catch (uploadErr: any) {
      showToast(uploadErr?.message || 'ছবি আপলোড করা যায়নি।', 'error');
    } finally {
      setQrUploading(false);
      setQrProgress(0);
    }
  };

  const applyQrLink = () => {
    const trimmed = qrLinkInput.trim();
    if (!isValidHttpsUrl(trimmed)) {
      showToast('বৈধ https:// ছবির লিংক দিন।', 'error');
      return;
    }
    setQrImgBroken(false);
    onChange({
      ...draft,
      banglaQr: { ...draft.banglaQr, imageUrl: trimmed },
    });
    setQrLinkInput('');
    setQrShowLinkInput(false);
  };

  const activeMethods = draft.methods.filter((m) => m.enabled);
  const showPreviewQr = draft.banglaQr.enabled && isValidHttpsUrl(draft.banglaQr.imageUrl);

  return (
    <div className="space-y-4">
      {/* Cash on Delivery Card */}
      <section className="sm-glass-card rounded-2xl p-4 sm:p-5 flex items-center justify-between gap-4">
        <div className="space-y-0.5 min-w-0">
          <h2 className="text-[15px] font-bold text-[var(--color-text-primary)]">
            ক্যাশ অন ডেলিভারি (COD)
          </h2>
          <p className="text-[12.5px] text-[var(--color-text-muted)]">
            ক্রেতারা পণ্য হাতে পেয়ে নগদ টাকা পরিশোধ করতে পারবেন।
          </p>
        </div>
        <ToggleSwitch
          checked={draft.cod.enabled}
          onChange={(enabled) => onChange({ ...draft, cod: { enabled } })}
          label="ক্যাশ অন ডেলিভারি চালু বা বন্ধ"
        />
      </section>

      {/* MFS / Bank Methods Card */}
      <section className="sm-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold text-[var(--color-text-primary)] flex items-center gap-2">
              <CreditCard size={16} className="fin-text-gold" />
              <span>MFS ও ব্যাংক পেমেন্ট পদ্ধতি</span>
            </h2>
            <p className="text-[12.5px] text-[var(--color-text-muted)] mt-0.5">
              bKash, Nagad, Rocket, Upay, ব্যাংক বা অন্যান্য নম্বর যোগ করে ক্রম সাজান।
            </p>
          </div>
          <Button
            variant="secondary"
            size="sm"
            onClick={openAddMethod}
            leftIcon={<Plus size={14} />}
            className="sm-btn-press whitespace-nowrap"
          >
            নতুন পদ্ধতি যোগ
          </Button>
        </div>

        {draft.methods.length === 0 ? (
          <div className="py-8 text-center text-[13px] text-[var(--color-text-muted)] border-t border-[var(--color-border-subtle)]">
            এখনো কোনো MFS বা ব্যাংক পদ্ধতি যোগ করা হয়নি।
          </div>
        ) : (
          <div className="divide-y divide-[var(--color-border-subtle)] border-t border-[var(--color-border-subtle)]">
            {draft.methods.map((method, idx) => (
              <div
                key={method.id}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
                    <span className="font-bold text-[var(--color-text-primary)]">
                      {method.label}
                    </span>
                    <span className="text-[11.5px] text-[var(--color-text-muted)]">
                      {PAYMENT_METHOD_TYPE_LABELS[method.type]} · {PAYMENT_ACCOUNT_TYPE_LABELS[method.accountType]}
                    </span>
                    {!method.enabled && (
                      <span className="text-[11px] font-medium text-[var(--color-text-muted)]">
                        (নিষ্ক্রিয়)
                      </span>
                    )}
                  </div>
                  <div className="text-[13px] font-mono tabular-nums text-[var(--color-text-secondary)] break-all">
                    {method.accountNumber}
                  </div>
                  {method.instructions && (
                    <div className="text-[12px] text-[var(--color-text-muted)]">
                      {method.instructions}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <ToggleSwitch
                    checked={method.enabled}
                    onChange={(enabled) => handleToggleMethod(idx, enabled)}
                    label={`${method.label} সক্রিয় বা নিষ্ক্রিয়`}
                  />
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => handleMove(idx, 'up')}
                    title="ওপরে নিন"
                    aria-label="ওপরে নিন"
                    className="p-2 rounded-lg text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] disabled:opacity-35 cursor-pointer"
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    disabled={idx === draft.methods.length - 1}
                    onClick={() => handleMove(idx, 'down')}
                    title="নিচে নিন"
                    aria-label="নিচে নিন"
                    className="p-2 rounded-lg text-[var(--color-text-secondary)] hover:bg-[var(--color-surface-card-hover)] disabled:opacity-35 cursor-pointer"
                  >
                    <ArrowDown size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => openEditMethod(method, idx)}
                    title="সম্পাদনা"
                    aria-label="সম্পাদনা"
                    className="p-2 rounded-lg text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer"
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDeleteIndex(idx)}
                    title="মুছে ফেলুন"
                    aria-label="মুছে ফেলুন"
                    className="p-2 rounded-lg text-[var(--color-danger-text)] hover:bg-[var(--color-danger-bg)] cursor-pointer"
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Bangla QR Card */}
      <section className="sm-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div className="space-y-0.5 min-w-0">
            <h2 className="text-[15px] font-bold text-[var(--color-text-primary)] flex items-center gap-2">
              <QrCode size={16} className="fin-text-gold" />
              <span>Bangla QR</span>
            </h2>
            <p className="text-[12.5px] text-[var(--color-text-muted)]">
              ব্যাংক বা যেকোনো MFS অ্যাপ দিয়ে স্ক্যান করে পেমেন্টের জন্য QR-ছবি যুক্ত করুন।
            </p>
          </div>
          <ToggleSwitch
            checked={draft.banglaQr.enabled}
            onChange={(enabled) =>
              onChange({ ...draft, banglaQr: { ...draft.banglaQr, enabled } })
            }
            label="Bangla QR চালু বা বন্ধ"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-[180px_1fr] gap-4 items-start pt-2 border-t border-[var(--color-border-subtle)]">
          {/* Preview */}
          <div className="w-full aspect-square max-w-[180px] rounded-xl overflow-hidden border border-[var(--color-border-primary)] bg-[var(--color-input-bg)] flex items-center justify-center relative">
            {draft.banglaQr.imageUrl && !qrImgBroken ? (
              <>
                <img
                  src={draft.banglaQr.imageUrl}
                  alt="Bangla QR"
                  referrerPolicy="no-referrer"
                  onError={() => setQrImgBroken(true)}
                  className="w-full h-full object-contain bg-white p-1.5"
                />
                <button
                  type="button"
                  onClick={() => {
                    setQrImgBroken(false);
                    onChange({
                      ...draft,
                      banglaQr: { ...draft.banglaQr, imageUrl: '' },
                    });
                  }}
                  title="ছবি সরান"
                  aria-label="ছবি সরান"
                  className="absolute top-1.5 right-1.5 p-1 rounded-lg bg-black/70 text-white hover:bg-rose-600 cursor-pointer"
                >
                  <X size={13} />
                </button>
              </>
            ) : (
              <div className="flex flex-col items-center justify-center gap-1.5 p-3 text-center text-[var(--color-text-muted)]">
                {qrImgBroken ? <ImageOff size={22} /> : <QrCode size={26} />}
                <span className="text-[11.5px]">
                  {qrImgBroken ? 'ছবি লোড হয়নি' : 'QR ছবি নেই'}
                </span>
              </div>
            )}
          </div>

          {/* Controls */}
          <div className="space-y-3 min-w-0">
            <div
              data-drag-over={qrDragOver ? 'true' : 'false'}
              onDragOver={(e) => {
                e.preventDefault();
                setQrDragOver(true);
              }}
              onDragLeave={() => setQrDragOver(false)}
              onDrop={(e) => {
                e.preventDefault();
                setQrDragOver(false);
                void handleQrFile(e.dataTransfer.files?.[0]);
              }}
              onClick={() => fileInputRef.current?.click()}
              className="pfm-dropzone rounded-xl px-4 py-4 flex flex-col items-center justify-center text-center cursor-pointer"
            >
              <Upload size={18} className="fin-text-gold mb-1.5" />
              <span className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">
                {qrUploading
                  ? `আপলোড হচ্ছে... ${qrProgress}%`
                  : 'QR ছবি টেনে আনুন বা গ্যালারি থেকে বাছাই করুন'}
              </span>
              <span className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                JPG, PNG, WebP · সর্বোচ্চ ৮ MB (ImageKit)
              </span>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*,.heic,.heif"
                className="hidden"
                onChange={(e) => {
                  void handleQrFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="secondary"
                size="xs"
                onClick={() => fileInputRef.current?.click()}
                disabled={qrUploading}
                leftIcon={<Upload size={12} />}
              >
                গ্যালারি
              </Button>
              <Button
                variant="secondary"
                size="xs"
                onClick={() => setQrShowLinkInput((v) => !v)}
                leftIcon={<Link2 size={12} />}
              >
                লিংক পেস্ট করুন
              </Button>
            </div>

            {qrShowLinkInput && (
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="url"
                  value={qrLinkInput}
                  onChange={(e) => setQrLinkInput(e.target.value)}
                  placeholder="https://ik.imagekit.io/..."
                  className="flex-1 rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-1.5 text-[12.5px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                />
                <Button variant="primary" size="xs" onClick={applyQrLink}>
                  ব্যবহার করুন
                </Button>
              </div>
            )}

            <div className="space-y-1">
              <div className="flex items-center justify-between text-[12px]">
                <label
                  htmlFor="bangla-qr-caption"
                  className="font-semibold text-[var(--color-text-primary)]"
                >
                  ক্যাপশন (ঐচ্ছিক)
                </label>
                <span className="font-mono tabular-nums text-[var(--color-text-muted)]">
                  {draft.banglaQr.caption.length}/{WEB_BANGLA_QR_CAPTION_MAX_LEN}
                </span>
              </div>
              <input
                id="bangla-qr-caption"
                type="text"
                maxLength={WEB_BANGLA_QR_CAPTION_MAX_LEN}
                value={draft.banglaQr.caption}
                onChange={(e) =>
                  onChange({
                    ...draft,
                    banglaQr: { ...draft.banglaQr, caption: e.target.value },
                  })
                }
                placeholder="যেমন: GadgetZu Official Bangla QR"
                className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
              />
            </div>
          </div>
        </div>
      </section>

      {/* Buyer-facing Preview Card */}
      <section className="sm-glass-card rounded-2xl p-4 sm:p-5 space-y-3">
        <h3 className="text-[14px] font-bold text-[var(--color-text-primary)]">
          ক্রেতা-দৃশ্যমান প্রিভিউ
        </h3>
        {!draft.cod.enabled && activeMethods.length === 0 && !showPreviewQr ? (
          <p className="text-[12.5px] text-[var(--color-warning-text)]">
            এখনো কোনো পেমেন্ট পদ্ধতি সক্রিয় নেই। ওয়েবসাইট চালু করতে অন্তত একটি পদ্ধতি চালু করুন।
          </p>
        ) : (
          <div className="divide-y divide-[var(--color-border-subtle)] text-[13px]">
            {draft.cod.enabled && (
              <div className="py-2 flex items-center justify-between">
                <span className="font-semibold text-[var(--color-text-primary)]">
                  ক্যাশ অন ডেলিভারি
                </span>
                <span className="text-[12px] text-[var(--color-text-muted)]">
                  পণ্য হাতে পেয়ে পরিশোধ
                </span>
              </div>
            )}
            {activeMethods.map((m) => (
              <div key={m.id} className="py-2 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--color-text-primary)]">
                    {m.label} ({PAYMENT_ACCOUNT_TYPE_LABELS[m.accountType]})
                  </span>
                  <span className="font-mono tabular-nums text-[var(--color-text-secondary)]">
                    {m.accountNumber}
                  </span>
                </div>
                {m.instructions && (
                  <p className="text-[12px] text-[var(--color-text-muted)]">{m.instructions}</p>
                )}
              </div>
            ))}
            {showPreviewQr && (
              <div className="py-2 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-[var(--color-text-primary)]">Bangla QR</div>
                  {draft.banglaQr.caption && (
                    <div className="text-[12px] text-[var(--color-text-muted)]">
                      {draft.banglaQr.caption}
                    </div>
                  )}
                </div>
                <img
                  src={draft.banglaQr.imageUrl}
                  alt="Bangla QR preview"
                  referrerPolicy="no-referrer"
                  className="w-12 h-12 rounded-lg object-contain bg-white border border-[var(--color-border-primary)] p-0.5"
                />
              </div>
            )}
          </div>
        )}
      </section>

      <div className="flex justify-end">
        <Button
          variant="primary"
          size="sm"
          onClick={() => void onSave()}
          isLoading={saving}
          disabled={saving || qrUploading}
          leftIcon={<Save size={14} />}
          className="sm-btn-press"
        >
          পেমেন্ট সেটিংস সংরক্ষণ করুন
        </Button>
      </div>

      {/* Add / Edit Method Modal (SafeModalPortal) */}
      <SafeModalPortal
        isOpen={editingMethod !== null}
        onClose={closeMethodModal}
        fallbackTitle="পেমেন্ট পদ্ধতি ফর্ম দেখানো যায়নি"
      >
        {editingMethod && (
          <div
            className="fixed inset-0 z-[1000] flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
            onClick={closeMethodModal}
          >
            <div
              className="sm-glass-card w-full max-w-md rounded-2xl p-5 space-y-4 shadow-2xl border border-[var(--color-border-primary)]"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[16px] font-bold text-[var(--color-text-primary)]">
                  {editingIndex === null ? 'নতুন পেমেন্ট পদ্ধতি' : 'পেমেন্ট পদ্ধতি সম্পাদনা'}
                </h3>
                <button
                  type="button"
                  onClick={closeMethodModal}
                  aria-label="বন্ধ করুন"
                  className="p-1.5 rounded-lg text-[var(--color-text-muted)] hover:bg-[var(--color-surface-card-hover)] cursor-pointer"
                >
                  <X size={16} />
                </button>
              </div>

              {modalErrors.length > 0 && (
                <div className="rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] px-3 py-2 text-[12.5px] text-[var(--color-danger-text)] space-y-0.5">
                  {modalErrors.map((err, i) => (
                    <div key={i}>{err}</div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[12px] font-semibold text-[var(--color-text-primary)]">
                    ধরন
                  </label>
                  <select
                    value={editingMethod.type}
                    onChange={(e) => {
                      const nextType = e.target.value as WebPaymentMethodType;
                      setEditingMethod({
                        ...editingMethod,
                        type: nextType,
                        label: PAYMENT_METHOD_TYPE_LABELS[nextType],
                      });
                    }}
                    className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                  >
                    {METHOD_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {PAYMENT_METHOD_TYPE_LABELS[t]}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1">
                  <label className="text-[12px] font-semibold text-[var(--color-text-primary)]">
                    অ্যাকাউন্টের ধরন
                  </label>
                  <select
                    value={editingMethod.accountType}
                    onChange={(e) =>
                      setEditingMethod({
                        ...editingMethod,
                        accountType: e.target.value as WebPaymentAccountType,
                      })
                    }
                    className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                  >
                    {ACCOUNT_TYPES.map((at) => (
                      <option key={at} value={at}>
                        {PAYMENT_ACCOUNT_TYPE_LABELS[at]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[12px] font-semibold text-[var(--color-text-primary)]">
                  লেবেল
                </label>
                <input
                  type="text"
                  maxLength={40}
                  value={editingMethod.label}
                  onChange={(e) => setEditingMethod({ ...editingMethod, label: e.target.value })}
                  placeholder="যেমন: bKash Personal"
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[12px] font-semibold text-[var(--color-text-primary)]">
                  {editingMethod.type === 'bank' || editingMethod.type === 'other'
                    ? 'অ্যাকাউন্ট তথ্য'
                    : 'অ্যাকাউন্ট নম্বর (১০–১৫ অঙ্ক)'}
                </label>
                <input
                  type="text"
                  maxLength={editingMethod.type === 'bank' || editingMethod.type === 'other' ? 120 : 20}
                  value={editingMethod.accountNumber}
                  onChange={(e) =>
                    setEditingMethod({ ...editingMethod, accountNumber: e.target.value })
                  }
                  placeholder={
                    editingMethod.type === 'bank'
                      ? 'City Bank, A/C 1234567890, Branch...'
                      : '017XXXXXXXX'
                  }
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] font-mono text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500"
                />
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-[12px]">
                  <label className="font-semibold text-[var(--color-text-primary)]">
                    ক্রেতার জন্য নির্দেশনা
                  </label>
                  <span className="font-mono tabular-nums text-[var(--color-text-muted)]">
                    {editingMethod.instructions.length}/{WEB_METHOD_INSTRUCTIONS_MAX_LEN}
                  </span>
                </div>
                <textarea
                  rows={2}
                  maxLength={WEB_METHOD_INSTRUCTIONS_MAX_LEN}
                  value={editingMethod.instructions}
                  onChange={(e) =>
                    setEditingMethod({ ...editingMethod, instructions: e.target.value })
                  }
                  placeholder="Send Money করুন, Reference-এ আপনার নাম লিখুন"
                  className="w-full rounded-xl border border-[var(--color-input-border)] bg-[var(--color-input-bg)] px-3 py-2 text-[13px] text-[var(--color-input-text)] focus:outline-hidden focus:border-gold-500 resize-none"
                />
              </div>

              <div className="flex items-center justify-between pt-1">
                <span className="text-[12.5px] font-semibold text-[var(--color-text-primary)]">
                  সক্রিয়
                </span>
                <ToggleSwitch
                  checked={editingMethod.enabled}
                  onChange={(enabled) => setEditingMethod({ ...editingMethod, enabled })}
                  label="পদ্ধতি সক্রিয়"
                />
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-[var(--color-border-subtle)]">
                <Button variant="secondary" size="sm" onClick={closeMethodModal}>
                  বাতিল
                </Button>
                <Button variant="primary" size="sm" onClick={saveMethodFromModal}>
                  তালিকায় যোগ করুন
                </Button>
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>

      {/* Delete Confirmation Modal (SafeModalPortal) */}
      <SafeModalPortal
        isOpen={deleteIndex !== null}
        onClose={() => setDeleteIndex(null)}
        fallbackTitle="নিশ্চিতকরণ দেখানো যায়নি"
      >
        {deleteIndex !== null && (
          <div
            className="fixed inset-0 z-[1000] flex items-center justify-center p-4 bg-black/65 backdrop-blur-xs"
            onClick={() => setDeleteIndex(null)}
          >
            <div
              className="sm-glass-card w-full max-w-sm rounded-2xl p-5 space-y-4 shadow-2xl border border-[var(--color-border-primary)]"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-[15px] font-bold text-[var(--color-text-primary)]">
                পেমেন্ট পদ্ধতি মুছবেন?
              </h3>
              <p className="text-[13px] text-[var(--color-text-muted)]">
                <strong className="text-[var(--color-text-primary)]">
                  {draft.methods[deleteIndex]?.label}
                </strong>{' '}
                তালিকা থেকে সরানো হবে। পরিবর্তন স্থায়ী করতে পরে "সংরক্ষণ" বোতামে চাপুন।
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="secondary" size="sm" onClick={() => setDeleteIndex(null)}>
                  বাতিল
                </Button>
                <Button variant="danger" size="sm" onClick={confirmDeleteMethod}>
                  মুছে ফেলুন
                </Button>
              </div>
            </div>
          </div>
        )}
      </SafeModalPortal>
    </div>
  );
};

export default WebsiteSettingsPaymentTab;
