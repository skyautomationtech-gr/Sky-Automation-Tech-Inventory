import React, { useState } from 'react';
import {
  MessageSquare,
  Download,
  Save,
  RotateCcw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Sparkles,
} from 'lucide-react';
import {
  ORDER_MESSAGE_PLACEHOLDERS,
  cloneDefaultOrderMessageTemplates,
  loadStaffOrderMessageConfig,
  saveStaffOrderMessageConfig,
  type StaffOrderMessageTemplates,
} from '../utils/staffConfig';

interface ViewerOrderMessageEditorProps {
  isSuperAdmin: boolean;
  actorUid?: string;
}

const TEMPLATE_SECTIONS: Array<{
  key: keyof StaffOrderMessageTemplates;
  title: string;
  subtitle: string;
}> = [
  {
    key: 'orderSubmitted',
    title: 'অর্ডার জমার বার্তা',
    subtitle: 'Order submitted (draft/pending)',
  },
  {
    key: 'orderConfirmed',
    title: 'কনফার্ম বার্তা',
    subtitle: 'Order confirmed',
  },
  {
    key: 'orderRejected',
    title: 'রিজেক্ট বার্তা',
    subtitle: 'Order rejected',
  },
];

/**
 * Super Admin only editor for `staff_config/orderMessage`.
 * Performs ZERO Firestore reads on mount — loads strictly on button click.
 */
export function ViewerOrderMessageEditor({
  isSuperAdmin,
  actorUid,
}: ViewerOrderMessageEditorProps) {
  const [loaded, setLoaded] = useState(false);
  const [docExists, setDocExists] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [templates, setTemplates] = useState<StaffOrderMessageTemplates>(() =>
    cloneDefaultOrderMessageTemplates()
  );
  const [statusMsg, setStatusMsg] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  if (!isSuperAdmin) return null;

  const handleLoad = async (createIfMissing = false) => {
    setLoading(true);
    setStatusMsg(null);
    try {
      const res = await loadStaffOrderMessageConfig({ createIfMissing, actorUid });
      setTemplates(res.config.templates);
      setDocExists(res.exists);
      setLoaded(true);
      if (res.createdDefaults) {
        setStatusMsg({
          type: 'success',
          text: 'ডিফল্ট টেমপ্লেট staff_config/orderMessage-এ তৈরি হয়েছে।',
        });
      } else if (!res.exists) {
        setStatusMsg({
          type: 'success',
          text: 'ডকুমেন্ট এখনো তৈরি হয়নি। নিচে ডিফল্ট প্রিভিউ দেখাচ্ছে — চাইলে তৈরি বা সেভ করুন।',
        });
      }
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'টেমপ্লেট লোড করা যায়নি (rules চেক করুন)।',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      await saveStaffOrderMessageConfig(templates, actorUid);
      setDocExists(true);
      setStatusMsg({
        type: 'success',
        text: 'Viewer মেসেজ টেমপ্লেট সফলভাবে সেভ হয়েছে।',
      });
    } catch (err: any) {
      setStatusMsg({
        type: 'error',
        text: err?.message || 'সেভ করা যায়নি (rules চেক করুন)।',
      });
    } finally {
      setSaving(false);
    }
  };

  const updateField = (
    key: keyof StaffOrderMessageTemplates,
    lang: 'bn' | 'en',
    value: string
  ) => {
    setTemplates((prev) => ({
      ...prev,
      [key]: {
        ...prev[key],
        [lang]: value,
      },
    }));
  };

  return (
    <div className="cs-glass-card rounded-2xl p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <MessageSquare size={16} style={{ color: 'var(--color-gold-accent)' }} />
            <h4 className="cs-label mb-0">Viewer মেসেজ টেমপ্লেট</h4>
          </div>
          <p className="cs-help mt-1">
            মোবাইল সেলস অ্যাপের অর্ডার বার্তা (<span className="font-mono">staff_config/orderMessage</span>)। পেজ লোডে ০ রিড — শুধু বাটনে ক্লিক করলে লোড হবে।
          </p>
          <p className="cs-help mt-1">
            Placeholders:{' '}
            <span className="font-mono" style={{ color: 'var(--color-text-secondary)' }}>
              {ORDER_MESSAGE_PLACEHOLDERS.join(' · ')}
            </span>
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={loading || saving}
            onClick={() => handleLoad(false)}
            className="cs-btn-secondary inline-flex items-center gap-1.5 text-xs"
          >
            {loading ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
            <span>{loaded ? 'পুনরায় লোড (১ রিড)' : 'টেমপ্লেট লোড করুন (১ রিড)'}</span>
          </button>
          {loaded && !docExists && (
            <button
              type="button"
              disabled={loading || saving}
              onClick={() => handleLoad(true)}
              className="cs-btn-primary inline-flex items-center gap-1.5 text-xs"
            >
              <Sparkles size={13} />
              <span>ডিফল্ট টেমপ্লেট তৈরি করুন</span>
            </button>
          )}
        </div>
      </div>

      {statusMsg && (
        <div
          className="rounded-xl p-3 border text-xs font-semibold flex items-start gap-2"
          style={{
            backgroundColor:
              statusMsg.type === 'success' ? 'var(--color-success-bg)' : 'var(--color-danger-bg)',
            borderColor:
              statusMsg.type === 'success' ? 'var(--color-success-border)' : 'var(--color-danger-border)',
            color:
              statusMsg.type === 'success' ? 'var(--color-success-text)' : 'var(--color-danger-text)',
          }}
        >
          {statusMsg.type === 'success' ? (
            <CheckCircle2 size={15} className="shrink-0 mt-0.5" />
          ) : (
            <AlertCircle size={15} className="shrink-0 mt-0.5" />
          )}
          <span>{statusMsg.text}</span>
        </div>
      )}

      {loaded && (
        <div className="space-y-4">
          {TEMPLATE_SECTIONS.map((sec) => (
            <div
              key={sec.key}
              className="rounded-xl p-3.5 border space-y-2.5"
              style={{
                backgroundColor: 'var(--color-surface-muted)',
                borderColor: 'var(--color-border-primary)',
              }}
            >
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h5 className="text-xs font-bold" style={{ color: 'var(--color-text-primary)' }}>
                    {sec.title}
                  </h5>
                  <p className="text-[11px]" style={{ color: 'var(--color-text-muted)' }}>
                    {sec.subtitle}
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                <div>
                  <label
                    className="block text-[11px] font-semibold mb-1"
                    style={{ color: 'var(--color-text-secondary)' }}
                    htmlFor={`viewer-tpl-${sec.key}-bn`}
                  >
                    বাংলা বার্তা
                  </label>
                  <textarea
                    id={`viewer-tpl-${sec.key}-bn`}
                    rows={3}
                    value={templates[sec.key].bn}
                    onChange={(e) => updateField(sec.key, 'bn', e.target.value)}
                    className="cs-input text-xs"
                  />
                </div>
                <div>
                  <label
                    className="block text-[11px] font-semibold mb-1"
                    style={{ color: 'var(--color-text-secondary)' }}
                    htmlFor={`viewer-tpl-${sec.key}-en`}
                  >
                    English Message
                  </label>
                  <textarea
                    id={`viewer-tpl-${sec.key}-en`}
                    rows={3}
                    value={templates[sec.key].en}
                    onChange={(e) => updateField(sec.key, 'en', e.target.value)}
                    className="cs-input text-xs"
                  />
                </div>
              </div>
            </div>
          ))}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={() => setTemplates(cloneDefaultOrderMessageTemplates())}
              className="inline-flex items-center gap-1.5 text-xs font-semibold hover:underline cursor-pointer"
              style={{ color: 'var(--color-gold-accent)' }}
            >
              <RotateCcw size={12} />
              ডিফল্ট ড্রাফটে রিসেট করুন
            </button>
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="cs-btn-primary inline-flex items-center gap-1.5 text-xs"
            >
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              <span>{saving ? 'সেভ হচ্ছে...' : 'টেমপ্লেট সেভ করুন'}</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
