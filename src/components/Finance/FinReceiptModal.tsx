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
        setErrorMsg(err?.message || 'Could not load receipt attachment.');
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
      title="Receipt Photo"
      subtitle={entry ? `${entry.category || entry.type} · ${entry.date}` : undefined}
      size="md"
    >
      <div className="space-y-3">
        {entry && (
          <div className="text-xs text-slate-600 dark:text-slate-300 font-medium">
            {entry.description}
          </div>
        )}

        {loading ? (
          <div className="py-12 flex flex-col items-center justify-center gap-2 text-xs text-slate-500">
            <Loader2 size={20} className="animate-spin text-[#D4AF37]" />
            <span>Loading receipt photo...</span>
          </div>
        ) : errorMsg ? (
          <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
            {errorMsg}
          </div>
        ) : resolvedUrl ? (
          <div className="space-y-2">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 overflow-hidden flex items-center justify-center max-h-[60vh]">
              <img
                src={resolvedUrl}
                alt={attachment?.fileName || 'Transaction receipt'}
                className="max-h-[60vh] w-auto object-contain"
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="truncate">{attachment?.fileName || 'Attached receipt'}</span>
              <a
                href={resolvedUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 font-semibold text-slate-700 dark:text-[#E2C255] hover:underline shrink-0"
              >
                <ExternalLink size={12} />
                <span>Open Full Image</span>
              </a>
            </div>
          </div>
        ) : (
          <div className="py-10 flex flex-col items-center justify-center gap-2 text-xs text-slate-500 dark:text-slate-400">
            <FileImage size={22} className="text-slate-400" />
            <span>Receipt is still uploading or no image URL is stored for this entry.</span>
          </div>
        )}

        <div className="pt-2 flex justify-end border-t border-slate-100 dark:border-slate-800">
          <Button variant="secondary" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    </Modal>
  );
};
