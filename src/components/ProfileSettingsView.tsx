import React, { useState, useEffect, useRef } from 'react';
import { 
  User, Mail, Phone, Lock, Camera, Save, Calendar, MapPin, 
  UserCheck, AlertCircle, Shield, Bell, Clock, Monitor, 
  Smartphone, ChevronRight, CheckCircle2, Trash2, X, RefreshCw,
  Briefcase
} from 'lucide-react';
import { UserProfile } from '../types';
import { formatBrandBadgeMeta, getUserAllowedSubBrandIds, isLegacySatCode } from '../utils/subBrands';
import { 
  Button, Input, Textarea, ToggleSwitch, Select, SelectOption, 
  Card, Badge, useDialog, useToast, ThemeToggle, DataTable 
} from '../design-system';
import {
  updateUserProfile, getLoginHistory, revokeAllSessions,
  sanitizeData
} from '../firebase/db';
import { isBreakerOrQuotaStopError } from '../firebase/meteredFirestore';
import { auth } from '../firebase/config';
import {
  deleteMediaObject,
  formatBytesCompact,
  uploadImage,
  validateImageUploadFile,
} from '../utils/mediaUpload';
import { imgUrl } from '../utils/imgUrl';
import {
  updatePassword, EmailAuthProvider, reauthenticateWithCredential
} from 'firebase/auth';

const DEFAULT_NOTIFICATION_PREFS = {
  orderUpdates: true,
  lowStockAlerts: true,
  pendingApprovals: true,
  duePaymentReminders: true,
  systemAnnouncements: true,
};

interface ProfileSettingsViewProps {
  user: UserProfile;
  onRefreshUser: (patch?: Partial<UserProfile>) => Promise<void> | void;
}

type TabType = 'personal' | 'employment' | 'security' | 'account' | 'notifications';

export default function ProfileSettingsView({ user, onRefreshUser }: ProfileSettingsViewProps) {
  const { success: toastSuccess, error: toastError } = useToast();
  const dialog = useDialog();
  const [activeTab, setActiveTab] = useState<TabType>('personal');
  const [isSaving, setIsSaving] = useState(false);
  const [isDirty, setIsDirty] = useState(false);

  // Personal Info State
  const [name, setName] = useState(user.name || '');
  const [phone, setPhone] = useState(user.phone || '');
  const [address, setAddress] = useState(user.address || '');
  const [dob, setDob] = useState(user.dob || '');
  const [gender, setGender] = useState(user.gender || '');
  const [photoUrl, setPhotoUrl] = useState(user.photoUrl || '');
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [photoProgress, setPhotoProgress] = useState(0);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [pendingPhotoFile, setPendingPhotoFile] = useState<File | null>(null);
  const photoAbortRef = useRef<AbortController | null>(null);
  const previewBlobRef = useRef<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    return () => {
      photoAbortRef.current?.abort();
      if (previewBlobRef.current) {
        URL.revokeObjectURL(previewBlobRef.current);
      }
    };
  }, []);

  // Security State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [twoFactorEnabled, setTwoFactorEnabled] = useState(user.twoFactorEnabled || false);
  const [loginHistory, setLoginHistory] = useState<any[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  // Notifications State
  const [notifPrefs, setNotifPrefs] = useState(() => ({
    ...DEFAULT_NOTIFICATION_PREFS,
    ...(user.notificationPrefs || {}),
  }));

  // Track changes (pure UI check; never triggers any Firestore write)
  useEffect(() => {
    const baselineNotifPrefs = {
      ...DEFAULT_NOTIFICATION_PREFS,
      ...(user.notificationPrefs || {}),
    };
    const notifChanged = (Object.keys(DEFAULT_NOTIFICATION_PREFS) as Array<keyof typeof DEFAULT_NOTIFICATION_PREFS>).some(
      (k) => Boolean((notifPrefs as any)[k]) !== Boolean((baselineNotifPrefs as any)[k])
    );
    const hasChanges =
      name !== (user.name || '') ||
      phone !== (user.phone || '') ||
      address !== (user.address || '') ||
      dob !== (user.dob || '') ||
      gender !== (user.gender || '') ||
      twoFactorEnabled !== (user.twoFactorEnabled || false) ||
      notifChanged;

    setIsDirty(hasChanges);
  }, [name, phone, address, dob, gender, twoFactorEnabled, notifPrefs, user]);

  // Load login history when security tab is active
  useEffect(() => {
    if (activeTab === 'security') {
      fetchLoginHistory();
    }
  }, [activeTab]);

  const fetchLoginHistory = async () => {
    setLoadingHistory(true);
    try {
      const history = await getLoginHistory(user.id);
      setLoginHistory(history);
    } catch (err) {
      console.error('Failed to load login history', err);
    } finally {
      setLoadingHistory(false);
    }
  };

  const runPhotoUpload = async (file: File) => {
    photoAbortRef.current?.abort();
    const controller = new AbortController();
    photoAbortRef.current = controller;

    if (previewBlobRef.current) {
      URL.revokeObjectURL(previewBlobRef.current);
    }
    const blobUrl = URL.createObjectURL(file);
    previewBlobRef.current = blobUrl;
    setPhotoUrl(blobUrl);
    setPendingPhotoFile(file);
    setUploadingPhoto(true);
    setPhotoProgress(5);
    setPhotoError(null);

    try {
      let compressedSizeBytes: number | undefined;
      const uploadedUrl = await uploadImage(file, '/profiles', {
        signal: controller.signal,
        onMeta: (meta) => {
          compressedSizeBytes = meta.sizeBytes;
        },
        onProgress: (pct) => {
          if (!controller.signal.aborted) setPhotoProgress(pct);
        },
      });
      if (controller.signal.aborted) {
        return;
      }

      const photoPatch: Partial<UserProfile> = { photoUrl: uploadedUrl };
      await updateUserProfile(user.id, photoPatch);
      if (previewBlobRef.current === blobUrl) {
        URL.revokeObjectURL(blobUrl);
        previewBlobRef.current = null;
      }
      setPhotoUrl(uploadedUrl);
      setPendingPhotoFile(null);
      setPhotoProgress(100);
      await onRefreshUser(photoPatch);
      toastSuccess(
        compressedSizeBytes
          ? `Profile photo updated (${formatBytesCompact(compressedSizeBytes)})!`
          : 'Profile photo updated!'
      );
    } catch (err: any) {
      if (controller.signal.aborted || err?.code === 'storage/canceled') return;
      const isHiddenStop = isBreakerOrQuotaStopError(err) && user.role !== 'superadmin';
      const code = err?.code || 'upload-failed';
      const msg = isHiddenStop
        ? 'Action temporarily paused. Please wait a moment and try again.'
        : err?.message || 'Failed to upload photo';
      console.error('Photo upload failed:', code, err);
      setPhotoError(isHiddenStop ? msg : `${code}: ${msg}`);
      toastError(isHiddenStop ? msg : `Photo upload failed (${code}): ${msg}`);
    } finally {
      if (photoAbortRef.current === controller) {
        photoAbortRef.current = null;
      }
      setUploadingPhoto(false);
    }
  };

  const handlePhotoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const err = validateImageUploadFile(file);
    if (err) {
      toastError(err);
      return;
    }
    void runPhotoUpload(file);
  };

  const handleUpdateProfile = async () => {
    if (!isDirty) return;
    setIsSaving(true);
    try {
      const updatedData: Partial<UserProfile> = {
        name,
        phone,
        address,
        dob,
        gender,
        twoFactorEnabled,
        notificationPrefs: notifPrefs
      };
      
      await updateUserProfile(user.id, updatedData);
      await onRefreshUser(updatedData);
      toastSuccess('Profile updated successfully!');
      setIsDirty(false);
    } catch (err: any) {
      console.error('Update profile failed:', err);
      const msg =
        isBreakerOrQuotaStopError(err) && user.role !== 'superadmin'
          ? 'Action temporarily paused. Please wait a moment and try again.'
          : err.message || 'Failed to update profile';
      toastError(msg);
    } finally {
      setIsSaving(false);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword !== confirmPassword) {
      toastError('New passwords do not match');
      return;
    }

    if (newPassword.length < 6) {
      toastError('Password must be at least 6 characters');
      return;
    }

    setIsSaving(true);
    try {
      const currentUser = auth.currentUser;
      if (!currentUser || !currentUser.email) throw new Error('User not found');

      const credential = EmailAuthProvider.credential(currentUser.email, currentPassword);
      await reauthenticateWithCredential(currentUser, credential);
      await updatePassword(currentUser, newPassword);
      
      toastSuccess('Password changed successfully!');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (err: any) {
      console.error('Password change failed:', err);
      toastError(err.message || 'Failed to change password. Ensure current password is correct.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleRevokeSessions = async () => {
    const ok = await dialog.confirm({
      title: 'Sign Out Other Devices',
      message: 'Sign out from all other devices? You will stay signed in on this one.',
      confirmLabel: 'Sign Out Other Devices',
      tone: 'warning',
    });
    if (!ok) return;
    
    setIsSaving(true);
    try {
      await revokeAllSessions(user.id);
      toastSuccess('All other sessions have been revoked.');
    } catch (err: any) {
      const msg =
        isBreakerOrQuotaStopError(err) && user.role !== 'superadmin'
          ? 'Action temporarily paused. Please wait a moment and try again.'
          : err.message || 'Failed to revoke sessions';
      toastError(msg);
    } finally {
      setIsSaving(false);
    }
  };

  const tabs: { id: TabType, label: string, icon: any }[] = [
    { id: 'personal', label: 'Personal Info', icon: User },
    { id: 'employment', label: 'Employment Info', icon: Briefcase },
    { id: 'security', label: 'Security', icon: Shield },
    { id: 'notifications', label: 'Notifications', icon: Bell },
    { id: 'account', label: 'Account', icon: Lock },
  ];

  return (
    <div className="max-w-6xl mx-auto px-3 sm:px-4 py-6 sm:py-8 sm-page-enter">
      <div className="flex flex-col lg:flex-row gap-6 lg:gap-8">
        {/* Sidebar / Mobile Scrollable Tabs */}
        <div className="lg:w-64 shrink-0 flex lg:flex-col gap-1.5 overflow-x-auto pb-1 lg:pb-0">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => {
                  setActiveTab(tab.id);
                }}
                className="shrink-0 lg:w-full flex items-center gap-3 px-4 py-3 rounded-xl text-sm font-bold transition-all cursor-pointer relative z-20 border"
                style={
                  isActive
                    ? {
                        backgroundColor: 'var(--color-gold-accent)',
                        borderColor: 'var(--color-gold-accent)',
                        color: 'var(--color-gold-text-on-accent)',
                        boxShadow: 'var(--shadow-card)',
                      }
                    : {
                        backgroundColor: 'var(--color-surface-card)',
                        borderColor: 'var(--color-border-subtle)',
                        color: 'var(--color-text-secondary)',
                      }
                }
              >
                <Icon
                  size={17}
                  style={{
                    color: isActive ? 'var(--color-gold-text-on-accent)' : 'var(--color-text-muted)',
                  }}
                />
                <span className="whitespace-nowrap">{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* Content Area */}
        <div className="flex-1 min-w-0 space-y-6">
          <div className="sm-glass-card rounded-2xl p-5 sm:p-6">
            {activeTab === 'personal' && (
              <div className="space-y-8 sm-page-enter">
                <div>
                  <span
                    className="text-[10px] font-mono font-bold uppercase tracking-widest block mb-1"
                    style={{ color: 'var(--color-gold-accent)' }}
                  >
                    OPERATOR PROFILE
                  </span>
                  <h3 className="text-lg font-bold mb-1" style={{ color: 'var(--color-text-primary)' }}>
                    Personal Information
                  </h3>
                  <p className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                    Update your basic profile details and contact information.
                  </p>
                </div>

                {/* Profile Photo */}
                <div
                  className="flex flex-wrap items-center gap-5 sm:gap-6 pb-8 border-b"
                  style={{ borderColor: 'var(--color-border-subtle)' }}
                >
                  <div className="relative group">
                    <div
                      className="w-24 h-24 rounded-3xl border-2 flex items-center justify-center overflow-hidden shadow-sm"
                      style={{
                        backgroundColor: 'var(--color-surface-muted)',
                        borderColor: 'var(--color-border-primary)',
                      }}
                    >
                      {photoUrl ? (
                        <img
                          src={photoUrl.startsWith('blob:') ? photoUrl : imgUrl(photoUrl, 'thumb')}
                          alt={name}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <span
                          className="text-4xl font-black uppercase"
                          style={{ color: 'var(--color-gold-accent)' }}
                        >
                          {name?.charAt(0) || 'U'}
                        </span>
                      )}
                      {uploadingPhoto && (
                        <div
                          className="absolute inset-0 flex items-center justify-center"
                          style={{ backgroundColor: 'var(--color-overlay)' }}
                        >
                          <RefreshCw size={24} className="animate-spin" style={{ color: 'var(--color-gold-accent)' }} />
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      disabled={uploadingPhoto}
                      aria-label="Upload profile photo"
                      className="absolute -bottom-2 -right-2 p-2 rounded-xl shadow-lg border transition-colors cursor-pointer"
                      style={{
                        backgroundColor: 'var(--color-gold-accent)',
                        borderColor: 'var(--color-border-primary)',
                        color: 'var(--color-gold-text-on-accent)',
                      }}
                    >
                      <Camera size={16} />
                    </button>
                    <input
                      type="file"
                      ref={fileInputRef}
                      onChange={handlePhotoUpload}
                      className="hidden"
                      accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
                      onClick={(e) => {
                        (e.target as any).value = null;
                      }}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <h4 className="text-sm font-bold" style={{ color: 'var(--color-text-primary)' }}>
                      Profile Photo
                    </h4>
                    <p className="text-[11px] max-w-[260px]" style={{ color: 'var(--color-text-muted)' }}>
                      JPG, PNG, WebP, GIF, or HEIC up to 8 MB. Auto-compressed before upload.
                    </p>
                    {uploadingPhoto && (
                      <div
                        className="flex items-center gap-2 text-[11px] font-semibold tabular-nums"
                        style={{ color: 'var(--color-gold-accent)' }}
                      >
                        <span>{photoProgress < 18 ? 'Compressing...' : `Uploading ${photoProgress}%`}</span>
                        <div
                          className="w-24 h-1.5 rounded-full overflow-hidden"
                          style={{ backgroundColor: 'var(--color-surface-muted)' }}
                        >
                          <div
                            className="h-full"
                            style={{
                              width: `${Math.max(8, photoProgress)}%`,
                              backgroundColor: 'var(--color-gold-accent)',
                            }}
                          />
                        </div>
                      </div>
                    )}
                    {photoError && (
                      <div
                        className="flex items-center gap-2 text-[11px]"
                        style={{ color: 'var(--color-danger-text)' }}
                      >
                        <span>{photoError}</span>
                        {pendingPhotoFile && (
                          <button
                            type="button"
                            onClick={() => void runPhotoUpload(pendingPhotoFile)}
                            className="px-2 py-0.5 rounded font-bold cursor-pointer border"
                            style={{
                              backgroundColor: 'var(--color-warning-bg)',
                              borderColor: 'var(--color-warning-border)',
                              color: 'var(--color-warning-text)',
                            }}
                          >
                            Retry
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div className="space-y-1.5">
                    <label className="cs-label mb-0">Full Name</label>
                    <div className="relative">
                      <User
                        className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                        size={16}
                        style={{ color: 'var(--color-text-muted)' }}
                      />
                      <Input
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        className="pl-10"
                        placeholder="e.g. Tanvir Ahmed"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="cs-label mb-0">Phone Number</label>
                    <div className="relative">
                      <Phone
                        className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                        size={16}
                        style={{ color: 'var(--color-text-muted)' }}
                      />
                      <Input
                        value={phone}
                        onChange={(e) => setPhone(e.target.value)}
                        className="pl-10 font-mono tabular-nums"
                        placeholder="01XXXXXXXXX"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="cs-label mb-0">Email Address (Read-only)</label>
                    <div className="relative">
                      <Mail
                        className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                        size={16}
                        style={{ color: 'var(--color-text-muted)' }}
                      />
                      <Input value={user.email} disabled className="pl-10 opacity-70" />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="cs-label mb-0">Date of Birth</label>
                    <div className="relative">
                      <Calendar
                        className="absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                        size={16}
                        style={{ color: 'var(--color-text-muted)' }}
                      />
                      <Input
                        type="date"
                        value={dob}
                        onChange={(e) => setDob(e.target.value)}
                        className="pl-10 font-mono tabular-nums"
                      />
                    </div>
                  </div>
                  <div className="space-y-1.5">
                    <label className="cs-label mb-0">Gender</label>
                    <Select
                      value={gender}
                      onChange={(val) => setGender(val)}
                      options={[
                        { value: '', label: 'Select Gender' },
                        { value: 'Male', label: 'Male' },
                        { value: 'Female', label: 'Female' },
                        { value: 'Other', label: 'Other' },
                        { value: 'N/A', label: 'Prefer not to say' },
                      ]}
                    />
                  </div>
                  <div className="md:col-span-2 space-y-1.5">
                    <label className="cs-label mb-0">Present Address</label>
                    <div className="relative">
                      <MapPin
                        className="absolute left-3.5 top-3 pointer-events-none"
                        size={16}
                        style={{ color: 'var(--color-text-muted)' }}
                      />
                      <Textarea
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        className="pl-10 min-h-[100px]"
                        placeholder="Your current location..."
                      />
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'employment' && (
              <div className="space-y-6 sm-page-enter">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-lg font-bold mb-1" style={{ color: 'var(--color-text-primary)' }}>
                      Employment Information
                    </h3>
                    <p className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                      Your role and department details within the organization.
                    </p>
                  </div>
                  <Badge variant="outline" className="flex items-center gap-1.5 py-1 px-3">
                    <Lock size={12} />
                    Managed by Admin
                  </Badge>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  <div className="cs-sub-surface p-4 rounded-xl">
                    <p
                      className="text-[10px] font-bold uppercase tracking-widest mb-1"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      Employee ID
                    </p>
                    <p
                      className="text-sm font-black font-mono tabular-nums"
                      style={{ color: 'var(--color-text-primary)' }}
                    >
                      {user.employeeId || 'N/A'}
                    </p>
                  </div>
                  <div className="cs-sub-surface p-4 rounded-xl">
                    <p
                      className="text-[10px] font-bold uppercase tracking-widest mb-1"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      Department
                    </p>
                    <p className="text-sm font-black" style={{ color: 'var(--color-text-primary)' }}>
                      {user.department || 'N/A'}
                    </p>
                  </div>
                  <div className="cs-sub-surface p-4 rounded-xl">
                    <p
                      className="text-[10px] font-bold uppercase tracking-widest mb-1"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      Designation
                    </p>
                    <p className="text-sm font-black" style={{ color: 'var(--color-text-primary)' }}>
                      {user.designation || 'N/A'}
                    </p>
                  </div>
                  <div className="cs-sub-surface p-4 rounded-xl">
                    <p
                      className="text-[10px] font-bold uppercase tracking-widest mb-1"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      Assigned Role
                    </p>
                    <p
                      className="text-sm font-black uppercase font-mono"
                      style={{ color: 'var(--color-gold-accent)' }}
                    >
                      {user.role}
                    </p>
                  </div>
                  <div className="cs-sub-surface p-4 rounded-xl">
                    <p
                      className="text-[10px] font-bold uppercase tracking-widest mb-1"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      Joined Date
                    </p>
                    <p
                      className="text-sm font-black font-mono tabular-nums"
                      style={{ color: 'var(--color-text-primary)' }}
                    >
                      {user.joiningDate || 'N/A'}
                    </p>
                  </div>
                  <div className="cs-sub-surface p-4 rounded-xl">
                    <p
                      className="text-[10px] font-bold uppercase tracking-widest mb-1"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      Selling Brand Access
                    </p>
                    <div className="flex flex-wrap gap-1.5 mt-1">
                      {user.role === 'superadmin' || user.role === 'admin' ? (
                        <span
                          className="text-[10px] font-bold border px-2 py-0.5 rounded"
                          style={{
                            backgroundColor: 'var(--color-warning-bg)',
                            borderColor: 'var(--color-warning-border)',
                            color: 'var(--color-warning-text)',
                          }}
                        >
                          All Selling Sub-Brands (Auto)
                        </span>
                      ) : (
                        getUserAllowedSubBrandIds(user)
                          .filter((b) => !isLegacySatCode(b))
                          .map((b) => {
                            const meta = formatBrandBadgeMeta(b);
                            return (
                              <span
                                key={b}
                                style={meta.badgeStyle}
                                className="text-[10px] font-mono font-bold px-2 py-0.5 rounded border"
                              >
                                {meta.label} ({meta.shortLabel})
                              </span>
                            );
                          })
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {activeTab === 'security' && (
              <div className="space-y-10 sm-page-enter">
                {/* 2FA Toggle */}
                <div className="pb-8 border-b" style={{ borderColor: 'var(--color-border-subtle)' }}>
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex items-start gap-4">
                      <div
                        className="p-3 rounded-2xl border shrink-0"
                        style={{
                          backgroundColor: 'var(--color-warning-bg)',
                          borderColor: 'var(--color-warning-border)',
                          color: 'var(--color-gold-accent)',
                        }}
                      >
                        <Shield size={24} />
                      </div>
                      <div>
                        <h4 className="text-base font-bold" style={{ color: 'var(--color-text-primary)' }}>
                          Two-Factor Authentication
                        </h4>
                        <p className="text-xs mt-0.5" style={{ color: 'var(--color-text-muted)' }}>
                          Secure your account with email OTP verification on each login.
                        </p>
                        <p
                          className="text-[10px] mt-2 font-medium px-2.5 py-1 rounded-md border inline-block"
                          style={{
                            backgroundColor: 'var(--color-warning-bg)',
                            borderColor: 'var(--color-warning-border)',
                            color: 'var(--color-warning-text)',
                          }}
                        >
                          Note: Uses existing email verification system.
                        </p>
                      </div>
                    </div>
                    <ToggleSwitch checked={twoFactorEnabled} onChange={setTwoFactorEnabled} />
                  </div>
                </div>

                {/* Password Change Form */}
                <div>
                  <h4
                    className="text-base font-bold mb-6 flex items-center gap-2"
                    style={{ color: 'var(--color-text-primary)' }}
                  >
                    <Lock size={18} style={{ color: 'var(--color-gold-accent)' }} />
                    Change Account Password
                  </h4>
                  <form onSubmit={handleChangePassword} className="grid grid-cols-1 md:grid-cols-3 gap-5 max-w-4xl">
                    <div className="space-y-1.5">
                      <label className="cs-label mb-0">Current Password</label>
                      <Input
                        type="password"
                        value={currentPassword}
                        onChange={(e) => setCurrentPassword(e.target.value)}
                        required
                        placeholder="••••••••"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="cs-label mb-0">New Password</label>
                      <Input
                        type="password"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        required
                        placeholder="Min 6 chars"
                      />
                    </div>
                    <div className="space-y-1.5">
                      <label className="cs-label mb-0">Confirm New Password</label>
                      <Input
                        type="password"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                        required
                        placeholder="••••••••"
                      />
                    </div>
                    <div className="md:col-span-3 flex justify-end">
                      <Button type="submit" disabled={isSaving || !newPassword}>
                        Update Password
                      </Button>
                    </div>
                  </form>
                </div>

                {/* Login History */}
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-3 mb-5">
                    <h4
                      className="text-base font-bold flex items-center gap-2"
                      style={{ color: 'var(--color-text-primary)' }}
                    >
                      <Clock size={18} style={{ color: 'var(--color-gold-accent)' }} />
                      Login History (Last 20)
                    </h4>
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={handleRevokeSessions}
                      className="font-bold"
                      style={{ color: 'var(--color-danger-text)' }}
                    >
                      Sign Out Other Devices
                    </Button>
                  </div>

                  <div className="cs-sub-surface rounded-2xl overflow-x-auto">
                    <table className="w-full text-left border-collapse min-w-[540px]">
                      <thead>
                        <tr
                          className="border-b text-[10px] font-bold uppercase tracking-wider"
                          style={{
                            borderColor: 'var(--color-border-subtle)',
                            backgroundColor: 'var(--color-table-header-bg)',
                            color: 'var(--color-text-muted)',
                          }}
                        >
                          <th className="py-3 px-4">Date &amp; Time</th>
                          <th className="py-3 px-4">Device / Browser</th>
                          <th className="py-3 px-4">OS / Platform</th>
                          <th className="py-3 px-4">Status</th>
                        </tr>
                      </thead>
                      <tbody className="text-xs">
                        {loadingHistory ? (
                          <tr>
                            <td colSpan={4} className="py-8 text-center" style={{ color: 'var(--color-text-muted)' }}>
                              <div className="mx-auto w-48 h-4 rounded sm-skeleton" />
                            </td>
                          </tr>
                        ) : loginHistory.length === 0 ? (
                          <tr>
                            <td
                              colSpan={4}
                              className="py-8 text-center italic"
                              style={{ color: 'var(--color-text-muted)' }}
                            >
                              No login records found.
                            </td>
                          </tr>
                        ) : (
                          loginHistory.map((log, idx) => (
                            <tr
                              key={log.id || idx}
                              className="border-b last:border-b-0 transition-colors"
                              style={{ borderColor: 'var(--color-border-subtle)' }}
                            >
                              <td
                                className="py-3 px-4 font-bold font-mono tabular-nums"
                                style={{ color: 'var(--color-text-primary)' }}
                              >
                                {new Date(log.timestamp).toLocaleString('en-GB', {
                                  day: '2-digit',
                                  month: 'short',
                                  year: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </td>
                              <td className="py-3 px-4">
                                <div className="flex items-center gap-2">
                                  {log.userAgent?.includes('Mobile') ? (
                                    <Smartphone size={14} style={{ color: 'var(--color-text-muted)' }} />
                                  ) : (
                                    <Monitor size={14} style={{ color: 'var(--color-text-muted)' }} />
                                  )}
                                  <span
                                    className="truncate max-w-[160px]"
                                    style={{ color: 'var(--color-text-secondary)' }}
                                    title={log.userAgent}
                                  >
                                    {log.userAgent?.split(') ')[1] || 'Web Browser'}
                                  </span>
                                </div>
                              </td>
                              <td
                                className="py-3 px-4 font-mono text-[10px]"
                                style={{ color: 'var(--color-text-muted)' }}
                              >
                                {log.platform || 'Unknown'}
                              </td>
                              <td className="py-3 px-4">
                                <Badge variant={log.status === 'success' ? 'success' : 'danger'} className="text-[9px] uppercase">
                                  {log.status}
                                </Badge>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                  <p className="text-[10px] mt-4 italic" style={{ color: 'var(--color-text-muted)' }}>
                    Device revocation is best-effort and may take up to 24 hours to take full effect across all caches.
                  </p>
                </div>
              </div>
            )}

            {activeTab === 'notifications' && (
              <div className="space-y-8 sm-page-enter">
                <div>
                  <h3 className="text-lg font-bold mb-1" style={{ color: 'var(--color-text-primary)' }}>
                    Notification Preferences
                  </h3>
                  <p className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                    Configure which system alerts you want to receive in-app.
                  </p>
                </div>

                <div className="space-y-3">
                  {[
                    {
                      key: 'orderUpdates',
                      label: 'Order Status Updates',
                      desc: 'Alerts when orders are confirmed, shipped or delivered.',
                      roles: ['all'],
                    },
                    {
                      key: 'lowStockAlerts',
                      label: 'Low Stock Alerts',
                      desc: 'Daily notification for products reaching reorder threshold.',
                      roles: ['all'],
                    },
                    {
                      key: 'pendingApprovals',
                      label: 'Pending Approvals',
                      desc: 'Alerts for new staff registration or deletion requests.',
                      roles: ['admin', 'superadmin'],
                    },
                    {
                      key: 'duePaymentReminders',
                      label: 'Due Payment Reminders',
                      desc: 'Alerts for invoices that have reached their due date.',
                      roles: ['all'],
                    },
                    {
                      key: 'systemAnnouncements',
                      label: 'System Announcements',
                      desc: 'Updates about new features or maintenance windows.',
                      roles: ['all'],
                    },
                  ]
                    .filter((p) => p.roles.includes('all') || p.roles.includes(user.role))
                    .map((pref) => (
                      <div key={pref.key} className="cs-sub-surface flex items-center justify-between gap-4 p-4 rounded-xl">
                        <div>
                          <p className="text-sm font-bold" style={{ color: 'var(--color-text-primary)' }}>
                            {pref.label}
                          </p>
                          <p className="text-[11px]" style={{ color: 'var(--color-text-muted)' }}>
                            {pref.desc}
                          </p>
                        </div>
                        <ToggleSwitch
                          checked={(notifPrefs as any)[pref.key]}
                          onChange={(val) => setNotifPrefs((prev) => ({ ...prev, [pref.key]: val }))}
                        />
                      </div>
                    ))}
                </div>
              </div>
            )}

            {activeTab === 'account' && (
              <div className="space-y-8 sm-page-enter">
                <div>
                  <h3 className="text-lg font-bold mb-1" style={{ color: 'var(--color-text-primary)' }}>
                    Account Management
                  </h3>
                  <p className="text-xs" style={{ color: 'var(--color-text-muted)' }}>
                    Overview of your account lifecycle and authentication state.
                  </p>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="cs-sub-surface p-5 rounded-2xl flex items-center justify-between">
                    <div>
                      <p
                        className="text-[10px] font-bold uppercase tracking-widest mb-1"
                        style={{ color: 'var(--color-text-muted)' }}
                      >
                        Account Status
                      </p>
                      <Badge variant={user.active !== false ? 'success' : 'danger'} className="text-xs py-1 px-3">
                        {user.active !== false ? 'Verified Active' : 'Suspended'}
                      </Badge>
                    </div>
                    <CheckCircle2 size={32} style={{ color: 'var(--color-success-text)', opacity: 0.35 }} />
                  </div>
                  <div className="cs-sub-surface p-5 rounded-2xl">
                    <p
                      className="text-[10px] font-bold uppercase tracking-widest mb-1"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      Account Created By
                    </p>
                    <p className="text-sm font-bold" style={{ color: 'var(--color-text-primary)' }}>
                      {user.createdBy || 'System / Auto'}
                    </p>
                  </div>
                  <div className="cs-sub-surface p-5 rounded-2xl">
                    <p
                      className="text-[10px] font-bold uppercase tracking-widest mb-1"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      Theme Preference
                    </p>
                    <div className="flex items-center gap-4 mt-1">
                      <span className="text-sm font-bold capitalize" style={{ color: 'var(--color-text-primary)' }}>
                        {user.themePreference || 'System Default'}
                      </span>
                      <ThemeToggle />
                    </div>
                  </div>
                  <div className="cs-sub-surface p-5 rounded-2xl">
                    <p
                      className="text-[10px] font-bold uppercase tracking-widest mb-1"
                      style={{ color: 'var(--color-text-muted)' }}
                    >
                      User UID (Ref)
                    </p>
                    <p className="text-[11px] font-mono break-all" style={{ color: 'var(--color-text-muted)' }}>
                      {user.id}
                    </p>
                  </div>
                </div>

                <div
                  className="p-4 rounded-xl border flex gap-3"
                  style={{
                    backgroundColor: 'var(--color-info-bg)',
                    borderColor: 'var(--color-info-border)',
                    color: 'var(--color-info-text)',
                  }}
                >
                  <AlertCircle size={18} className="shrink-0" />
                  <p className="text-[11px] leading-relaxed">
                    To permanently delete your account and all associated data, please contact the System Super Admin. Self-deletion is restricted for data integrity.
                  </p>
                </div>
              </div>
            )}
          </div>

          {/* Sticky Save Bar */}
          {isDirty && (
            <div
              className="sticky bottom-6 z-10 sm-glass-card sm-modal-enter backdrop-blur-md p-4 rounded-2xl shadow-2xl flex flex-wrap items-center justify-between gap-4 border"
              style={{ borderColor: 'var(--color-gold-accent)' }}
            >
              <div className="flex items-center gap-2" style={{ color: 'var(--color-text-primary)' }}>
                <AlertCircle size={18} style={{ color: 'var(--color-gold-accent)' }} />
                <span className="text-xs font-bold">You have unsaved changes in your profile.</span>
              </div>
              <div className="flex items-center gap-3">
                <Button
                  variant="ghost"
                  onClick={() => {
                    setName(user.name || '');
                    setPhone(user.phone || '');
                    setAddress(user.address || '');
                    setDob(user.dob || '');
                    setGender(user.gender || '');
                    setTwoFactorEnabled(user.twoFactorEnabled || false);
                    setNotifPrefs({
                      ...DEFAULT_NOTIFICATION_PREFS,
                      ...(user.notificationPrefs || {}),
                    });
                  }}
                >
                  Discard
                </Button>
                <Button onClick={handleUpdateProfile} disabled={isSaving}>
                  {isSaving ? 'Synchronizing...' : 'Save Changes'}
                </Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}


