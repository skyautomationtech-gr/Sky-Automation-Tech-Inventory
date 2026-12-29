import React, { useMemo, useRef, useState } from 'react';
import SafeModalPortal from '../SafeModalPortal';
import {
  AlertCircle,
  Calendar,
  Camera,
  Link2,
  Loader2,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { HrStaffProfile, HrStaffStatus, UserProfile } from '../../types';
import {
  HR_STATUS_OPTIONS,
  calculateContractMonths,
  calculateTenureLabel,
  type HrStaffWriteInput,
  validateHrStaffInput,
} from '../../hr/hrCalculations';
import { getDhakaIsoDate } from '../../utils/dhakaDate';
import { uploadImage, validateImageUploadFile } from '../../utils/mediaUpload';
import { imgUrl } from '../../utils/imgUrl';
import { localStore } from '../../firebase/sessionProfile';
import { getAllUsers } from '../../firebase/db';
import { getInitials } from './HrProfileDetailModal';

interface HrStaffFormModalProps {
  mode: 'create' | 'edit';
  initialProfile?: HrStaffProfile | null;
  existingList: HrStaffProfile[];
  onClose: () => void;
  onSubmit: (input: HrStaffWriteInput, editingId?: string) => Promise<void>;
}

function addMonthsToIso(isoDate: string, months: number): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return isoDate;
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, d));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export const HrStaffFormModal: React.FC<HrStaffFormModalProps> = ({
  mode,
  initialProfile,
  existingList,
  onClose,
  onSubmit,
}) => {
  const todayIso = getDhakaIsoDate();
  const isEdit = mode === 'edit' && Boolean(initialProfile);

  const [fullName, setFullName] = useState(initialProfile?.fullName || '');
  const [photoUrl, setPhotoUrl] = useState(initialProfile?.photoUrl || '');
  const [phone, setPhone] = useState(initialProfile?.phone || '');
  const [email, setEmail] = useState(initialProfile?.email || '');
  const [emergencyContactName, setEmergencyContactName] = useState(
    initialProfile?.emergencyContactName || ''
  );
  const [emergencyContactPhone, setEmergencyContactPhone] = useState(
    initialProfile?.emergencyContactPhone || ''
  );
  const [joiningDate, setJoiningDate] = useState(initialProfile?.joiningDate || todayIso);
  const [contractStartDate, setContractStartDate] = useState(
    initialProfile?.contractStartDate || todayIso
  );
  const [contractEndDate, setContractEndDate] = useState(
    initialProfile?.contractEndDate || addMonthsToIso(todayIso, 12)
  );
  const [status, setStatus] = useState<HrStaffStatus>(initialProfile?.status || 'Active');
  const [linkedUserUid, setLinkedUserUid] = useState(initialProfile?.linkedUserUid || '');
  const [linkedUserName, setLinkedUserName] = useState(initialProfile?.linkedUserName || '');

  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [uploadPct, setUploadPct] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  // Optional app-user list loaded strictly on demand or from existing cache (0 reads on open)
  const [cachedUsers, setCachedUsers] = useState<UserProfile[]>(
    () => localStore.get<UserProfile[]>('all_users') || []
  );
  const [loadingUsers, setLoadingUsers] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const contractMonths = useMemo(
    () => calculateContractMonths(contractStartDate, contractEndDate),
    [contractStartDate, contractEndDate]
  );

  const tenurePreview = useMemo(
    () => calculateTenureLabel(joiningDate, todayIso),
    [joiningDate, todayIso]
  );

  const contractWillShowExpired = useMemo(
    () => status === 'Active' && Boolean(contractEndDate) && contractEndDate < todayIso,
    [status, contractEndDate, todayIso]
  );

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const validationErr = validateImageUploadFile(file);
    if (validationErr) {
      setError(validationErr);
      return;
    }

    setError('');
    setUploadingPhoto(true);
    setUploadPct(5);
    try {
      const uploadedUrl = await uploadImage(file, '/profiles', {
        onProgress: (pct) => setUploadPct(pct),
      });
      setPhotoUrl(uploadedUrl);
    } catch (err: any) {
      setError(err?.message || 'Failed to upload photo to ImageKit.');
    } finally {
      setUploadingPhoto(false);
      setUploadPct(0);
    }
  };

  const handleLoadAppUsers = async () => {
    setLoadingUsers(true);
    setError('');
    try {
      const list = await getAllUsers();
      setCachedUsers(list || []);
    } catch (err: any) {
      setError(err?.message || 'Could not load app user directory.');
    } finally {
      setLoadingUsers(false);
    }
  };

  const handleLinkedUserChange = (uid: string) => {
    setLinkedUserUid(uid);
    if (!uid) {
      setLinkedUserName('');
      return;
    }
    const found = cachedUsers.find((u) => u.id === uid);
    setLinkedUserName(found ? found.name || found.email || uid : uid);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (uploadingPhoto || saving) return;

    const input: HrStaffWriteInput = {
      fullName: fullName.trim(),
      photoUrl: photoUrl.trim() || undefined,
      phone: phone.trim(),
      email: email.trim() || undefined,
      emergencyContactName: emergencyContactName.trim() || undefined,
      emergencyContactPhone: emergencyContactPhone.trim() || undefined,
      joiningDate: joiningDate.trim(),
      contractStartDate: contractStartDate.trim(),
      contractEndDate: contractEndDate.trim(),
      status,
      linkedUserUid: linkedUserUid.trim() || undefined,
      linkedUserName: linkedUserName.trim() || undefined,
    };

    const check = validateHrStaffInput(input as HrStaffWriteInput & Record<string, unknown>, existingList, initialProfile?.id);
    if (!check.valid) {
      setError(check.message);
      return;
    }

    setError('');
    setSaving(true);
    try {
      await onSubmit(input, initialProfile?.id);
    } catch (err: any) {
      setError(err?.message || 'Failed to save HR profile.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <SafeModalPortal isOpen onClose={onClose} disableClose={saving}>
    <div
      className="fixed inset-0 z-50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
      style={{ backgroundColor: 'var(--color-overlay)' }}
      onClick={() => { if (!saving) onClose(); }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="hr-form-modal-title"
    >
      <div
        className="sm-glass-card sm-modal-enter w-full sm:max-w-2xl rounded-t-3xl sm:rounded-2xl shadow-2xl overflow-hidden max-h-[92vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className="px-5 py-4 border-b flex items-center justify-between gap-3"
          style={{
            borderColor: 'var(--color-border-subtle)',
            backgroundColor: 'var(--color-surface-card)',
          }}
        >
          <div>
            <h2
              id="hr-form-modal-title"
              className="text-base font-extrabold"
              style={{ color: 'var(--color-text-primary)' }}
            >
              {isEdit ? `Edit HR Profile · ${initialProfile?.hrId}` : 'Add New HR Profile'}
            </h2>
            <p className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
              {isEdit
                ? 'Update profile, contract timeline, or employment status.'
                : 'Assigns the next HR-0001 sequence ID automatically on save.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close form"
            className="p-2 rounded-xl transition cursor-pointer"
            style={{ color: 'var(--color-text-muted)' }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Form */}
        <form onSubmit={handleSave} className="flex-1 overflow-y-auto p-5 space-y-5">
          {error && (
            <div
              className="rounded-xl border px-3.5 py-2.5 flex items-start gap-2 text-xs"
              style={{
                backgroundColor: 'var(--color-danger-bg)',
                borderColor: 'var(--color-danger-border)',
                color: 'var(--color-danger-text)',
              }}
            >
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {/* Photo Row (ImageKit via uploadImage) */}
          <div className="cs-sub-surface flex flex-wrap items-center gap-4 p-3.5 rounded-xl">
            <div
              className="w-16 h-16 rounded-2xl overflow-hidden border flex items-center justify-center font-bold text-lg shrink-0"
              style={{
                backgroundColor: 'var(--color-surface-muted)',
                borderColor: 'var(--color-border-primary)',
                color: 'var(--color-gold-accent)',
              }}
            >
              {photoUrl ? (
                <img
                  src={imgUrl(photoUrl, 'thumb')}
                  alt={fullName || 'HR staff'}
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              ) : (
                <span>{fullName.trim() ? getInitials(fullName) : <Camera size={22} />}</span>
              )}
            </div>
            <div className="flex-1 min-w-[200px] space-y-1.5">
              <p className="text-xs font-bold" style={{ color: 'var(--color-text-primary)' }}>
                Staff Portrait Photo
              </p>
              <p className="text-[11px]" style={{ color: 'var(--color-text-muted)' }}>
                Uploaded securely via ImageKit (JPG, PNG, WebP up to 8 MB).
              </p>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif,image/heic"
                  onChange={handlePhotoSelect}
                  className="hidden"
                />
                <button
                  type="button"
                  disabled={uploadingPhoto}
                  onClick={() => fileInputRef.current?.click()}
                  className="cs-btn-secondary min-h-[32px] px-3 py-1.5 text-xs"
                >
                  {uploadingPhoto ? (
                    <>
                      <Loader2 size={13} className="animate-spin" />
                      <span>Uploading {uploadPct}%</span>
                    </>
                  ) : (
                    <>
                      <Upload size={13} />
                      <span>{photoUrl ? 'Replace Photo' : 'Upload Photo'}</span>
                    </>
                  )}
                </button>
                {photoUrl && !uploadingPhoto && (
                  <button
                    type="button"
                    onClick={() => setPhotoUrl('')}
                    className="cs-btn-danger min-h-[32px] px-2.5 py-1.5 text-xs"
                  >
                    <Trash2 size={13} />
                    <span>Remove</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Core Identity */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div className="sm:col-span-2">
              <label className="cs-label">
                Full Name <span style={{ color: 'var(--color-danger-text)' }}>*</span>
              </label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="e.g. Ayesha Rahman"
                className="cs-input"
              />
            </div>

            <div>
              <label className="cs-label">
                Phone Number (Unique) <span style={{ color: 'var(--color-danger-text)' }}>*</span>
              </label>
              <input
                type="tel"
                required
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="01XXXXXXXXX"
                className="cs-input font-mono tabular-nums"
              />
            </div>

            <div>
              <label className="cs-label">Email Address</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="staff@company.com"
                className="cs-input"
              />
            </div>

            <div>
              <label className="cs-label">Emergency Contact Name</label>
              <input
                type="text"
                value={emergencyContactName}
                onChange={(e) => setEmergencyContactName(e.target.value)}
                placeholder="Contact person"
                className="cs-input"
              />
            </div>

            <div>
              <label className="cs-label">Emergency Contact Phone</label>
              <input
                type="tel"
                value={emergencyContactPhone}
                onChange={(e) => setEmergencyContactPhone(e.target.value)}
                placeholder="01XXXXXXXXX"
                className="cs-input font-mono tabular-nums"
              />
            </div>
          </div>

          {/* Joining, Contract & Status */}
          <div className="cs-sub-surface rounded-xl p-4 space-y-3.5">
            <div className="flex items-center justify-between gap-2">
              <div
                className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider"
                style={{ color: 'var(--color-text-primary)' }}
              >
                <Calendar size={14} style={{ color: 'var(--color-gold-accent)' }} />
                <span>Dates &amp; Contract Duration</span>
              </div>
              <span className="text-[11px] font-mono tabular-nums" style={{ color: 'var(--color-text-muted)' }}>
                Tenure preview: <strong style={{ color: 'var(--color-text-primary)' }}>{tenurePreview}</strong>
              </span>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <div>
                <label className="cs-label">
                  Joining Date <span style={{ color: 'var(--color-danger-text)' }}>*</span>
                </label>
                <input
                  type="date"
                  required
                  value={joiningDate}
                  onChange={(e) => setJoiningDate(e.target.value)}
                  className="cs-input font-mono tabular-nums"
                />
              </div>

              <div>
                <label className="cs-label">
                  Employment Status <span style={{ color: 'var(--color-danger-text)' }}>*</span>
                </label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as HrStaffStatus)}
                  className="cs-input font-semibold"
                >
                  {HR_STATUS_OPTIONS.map((opt) => (
                    <option key={opt} value={opt}>
                      {opt}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="cs-label">
                  Contract Start Date <span style={{ color: 'var(--color-danger-text)' }}>*</span>
                </label>
                <input
                  type="date"
                  required
                  value={contractStartDate}
                  onChange={(e) => setContractStartDate(e.target.value)}
                  className="cs-input font-mono tabular-nums"
                />
              </div>

              <div>
                <label className="cs-label">
                  Contract End Date <span style={{ color: 'var(--color-danger-text)' }}>*</span>
                </label>
                <input
                  type="date"
                  required
                  value={contractEndDate}
                  onChange={(e) => setContractEndDate(e.target.value)}
                  className="cs-input font-mono tabular-nums"
                />
              </div>

              <div
                className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2 text-xs"
                style={{
                  backgroundColor: 'var(--color-surface-card)',
                  borderColor: 'var(--color-border-subtle)',
                }}
              >
                <span style={{ color: 'var(--color-text-muted)' }}>
                  Contract Duration (auto-calculated):{' '}
                  <strong className="font-mono tabular-nums" style={{ color: 'var(--color-text-primary)' }}>
                    {contractMonths > 0
                      ? `${contractMonths} ${contractMonths === 1 ? 'month' : 'months'}`
                      : 'End date must be after start date'}
                  </strong>
                </span>
                {contractWillShowExpired && (
                  <span className="font-semibold" style={{ color: 'var(--color-danger-text)' }}>
                    End date is past — displayed as Contract Expired
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Optional Link to Existing App User */}
          <div className="cs-sub-surface rounded-xl p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div
                className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider"
                style={{ color: 'var(--color-text-primary)' }}
              >
                <Link2 size={14} style={{ color: 'var(--color-gold-accent)' }} />
                <span>Link Existing App User (Optional)</span>
              </div>
              {cachedUsers.length === 0 && (
                <button
                  type="button"
                  disabled={loadingUsers}
                  onClick={handleLoadAppUsers}
                  className="text-[11px] font-semibold hover:underline cursor-pointer disabled:opacity-50"
                  style={{ color: 'var(--color-gold-accent)' }}
                >
                  {loadingUsers ? 'Loading app users...' : 'Load App Users'}
                </button>
              )}
            </div>

            <select
              value={linkedUserUid}
              onChange={(e) => handleLinkedUserChange(e.target.value)}
              className="cs-input text-xs"
            >
              <option value="">No linked app user</option>
              {linkedUserUid && !cachedUsers.some((u) => u.id === linkedUserUid) && (
                <option value={linkedUserUid}>{linkedUserName || linkedUserUid}</option>
              )}
              {cachedUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.role} · {u.email})
                </option>
              ))}
            </select>
            <p className="text-[11px]" style={{ color: 'var(--color-text-muted)' }}>
              Links for reference only. Does not create login accounts or store sensitive payroll data.
            </p>
          </div>

          {/* Footer */}
          <div
            className="pt-3 border-t flex items-center justify-end gap-2.5"
            style={{ borderColor: 'var(--color-border-subtle)' }}
          >
            <button type="button" onClick={onClose} disabled={saving} className="cs-btn-secondary">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving || uploadingPhoto}
              className="cs-btn-primary"
            >
              {saving && <Loader2 size={14} className="animate-spin" />}
              <span>{saving ? 'Saving...' : isEdit ? 'Save Changes' : 'Save HR Profile'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
    </SafeModalPortal>
  );
};
