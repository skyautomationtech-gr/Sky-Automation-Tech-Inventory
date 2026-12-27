import React, { useEffect, useState } from 'react';
import { ExternalLink, FileImage, Loader2 } from 'lucide-react';
import type { FinLedgerEntry, FinReceiptAttachment } from '../../types';
import { getFinReceiptAttachment } from '../../finance/finDb';
import { isSafeImageSrc } from '../../utils/productImageUpload';
import { Button, Modal } from '../../design-system';

interface FinReceiptModalProps {
  entry: FinLedgerEntry | null;
  onClose: () => void;
}

export const FinReceiptModal: React.FC<FinReceiptModalProps> = ({ entry, onClose }) => {
  const [loading, setLoading] = useState(false);
  const [attachment, setAttachment] = useState<FinReceiptAttachment | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!entry) {
      setAttachment(null);
      setErrorMsg(null);
      return;
    }

    if (entry.receiptUrl && isSafeImageSrc(entry.receiptUrl)) {
      setAttachment({
        id: entry.id,
        entryId: entry.id,
        url: entry.receiptUrl,
        uploadedAt: entry.createdAt,
        uploadedBy: entry.createdBy,
      });
      setLoading(false);
      setErrorMsg(null);
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    getFinReceiptAttachment(entry.id)
      .then((res) => {
        if (!active) return;
        setAttachment(res);
      })
      .catch((err: any) => {
        if (!active) return;
        setErrorMsg(err?.message || 'রসিদের ছবি লোড করা যায়নি।');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [entry]);

  const resolvedUrl = attachment?.url && isSafeImageSrc(attachment.url) ? attachment.url : null;

  return (
    <Modal
      isOpen={Boolean(entry)}
      onClose={onClose}
      title="রসিদের ছবি"
      subtitle={entry ? `${entry.category || entry.type} · ${entry.date}` : undefined}
      size="md"
    >
      <div className="space-y-3">
        {entry && (
          <div className="text-xs text-[var(--color-text-secondary)] font-medium">
            {entry.description}
          </div>
        )}

        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-[var(--color-text-muted)]">
            <Loader2 size={20} className="animate-spin text-gold-400" />
            <span>রসিদের ছবি লোড হচ্ছে...</span>
          </div>
        ) : errorMsg ? (
          <div className="p-3 rounded-xl bg-[var(--color-danger-bg)] border border-[var(--color-danger-border)] text-xs text-[var(--color-danger-text)]">
            {errorMsg}
          </div>
        ) : resolvedUrl ? (
          <div className="space-y-2">
            <div className="rounded-xl border border-[var(--color-border-primary)] bg-dark-bg overflow-hidden flex items-center justify-center max-h-[60vh]">
              <img
                src={resolvedUrl}
                alt={attachment?.fileName || 'লেনদেনের রসিদ'}
                className="max-h-[60vh] w-auto object-contain"
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--color-text-muted)]">
              <span className="truncate">{attachment?.fileName || 'সংযুক্ত রসিদ'}</span>
              <a
                href={resolvedUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 min-h-[40px] px-2 font-semibold text-gold-400 hover:underline shrink-0 rounded-lg focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-gold-500"
              >
                <ExternalLink size={12} />
                <span>মূল ছবি দেখুন</span>
              </a>
            </div>
          </div>
        ) : (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-[var(--color-text-muted)] text-center">
            <FileImage size={22} className="text-[var(--color-text-muted)]" />
            <span>রসিদটি এখনো আপলোড হচ্ছে অথবা এই এন্ট্রির জন্য কোনো ছবি সংরক্ষিত নেই।</span>
          </div>
        )}

        <div className="pt-2 flex justify-end border-t border-[var(--color-border-subtle)]">
          <Button variant="secondary" size="md" onClick={onClose} className="min-h-[40px]">
            বন্ধ করুন
          </Button>
        </div>
      </div>
    </Modal>
  );
};
