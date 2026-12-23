import React, { useState, useEffect, useRef } from 'react';
import { getApps, initializeApp } from 'firebase/app';
import { createUserWithEmailAndPassword, getAuth, inMemoryPersistence, initializeAuth } from 'firebase/auth';
import { deleteDoc, doc } from '../firebase/meteredFirestore';
import { db, firebaseConfig, auth } from '../firebase/config';
import { RolePermissionSet, RolePermissionsMap, SubBrand, UserProfile, UserRole } from '../types';
import {
  formatBrandBadgeMeta,
  getSellingSubBrands,
  isLegacySatCode,
  normalizeSubBrandCode,
} from '../utils/subBrands';
import { getSubBrands, migrateUsersSatAccess } from '../firebase/subBrandsRegistry';
import {
  getAllUsers,
  createUserProfile,
  updateUserProfile,
  getPrivateEmploymentInfo,
  updatePrivateEmploymentInfo,
  getNextEmployeeId,
  isPermanentSuperAdminEmail,
  purgeStoredPasswordsFromFirestore,
  PasswordPurgeResult,
} from '../firebase/db';
import { removeUserFromCache, upsertUserInCache } from '../firebase/sessionProfile';
import { getDhakaIsoDate } from '../utils/dhakaDate';
import { useDialog } from '../design-system';
import {
  getRolePermissions,
  saveRolePermissions,
} from '../firebase/preOrderDb';
import {
  DEFAULT_ROLE_PERMISSIONS,
  HR_PERMISSION_META,
  PRE_ORDER_PERMISSION_META,
  mergeWithDefaultRolePermissions,
} from '../preOrders/constants';
import { 
  UserPlus, 
  Shield, 
  UserCheck, 
  UserX, 
  Mail, 
  User as UserIcon, 
  Users,
  PlusCircle, 
  Lock, 
  Check, 
  Search, 
  Filter, 
  SlidersHorizontal,
  Phone,
  Camera,
  ChevronDown,
  ChevronUp,
  Briefcase,
  DollarSign,
  MapPin,
  CreditCard,
  Calendar,
  Send,
  Eye,
  EyeOff,
  RefreshCw,
  ShieldAlert,
  KeyRound,
  Copy,
  Trash2,
  AlertCircle,
  CheckCircle2,
  X
} from 'lucide-react';
import {
  deleteMediaObject,
  formatBytesCompact,
  uploadImage,
  validateImageUploadFile,
} from '../utils/mediaUpload';
import { imgUrl } from '../utils/imgUrl';
import { sendWelcomeEmail } from '../lib/emailjs';

const CORE_PERMISSION_KEYS: Array<{ key: keyof RolePermissionSet; label: string }> = [
  { key: 'addProduct', label: 'Add Product' },
  { key: 'editProduct', label: 'Edit Product' },
  { key: 'deleteProduct', label: 'Delete Product' },
  { key: 'manageCategories', label: 'Manage Categories' },
  { key: 'stockIn', label: 'Stock In' },
  { key: 'stockOut', label: 'Stock Out' },
  { key: 'stockAdjustment', label: 'Stock Adjustment' },
  { key: 'manageOrders', label: 'Manage Orders' },
  { key: 'voidInvoice', label: 'Void Invoice' },
  { key: 'viewProductCost', label: 'View Cost Price & Margin' },
];

const DEFAULT_PERMISSIONS = DEFAULT_ROLE_PERMISSIONS;

interface UserManagementProps {
  user: UserProfile;
  rolePermissions?: RolePermissionsMap | null;
  onRolePermissionsUpdated?: (updated: RolePermissionsMap) => void;
  initialTab?: 'registry' | 'pending' | 'permissions';
  onTabChange?: (tab: 'registry' | 'pending' | 'permissions') => void;
  subBrands?: SubBrand[];
}

export default function UserManagement({
  user,
  rolePermissions: externalRolePermissions,
  onRolePermissionsUpdated,
  initialTab,
  onTabChange,
  subBrands: externalSubBrands,
}: UserManagementProps) {
  const [users, setUsers] = useState<UserProfile[]>([]);
  const [registrySubBrands, setRegistrySubBrands] = useState<SubBrand[]>(() =>
    getSellingSubBrands(externalSubBrands, { includeInactive: false })
  );
  const [loading, setLoading] = useState(false);
  const [cleaningSatAccess, setCleaningSatAccess] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Tab control
  const [activeTab, setActiveTab] = useState<'registry' | 'pending' | 'permissions'>(
    initialTab && user?.role === 'superadmin' ? initialTab : 'registry'
  );

  useEffect(() => {
    if (!initialTab) return;
    if (user?.role === 'superadmin') {
      setActiveTab(initialTab);
    } else {
      setActiveTab('registry');
    }
  }, [initialTab, user?.role]);

  // Role Permissions Matrix state (/settings/rolePermissions)
  const [rolePermsMatrix, setRolePermsMatrix] = useState<RolePermissionsMap>(() =>
    mergeWithDefaultRolePermissions(externalRolePermissions)
  );
  const [savingRolePerms, setSavingRolePerms] = useState(false);

  // Per-user Permission Overrides Modal
  const [overrideTargetUser, setOverrideTargetUser] = useState<UserProfile | null>(null);
  const [overrideDraft, setOverrideDraft] = useState<Record<string, boolean>>({});
  const [savingOverrides, setSavingOverrides] = useState(false);

  // Form sections visibility
  const [showEmploymentInfo, setShowEmploymentInfo] = useState(false);
  const [showAdvancedPerms, setShowAdvancedPerms] = useState(false);

  const dialog = useDialog();

  // Form states - Basic Info
  const [showAddForm, setShowAddForm] = useState(false);
  const [showPasswordPurgeModal, setShowPasswordPurgeModal] = useState(false);
  const [purgeResult, setPurgeResult] = useState<PasswordPurgeResult | null>(null);
  const [purgeRunning, setPurgeRunning] = useState(false);
  const [createdCredentialNotice, setCreatedCredentialNotice] = useState<{
    name: string;
    email: string;
    tempPassword: string;
  } | null>(null);
  const [copiedCredential, setCopiedCredential] = useState(false);
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [phoneNumber, setPhoneNumber] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);
  const [uploadedPhotoUrl, setUploadedPhotoUrl] = useState('');
  const [photoStoragePath, setPhotoStoragePath] = useState<string | undefined>(undefined);
  const [photoStatus, setPhotoStatus] = useState<'idle' | 'preparing' | 'uploading' | 'done' | 'failed'>('idle');
  const [photoProgress, setPhotoProgress] = useState(0);
  const [photoError, setPhotoError] = useState<string | undefined>(undefined);
  const [photoBytes, setPhotoBytes] = useState<number | undefined>(undefined);
  const photoAbortRef = useRef<AbortController | null>(null);
  const photoPromiseRef = useRef<Promise<string | null> | null>(null);
  const sessionPhotoPathRef = useRef<string | undefined>(undefined);
  const photoSavedRef = useRef(false);

  const activeSellingBrands = React.useMemo(
    () => getSellingSubBrands(externalSubBrands?.length ? externalSubBrands : registrySubBrands, { includeInactive: false }),
    [externalSubBrands, registrySubBrands]
  );
  const allSellingBrandIds = React.useMemo(
    () => activeSellingBrands.map((b) => b.shortCode),
    [activeSellingBrands]
  );

  // Form states - Role & Access
  const [selectedRole, setSelectedRole] = useState<UserRole>('staff');
  const [brandAccess, setBrandAccess] = useState<string[]>(() => {
    const initial = getSellingSubBrands(externalSubBrands, { includeInactive: false }).map((b) => b.shortCode);
    return initial.length > 0 ? initial : ['GZ', 'RTX'];
  });
  const [permissionOverrides, setPermissionOverrides] = useState<Record<string, boolean>>({});

  // Form states - Employment Info
  const [designation, setDesignation] = useState('');
  const [joiningDate, setJoiningDate] = useState('');
  const [salary, setSalary] = useState<number | ''>('');
  const [department, setDepartment] = useState('');
  const [nidNumber, setNidNumber] = useState('');
  const [address, setAddress] = useState('');

  // Form states - Account Setup (transient in-memory password ONLY; never written to Firestore)
  const [tempPassword, setTempPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [requirePasswordChange, setRequirePasswordChange] = useState(true);

  // Form states - Status
  const [isActiveAccount, setIsActiveAccount] = useState(true);

  // Editing state
  const [editingUserId, setEditingUserId] = useState<string | null>(null);
  const [editRole, setEditRole] = useState<UserRole>('staff');
  const [editBrandAccess, setEditBrandAccess] = useState<string[]>([]);

  // Search & Filters
  const [searchTerm, setSearchTerm] = useState('');
  const [roleFilter, setRoleFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');

  useEffect(() => {
    let active = true;
    setLoading(true);
    getRolePermissions().then((perms) => { if (active) setRolePermsMatrix(perms); }).catch(() => {});
    getSubBrands().then((list) => { if (active) setRegistrySubBrands(list); }).catch(() => {});
    getAllUsers()
      .then((list) => {
        if (active) setUsers(list || []);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (externalSubBrands && externalSubBrands.length > 0) {
      setRegistrySubBrands(externalSubBrands);
    }
  }, [externalSubBrands]);

  useEffect(() => {
    if (externalRolePermissions) {
      setRolePermsMatrix(mergeWithDefaultRolePermissions(externalRolePermissions));
    }
  }, [externalRolePermissions]);

  const handleToggleRoleMatrixPerm = (
    roleKey: 'admin' | 'manager' | 'staff',
    permKey: keyof RolePermissionSet,
    checked: boolean
  ) => {
    if (permKey === 'hrManage' || permKey === 'finView' || permKey === 'finManage') {
      return;
    }
    setRolePermsMatrix((prev) => ({
      ...prev,
      [roleKey]: {
        ...(prev[roleKey] || {}),
        [permKey]: checked,
      },
    }));
  };

  const handleSaveRolePermsMatrix = async () => {
    if (!isSuperAdmin) return;
    setSavingRolePerms(true);
    setError('');
    setSuccess('');
    try {
      const saved = await saveRolePermissions(rolePermsMatrix, user.id);
      setRolePermsMatrix(saved);
      if (onRolePermissionsUpdated) {
        onRolePermissionsUpdated(saved);
      }
      setSuccess('Role permissions saved to /settings/rolePermissions.');
    } catch (err: any) {
      setError(err?.message || 'Failed to save role permissions.');
    } finally {
      setSavingRolePerms(false);
    }
  };

  const openOverridesModal = (target: UserProfile) => {
    setOverrideTargetUser(target);
    setOverrideDraft({ ...(target.permissionOverrides || {}) });
  };

  const handleSaveUserOverrides = async () => {
    if (!overrideTargetUser) return;
    setSavingOverrides(true);
    setError('');
    setSuccess('');
    try {
      await updateUserProfile(overrideTargetUser.id, {
        permissionOverrides: overrideDraft,
      });
      const updatedUser: UserProfile = {
        ...overrideTargetUser,
        permissionOverrides: overrideDraft,
      };
      upsertUserInCache(updatedUser);
      setUsers((prev) => prev.map((u) => (u.id === overrideTargetUser.id ? updatedUser : u)));
      setSuccess(`Updated permission overrides for ${overrideTargetUser.name}.`);
      setOverrideTargetUser(null);
    } catch (err: any) {
      setError(err?.message || 'Failed to save user permission overrides.');
    } finally {
      setSavingOverrides(false);
    }
  };

  const fetchUsersList = async () => {
    setLoading(true);
    try {
      const list = await getAllUsers(true);
      setUsers(list || []);
    } catch (err) {
      console.error('UserManagement: fetchUsersList failed:', err);
      setError('Could not retrieve operator registry.');
    } finally {
      setLoading(false);
    }
  };

  // Check permissions
  const isSuperAdmin = user.role === 'superadmin';

  const createSecureTempPassword = () => {
    const charset = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!@#$%^&*";
    const randomValues = new Uint32Array(12);
    crypto.getRandomValues(randomValues);
    let password = "";
    for (let i = 0; i < randomValues.length; i++) {
      password += charset.charAt(randomValues[i] % charset.length);
    }
    return password;
  };

  const generatePassword = () => {
    setTempPassword(createSecureTempPassword());
  };

  const cleanupOperatorPhoto = (deleteStorageObj: boolean) => {
    photoAbortRef.current?.abort();
    photoAbortRef.current = null;
    photoPromiseRef.current = null;
    if (photoPreview && photoPreview.startsWith('blob:')) {
      URL.revokeObjectURL(photoPreview);
    }
    if (deleteStorageObj && sessionPhotoPathRef.current) {
      void deleteMediaObject(sessionPhotoPathRef.current);
      sessionPhotoPathRef.current = undefined;
    }
  };

  useEffect(() => {
    if (!showAddForm && !photoSavedRef.current) {
      cleanupOperatorPhoto(true);
      setPhotoFile(null);
      setPhotoPreview(null);
      setUploadedPhotoUrl('');
      setPhotoStoragePath(undefined);
      setPhotoStatus('idle');
      setPhotoProgress(0);
      setPhotoError(undefined);
      setPhotoBytes(undefined);
    }
  }, [showAddForm]);

  const startOperatorPhotoUpload = (file: File) => {
    photoAbortRef.current?.abort();
    const controller = new AbortController();
    photoAbortRef.current = controller;
    setPhotoStatus('preparing');
    setPhotoProgress(5);
    setPhotoError(undefined);

    let compressedSizeBytes: number | undefined;
    const p = uploadImage(file, '/profiles', {
      signal: controller.signal,
      onMeta: (meta) => {
        compressedSizeBytes = meta.sizeBytes;
      },
      onPhase: (phase) => {
        if (!controller.signal.aborted) {
          setPhotoStatus(phase === 'preparing' ? 'preparing' : 'uploading');
        }
      },
      onProgress: (pct) => {
        if (!controller.signal.aborted) {
          setPhotoProgress(pct);
        }
      },
    })
      .then((url) => {
        if (controller.signal.aborted) {
          return null;
        }
        setUploadedPhotoUrl(url);
        setPhotoStoragePath(undefined);
        setPhotoBytes(compressedSizeBytes);
        setPhotoStatus('done');
        setPhotoProgress(100);
        return url;
      })
      .catch((err: any) => {
        if (controller.signal.aborted || err?.code === 'storage/canceled') return null;
        const code = err?.code || 'upload-failed';
        const message = err?.message || 'Avatar upload failed.';
        console.error('[UserManagement] Avatar upload failed:', code, err);
        setPhotoStatus('failed');
        setPhotoProgress(0);
        setPhotoError(`${code}: ${message}`);
        return null;
      })
      .finally(() => {
        if (photoAbortRef.current === controller) {
          photoAbortRef.current = null;
        }
      });

    photoPromiseRef.current = p;
    return p;
  };

  const handlePhotoChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const validationErr = validateImageUploadFile(file);
    if (validationErr) {
      setError(validationErr);
      return;
    }
    cleanupOperatorPhoto(true);
    photoSavedRef.current = false;
    setError('');
    setPhotoFile(file);
    setUploadedPhotoUrl('');
    setPhotoStoragePath(undefined);
    setPhotoBytes(undefined);
    setPhotoPreview(URL.createObjectURL(file));
    void startOperatorPhotoUpload(file);
  };

  const handleClearOperatorPhoto = () => {
    cleanupOperatorPhoto(true);
    setPhotoFile(null);
    setPhotoPreview(null);
    setUploadedPhotoUrl('');
    setPhotoStoragePath(undefined);
    setPhotoStatus('idle');
    setPhotoProgress(0);
    setPhotoError(undefined);
    setPhotoBytes(undefined);
  };

  const handleToggleBrandAccess = (brand: string, isEditing: boolean = false) => {
    if (isEditing) {
      if (editBrandAccess.includes(brand)) {
        if (editBrandAccess.length === 1) {
          setError('At least one brand domain must remain accessible.');
          return;
        }
        setEditBrandAccess(editBrandAccess.filter(b => b !== brand));
      } else {
        setEditBrandAccess([...editBrandAccess, brand]);
      }
    } else {
      if (brandAccess.includes(brand)) {
        if (brandAccess.length === 1) {
          setError('At least one brand domain must remain accessible.');
          return;
        }
        setBrandAccess(brandAccess.filter(b => b !== brand));
      } else {
        setBrandAccess([...brandAccess, brand]);
      }
    }
  };

  const handleRunPasswordPurge = async (mode: 'dry_run' | 'apply') => {
    if (!isSuperAdmin) return;
    if (mode === 'apply') {
      const ok = await dialog.confirm({
        title: 'Purge Stored Passwords',
        message:
          'Delete any legacy plaintext password fields from scanned Firestore user, private profile, and notification documents? This cannot be undone.',
        confirmLabel: 'Apply Purge',
        variant: 'danger',
      });
      if (!ok) return;
    }
    setPurgeRunning(true);
    setError('');
    try {
      const res = await purgeStoredPasswordsFromFirestore(mode, {
        id: user.id,
        name: user.name,
      });
      setPurgeResult(res);
      if (mode === 'apply') {
        setSuccess(
          `Password purge completed: removed ${res.fieldsFoundOrRemoved} field(s) across ${res.affectedDocs} document(s).`
        );
        setUsers((prev) =>
          prev.map((u) => {
            const copy = { ...(u as any) };
            delete copy.password;
            delete copy.tempPassword;
            delete copy.plainPassword;
            upsertUserInCache(copy as UserProfile);
            return copy as UserProfile;
          })
        );
      }
    } catch (err: any) {
      setError(err?.message || 'Stored password purge scan failed.');
    } finally {
      setPurgeRunning(false);
    }
  };

  const handleAddUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    setLoading(true);

    try {
      if (!email.trim() || !fullName.trim()) {
        throw new Error('Please provide full name and email address.');
      }

      const cleanEmail = email.toLowerCase().trim();
      const effectiveTempPassword = tempPassword.trim() || createSecureTempPassword();

      if (photoStatus === 'failed') {
        throw new Error('Operator photo upload failed. Please click Retry or Remove the photo.');
      }

      // Firebase Auth user creation is MANDATORY — never create an orphan Firestore doc on failure
      let secondaryApp = getApps().find((app) => app.name === 'SecondaryApp');
      let secondaryAuth;
      if (!secondaryApp) {
        secondaryApp = initializeApp(firebaseConfig, 'SecondaryApp');
        try {
          secondaryAuth = initializeAuth(secondaryApp, { persistence: inMemoryPersistence });
        } catch {
          secondaryAuth = getAuth(secondaryApp);
        }
      } else {
        secondaryAuth = getAuth(secondaryApp);
      }

      const userCredential = await createUserWithEmailAndPassword(
        secondaryAuth,
        cleanEmail,
        effectiveTempPassword
      );
      const newUid = userCredential.user.uid;
      try {
        await secondaryAuth.signOut();
      } catch {}

      let photoUrl = uploadedPhotoUrl;
      if (photoFile && !photoUrl) {
        const waitedUrl = await (photoPromiseRef.current || startOperatorPhotoUpload(photoFile));
        if (!waitedUrl) {
          throw new Error('Operator photo upload failed. Please Retry or Remove the photo.');
        }
        photoUrl = waitedUrl;
      }
      photoSavedRef.current = true;
      sessionPhotoPathRef.current = undefined;

      const employeeId = await getNextEmployeeId();

      const effectiveNewUserBrands =
        selectedRole === 'admin'
          ? allSellingBrandIds
          : brandAccess.filter((b) => !isLegacySatCode(b));

      await createUserProfile(newUid, {
        id: newUid,
        email: cleanEmail,
        name: fullName.trim(),
        role: selectedRole,
        active: isActiveAccount,
        subBrandAccess: effectiveNewUserBrands.length > 0 ? effectiveNewUserBrands : allSellingBrandIds,
        permissionOverrides: permissionOverrides,
        phone: phoneNumber.trim(),
        photoUrl: photoUrl || undefined,
        employeeId,
        designation: designation.trim() || undefined,
        joiningDate: joiningDate || undefined,
        nidNumber: nidNumber.trim() || undefined,
        presentAddress: address.trim() || undefined,
        requirePasswordChange,
        status: 'approved'
      });

      if (salary !== '') {
        try {
          await updatePrivateEmploymentInfo(newUid, {
            salary: Number(salary),
            updatedAt: Date.now()
          });
        } catch (salaryErr) {
          console.error('Private info write error:', salaryErr);
        }
      }

      setCreatedCredentialNotice({
        name: fullName.trim(),
        email: cleanEmail,
        tempPassword: effectiveTempPassword,
      });
      setCopiedCredential(false);
      setSuccess(`Operator profile provisioned for ${fullName} (${cleanEmail}) as ${selectedRole.toUpperCase()}.`);

      // Reset form
      setEmail('');
      setFullName('');
      setPhoneNumber('');
      setPhotoFile(null);
      setPhotoPreview(null);
      setUploadedPhotoUrl('');
      setPhotoStoragePath(undefined);
      setPhotoStatus('idle');
      setPhotoProgress(0);
      setPhotoError(undefined);
      setPhotoBytes(undefined);
      setSelectedRole('staff');
      setBrandAccess(allSellingBrandIds.length > 0 ? allSellingBrandIds : ['GZ', 'RTX']);
      setPermissionOverrides({});
      setDesignation('');
      setJoiningDate('');
      setSalary('');
      setNidNumber('');
      setAddress('');
      setTempPassword('');
      const newUserRecord: UserProfile = {
        id: newUid,
        email: cleanEmail,
        name: fullName.trim(),
        role: selectedRole,
        active: isActiveAccount,
        subBrandAccess: effectiveNewUserBrands.length > 0 ? effectiveNewUserBrands : allSellingBrandIds,
        permissionOverrides: permissionOverrides,
        phone: phoneNumber.trim(),
        photoUrl: photoUrl || undefined,
        employeeId,
        designation: designation.trim() || undefined,
        joiningDate: joiningDate || undefined,
        nidNumber: nidNumber.trim() || undefined,
        presentAddress: address.trim() || undefined,
        requirePasswordChange,
        status: 'approved',
        createdAt: Date.now(),
      };
      upsertUserInCache(newUserRecord);
      setUsers((prev) => [newUserRecord, ...prev.filter((u) => u.id !== newUid)]);
      setShowAddForm(false);
    } catch (err: any) {
      console.error('Add user error:', err);
      let errorMsg = err.message || 'Failed to provision user profile.';
      if (err.code === 'auth/email-already-in-use') {
        errorMsg = 'Firebase Auth error (auth/email-already-in-use): An account with this email already exists.';
      } else if (err.code === 'auth/invalid-email') {
        errorMsg = 'Firebase Auth error (auth/invalid-email): The email address provided is invalid.';
      } else if (err.code === 'auth/weak-password') {
        errorMsg = 'Firebase Auth error (auth/weak-password): Temporary password must be at least 6 characters.';
      } else if (err.code) {
        errorMsg = `Firebase Auth error (${err.code}): ${err.message || 'Account creation failed.'}`;
      }
      setError(errorMsg);
    } finally {
      setLoading(false);
    }
  };

  const handleApproveUser = async (targetUser: UserProfile) => {
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const employeeId = await getNextEmployeeId();
      const rawBrands = targetUser.requestedSubBrandAccess || targetUser.subBrandAccess || [];
      const cleanedBrands = rawBrands
        .map((b) => normalizeSubBrandCode(b))
        .filter((b) => Boolean(b) && !isLegacySatCode(b));
      const finalRole = targetUser.requestedRole || targetUser.role || 'staff';
      const finalBrands =
        finalRole === 'admin' || cleanedBrands.length === 0
          ? allSellingBrandIds.length > 0
            ? allSellingBrandIds
            : ['GZ']
          : Array.from(new Set(cleanedBrands));

      const approvalPatch: Partial<UserProfile> = {
        status: 'approved',
        active: true,
        employeeId,
        role: finalRole,
        department: targetUser.requestedDepartment || targetUser.department || 'Operations',
        designation: targetUser.designation || targetUser.requestedDesignation || 'Executive',
        branch: targetUser.branch || targetUser.requestedBranch || 'Main Branch',
        joiningDate: targetUser.joiningDate || targetUser.requestedJoiningDate || getDhakaIsoDate(),
        employmentType: targetUser.employmentType || targetUser.requestedEmploymentType || 'Full-Time',
        subBrandAccess: finalBrands
      };
      await updateUserProfile(targetUser.id, approvalPatch);
      const updatedUser: UserProfile = { ...targetUser, ...approvalPatch };
      upsertUserInCache(updatedUser);
      setUsers((prev) => prev.map((u) => (u.id === targetUser.id ? updatedUser : u)));

      const welcomeRes = await sendWelcomeEmail(targetUser.email, employeeId, targetUser.name);
      if (welcomeRes.success) {
        setSuccess(`Approved registration for ${targetUser.name} (ID: ${employeeId}). Welcome email sent.`);
      } else {
        setSuccess(`Approved registration for ${targetUser.name} (ID: ${employeeId}).`);
      }
    } catch (err: any) {
      console.error('Error approving user:', err);
      setError(err.message || 'Failed to approve operator request.');
    } finally {
      setLoading(false);
    }
  };

  const handleRejectUser = async (targetUser: UserProfile) => {
    if (isPermanentSuperAdminEmail(targetUser.email)) {
      setError('Permanent Super Admin cannot be rejected or suspended.');
      return;
    }
    const reason = await dialog.prompt({
      title: 'Reject Registration',
      message: `Enter rejection reason for ${targetUser.name}:`,
      defaultValue: 'Application requirements not met.',
      confirmLabel: 'Reject Request',
    });
    if (reason === null) return;

    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const rejectionPatch: Partial<UserProfile> = {
        status: 'rejected',
        active: false,
        rejectionReason: reason
      };
      await updateUserProfile(targetUser.id, rejectionPatch);
      const updatedUser: UserProfile = { ...targetUser, ...rejectionPatch };
      upsertUserInCache(updatedUser);
      setUsers((prev) => prev.map((u) => (u.id === targetUser.id ? updatedUser : u)));
      setSuccess(`Rejected registration request for ${targetUser.name}.`);
    } catch (err: any) {
      console.error('Error rejecting user:', err);
      setError(err.message || 'Failed to reject operator request.');
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteRequest = async (targetUserId: string) => {
    const targetUser = users.find((u) => u.id === targetUserId);
    if (isPermanentSuperAdminEmail(targetUser?.email)) {
      setError('Permanent Super Admin cannot be deleted.');
      return;
    }
    const confirmed = await dialog.confirm({
      title: 'Delete Registration Request',
      message: 'Are you sure you want to delete this registration request?',
      confirmLabel: 'Delete Request',
      variant: 'danger',
    });
    if (!confirmed) {
      return;
    }
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      await deleteDoc(doc(db, 'users', targetUserId));
      removeUserFromCache(targetUserId);
      setUsers((prev) => prev.filter((u) => u.id !== targetUserId));
      setSuccess('Registration request deleted.');
    } catch (err: any) {
      console.error('Error deleting request:', err);
      setError(err.message || 'Failed to delete request.');
    } finally {
      setLoading(false);
    }
  };

  const startEdit = (targetUser: UserProfile) => {
    if (isPermanentSuperAdminEmail(targetUser.email)) {
      setError('Permanent Super Admin role and access cannot be modified.');
      return;
    }
    setEditingUserId(targetUser.id);
    setEditRole(targetUser.role || 'staff');
    const cleaned = (targetUser.subBrandAccess || [])
      .map((b) => normalizeSubBrandCode(b))
      .filter((b) => Boolean(b) && !isLegacySatCode(b));
    setEditBrandAccess(
      cleaned.length > 0 ? cleaned : allSellingBrandIds.length > 0 ? allSellingBrandIds : ['GZ']
    );
  };

  const handleUpdateUserRoleAndAccess = async (targetUserId: string) => {
    const targetUser = users.find((u) => u.id === targetUserId);
    if (isPermanentSuperAdminEmail(targetUser?.email)) {
      setError('Permanent Super Admin role and access cannot be modified.');
      setEditingUserId(null);
      return;
    }
    setError('');
    setSuccess('');
    setLoading(true);
    try {
      const finalEditBrands =
        editRole === 'admin' || editRole === 'superadmin'
          ? allSellingBrandIds
          : editBrandAccess.filter((b) => !isLegacySatCode(b));
      const nextSubBrands = finalEditBrands.length > 0 ? finalEditBrands : allSellingBrandIds;
      await updateUserProfile(targetUserId, {
        role: editRole,
        subBrandAccess: nextSubBrands,
      });
      if (targetUser) {
        const updatedUser: UserProfile = {
          ...targetUser,
          role: editRole,
          subBrandAccess: nextSubBrands,
        };
        upsertUserInCache(updatedUser);
        setUsers((prev) => prev.map((u) => (u.id === targetUserId ? updatedUser : u)));
      }
      setSuccess('Operator authority and access scope updated.');
      setEditingUserId(null);
    } catch (err: any) {
      setError(err.message || 'Failed to update operator profile.');
    } finally {
      setLoading(false);
    }
  };

  const usersWithLegacySatCount = React.useMemo(
    () =>
      users.filter(
        (u) =>
          (u.subBrandAccess || []).some((b) => isLegacySatCode(b)) ||
          (u.requestedSubBrandAccess || []).some((b) => isLegacySatCode(b))
      ).length,
    [users]
  );

  const handleCleanSatUserAccess = async () => {
    if (!isSuperAdmin) return;
    setCleaningSatAccess(true);
    setError('');
    setSuccess('');
    try {
      const res = await migrateUsersSatAccess();
      setSuccess(
        res.updatedCount > 0
          ? `Cleaned legacy SAT access on ${res.updatedCount} of ${res.totalScanned} operator(s).`
          : `All ${res.totalScanned} operator records are already clean of SAT access.`
      );
      setUsers((prev) =>
        prev.map((u) => {
          const cleanedAccess = (u.subBrandAccess || []).filter((b) => !isLegacySatCode(b));
          const cleanedReq = (u.requestedSubBrandAccess || []).filter((b) => !isLegacySatCode(b));
          const updated: UserProfile = {
            ...u,
            subBrandAccess:
              cleanedAccess.length > 0
                ? cleanedAccess
                : allSellingBrandIds.length > 0
                  ? allSellingBrandIds
                  : ['GZ'],
            ...(u.requestedSubBrandAccess ? { requestedSubBrandAccess: cleanedReq } : {}),
          };
          upsertUserInCache(updated);
          return updated;
        })
      );
    } catch (err: any) {
      setError(err?.message || 'Failed to clean SAT access from users.');
    } finally {
      setCleaningSatAccess(false);
    }
  };

  const handleToggleUserActive = async (targetUser: UserProfile) => {
    if (isPermanentSuperAdminEmail(targetUser.email)) {
      setError('Permanent Super Admin account cannot be locked or deactivated.');
      return;
    }
    const isCurrentlyActive = targetUser.active !== false;
    const newActiveState = !isCurrentlyActive;

    setError('');
    setSuccess('');
    setLoading(true);
    try {
      await updateUserProfile(targetUser.id, {
        active: newActiveState
      });
      const updatedUser: UserProfile = { ...targetUser, active: newActiveState };
      upsertUserInCache(updatedUser);
      setUsers((prev) => prev.map((u) => (u.id === targetUser.id ? updatedUser : u)));
      setSuccess(`Operator ${targetUser.name} is now ${newActiveState ? 'Active' : 'Locked'}.`);
    } catch (err: any) {
      setError(err.message || 'Failed to update account state.');
    } finally {
      setLoading(false);
    }
  };

  const filteredUsers = users.filter((u) => {
    if (u.status === 'pending_approval' || u.status === 'rejected') return false;
    const matchesSearch = 
      (u.name && u.name.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (u.email && u.email.toLowerCase().includes(searchTerm.toLowerCase())) ||
      (u.employeeId && u.employeeId.toLowerCase().includes(searchTerm.toLowerCase()));
    const matchesRole = roleFilter === 'all' || u.role === roleFilter;
    const isUserActive = u.active !== false;
    const matchesStatus = 
      statusFilter === 'all' || 
      (statusFilter === 'active' && isUserActive) || 
      (statusFilter === 'inactive' && !isUserActive);
    return matchesSearch && matchesRole && matchesStatus;
  });

  const pendingUsers = users.filter((u) => u.status === 'pending_approval' || u.status === 'rejected');

  return (
    <div className="space-y-4 max-w-7xl mx-auto pb-12">
      
      {/* Top Header Strip - Standard Compact */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white p-4 rounded-xl border border-slate-200/80 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <span className="text-[10px] font-mono font-bold text-amber-600 uppercase tracking-wider bg-amber-50 px-2 py-0.5 rounded border border-amber-200/60">
              Access & Security
            </span>
            <span className="text-[10px] font-mono font-bold bg-slate-900 text-amber-400 px-2 py-0.5 rounded">
              Level: {user.role.toUpperCase()}
            </span>
          </div>
          <div className="flex items-center gap-2 mt-1">
            <h1 className="text-lg sm:text-xl font-bold text-slate-900 tracking-tight">Staff Registry & Permissions</h1>
            <span className="text-xs font-mono font-bold bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full border border-slate-200">
              {users.filter(u => u.status !== 'pending_approval' && u.status !== 'rejected').length} Operators
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Manage operator accounts, sub-brand scope isolation, and access status.
          </p>
        </div>

        {/* Top Action Buttons */}
        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <button
            type="button"
            onClick={() => void fetchUsersList()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 bg-white hover:bg-slate-100 text-slate-700 font-bold text-xs py-1.5 px-3 rounded-lg border border-slate-200 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            <span>Refresh</span>
          </button>
          {isSuperAdmin && usersWithLegacySatCount > 0 && (
            <button
              type="button"
              onClick={handleCleanSatUserAccess}
              disabled={cleaningSatAccess}
              className="inline-flex items-center gap-1.5 bg-amber-50 hover:bg-amber-100 text-amber-800 font-bold text-xs py-1.5 px-3 rounded-lg border border-amber-200 transition cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={13} className={cleaningSatAccess ? 'animate-spin' : ''} />
              <span>{cleaningSatAccess ? 'Cleaning...' : `Clean SAT Access (${usersWithLegacySatCount})`}</span>
            </button>
          )}
          {isSuperAdmin && (
            <button
              type="button"
              onClick={() => {
                setShowPasswordPurgeModal(!showPasswordPurgeModal);
                if (!showPasswordPurgeModal && !purgeResult) {
                  void handleRunPasswordPurge('dry_run');
                }
              }}
              className="inline-flex items-center gap-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold text-xs py-1.5 px-3 rounded-lg border border-slate-200 transition cursor-pointer"
            >
              <KeyRound size={13} className="text-slate-500" />
              <span>{showPasswordPurgeModal ? 'Hide Purge Tool' : 'Purge Stored Passwords'}</span>
            </button>
          )}

          {isSuperAdmin && (
            <button
              onClick={() => setShowAddForm(true)}
              className="inline-flex items-center gap-1.5 bg-slate-900 hover:bg-slate-800 text-amber-400 font-bold text-xs py-1.5 px-3 rounded-lg shadow-xs transition cursor-pointer"
            >
              <UserPlus size={13} />
              <span>Add Staff</span>
            </button>
          )}
        </div>
      </div>

      {/* Metrics Row - Standard Compact */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="bg-white p-3 rounded-xl border border-slate-200/80 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Total Operators</span>
            <span className="text-base font-black text-slate-900 font-mono">
              {users.filter(u => u.status !== 'pending_approval' && u.status !== 'rejected').length}
            </span>
          </div>
          <div className="w-7 h-7 rounded-lg bg-blue-50 border border-blue-200 text-blue-600 flex items-center justify-center font-mono text-xs">
            <UserIcon size={14} />
          </div>
        </div>

        <div className="bg-white p-3 rounded-xl border border-slate-200/80 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Active Accounts</span>
            <span className="text-base font-black text-emerald-600 font-mono">
              {users.filter(u => u.active !== false && u.status !== 'pending_approval' && u.status !== 'rejected').length}
            </span>
          </div>
          <div className="w-7 h-7 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-600 flex items-center justify-center font-mono text-xs">
            <UserCheck size={14} />
          </div>
        </div>

        <div className="bg-white p-3 rounded-xl border border-slate-200/80 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Locked / Suspended</span>
            <span className="text-base font-black text-slate-600 font-mono">
              {users.filter(u => u.active === false && u.status !== 'pending_approval' && u.status !== 'rejected').length}
            </span>
          </div>
          <div className="w-7 h-7 rounded-lg bg-slate-100 border border-slate-200 text-slate-600 flex items-center justify-center font-mono text-xs">
            <Lock size={14} />
          </div>
        </div>

        <div className="bg-white p-3 rounded-xl border border-slate-200/80 shadow-xs flex items-center justify-between">
          <div>
            <span className="text-[10px] font-mono font-bold text-slate-400 uppercase block">Pending Approvals</span>
            <span className={`text-base font-black font-mono ${pendingUsers.length > 0 ? 'text-amber-600' : 'text-slate-400'}`}>
              {pendingUsers.length}
            </span>
          </div>
          <div className="w-7 h-7 rounded-lg bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center font-mono text-xs">
            <ShieldAlert size={14} />
          </div>
        </div>
      </div>

      {/* Super Admin Security Tool: Purge Stored Passwords (Dry Run + Apply) */}
      {isSuperAdmin && showPasswordPurgeModal && (
        <div className="bg-slate-900 text-slate-100 rounded-xl border border-amber-500/40 p-4 space-y-3 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-amber-400 font-bold text-xs">
              <KeyRound className="w-4 h-4" />
              <span>One-Time Security Tool: Purge Legacy Plaintext Passwords</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={purgeRunning}
                onClick={() => void handleRunPasswordPurge('dry_run')}
                className="px-3 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs font-bold text-slate-200 border border-slate-700 transition cursor-pointer disabled:opacity-50"
              >
                {purgeRunning ? 'Scanning...' : 'Scan (Dry Run)'}
              </button>
              <button
                type="button"
                disabled={purgeRunning || !purgeResult || purgeResult.affectedDocs === 0}
                onClick={() => void handleRunPasswordPurge('apply')}
                className="px-3 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-xs font-bold text-white transition cursor-pointer disabled:opacity-40"
              >
                Apply Purge
              </button>
            </div>
          </div>
          <p className="text-[11px] text-slate-300 leading-relaxed">
            Scans Firestore users, private profiles, and notifications for legacy plaintext password fields (customPassword, tempPassword, initialPassword, password) without ever reading or logging values.
          </p>
          {purgeResult && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 bg-slate-950/70 p-3 rounded-lg border border-slate-800 text-xs">
              <div>
                <span className="text-[10px] text-slate-400 uppercase block">Mode</span>
                <span className="font-mono font-bold text-amber-300">{purgeResult.mode.toUpperCase()}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 uppercase block">Docs Scanned</span>
                <span className="font-mono font-bold">{purgeResult.scannedDocs}</span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 uppercase block">Affected Docs</span>
                <span className={`font-mono font-bold ${purgeResult.affectedDocs > 0 ? 'text-rose-400' : 'text-emerald-400'}`}>
                  {purgeResult.affectedDocs} ({purgeResult.fieldsFoundOrRemoved} fields)
                </span>
              </div>
              <div>
                <span className="text-[10px] text-slate-400 uppercase block">Field Keys</span>
                <span className="font-mono text-[11px]">{purgeResult.fieldNames.join(', ') || 'None'}</span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* One-time transient credential handoff notice (memory-only; never persisted) */}
      {createdCredentialNotice && (
        <div className="bg-amber-50 border border-amber-300 text-amber-950 px-4 py-3 rounded-xl text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="space-y-0.5">
            <p className="font-bold flex items-center gap-1.5">
              <KeyRound size={14} className="text-amber-700" />
              One-Time Account Handoff for {createdCredentialNotice.name} ({createdCredentialNotice.email})
            </p>
            <p className="text-[11px] text-amber-800">
              Temporary password (held in memory only — not stored in Firestore):{' '}
              <span className="font-mono font-bold bg-white px-2 py-0.5 rounded border border-amber-300 select-all">
                {createdCredentialNotice.tempPassword}
              </span>
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard?.writeText(createdCredentialNotice.tempPassword);
                setCopiedCredential(true);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 text-white font-bold hover:bg-amber-700 transition cursor-pointer"
            >
              <Copy size={12} />
              <span>{copiedCredential ? 'Copied' : 'Copy Password'}</span>
            </button>
            <button
              type="button"
              onClick={() => setCreatedCredentialNotice(null)}
              className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 font-bold hover:bg-amber-100 transition cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Notifications */}
      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-2">
          <AlertCircle size={14} className="text-red-500 shrink-0" />
          <span>{error}</span>
          <button onClick={() => setError('')} className="ml-auto text-red-400 hover:text-red-600"><X size={12} /></button>
        </div>
      )}

      {success && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-2">
          <CheckCircle2 size={14} className="text-emerald-500 shrink-0" />
          <span>{success}</span>
          <button onClick={() => setSuccess('')} className="ml-auto text-emerald-500 hover:text-emerald-700"><X size={12} /></button>
        </div>
      )}


      {/* ADD STAFF MODAL FORM (Standard Clean Modal) */}
      {showAddForm && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-3xl max-h-[90vh] flex flex-col overflow-hidden animate-fade-in">
            {/* Modal Header */}
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center">
                  <UserPlus size={16} />
                </div>
                <div>
                  <h2 className="text-sm font-bold text-slate-900">Provision Operator Profile</h2>
                  <p className="text-[11px] text-slate-500">Create login credentials and brand access rights</p>
                </div>
              </div>
              <button 
                onClick={() => setShowAddForm(false)}
                className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-100 transition"
              >
                <X size={16} />
              </button>
            </div>

            {/* Modal Scrollable Body */}
            <form onSubmit={handleAddUser} className="flex-1 overflow-y-auto p-5 space-y-5">
              
              {/* Section 1: Basic Profile */}
              <div className="space-y-3">
                <div className="flex items-center gap-1.5 pb-1.5 border-b border-slate-100 text-xs font-bold text-slate-800">
                  <UserIcon size={14} className="text-amber-500" />
                  <span>1. Basic Profile</span>
                </div>

                <div className="flex flex-col sm:flex-row gap-4 items-start">
                  {/* Avatar Upload */}
                  <div className="shrink-0 flex flex-col items-center gap-1.5">
                    <div className="relative group">
                      <div className="w-18 h-18 rounded-xl bg-slate-50 border-2 border-dashed border-slate-200 flex items-center justify-center overflow-hidden transition-all group-hover:border-amber-400">
                        {photoPreview ? (
                          <img
                            src={photoPreview.startsWith('blob:') ? photoPreview : imgUrl(photoPreview, 'thumb')}
                            alt="Preview"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          <Camera size={24} className="text-slate-300" />
                        )}
                      </div>
                      <label className="absolute -bottom-1 -right-1 bg-slate-900 text-white p-1 rounded-lg cursor-pointer shadow-sm hover:bg-amber-500 hover:text-slate-950 transition-all">
                        <PlusCircle size={13} />
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif"
                          className="hidden"
                          onChange={handlePhotoChange}
                        />
                      </label>
                      {photoPreview && (
                        <button
                          type="button"
                          onClick={handleClearOperatorPhoto}
                          className="absolute -top-1 -right-1 bg-rose-600 text-white p-0.5 rounded-full cursor-pointer shadow"
                          title="Remove photo"
                        >
                          <X size={10} />
                        </button>
                      )}
                    </div>
                    <span className="text-[10px] font-bold text-slate-400 uppercase">
                      {photoStatus === 'preparing'
                        ? 'Compressing...'
                        : photoStatus === 'uploading'
                        ? `${photoProgress}%`
                        : photoStatus === 'done' && photoBytes
                        ? formatBytesCompact(photoBytes)
                        : 'Photo'}
                    </span>
                    {photoStatus === 'failed' && photoFile && (
                      <div className="flex items-center gap-1 text-[10px]">
                        <button
                          type="button"
                          onClick={() => void startOperatorPhotoUpload(photoFile)}
                          className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-bold cursor-pointer"
                        >
                          Retry
                        </button>
                        <button
                          type="button"
                          onClick={handleClearOperatorPhoto}
                          className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-bold cursor-pointer"
                        >
                          Remove
                        </button>
                      </div>
                    )}
                    {photoError && (
                      <span className="text-[9px] text-rose-600 max-w-[110px] text-center truncate" title={photoError}>
                        {photoError}
                      </span>
                    )}
                  </div>

                  {/* Fields */}
                  <div className="flex-1 w-full grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        Full Name *
                      </label>
                      <input
                        type="text"
                        required
                        value={fullName}
                        onChange={(e) => setFullName(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-hidden focus:ring-1 focus:ring-amber-400"
                        placeholder="Operator Name"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        Email Address *
                      </label>
                      <input
                        type="email"
                        required
                        value={email}
                        onChange={(e) => setEmail(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-hidden focus:ring-1 focus:ring-amber-400 font-mono"
                        placeholder="operator@company.com"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        Phone Number *
                      </label>
                      <input
                        type="text"
                        required
                        value={phoneNumber}
                        onChange={(e) => setPhoneNumber(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-hidden focus:ring-1 focus:ring-amber-400"
                        placeholder="017xxxxxxxx"
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Section 2: Authority & Brand Scope */}
              <div className="space-y-3">
                <div className="flex items-center gap-1.5 pb-1.5 border-b border-slate-100 text-xs font-bold text-slate-800">
                  <Shield size={14} className="text-amber-500" />
                  <span>2. Authority & Brand Access</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                      Authority Role
                    </label>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <button
                        type="button"
                        onClick={() => setSelectedRole('staff')}
                        className={`py-2 px-2.5 rounded-lg border text-xs font-bold transition flex items-center justify-center gap-1 ${
                          selectedRole === 'staff'
                            ? 'bg-slate-900 border-slate-900 text-amber-400 shadow-2xs'
                            : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                        }`}
                      >
                        <UserIcon size={13} />
                        <span>Staff</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setSelectedRole('manager')}
                        className={`py-2 px-2.5 rounded-lg border text-xs font-bold transition flex items-center justify-center gap-1 ${
                          selectedRole === 'manager'
                            ? 'bg-slate-900 border-slate-900 text-amber-400 shadow-2xs'
                            : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                        }`}
                      >
                        <Briefcase size={13} />
                        <span>Manager</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setSelectedRole('reseller')}
                        className={`py-2 px-2.5 rounded-lg border text-xs font-bold transition flex items-center justify-center gap-1 ${
                          selectedRole === 'reseller'
                            ? 'bg-slate-900 border-slate-900 text-amber-400 shadow-2xs'
                            : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                        }`}
                      >
                        <Users size={13} />
                        <span>Reseller</span>
                      </button>

                      <button
                        type="button"
                        disabled={!isSuperAdmin}
                        onClick={() => setSelectedRole('admin')}
                        className={`py-2 px-2.5 rounded-lg border text-xs font-bold transition flex items-center justify-center gap-1 ${
                          selectedRole === 'admin'
                            ? 'bg-slate-900 border-slate-900 text-amber-400 shadow-2xs'
                            : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300 disabled:opacity-40'
                        }`}
                      >
                        <Shield size={13} />
                        <span>Admin</span>
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                      Selling Sub-Brand Access Scope
                    </label>
                    {selectedRole === 'admin' ? (
                      <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-800 font-semibold">
                        Admins automatically receive access to all active &amp; future selling sub-brands ({allSellingBrandIds.join(', ')}).
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {activeSellingBrands.map((brand) => {
                          const isSelected = brandAccess.includes(brand.shortCode);
                          return (
                            <button
                              type="button"
                              key={brand.shortCode}
                              onClick={() => handleToggleBrandAccess(brand.shortCode, false)}
                              className={`py-1.5 px-2.5 rounded-lg text-xs font-bold border flex items-center gap-1.5 transition cursor-pointer ${
                                isSelected
                                  ? 'bg-teal-50 border-teal-400 text-teal-700 shadow-2xs'
                                  : 'bg-white border-slate-200 text-slate-400 hover:border-slate-300'
                              }`}
                            >
                              {isSelected ? <Check size={12} /> : <div className="w-3" />}
                              <span>{brand.name}</span>
                              <span className="text-[10px] font-mono opacity-75">({brand.shortCode})</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>

                {/* Overrides Toggle */}
                <div className="bg-slate-50 rounded-xl border border-slate-200/80 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setShowAdvancedPerms(!showAdvancedPerms)}
                    className="w-full flex items-center justify-between px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 transition cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5">
                      <SlidersHorizontal size={13} className="text-slate-400" />
                      <span>Individual Permission Overrides</span>
                    </div>
                    {showAdvancedPerms ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                  </button>

                  {showAdvancedPerms && (
                    <div className="p-3 pt-2 space-y-3 border-t border-slate-200/60 mt-1">
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                        {CORE_PERMISSION_KEYS.map(({ key, label }) => {
                          const roleMap = rolePermsMatrix[selectedRole] || DEFAULT_PERMISSIONS[selectedRole] || DEFAULT_PERMISSIONS.staff;
                          const defaultVal = Boolean(roleMap?.[key]);
                          const override = permissionOverrides[key];
                          const effective =
                            override !== undefined
                            ? override
                            : defaultVal;

                          return (
                            <label 
                              key={key}
                              className={`p-2 rounded-lg border flex items-center justify-between text-[11px] font-medium transition cursor-pointer ${
                                effective
                                  ? 'bg-white border-teal-200 text-teal-800'
                                  : 'bg-slate-100 border-slate-200 text-slate-400'
                              }`}
                            >
                              <span className="truncate mr-1">{label}</span>
                              <input 
                                type="checkbox"
                                checked={effective}
                                onChange={(e) => {
                                  setPermissionOverrides(prev => ({
                                    ...prev,
                                    [key]: e.target.checked
                                  }));
                                }}
                                className="w-3.5 h-3.5 rounded border-slate-300 text-teal-600"
                              />
                            </label>
                          );
                        })}
                      </div>
                      <div className="pt-2 border-t border-slate-200/70">
                        <p className="text-[10px] font-mono font-bold uppercase tracking-wider text-amber-700 mb-2">
                          Pre-Order Management Overrides
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          {PRE_ORDER_PERMISSION_META.map((perm) => {
                            const roleMap = rolePermsMatrix[selectedRole] || DEFAULT_PERMISSIONS[selectedRole] || DEFAULT_PERMISSIONS.staff;
                            const defaultVal = Boolean(roleMap?.[perm.key]);
                            const override = permissionOverrides[perm.key];
                            const effective = override !== undefined ? override : defaultVal;

                            return (
                              <label
                                key={perm.key}
                                title={perm.description}
                                className={`p-2 rounded-lg border flex items-center justify-between text-[11px] font-medium transition cursor-pointer ${
                                  effective ? 'bg-white border-amber-300 text-slate-900' : 'bg-slate-100 border-slate-200 text-slate-400'
                                }`}
                              >
                                <span className="truncate mr-1">{perm.label}</span>
                                <input
                                  type="checkbox"
                                  checked={effective}
                                  onChange={(e) => {
                                    setPermissionOverrides((prev) => ({
                                      ...prev,
                                      [perm.key]: e.target.checked,
                                    }));
                                  }}
                                  className="w-3.5 h-3.5 rounded border-slate-300 text-amber-600"
                                />
                              </label>
                            );
                          })}
                        </div>
                      </div>
                      <div className="pt-2 border-t border-slate-200/70">
                        <p className="text-[10px] font-mono font-bold uppercase tracking-wider text-teal-700 mb-2">
                          HR Management Overrides
                        </p>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                          {HR_PERMISSION_META.map((perm) => {
                            const lockedSuperAdminOnly = Boolean(perm.superAdminOnly);
                            const roleMap = rolePermsMatrix[selectedRole] || DEFAULT_PERMISSIONS[selectedRole] || DEFAULT_PERMISSIONS.staff;
                            const defaultVal = lockedSuperAdminOnly ? false : Boolean(roleMap?.[perm.key]);
                            const override = permissionOverrides[perm.key];
                            const effective = lockedSuperAdminOnly
                              ? false
                              : override !== undefined
                              ? override
                              : defaultVal;

                            return (
                              <label
                                key={perm.key}
                                title={perm.description}
                                className={`p-2 rounded-lg border flex items-center justify-between text-[11px] font-medium transition ${
                                  lockedSuperAdminOnly
                                    ? 'bg-slate-100 border-slate-200 text-slate-400 cursor-not-allowed'
                                    : effective
                                    ? 'bg-white border-teal-300 text-slate-900 cursor-pointer'
                                    : 'bg-slate-100 border-slate-200 text-slate-400 cursor-pointer'
                                }`}
                              >
                                <span className="truncate mr-1">
                                  {perm.label}
                                  {lockedSuperAdminOnly ? ' (Super Admin)' : ''}
                                </span>
                                <input
                                  type="checkbox"
                                  disabled={lockedSuperAdminOnly}
                                  checked={effective}
                                  onChange={(e) => {
                                    if (lockedSuperAdminOnly) return;
                                    setPermissionOverrides((prev) => ({
                                      ...prev,
                                      [perm.key]: e.target.checked,
                                    }));
                                  }}
                                  className="w-3.5 h-3.5 rounded border-slate-300 text-teal-600 disabled:opacity-40"
                                />
                              </label>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Section 3: Employment Details (Optional) */}
              <div className="space-y-3">
                <div className="flex items-center justify-between pb-1.5 border-b border-slate-100 text-xs font-bold text-slate-800">
                  <div className="flex items-center gap-1.5">
                    <Briefcase size={14} className="text-amber-500" />
                    <span>3. Employment Details</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowEmploymentInfo(!showEmploymentInfo)}
                    className="text-[11px] font-bold text-amber-600 hover:text-amber-700 flex items-center gap-1"
                  >
                    {showEmploymentInfo ? 'Hide Details' : 'Show Optional Details'}
                    {showEmploymentInfo ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  </button>
                </div>

                {showEmploymentInfo && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 animate-slide-down">
                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        Joining Date
                      </label>
                      <input
                        type="date"
                        value={joiningDate}
                        onChange={(e) => setJoiningDate(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-hidden"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        Designation / Position
                      </label>
                      <input
                        type="text"
                        value={designation}
                        onChange={(e) => setDesignation(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-hidden"
                        placeholder="Sales Executive"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        Monthly Salary (৳)
                      </label>
                      <input
                        type="number"
                        disabled={!isSuperAdmin}
                        value={salary}
                        onChange={(e) => setSalary(e.target.value === '' ? '' : Number(e.target.value))}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-hidden disabled:opacity-50"
                        placeholder="25000"
                      />
                    </div>

                    <div>
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        NID / National ID
                      </label>
                      <input
                        type="text"
                        value={nidNumber}
                        onChange={(e) => setNidNumber(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-hidden"
                        placeholder="1995xxxxxxxxx"
                      />
                    </div>

                    <div className="sm:col-span-1">
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        Department
                      </label>
                      <input
                        type="text"
                        value={department}
                        onChange={(e) => setDepartment(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-hidden"
                        placeholder="e.g. Sales"
                      />
                    </div>

                    <div className="sm:col-span-1">
                      <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                        Address
                      </label>
                      <input
                        type="text"
                        value={address}
                        onChange={(e) => setAddress(e.target.value)}
                        className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-hidden"
                        placeholder="Current or permanent address"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Section 4: Temporary Password & Security */}
              <div className="space-y-3">
                <div className="flex items-center gap-1.5 pb-1.5 border-b border-slate-100 text-xs font-bold text-slate-800">
                  <Lock size={14} className="text-amber-500" />
                  <span>4. Temporary Password & Delivery</span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                      Temporary Password *
                    </label>
                    <div className="flex gap-1.5">
                      <div className="relative flex-1">
                        <input
                          type={showPassword ? "text" : "password"}
                          required
                          value={tempPassword}
                          onChange={(e) => setTempPassword(e.target.value)}
                          className="w-full bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5 text-xs text-slate-800 focus:outline-hidden font-mono"
                          placeholder="••••••••••••"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          className="absolute top-2 right-2 text-slate-400 hover:text-slate-600"
                        >
                          {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={generatePassword}
                        title="Generate strong password"
                        className="px-2.5 py-1.5 bg-slate-100 text-slate-600 rounded-lg hover:bg-slate-200 transition text-xs font-bold"
                      >
                        <RefreshCw size={14} />
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-col justify-center gap-2 pt-1">
                    <div className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5">
                      Automated credential email delivery is disabled (no EmailJS credentials template configured). Copy and share the temporary password securely after creation.
                    </div>

                    <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={requirePasswordChange}
                        onChange={(e) => setRequirePasswordChange(e.target.checked)}
                        className="w-4 h-4 rounded border-slate-300 text-amber-500 focus:ring-amber-500"
                      />
                      <span>Enforce password change on first login</span>
                    </label>
                  </div>
                </div>
              </div>

              {/* Modal Footer */}
              <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold text-slate-500">Initial State:</span>
                  <button
                    type="button"
                    onClick={() => setIsActiveAccount(true)}
                    className={`py-1 px-2.5 rounded-lg text-xs font-bold transition ${
                      isActiveAccount ? 'bg-teal-500 text-white shadow-2xs' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    Active
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsActiveAccount(false)}
                    className={`py-1 px-2.5 rounded-lg text-xs font-bold transition ${
                      !isActiveAccount ? 'bg-red-500 text-white shadow-2xs' : 'bg-slate-100 text-slate-500'
                    }`}
                  >
                    Locked
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowAddForm(false)}
                    className="px-3 py-1.5 bg-slate-100 text-slate-600 font-bold text-xs rounded-lg hover:bg-slate-200 transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={loading}
                    className="px-4 py-1.5 bg-slate-900 text-amber-400 font-bold text-xs rounded-lg hover:bg-slate-800 transition flex items-center gap-1.5 disabled:opacity-50 cursor-pointer shadow-xs"
                  >
                    {loading ? <RefreshCw size={13} className="animate-spin" /> : <Send size={13} />}
                    <span>{loading ? 'Creating...' : 'Provision Staff'}</span>
                  </button>
                </div>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* REGISTRY TABLE CARD (Standard Compact Enterprise Table) */}
      <div className="bg-white rounded-xl border border-slate-200/80 shadow-xs overflow-hidden">
        
        {activeTab === 'registry' ? (
          <>
            {/* Filter Bar */}
            <div className="p-3 border-b border-slate-100 flex flex-col sm:flex-row items-center justify-between gap-2.5 bg-slate-50/50">
              <div className="relative w-full sm:w-64">
                <Search className="absolute top-2 left-2.5 text-slate-400" size={13} />
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Search name, email, ID..."
                  className="w-full bg-white border border-slate-200 rounded-lg py-1 pl-7 pr-3 text-xs text-slate-800 focus:outline-hidden"
                />
              </div>

              <div className="flex items-center gap-2 w-full sm:w-auto">
                <Filter size={13} className="text-slate-400 hidden sm:inline" />
                <select
                  value={roleFilter}
                  onChange={(e) => setRoleFilter(e.target.value)}
                  className="bg-white border border-slate-200 rounded-lg py-1 px-2 text-xs text-slate-600 focus:outline-hidden cursor-pointer"
                >
                  <option value="all">All Roles</option>
                  <option value="superadmin">Super Admin</option>
                  <option value="admin">Admin</option>
                  <option value="manager">Manager</option>
                  <option value="staff">Staff</option>
                  <option value="reseller">Reseller</option>
                </select>

                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="bg-white border border-slate-200 rounded-lg py-1 px-2 text-xs text-slate-600 focus:outline-hidden cursor-pointer"
                >
                  <option value="all">All Statuses</option>
                  <option value="active">Active</option>
                  <option value="inactive">Locked</option>
                </select>
              </div>
            </div>

            {/* Compact Table View */}
            <div className="overflow-x-auto">
              {filteredUsers.length === 0 ? (
                <div className="py-8 text-center text-slate-400 italic text-xs">
                  No matching operators found.
                </div>
              ) : (
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-100 text-slate-400 text-[11px] font-bold uppercase tracking-wider bg-slate-50/30">
                      <th className="py-2.5 px-3.5">Operator & ID</th>
                      <th className="py-2.5 px-3">Role</th>
                      <th className="py-2.5 px-3">Sub-Brand Scope</th>
                      <th className="py-2.5 px-3">Status</th>
                      <th className="py-2.5 px-3.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {filteredUsers.map((u) => {
                      const isUserActive = u.active !== false;
                      const isCurrentEditing = editingUserId === u.id;
                      
                      return (
                        <tr key={u.id} className="hover:bg-slate-50/60 transition">
                          
                          {/* Name / Email / ID */}
                          <td className="py-2 px-3.5">
                            <div className="flex items-center gap-2.5">
                              <div className={`w-7 h-7 rounded-full flex items-center justify-center font-bold text-xs shrink-0 ${
                                u.role === 'superadmin' ? 'bg-amber-100 text-amber-800' :
                                u.role === 'admin' ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-100 text-slate-700'
                              }`}>
                                {u.photoUrl ? (
                                  <img
                                    src={imgUrl(u.photoUrl, 'thumb')}
                                    alt={u.name}
                                    loading="lazy"
                                    className="w-full h-full object-cover rounded-full"
                                  />
                                ) : (
                                  u.name.charAt(0).toUpperCase()
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 flex items-center gap-1.5 truncate">
                                  <span>{u.name}</span>
                                  {u.id === user.id && (
                                    <span className="bg-slate-900 text-amber-400 font-mono text-[9px] px-1 py-0.2 rounded">
                                      You
                                    </span>
                                  )}
                                </div>
                                <div className="text-slate-400 font-mono text-[11px] truncate">{u.email}</div>
                                {u.employeeId && (
                                  <div className="text-[10px] font-mono font-bold text-slate-500">
                                    ID: {u.employeeId}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>

                          {/* Role Column */}
                          <td className="py-2 px-3">
                            {isCurrentEditing ? (
                              <div className="space-y-1.5">
                                <select
                                  value={editRole}
                                  onChange={(e) => setEditRole(e.target.value as UserRole)}
                                  className="bg-white border border-slate-200 rounded px-1.5 py-0.5 text-xs font-bold focus:outline-hidden"
                                >
                                  <option value="staff">Staff</option>
                                  <option value="manager">Manager</option>
                                  <option value="reseller">Reseller</option>
                                  <option value="admin">Admin</option>
                                  <option value="superadmin">Super Admin</option>
                                </select>
                              </div>
                            ) : (
                              <div className="flex flex-col items-start gap-1">
                                <span className={`inline-flex items-center gap-1 py-0.5 px-2 rounded-full font-bold text-[10px] ${
                                  u.role === 'superadmin' ? 'bg-amber-100 text-amber-800 border border-amber-200' :
                                  u.role === 'admin' ? 'bg-indigo-50 text-indigo-700 border border-indigo-200' :
                                  u.role === 'manager' ? 'bg-purple-50 text-purple-700 border border-purple-200' :
                                  u.role === 'reseller' ? 'bg-teal-50 text-teal-700 border border-teal-200' :
                                  'bg-slate-100 text-slate-600'
                                }`}>
                                  <Shield size={10} />
                                  {u.role === 'superadmin'
                                    ? 'Super Admin'
                                    : u.role === 'admin'
                                    ? 'Admin'
                                    : u.role === 'manager'
                                    ? 'Manager'
                                    : u.role === 'reseller'
                                    ? 'Reseller'
                                    : 'Staff'}
                                </span>
                              </div>
                            )}
                          </td>

                          {/* SubBrand Access Scope */}
                          <td className="py-2 px-3">
                            {isCurrentEditing ? (
                              editRole === 'admin' || editRole === 'superadmin' ? (
                                <span className="text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200 py-0.5 px-2 rounded inline-block">
                                  All Selling Brands (Auto)
                                </span>
                              ) : (
                                <div className="flex gap-1 flex-wrap">
                                  {activeSellingBrands.map((brand) => (
                                    <button
                                      type="button"
                                      key={brand.shortCode}
                                      onClick={() => handleToggleBrandAccess(brand.shortCode, true)}
                                      className={`py-0.5 px-1.5 rounded text-[10px] font-bold border transition cursor-pointer ${
                                        editBrandAccess.includes(brand.shortCode)
                                          ? 'bg-teal-50 border-teal-400 text-teal-700'
                                          : 'bg-white border-slate-200 text-slate-400'
                                      }`}
                                    >
                                      {brand.shortCode}
                                    </button>
                                  ))}
                                </div>
                              )
                            ) : (
                              <div className="flex gap-1 flex-wrap">
                                {u.role === 'superadmin' || u.role === 'admin' ? (
                                  <span className="text-[10px] font-bold bg-amber-50 text-amber-800 py-0.5 px-1.5 rounded border border-amber-200">
                                    All Selling (Auto)
                                  </span>
                                ) : u.subBrandAccess && u.subBrandAccess.length > 0 ? (
                                  u.subBrandAccess.map((b) => {
                                    const meta = formatBrandBadgeMeta(b, activeSellingBrands);
                                    return (
                                      <span
                                        key={b}
                                        style={meta.badgeStyle}
                                        className="text-[10px] font-mono font-bold border py-0.5 px-1.5 rounded"
                                      >
                                        {meta.shortLabel}
                                      </span>
                                    );
                                  })
                                ) : (
                                  <span className="text-[10px] italic text-red-500 font-bold">None</span>
                                )}
                              </div>
                            )}
                          </td>

                          {/* Status */}
                          <td className="py-2 px-3">
                            <span className={`inline-flex items-center gap-1 font-bold text-[11px] ${
                              isUserActive ? 'text-teal-600' : 'text-slate-400'
                            }`}>
                              <span className={`w-1.5 h-1.5 rounded-full ${isUserActive ? 'bg-teal-500' : 'bg-slate-400'}`} />
                              {isUserActive ? 'Active' : 'Locked'}
                            </span>
                          </td>

                          {/* Actions */}
                          <td className="py-2 px-3.5 text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              {isCurrentEditing ? (
                                <>
                                  <button
                                    onClick={() => handleUpdateUserRoleAndAccess(u.id)}
                                    className="py-1 px-2.5 bg-slate-900 text-amber-400 font-bold text-xs rounded hover:bg-slate-800 transition cursor-pointer"
                                  >
                                    Save
                                  </button>
                                  <button
                                    onClick={() => setEditingUserId(null)}
                                    className="py-1 px-2 bg-slate-100 text-slate-600 font-bold text-xs rounded hover:bg-slate-200 transition cursor-pointer"
                                  >
                                    Cancel
                                  </button>
                                </>
                              ) : (
                                <>
                                  {isSuperAdmin && !isPermanentSuperAdminEmail(u.email) && (
                                    <>
                                      <button
                                        onClick={() => startEdit(u)}
                                        className="py-1 px-2 text-xs font-bold text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded transition cursor-pointer"
                                      >
                                        Edit
                                      </button>
                                      {u.role !== 'superadmin' && (
                                        <button
                                          onClick={() => openOverridesModal(u)}
                                          className="py-1 px-2 text-xs font-bold text-amber-700 hover:bg-amber-50 rounded transition cursor-pointer"
                                          title="Manage per-user permission overrides"
                                        >
                                          Perms
                                        </button>
                                      )}
                                    </>
                                  )}

                                  {isPermanentSuperAdminEmail(u.email) ? (
                                    <span className="py-1 px-2 text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200 rounded">
                                      Permanent Owner
                                    </span>
                                  ) : u.id !== user.id && (
                                    <button
                                      onClick={() => handleToggleUserActive(u)}
                                      className={`py-1 px-2 text-xs font-bold rounded transition cursor-pointer ${
                                        isUserActive
                                          ? 'text-red-600 hover:bg-red-50'
                                          : 'text-teal-600 hover:bg-teal-50'
                                      }`}
                                    >
                                      {isUserActive ? 'Lock' : 'Unlock'}
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </>
        ) : activeTab === 'permissions' && isSuperAdmin ? (
          /* ROLE & PRE-ORDER PERMISSIONS MATRIX (/settings/rolePermissions) */
          <div className="p-4 sm:p-5 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
              <div>
                <h2 className="text-sm font-bold text-slate-900">
                  Role Permission Matrix (`/settings/rolePermissions`)
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Configure default permissions for Admin, Manager, and Staff roles. Super Admin always retains full access. Individual users can also be customized via the Perms button.
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setRolePermsMatrix(mergeWithDefaultRolePermissions(null))}
                  className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50 transition cursor-pointer"
                >
                  Reset Defaults
                </button>
                <button
                  type="button"
                  onClick={handleSaveRolePermsMatrix}
                  disabled={savingRolePerms}
                  className="px-4 py-1.5 rounded-lg bg-slate-900 text-amber-400 hover:bg-slate-800 text-xs font-bold transition cursor-pointer disabled:opacity-50"
                >
                  {savingRolePerms ? 'Saving...' : 'Save Permissions'}
                </button>
              </div>
            </div>

            {/* Pre-Order Permissions Section */}
            <div className="space-y-2">
              <h3 className="text-xs font-mono font-bold uppercase tracking-wider text-amber-700">
                Pre-Order Management Permissions ({PRE_ORDER_PERMISSION_META.length})
              </h3>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500">
                      <th className="py-2.5 px-3.5">Permission</th>
                      <th className="py-2.5 px-3 text-center w-24">Admin</th>
                      <th className="py-2.5 px-3 text-center w-24">Manager</th>
                      <th className="py-2.5 px-3 text-center w-24">Staff</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {PRE_ORDER_PERMISSION_META.map((perm) => (
                      <tr key={perm.key} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3.5">
                          <div className="font-bold text-slate-900">{perm.label}</div>
                          <div className="text-[11px] text-slate-500">{perm.description}</div>
                        </td>
                        {(['admin', 'manager', 'staff'] as const).map((roleKey) => {
                          const checked = Boolean(rolePermsMatrix[roleKey]?.[perm.key]);
                          return (
                            <td key={roleKey} className="py-2.5 px-3 text-center">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) =>
                                  handleToggleRoleMatrixPerm(roleKey, perm.key, e.target.checked)
                                }
                                className="w-4 h-4 rounded border-slate-300 text-amber-600 cursor-pointer"
                              />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Existing Core Operational Permissions Section */}
            <div className="space-y-2">
              <h3 className="text-xs font-mono font-bold uppercase tracking-wider text-slate-500">
                Inventory, Orders &amp; Invoices Permissions
              </h3>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500">
                      <th className="py-2.5 px-3.5">Permission</th>
                      <th className="py-2.5 px-3 text-center w-24">Admin</th>
                      <th className="py-2.5 px-3 text-center w-24">Manager</th>
                      <th className="py-2.5 px-3 text-center w-24">Staff</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {CORE_PERMISSION_KEYS.map(({ key, label }) => (
                      <tr key={key} className="hover:bg-slate-50/70">
                        <td className="py-2 px-3.5 font-semibold text-slate-800">{label}</td>
                        {(['admin', 'manager', 'staff'] as const).map((roleKey) => {
                          const checked = Boolean(rolePermsMatrix[roleKey]?.[key]);
                          return (
                            <td key={roleKey} className="py-2 px-3 text-center">
                              <input
                                type="checkbox"
                                checked={checked}
                                onChange={(e) => {
                                  handleToggleRoleMatrixPerm(roleKey, key, e.target.checked);
                                }}
                                className="w-4 h-4 rounded border-slate-300 text-teal-600 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* HR Management Permissions Section */}
            <div className="space-y-2">
              <h3 className="text-xs font-mono font-bold uppercase tracking-wider text-teal-700">
                HR Management Permissions ({HR_PERMISSION_META.length})
              </h3>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-bold uppercase text-slate-500">
                      <th className="py-2.5 px-3.5">Permission</th>
                      <th className="py-2.5 px-3 text-center w-24">Admin</th>
                      <th className="py-2.5 px-3 text-center w-24">Manager</th>
                      <th className="py-2.5 px-3 text-center w-24">Staff</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {HR_PERMISSION_META.map((perm) => (
                      <tr key={perm.key} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-3.5">
                          <div className="font-bold text-slate-900 flex items-center gap-2">
                            <span>{perm.label}</span>
                            {perm.superAdminOnly && (
                              <span className="text-[10px] font-mono uppercase tracking-wider text-amber-700">
                                · Super Admin Only
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">{perm.description}</div>
                        </td>
                        {(['admin', 'manager', 'staff'] as const).map((roleKey) => {
                          const locked = Boolean(perm.superAdminOnly);
                          const checked = locked ? false : Boolean(rolePermsMatrix[roleKey]?.[perm.key]);
                          return (
                            <td key={roleKey} className="py-2.5 px-3 text-center">
                              <input
                                type="checkbox"
                                disabled={locked}
                                checked={checked}
                                onChange={(e) =>
                                  handleToggleRoleMatrixPerm(roleKey, perm.key, e.target.checked)
                                }
                                className="w-4 h-4 rounded border-slate-300 text-teal-600 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                              />
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : (
          /* PENDING APPROVALS LIST */
          <div className="p-4 space-y-3">
            {pendingUsers.length === 0 ? (
              <div className="py-8 text-center text-slate-400 italic text-xs">
                No pending operator registration requests found.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {pendingUsers.map((u) => (
                  <div key={u.id} className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 flex flex-col justify-between space-y-3 shadow-2xs">
                    <div className="flex items-start gap-3">
                      {/* Avatar */}
                      <div className="w-10 h-10 rounded-xl bg-amber-100 border border-amber-200 shrink-0 overflow-hidden flex items-center justify-center font-bold text-sm text-amber-800">
                        {u.photoUrl ? (
                          <img
                            src={imgUrl(u.photoUrl, 'thumb')}
                            alt={u.name}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          u.name.charAt(0).toUpperCase()
                        )}
                      </div>

                      {/* Details */}
                      <div className="flex-1 min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="font-bold text-slate-900 text-xs truncate">{u.name}</h4>
                          <span className={`text-[9px] font-bold uppercase px-1.5 py-0.2 rounded ${
                            u.requestedRole === 'admin' ? 'bg-indigo-100 text-indigo-700' : 'bg-slate-200 text-slate-700'
                          }`}>
                            Req: {u.requestedRole === 'admin' ? 'Admin' : 'Staff'}
                          </span>
                        </div>
                        <p className="text-slate-400 font-mono text-[11px] truncate">{u.email}</p>
                        {u.phone && <p className="text-slate-600 text-xs">Phone: {u.phone}</p>}
                        {u.designation && <p className="text-slate-600 text-xs">Position: {u.designation}</p>}
                      </div>
                    </div>

                    {/* Sub-brand tag */}
                    <div className="bg-white p-2 rounded-lg border border-slate-100 flex items-center gap-1.5">
                      <span className="text-[10px] font-bold text-slate-400 uppercase">Brands:</span>
                      <div className="flex gap-1 flex-wrap">
                        {u.requestedSubBrandAccess && u.requestedSubBrandAccess.length > 0 ? (
                          u.requestedSubBrandAccess.map((brand: string) => (
                            <span key={brand} className="text-[10px] font-mono font-bold bg-slate-50 border border-slate-200 text-slate-600 px-1 py-0.2 rounded">
                              {brand}
                            </span>
                          ))
                        ) : (
                          <span className="text-[10px] text-slate-400 italic">None</span>
                        )}
                      </div>
                    </div>

                    {u.status === 'rejected' && (
                      <div className="bg-red-50 border border-red-200 p-2 rounded-lg text-[11px] text-red-700">
                        <span className="font-bold">Rejected:</span> {u.rejectionReason || 'No reason'}
                      </div>
                    )}

                    {/* Actions */}
                    <div className="flex gap-1.5 pt-1">
                      <button
                        onClick={() => handleApproveUser(u)}
                        disabled={loading}
                        className="flex-1 py-1.5 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs rounded-lg transition flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <UserCheck size={12} />
                        <span>Approve</span>
                      </button>
                      <button
                        onClick={() => handleRejectUser(u)}
                        disabled={loading}
                        className="py-1.5 px-2.5 bg-red-50 hover:bg-red-100 text-red-600 font-bold text-xs rounded-lg border border-red-200 transition flex items-center justify-center gap-1 cursor-pointer"
                      >
                        <UserX size={12} />
                        <span>Reject</span>
                      </button>
                      <button
                        onClick={() => handleDeleteRequest(u.id)}
                        disabled={loading}
                        className="py-1.5 px-2 hover:bg-slate-200 text-slate-400 hover:text-slate-600 font-bold text-xs rounded-lg transition flex items-center justify-center cursor-pointer"
                        title="Delete Request"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

      </div>

      {/* Per-User Permission Overrides Modal */}
      {overrideTargetUser && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Permission Overrides: {overrideTargetUser.name}
                </h3>
                <p className="text-[11px] text-slate-500">
                  Base role: <span className="font-mono font-bold uppercase">{overrideTargetUser.role}</span> · Toggles override role defaults for this account.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOverrideTargetUser(null)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              <div>
                <p className="text-[11px] font-mono font-bold uppercase tracking-wider text-amber-700 mb-2">
                  Pre-Order Management Permissions
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {PRE_ORDER_PERMISSION_META.map((perm) => {
                    const roleMap =
                      rolePermsMatrix[overrideTargetUser.role] ||
                      DEFAULT_PERMISSIONS[overrideTargetUser.role] ||
                      DEFAULT_PERMISSIONS.staff;
                    const baseVal = Boolean(roleMap?.[perm.key]);
                    const effective =
                      typeof overrideDraft[perm.key] === 'boolean'
                        ? overrideDraft[perm.key]
                        : baseVal;
                    return (
                      <label
                        key={perm.key}
                        className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 text-xs cursor-pointer ${
                          effective
                            ? 'bg-amber-50/50 border-amber-300 text-slate-900'
                            : 'bg-slate-50 border-slate-200 text-slate-500'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-bold truncate">{perm.label}</div>
                          <div className="text-[10px] text-slate-500 truncate">{perm.description}</div>
                        </div>
                        <input
                          type="checkbox"
                          checked={effective}
                          onChange={(e) =>
                            setOverrideDraft((prev) => ({
                              ...prev,
                              [perm.key]: e.target.checked,
                            }))
                          }
                          className="w-4 h-4 rounded border-slate-300 text-amber-600 shrink-0"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
              <div>
                <p className="text-[11px] font-mono font-bold uppercase tracking-wider text-slate-500 mb-2">
                  Core Operational Permissions
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                  {CORE_PERMISSION_KEYS.map(({ key, label }) => {
                    const roleMap =
                      rolePermsMatrix[overrideTargetUser.role] ||
                      DEFAULT_PERMISSIONS[overrideTargetUser.role] ||
                      DEFAULT_PERMISSIONS.staff;
                    const baseVal = Boolean(roleMap?.[key]);
                    const effective =
                      typeof overrideDraft[key] === 'boolean'
                      ? overrideDraft[key]
                      : baseVal;
                    return (
                      <label
                        key={key}
                        className={`p-2 rounded-lg border flex items-center justify-between text-xs cursor-pointer ${
                          effective
                            ? 'bg-teal-50/50 border-teal-300 text-slate-900'
                            : 'bg-slate-50 border-slate-200 text-slate-500'
                        }`}
                      >
                        <span className="truncate font-semibold">{label}</span>
                        <input
                          type="checkbox"
                          checked={effective}
                          onChange={(e) => {
                            setOverrideDraft((prev) => ({
                              ...prev,
                              [key]: e.target.checked,
                            }));
                          }}
                          className="w-4 h-4 rounded border-slate-300 text-teal-600 shrink-0"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
              <div>
                <p className="text-[11px] font-mono font-bold uppercase tracking-wider text-teal-700 mb-2">
                  HR Management Permissions
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {HR_PERMISSION_META.map((perm) => {
                    const lockedSuperAdminOnly = Boolean(perm.superAdminOnly);
                    const isTargetSuperAdmin =
                      overrideTargetUser.role === 'superadmin' ||
                      (overrideTargetUser.role as string) === 'super_admin';
                    const roleMap =
                      rolePermsMatrix[overrideTargetUser.role] ||
                      DEFAULT_PERMISSIONS[overrideTargetUser.role] ||
                      DEFAULT_PERMISSIONS.staff;
                    const baseVal = lockedSuperAdminOnly ? isTargetSuperAdmin : Boolean(roleMap?.[perm.key]);
                    const effective = lockedSuperAdminOnly
                      ? isTargetSuperAdmin
                      : typeof overrideDraft[perm.key] === 'boolean'
                      ? overrideDraft[perm.key]
                      : baseVal;
                    return (
                      <label
                        key={perm.key}
                        className={`p-2.5 rounded-xl border flex items-center justify-between gap-2 text-xs ${
                          lockedSuperAdminOnly
                            ? 'bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed'
                            : effective
                            ? 'bg-teal-50/50 border-teal-300 text-slate-900 cursor-pointer'
                            : 'bg-slate-50 border-slate-200 text-slate-500 cursor-pointer'
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-bold truncate">
                            {perm.label}
                            {lockedSuperAdminOnly ? ' (Super Admin Only)' : ''}
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">{perm.description}</div>
                        </div>
                        <input
                          type="checkbox"
                          disabled={lockedSuperAdminOnly}
                          checked={effective}
                          onChange={(e) => {
                            if (lockedSuperAdminOnly) return;
                            setOverrideDraft((prev) => ({
                              ...prev,
                              [perm.key]: e.target.checked,
                            }));
                          }}
                          className="w-4 h-4 rounded border-slate-300 text-teal-600 shrink-0 disabled:opacity-40"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
            <div className="px-5 py-3 border-t border-slate-100 bg-slate-50/60 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setOverrideDraft({})}
                className="px-3 py-1.5 text-xs font-bold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Clear Overrides
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setOverrideTargetUser(null)}
                  className="px-3 py-1.5 text-xs font-bold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleSaveUserOverrides}
                  disabled={savingOverrides}
                  className="px-4 py-1.5 text-xs font-bold bg-slate-900 text-amber-400 hover:bg-slate-800 rounded-lg cursor-pointer disabled:opacity-50"
                >
                  {savingOverrides ? 'Saving...' : 'Save Overrides'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
