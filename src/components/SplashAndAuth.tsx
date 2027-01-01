import React, { useState, useEffect, useRef } from 'react';
import { 
  initializeUser, 
  getUserProfile,
  createUserProfile,
  deleteUserProfile,
  findUserProfileByEmail,
  isPermanentSuperAdminEmail,
  ensurePermanentSuperAdminProfile
} from '../firebase/sessionProfile';
import { 
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword, 
  sendPasswordResetEmail,
  signOut
} from 'firebase/auth';
import { deleteDoc, doc, setDoc } from '../firebase/meteredFirestore';
import { auth as firebaseAuth, authPersistenceReady, db, isFirebaseConfigured } from '../firebase/config';
import { sendOTPEmail } from '../lib/email';
import { clearOtpProof, normalizeOtpDigits, saveOtpProof, verifyLoginOtpOnServer } from '../lib/authProof';
import { UserProfile, UserRole } from '../types';
import { getSellingSubBrands } from '../utils/subBrands';
import { APP_LOGO_URL, APP_NAME } from '../utils/brandLogos';
import { formatAppVersionLabel, getInjectedBuildVersionInfo } from '../utils/appVersion';
import { imgUrl } from '../utils/imgUrl';
import {
  perfMarkLoginClicked,
  perfMarkLoginScreenVisible,
  perfStartTimer,
  perfEndTimer,
} from '../utils/perfLogger';
import { 
  ShieldCheck, 
  Mail, 
  Lock, 
  User, 
  KeyRound, 
  Sparkles, 
  Send, 
  CheckCircle2, 
  Phone, 
  Camera, 
  Briefcase, 
  Calendar, 
  MapPin, 
  CreditCard, 
  Building2,
  Eye,
  EyeOff,
  ArrowRight,
  ShieldAlert,
  HelpCircle,
  ChevronRight
} from 'lucide-react';
import { PWAInstallButton } from './PWAInstallButton';
import { registerNativeAuthBackHandler } from '../utils/androidBackButton';

interface SplashAndAuthProps {
  onAuthSuccess: (user: UserProfile) => void;
  sessionExpiredMessage?: string;
  onDismissSessionExpired?: () => void;
}

const OTP_TTL_MS = 5 * 60 * 1000;
const MAX_OTP_ATTEMPTS = 5;
const LOGIN_MAX_FAILED_ATTEMPTS = 5;
const LOGIN_LOCKOUT_MS = 60 * 1000;
const LOGIN_ATTEMPTS_KEY = 'sat_login_failed_attempts';
const LOGIN_LOCKOUT_UNTIL_KEY = 'sat_login_lockout_until';

const generateSecureOtp = (): string => {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  return String(100000 + (arr[0] % 900000));
};

export default function SplashAndAuth({
  onAuthSuccess,
  sessionExpiredMessage,
  onDismissSessionExpired,
}: SplashAndAuthProps) {
  const [showSplash, setShowSplash] = useState(false);
  const verifiedProfileRef = useRef<UserProfile | null>(null);
  const [isLogin, setIsLogin] = useState(true);
  const [isForgotPassword, setIsForgotPassword] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  
  // Form fields
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fullName, setFullName] = useState('');
  const [role, setRole] = useState<UserRole>('staff');
  
  // Detailed Signup fields
  const [phone, setPhone] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const sellingBrandsList = getSellingSubBrands(null);
  const [requestedRole, setRequestedRole] = useState<'staff' | 'admin' | 'manager'>('staff');
  const [requestedSubBrands, setRequestedSubBrands] = useState<string[]>(() => {
    const first = getSellingSubBrands(null)[0]?.shortCode;
    return first ? [first] : ['GZ'];
  });
  const [designation, setDesignation] = useState('');
  const [photoUrl, setPhotoUrl] = useState('');
  const [signupSuccess, setSignupSuccess] = useState(false);

  // New Employee Registration Fields & Step Wizard
  const [signupStep, setSignupStep] = useState(1); // 1: Personal, 2: Contact & OTP, 3: Employment & Credentials
  const [dob, setDob] = useState('');
  const [gender, setGender] = useState('Male');
  const [nidNumber, setNidNumber] = useState('');
  const [alternativeMobile, setAlternativeMobile] = useState('');
  const [presentAddress, setPresentAddress] = useState('');
  const [permanentAddress, setPermanentAddress] = useState('');
  const [requestedDepartment, setRequestedDepartment] = useState('Sales');
  const [requestedBranch, setRequestedBranch] = useState('');
  const [requestedJoiningDate, setRequestedJoiningDate] = useState('');
  const [requestedEmploymentType, setRequestedEmploymentType] = useState('Full-Time');
  const [branchesList, setBranchesList] = useState<any[]>([]);
  const [emailOtpVerified, setEmailOtpVerified] = useState(false);
  const [signupOtpSent, setSignupOtpSent] = useState(false);
  const [signupGeneratedOtp, setSignupGeneratedOtp] = useState('');
  const [signupOtpExpiresAt, setSignupOtpExpiresAt] = useState<number | null>(null);
  const [signupOtpAttempts, setSignupOtpAttempts] = useState(0);
  const [signupUserEnteredOtp, setSignupUserEnteredOtp] = useState('');
  const [signupCooldown, setSignupCooldown] = useState(0);

  // OTP-Based Password Reset Wizard State
  const [forgotStep, setForgotStep] = useState(1); // 1: Email, 2: OTP, 3: Reset Link Sent
  const [forgotGeneratedOtp, setForgotGeneratedOtp] = useState('');
  const [forgotOtpExpiresAt, setForgotOtpExpiresAt] = useState<number | null>(null);
  const [forgotOtpAttempts, setForgotOtpAttempts] = useState(0);
  const [forgotUserEnteredOtp, setForgotUserEnteredOtp] = useState('');
  const [forgotCooldown, setForgotCooldown] = useState(0);
  
  // OTP State for Login
  const [otpSent, setOtpSent] = useState(false);
  const [generatedOtp, setGeneratedOtp] = useState('');
  const [loginChallenge, setLoginChallenge] = useState('');
  const [loginOtpExpiresAt, setLoginOtpExpiresAt] = useState<number | null>(null);
  const [loginOtpAttempts, setLoginOtpAttempts] = useState(0);
  const [userEnteredOtp, setUserEnteredOtp] = useState('');
  const [rememberDevice, setRememberDevice] = useState(true);
  const [tempUserId, setTempUserId] = useState('');
  const loginChallengeRef = useRef('');
  const loginSubmittingRef = useRef(false);
  const verifySubmittingRef = useRef(false);
  const loginOtpSeqRef = useRef(0);
  loginChallengeRef.current = loginChallenge;

  // Brute-force Login Protection (5 failed attempts -> 60s cooldown)
  const [loginFailedAttempts, setLoginFailedAttempts] = useState<number>(() => {
    try {
      const stored = parseInt(localStorage.getItem(LOGIN_ATTEMPTS_KEY) || '0', 10);
      return Number.isFinite(stored) && stored > 0 ? stored : 0;
    } catch {
      return 0;
    }
  });
  const [loginLockoutUntil, setLoginLockoutUntil] = useState<number>(() => {
    try {
      const stored = parseInt(localStorage.getItem(LOGIN_LOCKOUT_UNTIL_KEY) || '0', 10);
      return Number.isFinite(stored) && stored > Date.now() ? stored : 0;
    } catch {
      return 0;
    }
  });
  const [loginCooldown, setLoginCooldown] = useState<number>(() => {
    try {
      const stored = parseInt(localStorage.getItem(LOGIN_LOCKOUT_UNTIL_KEY) || '0', 10);
      if (Number.isFinite(stored) && stored > Date.now()) {
        return Math.ceil((stored - Date.now()) / 1000);
      }
    } catch {}
    return 0;
  });
  
  // Status state
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [infoMessage, setInfoMessage] = useState('');

  useEffect(() => {
    perfMarkLoginScreenVisible();
  }, []);

  // Load branches lazily ONLY when user switches to Registration view (never on login mount)
  useEffect(() => {
    if (isLogin || branchesList.length > 0) return;
    let active = true;
    import('../firebase/db')
      .then((m) => m.getBranches())
      .then((b) => {
        if (active) setBranchesList(b || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isLogin, branchesList.length]);

  useEffect(() => {
    if (sessionExpiredMessage) {
      setShowSplash(false);
    }
  }, [sessionExpiredMessage]);

  useEffect(() => {
    return registerNativeAuthBackHandler(() => {
      if (otpSent) {
        const wasChallengeFlow = Boolean(loginChallenge);
        setOtpSent(false);
        setGeneratedOtp('');
        setLoginChallenge('');
        setLoginOtpExpiresAt(null);
        setLoginOtpAttempts(0);
        setUserEnteredOtp('');
        setError('');
        setInfoMessage('');
        clearOtpProof();
        if (firebaseAuth.currentUser) {
          if (!wasChallengeFlow) {
            void deleteDoc(doc(db, 'liveLoginCodes', tempUserId || firebaseAuth.currentUser.uid)).catch(() => {});
          }
          void signOut(firebaseAuth).catch(() => {});
        }
        return true;
      }
      if (isForgotPassword) {
        setError('');
        setInfoMessage('');
        if (forgotStep > 1) {
          setForgotStep(1);
        } else {
          setIsForgotPassword(false);
          setForgotStep(1);
        }
        return true;
      }
      if (!isLogin) {
        setError('');
        setInfoMessage('');
        if (signupStep > 1) {
          setSignupStep((prev) => Math.max(1, prev - 1));
        } else {
          setIsLogin(true);
          setSignupStep(1);
        }
        return true;
      }
      return false;
    });
  }, [otpSent, loginChallenge, tempUserId, isForgotPassword, forgotStep, isLogin, signupStep]);

  // Cooldown timers
  useEffect(() => {
    let interval: any;
    if (signupCooldown > 0) {
      interval = setInterval(() => setSignupCooldown(c => (c > 0 ? c - 1 : 0)), 1000);
    }
    return () => clearInterval(interval);
  }, [signupCooldown]);

  useEffect(() => {
    let interval: any;
    if (forgotCooldown > 0) {
      interval = setInterval(() => setForgotCooldown(c => (c > 0 ? c - 1 : 0)), 1000);
    }
    return () => clearInterval(interval);
  }, [forgotCooldown]);

  useEffect(() => {
    if (!loginLockoutUntil || loginLockoutUntil <= Date.now()) {
      setLoginCooldown(0);
      return;
    }
    const updateRemaining = () => {
      const remaining = Math.ceil((loginLockoutUntil - Date.now()) / 1000);
      if (remaining <= 0) {
        setLoginCooldown(0);
        setLoginLockoutUntil(0);
        setLoginFailedAttempts(0);
        try {
          localStorage.removeItem(LOGIN_LOCKOUT_UNTIL_KEY);
          localStorage.removeItem(LOGIN_ATTEMPTS_KEY);
        } catch {}
      } else {
        setLoginCooldown(remaining);
      }
    };
    updateRemaining();
    const interval = setInterval(updateRemaining, 1000);
    return () => clearInterval(interval);
  }, [loginLockoutUntil]);

  const recordLoginFailure = (): boolean => {
    const next = loginFailedAttempts + 1;
    if (next >= LOGIN_MAX_FAILED_ATTEMPTS) {
      const until = Date.now() + LOGIN_LOCKOUT_MS;
      setLoginFailedAttempts(0);
      setLoginLockoutUntil(until);
      setLoginCooldown(Math.ceil(LOGIN_LOCKOUT_MS / 1000));
      try {
        localStorage.removeItem(LOGIN_ATTEMPTS_KEY);
        localStorage.setItem(LOGIN_LOCKOUT_UNTIL_KEY, String(until));
      } catch {}
      return true;
    } else {
      setLoginFailedAttempts(next);
      try {
        localStorage.setItem(LOGIN_ATTEMPTS_KEY, String(next));
      } catch {}
      return false;
    }
  };

  const resetLoginFailures = () => {
    setLoginFailedAttempts(0);
    setLoginLockoutUntil(0);
    setLoginCooldown(0);
    try {
      localStorage.removeItem(LOGIN_ATTEMPTS_KEY);
      localStorage.removeItem(LOGIN_LOCKOUT_UNTIL_KEY);
    } catch {}
  };

  const resetForm = () => {
    setEmail('');
    setPassword('');
    setFullName('');
    setRole('staff');
    setPhone('');
    setConfirmPassword('');
    setRequestedRole('staff');
    const firstBrand = getSellingSubBrands(null)[0]?.shortCode;
    setRequestedSubBrands(firstBrand ? [firstBrand] : ['GZ']);
    setDesignation('');
    setPhotoUrl('');
    setOtpSent(false);
    setGeneratedOtp('');
    setLoginOtpExpiresAt(null);
    setLoginOtpAttempts(0);
    setUserEnteredOtp('');
    setTempUserId('');
    setSignupStep(1);
    setEmailOtpVerified(false);
    setSignupOtpSent(false);
    setSignupGeneratedOtp('');
    setSignupOtpExpiresAt(null);
    setSignupOtpAttempts(0);
    setSignupUserEnteredOtp('');
    setForgotStep(1);
    setForgotGeneratedOtp('');
    setForgotOtpExpiresAt(null);
    setForgotOtpAttempts(0);
    setForgotUserEnteredOtp('');
    setError('');
    setInfoMessage('');
  };

  // Handle final registration submission (Step 3)
  const handleFinalSignup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfoMessage('');

    if (!emailOtpVerified) {
      setError('Please verify your email address with the OTP code before submitting registration.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    if (password.length < 6) {
      setError('Password must be at least 6 characters long.');
      return;
    }
    if (requestedSubBrands.length === 0) {
      setError('Please select at least one sub-brand access request.');
      return;
    }

    setLoading(true);
    try {
      const userCredential = await createUserWithEmailAndPassword(firebaseAuth, email, password);
      const userId = userCredential.user.uid;
      
      const isFirst = await initializeUser(userId, {
        name: fullName.trim(),
        email: email.toLowerCase().trim(),
        phone: phone.trim(),
        requestedRole: requestedRole,
        requestedSubBrandAccess: requestedSubBrands,
        designation: designation.trim() || undefined,
        photoUrl: photoUrl.trim() || undefined,
        dob,
        gender,
        nidNumber: nidNumber.trim(),
        alternativeMobile: alternativeMobile.trim() || undefined,
        presentAddress: presentAddress.trim(),
        permanentAddress: permanentAddress.trim() || undefined,
        requestedDepartment,
        requestedBranch: requestedBranch || undefined,
        requestedJoiningDate: requestedJoiningDate || undefined,
        requestedEmploymentType,
        status: 'pending_approval',
        active: false,
        role: null as any,
        subBrandAccess: []
      });
      
      await signOut(firebaseAuth);
      
      if (isFirst) {
        setInfoMessage('Congratulations! You are the first user in the system and have been auto-promoted to Super Admin. Please Sign In.');
        setIsLogin(true);
      } else {
        setSignupSuccess(true);
      }
    } catch (err: any) {
      console.warn('Registration attempt failed:', err.code || err.message);
      const errorCode = err.code || '';
      const errorMessage = err.message || '';
      
      if (errorCode === 'auth/email-already-in-use' || errorMessage.includes('email-already-in-use')) {
        setError('This email is already registered in the system. If you already have an account, please Sign In. If you forgot your password, use "Forgot Password".');
      } else if (errorCode === 'auth/weak-password' || errorMessage.includes('weak-password')) {
        setError('The password is too weak. Please choose a password with at least 6 characters.');
      } else if (errorCode === 'auth/invalid-email' || errorMessage.includes('invalid-email')) {
        setError('The email address is invalid. Please enter a valid email.');
      } else {
        setError(err.message || 'An error occurred during submission.');
      }
    } finally {
      setLoading(false);
    }
  };

  // Handle standard Login submission
  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loginSubmittingRef.current) return;
    setError('');
    setInfoMessage('');

    if (loginLockoutUntil > Date.now()) {
      const waitSec = Math.ceil((loginLockoutUntil - Date.now()) / 1000);
      setLoginCooldown(waitSec);
      setError(`Too many failed login attempts. Please wait ${waitSec}s before trying again.`);
      return;
    }

    const cleanEmail = email.toLowerCase().trim();
    const cleanPassword = password;

    if (!cleanEmail || !cleanPassword) {
      setError('Please enter both your email address and password.');
      return;
    }

    loginSubmittingRef.current = true;
    perfMarkLoginClicked();
    perfStartTimer('auth_credentials_and_otp_send');
    setLoading(true);

    try {
      let userId = '';
      let profile: UserProfile | null = null;
      let isPasswordValid = false;

      // Ensure persistence is initialized before signing in
      await authPersistenceReady;

      // Clear any previous OTP flag/proof on interactive sign-in until OTP is verified for this sign-in
      try {
        clearOtpProof();
        sessionStorage.removeItem('sat_otp_verified');
        localStorage.removeItem('sat_otp_verified');
        localStorage.removeItem('sat_active_uid');
      } catch {}

      // Step 1: Real Firebase Auth sign-in is mandatory
      let firestoreUnreachable = false;
      try {
        const userCredential = await signInWithEmailAndPassword(firebaseAuth, cleanEmail, cleanPassword);
        userId = userCredential.user.uid;
        isPasswordValid = true;
        resetLoginFailures();
        try {
          profile = await getUserProfile(userId, { strictFirestore: true });
        } catch (profileErr) {
          console.warn('SplashAndAuth: getUserProfile failed:', profileErr);
          firestoreUnreachable = true;
        }
        if (!profile && !firestoreUnreachable) {
          profile = await findUserProfileByEmail(cleanEmail);
        }
        if (isPermanentSuperAdminEmail(cleanEmail)) {
          try {
            const ensured = await ensurePermanentSuperAdminProfile(
              userId,
              cleanEmail,
              userCredential.user.displayName || profile?.name
            );
            if (ensured) {
              profile = ensured;
              firestoreUnreachable = false;
            }
          } catch (ensureErr) {
            console.warn('SplashAndAuth: ensurePermanentSuperAdminProfile failed:', ensureErr);
            if (!profile) firestoreUnreachable = true;
          }
        }
        verifiedProfileRef.current = profile;
      } catch (authErr: any) {
        if (authErr?.code === 'auth/too-many-requests') {
          const until = Date.now() + LOGIN_LOCKOUT_MS;
          setLoginLockoutUntil(until);
          setLoginCooldown(Math.ceil(LOGIN_LOCKOUT_MS / 1000));
          try {
            localStorage.setItem(LOGIN_LOCKOUT_UNTIL_KEY, String(until));
          } catch {}
          setError('Too many failed login attempts. Please wait 60 seconds before trying again.');
        } else if (authErr?.code === 'auth/network-request-failed') {
          setError('Network error reaching authentication service. Please check your connection and try again.');
        } else {
          const lockedOut = recordLoginFailure();
          if (lockedOut) {
            setError('Too many failed login attempts. Please wait 60 seconds before trying again.');
          } else {
            setError('Invalid email or password. Please verify your credentials or use "Forgot Password?".');
          }
        }
        setLoading(false);
        return;
      }

      if (isPasswordValid && firestoreUnreachable && !profile) {
        setError('Unable to load your operator profile from Firestore right now. Please check your connection and retry.');
        setLoading(false);
        return;
      }

      if (!isPasswordValid || !profile) {
        if (firebaseAuth.currentUser) {
          try { await signOut(firebaseAuth); } catch {}
        }
        setError('Invalid email or password. Please verify your credentials or use the "Forgot Password?" link.');
        setLoading(false);
        return;
      }

      if (profile.status === 'pending_approval') {
        if (firebaseAuth.currentUser) {
          try { await signOut(firebaseAuth); } catch {}
        }
        setError('Your account is still pending Super Admin approval.');
        setLoading(false);
        return;
      }

      if (profile.status === 'rejected') {
        if (firebaseAuth.currentUser) {
          try { await signOut(firebaseAuth); } catch {}
        }
        setError('Your registration request was not approved. Please contact your Super Admin.');
        setLoading(false);
        return;
      }

      if (profile.active === false && profile.role !== 'superadmin') {
        if (firebaseAuth.currentUser) {
          try { await signOut(firebaseAuth); } catch {}
        }
        setError('This account has been suspended or is inactive. Please contact your Super Admin.');
        setLoading(false);
        return;
      }

      // Heal legacy/mismatched profile ID to match Firebase Auth UID
      const authedUid = firebaseAuth.currentUser?.uid || userId;
      if (authedUid && profile.id !== authedUid) {
        const healedProfile: UserProfile = { ...profile, id: authedUid };
        if (firebaseAuth.currentUser) {
          try {
            await createUserProfile(authedUid, healedProfile);
            if (profile.id) {
              try {
                await deleteUserProfile(profile.id);
              } catch (delErr) {}
            }
            profile = (await getUserProfile(authedUid)) || healedProfile;
          } catch (healErr) {
            profile = healedProfile;
          }
        } else {
          profile = healedProfile;
        }
      }

      const now = Date.now();
      setLoginOtpAttempts(0);
      setUserEnteredOtp('');
      setTempUserId(profile.id);
      
      if (profile.role === 'staff') {
        const otp = generateSecureOtp();
        setLoginChallenge('');
        setGeneratedOtp(otp);
        setLoginOtpExpiresAt(now + OTP_TTL_MS);
        if (!firebaseAuth.currentUser) {
          setGeneratedOtp('');
          setLoginOtpExpiresAt(null);
          setError('Session expired, please log in again');
          setLoading(false);
          return;
        }
        try {
          await setDoc(doc(db, 'liveLoginCodes', profile.id), {
            staffUid: profile.id,
            staffName: profile.name,
            email: profile.email,
            otpCode: otp,
            generatedAt: now,
            expiresAt: now + OTP_TTL_MS
          });
          setOtpSent(true);
          setInfoMessage('Verification code generated. Please contact your Super Admin for your 6-digit login code.');
        } catch (dbErr: any) {
          setGeneratedOtp('');
          setLoginOtpExpiresAt(null);
          try { await signOut(firebaseAuth); } catch {}
          setError(dbErr?.message || 'Could not generate verification code, try again.');
        }
      } else {
        // Email-OTP login: NEVER generate or store OTP in browser; server creates OTP & returns signed challenge.
        const reqSeq = ++loginOtpSeqRef.current;
        setGeneratedOtp('');
        setLoginChallenge('');
        loginChallengeRef.current = '';
        setLoginOtpExpiresAt(null);
        const emailRes = await sendOTPEmail(cleanEmail, '', profile.name, { flow: 'login' });
        // Ignore stale response if a newer login OTP request has already been started
        if (loginOtpSeqRef.current !== reqSeq) {
          return;
        }
        if (!emailRes.success || !emailRes.challenge) {
          setGeneratedOtp('');
          setLoginChallenge('');
          loginChallengeRef.current = '';
          setLoginOtpExpiresAt(null);
          setTempUserId('');
          if (firebaseAuth.currentUser) {
            try { await signOut(firebaseAuth); } catch {}
          }
          setError(emailRes.error || 'Could not send the code, try again');
        } else {
          loginChallengeRef.current = emailRes.challenge;
          setLoginChallenge(emailRes.challenge);
          setLoginOtpExpiresAt(emailRes.expiresAt || now + OTP_TTL_MS);
          setOtpSent(true);
          setError('');
          setInfoMessage(`A verification code was sent to ${cleanEmail}.`);
        }
      }
    } catch (err: any) {
      if (err?.code === 'auth/user-not-found' || err?.code === 'auth/invalid-credential' || err?.code === 'auth/wrong-password') {
        recordLoginFailure();
        setError('Invalid email or password. Please verify your credentials or use "Forgot Password?".');
      } else {
        setError('Authentication failed. Please check your credentials and try again.');
      }
    } finally {
      loginSubmittingRef.current = false;
      perfEndTimer('auth_credentials_and_otp_send');
      setLoading(false);
    }
  };

  // Verify OTP Code for Login (OTP is strictly an additional check AFTER a real Firebase Auth sign-in)
  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (verifySubmittingRef.current) return;
    setError('');
    setInfoMessage('');

    const currentUser = firebaseAuth.currentUser;
    if (isFirebaseConfigured && !currentUser) {
      setOtpSent(false);
      setGeneratedOtp('');
      setLoginChallenge('');
      loginChallengeRef.current = '';
      setLoginOtpExpiresAt(null);
      setError('Session expired, please log in again');
      return;
    }

    const activeChallenge = loginChallengeRef.current || loginChallenge;
    const isServerChallengeFlow = Boolean(activeChallenge);

    if (!isServerChallengeFlow && !generatedOtp) {
      setOtpSent(false);
      setError('No active verification code. Please sign in again.');
      return;
    }

    if (loginOtpExpiresAt && Date.now() > loginOtpExpiresAt) {
      setGeneratedOtp('');
      setLoginChallenge('');
      loginChallengeRef.current = '';
      setLoginOtpExpiresAt(null);
      setLoginOtpAttempts(0);
      setUserEnteredOtp('');
      setOtpSent(false);
      if (currentUser) {
        if (!isServerChallengeFlow) {
          void deleteDoc(doc(db, 'liveLoginCodes', tempUserId || currentUser.uid)).catch(() => {});
        }
        try { await signOut(firebaseAuth); } catch {}
      }
      setError('Verification code expired. Please sign in again.');
      return;
    }

    if (loginOtpAttempts >= MAX_OTP_ATTEMPTS) {
      setGeneratedOtp('');
      setLoginChallenge('');
      loginChallengeRef.current = '';
      setLoginOtpExpiresAt(null);
      setLoginOtpAttempts(0);
      setUserEnteredOtp('');
      setOtpSent(false);
      if (currentUser) {
        if (!isServerChallengeFlow) {
          void deleteDoc(doc(db, 'liveLoginCodes', tempUserId || currentUser.uid)).catch(() => {});
        }
        try { await signOut(firebaseAuth); } catch {}
      }
      setError('Too many incorrect verification attempts. Please sign in again.');
      return;
    }

    const normalizedOtp = normalizeOtpDigits(userEnteredOtp);
    if (!/^\d{6}$/.test(normalizedOtp)) {
      setError('Please enter a valid 6-digit verification code.');
      return;
    }

    let isOtpValid = false;
    let verifiedProofToken = '';

    if (isServerChallengeFlow) {
      verifySubmittingRef.current = true;
      setLoading(true);
      try {
        const verifyRes = await verifyLoginOtpOnServer(activeChallenge, normalizedOtp, rememberDevice);
        if (verifyRes.success && verifyRes.proof) {
          isOtpValid = true;
          verifiedProofToken = verifyRes.proof;
        } else {
          setLoading(false);
          const isAuthCodeWrong = !verifyRes.code || verifyRes.code === 'INVALID_OTP';
          const nextAttempts = isAuthCodeWrong ? loginOtpAttempts + 1 : loginOtpAttempts;
          if (isAuthCodeWrong) {
            setLoginOtpAttempts(nextAttempts);
          }
          const mustReset =
            verifyRes.code === 'TOO_MANY_ATTEMPTS' ||
            verifyRes.code === 'AUTH_PROOF_SECRET_NOT_CONFIGURED' ||
            verifyRes.code === 'UNAUTHORIZED' ||
            nextAttempts >= MAX_OTP_ATTEMPTS;

          if (mustReset) {
            setLoginChallenge('');
            loginChallengeRef.current = '';
            setLoginOtpExpiresAt(null);
            setLoginOtpAttempts(0);
            setUserEnteredOtp('');
            setOtpSent(false);
            if (currentUser) {
              try { await signOut(firebaseAuth); } catch {}
            }
            setError(
              verifyRes.code === 'TOO_MANY_ATTEMPTS' ||
                verifyRes.code === 'AUTH_PROOF_SECRET_NOT_CONFIGURED' ||
                verifyRes.code === 'UNAUTHORIZED'
                ? verifyRes.error || 'Too many incorrect verification attempts. Please sign in again.'
                : 'Too many incorrect verification attempts. Please sign in again.'
            );
          } else {
            setError(
              isAuthCodeWrong
                ? 'Incorrect verification code. Please try again.'
                : verifyRes.error || 'Could not reach verification service. Please try again.'
            );
          }
          return;
        }
      } finally {
        if (!isOtpValid) {
          verifySubmittingRef.current = false;
        }
      }
    } else if (normalizedOtp === normalizeOtpDigits(generatedOtp) && generatedOtp.trim() !== '') {
      isOtpValid = true;
    }

    if (isOtpValid) {
      // Consume OTP / challenge immediately (single-use)
      setGeneratedOtp('');
      setLoginChallenge('');
      loginChallengeRef.current = '';
      setLoginOtpExpiresAt(null);
      setLoginOtpAttempts(0);
      setLoading(true);
      perfMarkLoginClicked();
      perfStartTimer('auth_otp_verify_to_workspace');
      try {
        const resolvedLookupId = currentUser?.uid || tempUserId;
        let profile =
          verifiedProfileRef.current &&
          (verifiedProfileRef.current.id === resolvedLookupId ||
            (email && verifiedProfileRef.current.email?.toLowerCase() === email.toLowerCase().trim()))
            ? verifiedProfileRef.current
            : await getUserProfile(resolvedLookupId, { strictFirestore: true });
        if (!profile && currentUser?.email) {
          profile = await findUserProfileByEmail(currentUser.email);
        }
        if (!profile && email) {
          profile = await findUserProfileByEmail(email.toLowerCase().trim());
        }
        if (currentUser && !profile && isPermanentSuperAdminEmail(currentUser.email || email)) {
          const ensured = await ensurePermanentSuperAdminProfile(
            currentUser.uid,
            currentUser.email || email,
            currentUser.displayName || undefined
          );
          if (ensured) {
            profile = ensured;
          }
        }
        if (!profile) {
          if (currentUser) {
            await signOut(firebaseAuth);
          }
          setError('This account is not registered in the system. Please contact your Super Admin.');
          setLoading(false);
          return;
        }

        if (currentUser?.uid && profile.id !== currentUser.uid) {
          profile = { ...profile, id: currentUser.uid };
        }

        try {
          if (profile.role === 'staff') {
            sessionStorage.setItem('sat_otp_verified', 'true');
            localStorage.setItem('sat_otp_verified', 'true');
          } else {
            if (!verifiedProofToken) {
              clearOtpProof();
              setError('Verification proof missing. Please sign in again.');
              setLoading(false);
              return;
            }
            saveOtpProof(verifiedProofToken, rememberDevice);
            sessionStorage.removeItem('sat_otp_verified');
            localStorage.removeItem('sat_otp_verified');
          }
          if (currentUser?.uid) {
            localStorage.setItem('sat_active_uid', currentUser.uid);
          }
          localStorage.setItem('sat_session_started_at', String(Date.now()));
          localStorage.setItem('sat_user_session', JSON.stringify(profile));
        } catch (e) {}

        if (profile.role === 'staff' && currentUser) {
          void deleteDoc(doc(db, 'liveLoginCodes', tempUserId || profile.id)).catch(() => {});
        }
        verifiedProfileRef.current = null;
        onDismissSessionExpired?.();
        onAuthSuccess(profile);
        perfEndTimer('auth_otp_verify_to_workspace');
      } catch (err: any) {
        setError(err.message || 'Error initializing profile after OTP.');
      } finally {
        verifySubmittingRef.current = false;
        setLoading(false);
      }
    } else {
      const nextAttempts = loginOtpAttempts + 1;
      setLoginOtpAttempts(nextAttempts);
      if (nextAttempts >= MAX_OTP_ATTEMPTS) {
        setGeneratedOtp('');
        setLoginChallenge('');
        setLoginOtpExpiresAt(null);
        setLoginOtpAttempts(0);
        setUserEnteredOtp('');
        setOtpSent(false);
        if (currentUser) {
          void deleteDoc(doc(db, 'liveLoginCodes', tempUserId || currentUser.uid)).catch(() => {});
          try { await signOut(firebaseAuth); } catch {}
        }
        setError('Too many incorrect verification attempts. Please sign in again.');
      } else {
        setError('Incorrect verification code. Please try again.');
      }
    }
  };

  // Splash Component Render
  if (showSplash) {
    return (
      <div className="sm-app-canvas dark min-h-screen bg-[#0f172b] flex flex-col justify-between items-center p-8 text-center select-none relative overflow-hidden">
        {/* Subtle dot-grid + drifting ambient glows */}
        <div aria-hidden="true" className="sm-dot-grid pointer-events-none absolute inset-0" />
        <div aria-hidden="true" className="sm-ambient-orb-blue pointer-events-none absolute -top-24 -left-16 w-[460px] h-[460px] rounded-full" />
        <div aria-hidden="true" className="sm-ambient-orb-gold pointer-events-none absolute -bottom-28 -right-16 w-[480px] h-[480px] rounded-full" />

        <div />

        {/* Logo Container */}
        <div className="relative z-10 flex flex-col items-center sm-page-enter">
          <div className="w-24 h-24 bg-[#151f36]/80 backdrop-blur-xl rounded-3xl flex items-center justify-center border border-[#d4af37]/35 shadow-[0_0_50px_rgba(212,175,55,0.18)] mb-5 overflow-hidden p-1.5">
            <img
              src={APP_LOGO_URL}
              alt={`${APP_NAME} Logo`}
              className="w-full h-full object-contain rounded-2xl"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = APP_LOGO_URL;
              }}
            />
          </div>
          
          <h1 className="text-3xl md:text-4xl font-extrabold text-[#e8ecf5] font-display tracking-tight">
            {APP_NAME}
          </h1>
          <p className="text-sm text-[#94a3b8] max-w-sm mt-2.5 leading-relaxed">
            Smart Inventory, Order &amp; Business Management System
          </p>

          {/* Sub brands logos/chips */}
          <div className="flex items-center gap-2.5 mt-7">
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#151f36]/80 backdrop-blur-md border border-amber-400/25 text-xs text-amber-300 font-bold font-sans shadow-xs">
              <img 
                src="/gz_logo.jpg" 
                alt="GadgetZu" 
                className="w-4.5 h-4.5 object-contain rounded bg-[var(--color-text-primary)]/90 p-0.5" 
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = "/gz_logo.jpg";
                }}
              />
              GadgetZu
            </div>
            <div className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#151f36]/80 backdrop-blur-md border border-sky-400/25 text-xs text-sky-300 font-bold font-sans shadow-xs">
              <img 
                src="/rtx_logo.jpg" 
                alt="RTX Gadget" 
                className="w-4.5 h-4.5 object-contain rounded bg-[var(--color-text-primary)]/90 p-0.5" 
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = "/rtx_logo.jpg";
                }}
              />
              RTX Gadget
            </div>
          </div>
        </div>

        <div className="relative z-10 w-full max-w-xs space-y-3.5">
          <button
            onClick={() => {
              setShowSplash(false);
              try {
                sessionStorage.setItem('sat_splash_seen', 'true');
              } catch (e) {}
            }}
            className="sm-btn-press w-full bg-[#d4af37] hover:bg-[#e6c35a] text-[#0f172b] font-extrabold py-3 px-6 rounded-xl shadow-[0_6px_24px_rgba(212,175,55,0.28)] font-sans text-sm cursor-pointer"
          >
            Launch System Console →
          </button>
          
          <p className="text-[11px] text-[#94a3b8] font-mono tracking-wider">
            SECURE ACCESS ENCRYPTED • LAPTOP EDITION
          </p>
        </div>
      </div>
    );
  }

  // Auth View: Distinctive Full-Screen Split Architectural Dark Layout
  return (
    <div className="sm-app-canvas dark min-h-screen w-full bg-[#0f172b] text-[#e8ecf5] flex flex-col lg:flex-row relative overflow-hidden font-sans">
      
      {/* Subtle Dot-Grid Pattern & Two Drifting Ambient Gradient Glows */}
      <div aria-hidden="true" className="sm-dot-grid pointer-events-none fixed inset-0 z-0" />
      <div aria-hidden="true" className="sm-ambient-orb-blue pointer-events-none fixed -top-32 -left-24 w-[580px] h-[580px] rounded-full z-0" />
      <div aria-hidden="true" className="sm-ambient-orb-gold pointer-events-none fixed -bottom-32 -right-20 w-[560px] h-[560px] rounded-full z-0" />

      {/* Top right PWA install button */}
      <div className="absolute top-4 right-4 z-30">
        <PWAInstallButton variant="compact" />
      </div>

      {/* LEFT BRAND PANEL (Desktop Laptop Viewport >= 1024px) */}
      <div className="hidden lg:flex lg:w-[48%] flex-col justify-between p-10 xl:p-14 relative z-10 border-r border-white/8 bg-[#111a2e]/45 backdrop-blur-md">
        <div>
          {/* Logo & Header */}
          <div className="flex items-center gap-3.5">
            <div className="w-12 h-12 bg-[#151f36]/90 rounded-2xl flex items-center justify-center border border-[#d4af37]/35 shadow-[0_0_28px_rgba(212,175,55,0.16)] p-1 overflow-hidden shrink-0">
              <img
                src={APP_LOGO_URL}
                alt={`${APP_NAME} Logo`}
                className="w-full h-full object-contain rounded-xl"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = APP_LOGO_URL;
                }}
              />
            </div>
            <div>
              <h1 className="text-lg font-black text-[#e8ecf5] tracking-tight uppercase font-display">
                {APP_NAME}
              </h1>
              <p className="text-[11px] font-mono text-[#d4af37] tracking-widest uppercase">
                Inventory &amp; Enterprise Core Platform
              </p>
            </div>
          </div>

          {/* Hero Pitch */}
          <div className="mt-10 space-y-3.5 max-w-lg">
            <div className="inline-flex items-center gap-2 text-[11px] font-mono font-bold uppercase tracking-[0.16em] text-[#d4af37]">
              <span className="w-5 h-px bg-[#d4af37]/70" />
              Command Workspace
            </div>
            <h2 className="text-3xl xl:text-[38px] font-black text-[#e8ecf5] tracking-tight leading-[1.12] font-display">
              Precision Inventory, Financials &amp; Multi-Branch Operations
            </h2>
            <p className="text-sm text-[#94a3b8] leading-relaxed">
              Designed explicitly for high-throughput laptop and desktop consoles. Manage product catalogs, serial stock operations, sales desks, and double-entry accounting in one unified ecosystem.
            </p>
          </div>

          {/* Subtle Editorial Divider + Sub-Brands */}
          <div className="mt-8 pt-7 border-t border-white/8">
            <p className="text-[11px] font-mono font-bold text-[#94a3b8] uppercase tracking-widest mb-3">
              Parent Importer HQ · Active Selling Sub-Brands
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              {sellingBrandsList.map((brand) => (
                <div
                  key={brand.shortCode}
                  className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-[#151f36]/70 backdrop-blur-md border border-white/8 text-xs font-bold text-[#e8ecf5]"
                >
                  {brand.logoUrl ? (
                    <img
                      src={imgUrl(brand.logoUrl, 'thumb')}
                      alt={brand.name}
                      className="w-4 h-4 rounded object-contain bg-[var(--color-text-primary)]/90 p-0.5"
                      onError={(e) => {
                        e.currentTarget.style.display = 'none';
                      }}
                    />
                  ) : (
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: brand.accentColor }}
                    />
                  )}
                  <span>
                    {brand.name} ({brand.shortCode})
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Feature Checklist */}
        <div className="space-y-2.5 max-w-lg">
          <div className="flex items-center gap-3 text-xs text-[#e8ecf5]/90">
            <CheckCircle2 size={15} className="text-[#d4af37] shrink-0" />
            <span>Real-time stock level synchronization &amp; automated low-stock alerts</span>
          </div>
          <div className="flex items-center gap-3 text-xs text-[#e8ecf5]/90">
            <CheckCircle2 size={15} className="text-[#d4af37] shrink-0" />
            <span>Role-based staff permissions &amp; full action audit trail</span>
          </div>
          <div className="flex items-center gap-3 text-xs text-[#e8ecf5]/90">
            <CheckCircle2 size={15} className="text-[#d4af37] shrink-0" />
            <span>Double-entry accounting, profit tracking &amp; instant Excel exports</span>
          </div>
        </div>

        {/* Footer info */}
        <div className="flex items-center justify-between text-[11px] font-mono text-[#94a3b8] pt-5 border-t border-white/8">
          <span>{APP_NAME} © 2026</span>
          <span>{formatAppVersionLabel(APP_NAME, getInjectedBuildVersionInfo())}</span>
        </div>
      </div>

      {/* RIGHT FORM CARD PANEL */}
      <div className="flex-1 flex flex-col justify-center items-center p-5 sm:p-10 lg:p-12 relative z-20 overflow-y-auto">
        <div className={`sm-page-enter w-full transition-all duration-300 ${!isLogin && !isForgotPassword && !signupSuccess ? 'max-w-2xl' : 'max-w-md'}`}>
          
          {/* Mobile Header Brand Lockup */}
          <div className="lg:hidden text-center mb-6">
            <div className="w-14 h-14 bg-[#151f36]/85 rounded-2xl flex items-center justify-center border border-[#d4af37]/35 shadow-lg p-1 mx-auto mb-2.5">
              <img
                src={APP_LOGO_URL}
                alt={`${APP_NAME} Logo`}
                className="w-full h-full object-contain rounded-xl"
                onError={(e) => {
                  e.currentTarget.onerror = null;
                  e.currentTarget.src = APP_LOGO_URL;
                }}
              />
            </div>
            <h2 className="text-xl font-black text-[#e8ecf5] tracking-tight font-display">{APP_NAME}</h2>
            <p className="text-[11px] font-mono text-[#d4af37] mt-0.5 uppercase tracking-widest">Inventory &amp; Enterprise Core</p>
          </div>

          {/* Form Header Title */}
          <div className="mb-5 text-center lg:text-left">
            <h2 className="text-2xl lg:text-[26px] font-black text-[#e8ecf5] tracking-tight font-display">
              {signupSuccess 
                ? 'Registration Submitted' 
                : otpSent 
                  ? 'Security Verification' 
                  : isForgotPassword 
                    ? 'Account Recovery' 
                    : isLogin 
                      ? 'Operator Console Login' 
                      : 'Employee Profile Registration'}
            </h2>
            <p className="mt-1 text-xs sm:text-sm text-[#94a3b8]">
              {signupSuccess
                ? 'Your profile is awaiting Super Admin activation.'
                : otpSent 
                  ? 'Enter the 6-digit verification code to complete sign-in.' 
                  : isForgotPassword 
                    ? 'Follow the wizard steps below to reset your password.' 
                    : isLogin 
                      ? 'Enter your credentials to access the workspace.' 
                      : 'Complete the employee application wizard to request access.'}
            </p>
          </div>

          {/* Glass Form Container */}
          <div className="sm-glass-card bg-[#151f36]/75 backdrop-blur-xl py-6 px-5 sm:px-7 shadow-[0_18px_50px_rgba(2,6,23,0.48)] rounded-2xl border border-white/8">
            
            {/* Session Expired Banner */}
            {sessionExpiredMessage && !error && (
              <div className="mb-5 bg-amber-500/12 border border-amber-400/35 text-amber-200 p-3.5 rounded-xl text-xs sm:text-sm flex items-start gap-2.5 animate-fade-in">
                <ShieldAlert size={17} className="text-amber-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-amber-100">{sessionExpiredMessage}</p>
                  <p className="mt-0.5 text-xs text-amber-200/80">Please verify your credentials to start an authenticated session.</p>
                </div>
              </div>
            )}

            {/* Error Alert Box */}
            {error && (
              <div className="mb-5 bg-rose-500/12 border border-rose-400/35 text-rose-200 p-3.5 rounded-xl text-xs sm:text-sm flex items-start gap-2.5 animate-fade-in">
                <ShieldAlert size={17} className="text-rose-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="font-bold text-rose-100">Authentication Alert</p>
                  <p className="mt-0.5 leading-relaxed">{error}</p>
                </div>
              </div>
            )}

            {/* Info Alert Box (never shown alongside an active red error alert) */}
            {infoMessage && !error && (
              <div className="mb-5 bg-emerald-500/12 border border-emerald-400/35 text-emerald-200 p-3.5 rounded-xl text-xs sm:text-sm flex items-start gap-2.5 animate-fade-in">
                <CheckCircle2 size={17} className="text-emerald-400 shrink-0 mt-0.5" />
                <div className="flex-1 min-w-0">
                  <p className="leading-relaxed">{infoMessage}</p>
                </div>
              </div>
            )}

            {signupSuccess ? (
              /* REGISTRATION SUCCESS VIEW */
              <div className="text-center space-y-5 py-5 sm-modal-enter">
                <div className="mx-auto w-18 h-18 bg-[#d4af37]/14 rounded-2xl flex items-center justify-center border border-[#d4af37]/40 text-[#d4af37] shadow-[0_0_32px_rgba(212,175,55,0.2)]">
                  <CheckCircle2 size={36} />
                </div>
                <div className="space-y-1.5">
                  <h3 className="text-lg font-bold text-[#e8ecf5] font-display">Application Received Successfully</h3>
                  <p className="text-xs sm:text-sm text-[#94a3b8] leading-relaxed max-w-md mx-auto">
                    Your employee registration request has been dispatched. Once your Super Admin approves your account and assigns role permissions, you will be able to log in.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setSignupSuccess(false);
                    setIsLogin(true);
                    resetForm();
                  }}
                  className="sm-btn-press w-full flex justify-center py-3 px-4 rounded-xl text-xs sm:text-sm font-extrabold text-[#0f172b] bg-[#d4af37] hover:bg-[#e6c35a] shadow-[0_6px_20px_rgba(212,175,55,0.22)] cursor-pointer"
                >
                  Return to Console Sign In
                </button>
              </div>
            ) : otpSent ? (
              /* OTP FORM */
              <form onSubmit={handleVerifyOtp} className="space-y-6">
                <div>
                  <label className="block text-xs font-mono font-bold uppercase tracking-wider text-slate-400 mb-2">
                    Enter 6-Digit OTP Verification Code
                  </label>
                  <div className="relative">
                    <KeyRound className="absolute top-3.5 left-3.5 text-slate-400" size={18} />
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      placeholder="6-digit code"
                      value={userEnteredOtp}
                      onChange={(e) => setUserEnteredOtp(normalizeOtpDigits(e.target.value).slice(0, 6))}
                      onPaste={(e) => {
                        const pasted = e.clipboardData?.getData('text') || '';
                        const normalized = normalizeOtpDigits(pasted).slice(0, 6);
                        if (normalized) {
                          e.preventDefault();
                          setUserEnteredOtp(normalized);
                        }
                      }}
                      className="pl-11 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-3 text-white placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-gold-500 focus:border-transparent text-center text-xl tracking-widest font-mono font-bold"
                      required
                    />
                  </div>
                </div>

                {loginChallenge && (
                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-[#0f172b]/60 border border-white/10 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={rememberDevice}
                      onChange={(e) => setRememberDevice(e.target.checked)}
                      className="mt-0.5 h-4 w-4 rounded border-slate-500 text-[#d4af37] accent-[#d4af37] cursor-pointer"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block text-xs font-semibold text-slate-200 leading-snug">
                        এই ডিভাইসে ৩০ দিন মনে রাখুন
                      </span>
                      <span className="block text-[11px] text-slate-400 leading-snug mt-0.5">
                        শুধু নিজের বিশ্বস্ত ফোন/কম্পিউটারে টিক দিন
                      </span>
                    </span>
                  </label>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full flex justify-center py-3.5 px-4 rounded-xl text-xs sm:text-sm font-extrabold text-slate-950 bg-[#d4af37] hover:bg-[#e6c35a] transition-all cursor-pointer shadow-md"
                >
                  {loading ? 'Verifying Code...' : 'Verify OTP & Enter Console →'}
                </button>

                <div className="text-center">
                  <button
                    type="button"
                    onClick={async () => {
                      const wasChallengeFlow = Boolean(loginChallenge);
                      setOtpSent(false);
                      setGeneratedOtp('');
                      setLoginChallenge('');
                      setLoginOtpExpiresAt(null);
                      setLoginOtpAttempts(0);
                      setUserEnteredOtp('');
                      setError('');
                      setInfoMessage('');
                      clearOtpProof();
                      if (firebaseAuth.currentUser) {
                        if (!wasChallengeFlow) {
                          void deleteDoc(doc(db, 'liveLoginCodes', tempUserId || firebaseAuth.currentUser.uid)).catch(() => {});
                        }
                        try { await signOut(firebaseAuth); } catch {}
                      }
                    }}
                    className="text-xs text-slate-400 hover:text-white underline cursor-pointer"
                  >
                    ← Back to Login Credentials
                  </button>
                </div>
              </form>
            ) : (
              /* FORGOT PASSWORD / REGISTRATION WIZARD / LOGIN FORMS */
              <form onSubmit={isForgotPassword ? (e) => e.preventDefault() : (!isLogin ? (signupStep === 3 ? handleFinalSignup : (e) => e.preventDefault()) : handleAuthSubmit)} className="space-y-5">
                
                {/* FORGOT PASSWORD WIZARD FLOW */}
                {isForgotPassword ? (
                  <div className="space-y-5">
                    <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                      <span className="text-xs font-mono font-bold uppercase tracking-wider text-gold-400">
                        Step {forgotStep} of 3 — Password Recovery
                      </span>
                      <div className="flex gap-1.5">
                        {[1, 2, 3].map(s => (
                          <div key={s} className={`w-6 h-1.5 rounded-full transition-all ${forgotStep >= s ? 'bg-gold-500' : 'bg-slate-800'}`} />
                        ))}
                      </div>
                    </div>

                    {forgotStep === 1 && (
                      <div className="space-y-4">
                        <div className="p-3 bg-[#0f172b]/80 border border-white/10 rounded-xl text-xs text-slate-300">
                          Enter your registered account email address. We will email you a 6-digit verification code or a password reset link.
                        </div>
                        <div>
                          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                            Account Email <span className="text-red-400">*</span>
                          </label>
                          <div className="mt-1 relative">
                            <Mail className="absolute top-3.5 left-3 text-slate-400" size={18} />
                            <input
                              type="email"
                              placeholder="you@example.com"
                              value={email}
                              onChange={(e) => setEmail(e.target.value)}
                              className="pl-10 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                              required
                            />
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={loading || forgotCooldown > 0}
                          onClick={async () => {
                            const cleanEmail = email.trim();
                            if (!cleanEmail || !cleanEmail.includes('@')) {
                              setError('Please enter a valid account email.');
                              return;
                            }
                            setError('');
                            setInfoMessage('');
                            setLoading(true);
                            try {
                              const code = generateSecureOtp();
                              const emailRes = await sendOTPEmail(cleanEmail, code, 'User', { flow: 'forgot_password' });
                              if (!emailRes.success) {
                                setForgotGeneratedOtp('');
                                setForgotOtpExpiresAt(null);
                                setError(emailRes.error || 'Could not send the code, try again');
                                return;
                              }
                              setForgotGeneratedOtp(code);
                              setForgotOtpExpiresAt(Date.now() + OTP_TTL_MS);
                              setForgotOtpAttempts(0);
                              setForgotUserEnteredOtp('');
                              setForgotCooldown(60);
                              setForgotStep(2);
                              setInfoMessage(`A verification code was sent to ${cleanEmail}.`);
                            } catch (err: any) {
                              setForgotGeneratedOtp('');
                              setForgotOtpExpiresAt(null);
                              setError(err?.message || 'Could not send the code, try again');
                            } finally {
                              setLoading(false);
                            }
                          }}
                          className="w-full py-3.5 px-4 rounded-xl text-xs sm:text-sm font-extrabold text-slate-950 bg-[#d4af37] hover:bg-[#e6c35a] transition-all cursor-pointer disabled:opacity-50"
                        >
                          {loading ? 'Sending Code...' : forgotCooldown > 0 ? `Please wait ${forgotCooldown}s` : 'Send Verification Code →'}
                        </button>
                        <button
                          type="button"
                          disabled={loading}
                          onClick={async () => {
                            const cleanEmail = email.trim();
                            if (!cleanEmail || !cleanEmail.includes('@')) {
                              setError('Please enter a valid account email.');
                              return;
                            }
                            setError('');
                            setLoading(true);
                            try {
                              await sendPasswordResetEmail(firebaseAuth, cleanEmail);
                              setForgotStep(3);
                              setInfoMessage(`Password reset email sent to ${cleanEmail}. Please check your inbox.`);
                            } catch {
                              setError('Could not send password reset email. Please verify the address and try again.');
                            } finally {
                              setLoading(false);
                            }
                          }}
                          className="w-full py-2.5 px-4 rounded-xl text-xs font-semibold text-gold-400 bg-[#0f172b]/80 border border-white/10 hover:bg-slate-800 transition-all cursor-pointer"
                        >
                          Send Password Reset Email Link
                        </button>
                      </div>
                    )}

                    {forgotStep === 2 && (
                      <div className="space-y-4">
                        <div className="p-3 bg-[#0f172b]/80 border border-white/10 rounded-xl text-xs text-slate-300">
                          Enter the 6-digit verification code sent to your email. The code expires in 5 minutes.
                        </div>
                        <div>
                          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">
                            6-Digit OTP Code <span className="text-red-400">*</span>
                          </label>
                          <input
                            type="text"
                            maxLength={6}
                            placeholder="6-digit code"
                            value={forgotUserEnteredOtp}
                            onChange={(e) => setForgotUserEnteredOtp(e.target.value.replace(/\D/g, ''))}
                            className="w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-3 text-white text-center font-mono tracking-widest text-xl focus:ring-2 focus:ring-gold-500"
                          />
                        </div>
                        <div className="flex items-center justify-between text-xs">
                          <button
                            type="button"
                            disabled={forgotCooldown > 0 || loading}
                            onClick={async () => {
                              if (forgotCooldown > 0 || loading) return;
                              const cleanEmail = email.trim();
                              setError('');
                              setLoading(true);
                              try {
                                const code = generateSecureOtp();
                                const emailRes = await sendOTPEmail(cleanEmail, code, 'User', { flow: 'forgot_password' });
                                if (!emailRes.success) {
                                  setError(emailRes.error || 'Could not send the code, try again');
                                  return;
                                }
                                setForgotGeneratedOtp(code);
                                setForgotOtpExpiresAt(Date.now() + OTP_TTL_MS);
                                setForgotOtpAttempts(0);
                                setForgotUserEnteredOtp('');
                                setForgotCooldown(60);
                                setInfoMessage(`A new verification code was sent to ${cleanEmail}.`);
                              } catch (err: any) {
                                setError(err?.message || 'Could not send the code, try again');
                              } finally {
                                setLoading(false);
                              }
                            }}
                            className="text-gold-400 hover:underline disabled:opacity-50 cursor-pointer"
                          >
                            {forgotCooldown > 0 ? `Resend Code in ${forgotCooldown}s` : 'Resend Verification Code'}
                          </button>
                        </div>
                        <div className="flex gap-2 pt-2">
                          <button
                            type="button"
                            onClick={() => {
                              setForgotStep(1);
                              setForgotGeneratedOtp('');
                              setForgotOtpExpiresAt(null);
                              setForgotOtpAttempts(0);
                              setError('');
                            }}
                            className="px-4 py-3 bg-slate-950 hover:bg-slate-800 text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                          >
                            ← Back
                          </button>
                          <button
                            type="button"
                            disabled={loading}
                            onClick={async () => {
                              if (!forgotGeneratedOtp) {
                                setError('No active verification code. Please request a new code.');
                                return;
                              }
                              if (forgotOtpExpiresAt && Date.now() > forgotOtpExpiresAt) {
                                setForgotGeneratedOtp('');
                                setForgotOtpExpiresAt(null);
                                setForgotOtpAttempts(0);
                                setError('Verification code expired. Please request a new code.');
                                return;
                              }
                              if (forgotOtpAttempts >= MAX_OTP_ATTEMPTS) {
                                setForgotGeneratedOtp('');
                                setForgotOtpExpiresAt(null);
                                setForgotOtpAttempts(0);
                                setError('Too many invalid attempts. Please request a new code.');
                                return;
                              }
                              if (forgotUserEnteredOtp.trim() === forgotGeneratedOtp.trim()) {
                                setForgotGeneratedOtp('');
                                setForgotOtpExpiresAt(null);
                                setForgotOtpAttempts(0);
                                setForgotUserEnteredOtp('');
                                setError('');
                                setLoading(true);
                                try {
                                  await sendPasswordResetEmail(firebaseAuth, email.trim());
                                  setForgotStep(3);
                                  setInfoMessage(`OTP verified! A password reset link has been sent to ${email.trim()}.`);
                                } catch {
                                  setError('Could not send password reset email. Please try again.');
                                } finally {
                                  setLoading(false);
                                }
                              } else {
                                const nextAttempts = forgotOtpAttempts + 1;
                                setForgotOtpAttempts(nextAttempts);
                                if (nextAttempts >= MAX_OTP_ATTEMPTS) {
                                  setForgotGeneratedOtp('');
                                  setForgotOtpExpiresAt(null);
                                  setForgotOtpAttempts(0);
                                  setError('Too many invalid attempts. Please request a new code.');
                                } else {
                                  setError('Invalid OTP code. Please check and try again.');
                                }
                              }
                            }}
                            className="flex-1 py-3 bg-[#d4af37] hover:bg-[#e6c35a] text-[#0f172b] font-extrabold rounded-xl text-xs sm:text-sm cursor-pointer disabled:opacity-50"
                          >
                            {loading ? 'Sending Reset Link...' : 'Verify & Send Reset Link →'}
                          </button>
                        </div>
                      </div>
                    )}

                    {forgotStep === 3 && (
                      <div className="space-y-4 text-center py-4">
                        <div className="w-16 h-16 bg-emerald-500/20 text-emerald-400 rounded-full flex items-center justify-center mx-auto border border-emerald-500/40">
                          <CheckCircle2 size={32} />
                        </div>
                        <h4 className="text-lg font-bold text-white">Password Reset Email Sent</h4>
                        <div className="text-xs text-slate-300 leading-relaxed text-left bg-slate-950 p-3.5 rounded-xl border border-slate-800 space-y-2">
                          <p>
                            Check the inbox for <strong className="text-gold-400">{email}</strong> and follow the link to choose a new password.
                          </p>
                          <p>Once your password is updated, return here to sign in.</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setIsForgotPassword(false);
                            setForgotStep(1);
                            setForgotGeneratedOtp('');
                            setForgotOtpExpiresAt(null);
                            setForgotOtpAttempts(0);
                            setForgotUserEnteredOtp('');
                            setError('');
                            setInfoMessage('');
                          }}
                          className="w-full py-3.5 bg-[#d4af37] hover:bg-[#e6c35a] text-[#0f172b] font-extrabold rounded-xl text-xs sm:text-sm cursor-pointer mt-2"
                        >
                          Return to Sign In →
                        </button>
                      </div>
                    )}

                    {forgotStep < 3 && (
                      <div className="text-center pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            setIsForgotPassword(false);
                            setForgotStep(1);
                            setForgotGeneratedOtp('');
                            setForgotOtpExpiresAt(null);
                            setForgotOtpAttempts(0);
                            setForgotUserEnteredOtp('');
                            setError('');
                            setInfoMessage('');
                          }}
                          className="text-xs text-slate-400 hover:text-white underline cursor-pointer"
                        >
                          Cancel and Return to Sign In
                        </button>
                      </div>
                    )}
                  </div>
                ) : !isLogin ? (
                  /* STEP-BY-STEP EMPLOYEE REGISTRATION WIZARD */
                  <div className="space-y-5">
                    <div className="flex items-center justify-between pb-3 border-b border-slate-800">
                      <span className="text-xs font-mono font-bold uppercase tracking-wider text-gold-400">
                        Step {signupStep} of 3 — Employee Registration
                      </span>
                      <div className="flex gap-1.5">
                        {[1, 2, 3].map(s => (
                          <div key={s} className={`w-8 h-1.5 rounded-full transition-all ${signupStep >= s ? 'bg-gold-500' : 'bg-slate-800'}`} />
                        ))}
                      </div>
                    </div>

                    {signupStep === 1 && (
                      <div className="space-y-4">
                        <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                          <User size={14} className="text-gold-400" /> Section 1 — Personal Information
                        </h3>
                        <div>
                          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                            Full Name <span className="text-red-400">*</span>
                          </label>
                          <input
                            type="text"
                            placeholder="Your Full Name"
                            value={fullName}
                            onChange={(e) => setFullName(e.target.value)}
                            className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                            Profile Photo URL <span className="text-red-400">*</span>
                          </label>
                          <input
                            type="url"
                            placeholder="https://example.com/photo.jpg"
                            value={photoUrl}
                            onChange={(e) => setPhotoUrl(e.target.value)}
                            className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Date of Birth <span className="text-red-400">*</span>
                            </label>
                            <input
                              type="date"
                              value={dob}
                              onChange={(e) => setDob(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Gender <span className="text-red-400">*</span>
                            </label>
                            <select
                              value={gender}
                              onChange={(e) => setGender(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            >
                              <option value="Male">Male</option>
                              <option value="Female">Female</option>
                              <option value="Other">Other</option>
                            </select>
                          </div>
                        </div>
                        <div>
                          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                            National ID (NID) / Birth Certificate <span className="text-red-400">*</span>
                          </label>
                          <input
                            type="text"
                            placeholder="National ID Number"
                            value={nidNumber}
                            onChange={(e) => setNidNumber(e.target.value)}
                            className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                          />
                        </div>
                        <div className="pt-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (!fullName.trim() || !photoUrl.trim() || !dob || !nidNumber.trim()) {
                                setError('Please fill in all required fields in Personal Information.');
                                return;
                              }
                              const trimmedPhoto = photoUrl.trim().toLowerCase();
                              if (!trimmedPhoto.startsWith('https://') && !trimmedPhoto.startsWith('http://')) {
                                setError('Profile Photo URL must be a valid cloud https:// image URL (base64 data URLs are not permitted).');
                                return;
                              }
                              setError('');
                              setSignupStep(2);
                            }}
                            className="w-full py-3 bg-[#d4af37] hover:bg-[#e6c35a] text-[#0f172b] font-extrabold rounded-xl text-xs sm:text-sm transition-all cursor-pointer"
                          >
                            Next: Contact & Verification →
                          </button>
                        </div>
                      </div>
                    )}

                    {signupStep === 2 && (
                      <div className="space-y-4">
                        <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                          <Phone size={14} className="text-gold-400" /> Section 2 — Contact & Email Verification
                        </h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Mobile Number (BD) <span className="text-red-400">*</span>
                            </label>
                            <input
                              type="tel"
                              placeholder="01700000000"
                              value={phone}
                              onChange={(e) => setPhone(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Alternative Mobile (Opt.)
                            </label>
                            <input
                              type="tel"
                              placeholder="01800000000"
                              value={alternativeMobile}
                              onChange={(e) => setAlternativeMobile(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            />
                          </div>
                        </div>

                        <div>
                          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                            Personal Email (Login & OTP) <span className="text-red-400">*</span>
                          </label>
                          <div className="mt-1 flex gap-2">
                            <input
                              type="email"
                              placeholder="email@domain.com"
                              value={email}
                              disabled={emailOtpVerified}
                              onChange={(e) => setEmail(e.target.value)}
                              className="flex-1 bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500 disabled:opacity-50"
                            />
                            {!emailOtpVerified && (
                              <button
                                type="button"
                                disabled={signupCooldown > 0}
                                onClick={async () => {
                                  if (!email.trim() || !email.includes('@')) {
                                    setError('Please enter a valid email address first.');
                                    return;
                                  }
                                  setError('');
                                  const code = generateSecureOtp();
                                  const emailRes = await sendOTPEmail(email.trim(), code, fullName || 'Applicant', { flow: 'signup' });
                                  if (!emailRes.success) {
                                    setSignupGeneratedOtp('');
                                    setSignupOtpExpiresAt(null);
                                    setError(emailRes.error || 'Could not send the code, try again');
                                    return;
                                  }
                                  setSignupGeneratedOtp(code);
                                  setSignupOtpExpiresAt(Date.now() + OTP_TTL_MS);
                                  setSignupOtpAttempts(0);
                                  setSignupUserEnteredOtp('');
                                  setSignupOtpSent(true);
                                  setSignupCooldown(45);
                                  setInfoMessage(`Verification OTP sent to ${email.trim()}`);
                                }}
                                className="px-4 py-2 bg-[#d4af37] hover:bg-[#e6c35a] text-[#0f172b] font-bold rounded-xl text-xs whitespace-nowrap cursor-pointer disabled:opacity-50"
                              >
                                {signupCooldown > 0 ? `${signupCooldown}s` : 'Send OTP'}
                              </button>
                            )}
                            {emailOtpVerified && (
                              <span className="px-3 py-2 bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 rounded-xl text-xs font-bold flex items-center gap-1">
                                <CheckCircle2 size={14} /> Verified
                              </span>
                            )}
                          </div>
                        </div>

                        {signupOtpSent && !emailOtpVerified && (
                          <div className="p-3 bg-[var(--color-input-bg)] border border-gold-500/40 rounded-xl space-y-2">
                            <div className="flex gap-2">
                              <input
                                type="text"
                                maxLength={6}
                                placeholder="6-digit code"
                                value={signupUserEnteredOtp}
                                onChange={(e) => setSignupUserEnteredOtp(e.target.value.replace(/\D/g, ''))}
                                className="flex-1 bg-[var(--color-input-bg)] border border-[var(--color-input-border)] rounded-xl py-2 px-3 text-[var(--color-input-text)] placeholder:text-[var(--color-placeholder)] font-mono text-center tracking-widest text-sm focus:outline-hidden focus:ring-2 focus:ring-gold-500"
                              />
                              <button
                                type="button"
                                onClick={() => {
                                  if (!signupGeneratedOtp) {
                                    setError('No active verification code. Please click Resend Verification Code.');
                                    return;
                                  }
                                  if (signupOtpExpiresAt && Date.now() > signupOtpExpiresAt) {
                                    setSignupGeneratedOtp('');
                                    setSignupOtpExpiresAt(null);
                                    setSignupOtpAttempts(0);
                                    setError('Verification code expired. Please resend a new code.');
                                    return;
                                  }
                                  if (signupOtpAttempts >= MAX_OTP_ATTEMPTS) {
                                    setSignupGeneratedOtp('');
                                    setSignupOtpExpiresAt(null);
                                    setSignupOtpAttempts(0);
                                    setError('Too many invalid OTP attempts. Please resend a new code.');
                                    return;
                                  }
                                  if (signupUserEnteredOtp.trim() === signupGeneratedOtp.trim()) {
                                    setSignupGeneratedOtp('');
                                    setSignupOtpExpiresAt(null);
                                    setSignupOtpAttempts(0);
                                    setEmailOtpVerified(true);
                                    setInfoMessage('Email successfully verified!');
                                    setError('');
                                  } else {
                                    const nextAttempts = signupOtpAttempts + 1;
                                    setSignupOtpAttempts(nextAttempts);
                                    if (nextAttempts >= MAX_OTP_ATTEMPTS) {
                                      setSignupGeneratedOtp('');
                                      setSignupOtpExpiresAt(null);
                                      setSignupOtpAttempts(0);
                                      setError('Too many invalid OTP attempts. Please resend a new code.');
                                    } else {
                                      setError('Invalid OTP code. Please try again.');
                                    }
                                  }
                                }}
                                className="px-4 py-2 bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold rounded-xl text-xs cursor-pointer"
                              >
                                Verify Code
                              </button>
                            </div>
                            <div className="flex justify-between items-center text-[11px] pt-1">
                              <button
                                type="button"
                                disabled={signupCooldown > 0}
                                onClick={async () => {
                                  if (signupCooldown > 0) return;
                                  setError('');
                                  const code = generateSecureOtp();
                                  const emailRes = await sendOTPEmail(email.trim(), code, fullName || 'Applicant', { flow: 'signup' });
                                  if (!emailRes.success) {
                                    setError(emailRes.error || 'Could not send the code, try again');
                                    return;
                                  }
                                  setSignupGeneratedOtp(code);
                                  setSignupOtpExpiresAt(Date.now() + OTP_TTL_MS);
                                  setSignupOtpAttempts(0);
                                  setSignupUserEnteredOtp('');
                                  setSignupCooldown(45);
                                  setInfoMessage('New OTP code sent!');
                                }}
                                className="text-gold-400 hover:underline disabled:opacity-50 cursor-pointer"
                              >
                                {signupCooldown > 0 ? `Resend Code in ${signupCooldown}s` : 'Resend Verification Code'}
                              </button>
                            </div>
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Present Address <span className="text-red-400">*</span>
                            </label>
                            <textarea
                              rows={2}
                              placeholder="Current address..."
                              value={presentAddress}
                              onChange={(e) => setPresentAddress(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500 resize-none"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Permanent Address (Opt.)
                            </label>
                            <textarea
                              rows={2}
                              placeholder="Permanent address..."
                              value={permanentAddress}
                              onChange={(e) => setPermanentAddress(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500 resize-none"
                            />
                          </div>
                        </div>

                        <div className="flex gap-2 pt-2">
                          <button
                            type="button"
                            onClick={() => setSignupStep(1)}
                            className="px-4 py-3 bg-slate-950 hover:bg-slate-800 text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                          >
                            ← Back
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (!phone.trim() || !email.trim() || !presentAddress.trim()) {
                                setError('Please fill in all required contact fields.');
                                return;
                              }
                              if (!emailOtpVerified) {
                                setError('Please verify your email with OTP before proceeding to Step 3.');
                                return;
                              }
                              setError('');
                              setSignupStep(3);
                            }}
                            className="flex-1 py-3 bg-[#d4af37] hover:bg-[#e6c35a] text-[#0f172b] font-extrabold rounded-xl text-xs sm:text-sm cursor-pointer"
                          >
                            Next: Employment & Credentials →
                          </button>
                        </div>
                      </div>
                    )}

                    {signupStep === 3 && (
                      <div className="space-y-4">
                        <h3 className="text-xs font-bold text-slate-300 uppercase tracking-wider flex items-center gap-1.5">
                          <Briefcase size={14} className="text-gold-400" /> Section 3 — Employment Request & Credentials
                        </h3>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Requested Department
                            </label>
                            <select
                              value={requestedDepartment}
                              onChange={(e) => setRequestedDepartment(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            >
                              <option value="Sales">Sales & Distribution</option>
                              <option value="Warehouse">Warehouse & Inventory</option>
                              <option value="Accounts">Accounts & Finance</option>
                              <option value="Marketing">Marketing & Growth</option>
                              <option value="Operations">Operations & Logistics</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Requested Designation
                            </label>
                            <input
                              type="text"
                              placeholder="e.g. Senior Executive"
                              value={designation}
                              onChange={(e) => setDesignation(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            />
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Branch
                            </label>
                            <select
                              value={requestedBranch}
                              onChange={(e) => setRequestedBranch(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            >
                              <option value="">Select Branch...</option>
                              {branchesList.map(b => (
                                <option key={b.id} value={b.name}>{b.name}</option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Joining Date
                            </label>
                            <input
                              type="date"
                              value={requestedJoiningDate}
                              onChange={(e) => setRequestedJoiningDate(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Employment Type
                            </label>
                            <select
                              value={requestedEmploymentType}
                              onChange={(e) => setRequestedEmploymentType(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            >
                              <option value="Full-Time">Full-Time</option>
                              <option value="Part-Time">Part-Time</option>
                              <option value="Contract">Contract</option>
                              <option value="Intern">Intern</option>
                            </select>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Requested Role Level <span className="text-red-400">*</span>
                            </label>
                            <select
                              value={requestedRole}
                              onChange={(e) => setRequestedRole(e.target.value as any)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            >
                              <option value="staff">Staff (Operator)</option>
                              <option value="manager">Manager</option>
                              <option value="admin">Admin</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Selling Sub-brand Access <span className="text-red-400">*</span>
                            </label>
                            <div className="mt-1 grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                              {sellingBrandsList.map((brand) => {
                                const isSelected = requestedSubBrands.includes(brand.shortCode);
                                return (
                                  <button
                                    key={brand.shortCode}
                                    type="button"
                                    onClick={() => {
                                      if (isSelected) {
                                        setRequestedSubBrands(
                                          requestedSubBrands.filter((b) => b !== brand.shortCode)
                                        );
                                      } else {
                                        setRequestedSubBrands([...requestedSubBrands, brand.shortCode]);
                                      }
                                    }}
                                    className={`py-2 px-2 text-center rounded-lg text-xs font-bold transition-all cursor-pointer ${
                                      isSelected
                                        ? 'bg-gold-500/20 text-gold-300 border border-gold-500'
                                        : 'bg-[var(--color-input-bg)] text-slate-400 border border-white/10 hover:border-white/20'
                                    }`}
                                  >
                                    {brand.name} ({brand.shortCode})
                                  </button>
                                );
                              })}
                            </div>
                          </div>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Account Password <span className="text-red-400">*</span>
                            </label>
                            <input
                              type="password"
                              placeholder="••••••••"
                              value={password}
                              onChange={(e) => setPassword(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            />
                          </div>
                          <div>
                            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400">
                              Confirm Password <span className="text-red-400">*</span>
                            </label>
                            <input
                              type="password"
                              placeholder="••••••••"
                              value={confirmPassword}
                              onChange={(e) => setConfirmPassword(e.target.value)}
                              className="mt-1 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-2.5 px-3 text-white text-sm focus:ring-2 focus:ring-gold-500"
                            />
                          </div>
                        </div>

                        <div className="flex gap-2 pt-2">
                          <button
                            type="button"
                            onClick={() => setSignupStep(2)}
                            className="px-4 py-3 bg-slate-950 hover:bg-slate-800 text-slate-300 rounded-xl text-xs font-bold cursor-pointer"
                          >
                            ← Back
                          </button>
                          <button
                            type="button"
                            disabled={loading}
                            onClick={handleFinalSignup}
                            className="flex-1 py-3 bg-[#d4af37] hover:bg-[#e6c35a] text-[#0f172b] font-extrabold rounded-xl text-xs sm:text-sm cursor-pointer"
                          >
                            {loading ? 'Submitting Application...' : 'Submit Registration Request'}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="text-center pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setIsLogin(true);
                          setSignupStep(1);
                          setError('');
                        }}
                        className="text-xs text-gold-400 hover:underline cursor-pointer"
                      >
                        Already have an account? Sign In
                      </button>
                    </div>
                  </div>
                ) : (
                  /* STANDARD LOGIN FORM */
                  <div className="space-y-4">
                    <div>
                      <label className="block text-xs font-mono font-bold uppercase tracking-wider text-slate-400">
                        Email Address
                      </label>
                      <div className="mt-1.5 relative">
                        <Mail className="absolute top-3.5 left-3.5 text-slate-400" size={18} />
                        <input
                          type="email"
                          placeholder="you@example.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          className="pl-11 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-3 text-white text-sm focus:outline-none focus:ring-2 focus:ring-gold-500 focus:border-transparent font-medium"
                          required
                        />
                      </div>
                    </div>

                    <div>
                      <div className="flex justify-between items-center">
                        <label className="block text-xs font-mono font-bold uppercase tracking-wider text-slate-400">
                          Account Password
                        </label>
                        <button
                          type="button"
                          onClick={() => {
                            setIsForgotPassword(true);
                            setForgotStep(1);
                            setError('');
                            setInfoMessage('');
                          }}
                          className="text-xs text-gold-400 hover:underline cursor-pointer font-semibold"
                        >
                          Forgot Password?
                        </button>
                      </div>
                      <div className="mt-1.5 relative">
                        <Lock className="absolute top-3.5 left-3.5 text-slate-400" size={18} />
                        <input
                          type={showPassword ? 'text' : 'password'}
                          placeholder="••••••••"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                          className="pl-11 pr-11 w-full bg-[#0f172b]/80 border border-white/10 rounded-xl py-3 text-white text-sm focus:outline-none focus:ring-2 focus:ring-gold-500 focus:border-transparent font-medium"
                          required
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword(!showPassword)}
                          className="absolute top-3.5 right-3.5 text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                          title={showPassword ? 'Hide password' : 'Show password'}
                        >
                          {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                        </button>
                      </div>
                    </div>

                    <div className="pt-2">
                      <button
                        type="submit"
                        disabled={loading || loginCooldown > 0}
                        className="w-full flex justify-center items-center gap-2 py-3.5 px-4 border border-transparent rounded-xl shadow-lg text-xs sm:text-sm font-extrabold text-slate-950 bg-[#d4af37] hover:bg-[#e6c35a] transition-all cursor-pointer active:scale-98 disabled:opacity-50"
                      >
                        <span>
                          {loginCooldown > 0
                            ? `Locked — Try again in ${loginCooldown}s`
                            : loading
                              ? 'Authenticating Operator...'
                              : 'Sign In to Console'}
                        </span>
                        {!loading && loginCooldown === 0 && <ArrowRight size={16} />}
                      </button>
                    </div>

                    <div className="text-center pt-3 border-t border-white/8 mt-4">
                      <button
                        type="button"
                        onClick={() => {
                          setIsLogin(false);
                          setSignupStep(1);
                          setError('');
                        }}
                        className="text-xs text-gold-400 hover:underline font-bold cursor-pointer"
                      >
                        Need a new employee account? Register Now →
                      </button>
                    </div>

                  </div>
                )}
              </form>
            )}

          </div>
        </div>
      </div>
    </div>
  );
}
