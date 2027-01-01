import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogIn,
  LogOut,
  MailCheck,
  RefreshCw,
  ShieldCheck,
  UserPlus,
  X,
} from 'lucide-react';
import {
  ROLE_LABELS,
  type AppPermission,
  validateAuthSignInInput,
  validateAuthSignUpInput,
} from '../config/rbac';
import { useAuth } from '../context/AuthContext';
import {
  TurnstileWidget,
  isTurnstileConfigured,
} from '../components/TurnstileWidget';
import {
  checkBotProtection,
  checkSlidingWindowRateLimit,
  trimText,
} from '../utils/formSecurity';

type AuthMode = 'signin' | 'signup';

interface AuthModalProps {
  open: boolean;
  initialMode?: AuthMode;
  onClose: () => void;
  onOpenStaffPortal?: () => void;
}

const PERMISSION_LABELS: Record<AppPermission, string> = {
  'browse:public': 'Browse Recipes & Store',
  'use:ai_chef': 'AI Chef & Cooking Tools',
  'sync:account_workspace': 'Cloud Saved Recipes Sync',
  'manage:catalog': 'Manage Store Catalog',
  'view:orders': 'View WhatsApp Orders',
  'manage:orders': 'Manage Orders',
  'manage:inquiries': 'Manage Inquiries',
  'manage:settings': 'Store Settings & Announcement',
  'manage:roles': 'Assign User Roles',
  'view:audit_logs': 'View Audit Logs',
};

export function AuthModal({
  open,
  initialMode = 'signin',
  onClose,
  onOpenStaffPortal,
}: AuthModalProps) {
  const {
    authReady,
    user,
    userProfile,
    role,
    permissions,
    isElevatedStaff,
    checkingRole,
    authError,
    clearAuthError,
    signInWithEmail,
    signUpWithEmail,
    signInWithGoogle,
    signOutUser,
    sendVerificationEmail,
    recheckAuthStatus,
  } = useAuth();

  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [honeypot, setHoneypot] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [googlePending, setGooglePending] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const formLoadedAtRef = useRef<number>(Date.now());

  useEffect(() => {
    if (!open) return;
    setMode(initialMode);
    setLocalError(null);
    setStatusNotice(null);
    clearAuthError();
    setTurnstileToken('');
    setTurnstileResetKey((prev) => prev + 1);
    formLoadedAtRef.current = Date.now();
  }, [open, initialMode, clearAuthError]);

  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onClose]);

  if (!open) return null;

  const switchMode = (nextMode: AuthMode) => {
    setMode(nextMode);
    setLocalError(null);
    setStatusNotice(null);
    clearAuthError();
    setTurnstileToken('');
    setTurnstileResetKey((prev) => prev + 1);
    formLoadedAtRef.current = Date.now();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setLocalError(null);
    setStatusNotice(null);
    clearAuthError();

    const botCheck = checkBotProtection({
      honeypotValue: honeypot,
      formLoadedAtMs: formLoadedAtRef.current,
    });
    if (!botCheck.allowed) {
      if (botCheck.blockedSilently) return;
      setLocalError(botCheck.message || 'Please wait a moment before submitting.');
      return;
    }

    const cleanEmail = trimText(email, 120);
    const cleanName = trimText(displayName, 80);

    if (mode === 'signup') {
      const validationError = validateAuthSignUpInput({
        displayName: cleanName,
        email: cleanEmail,
        password,
        confirmPassword,
      });
      if (validationError) {
        setLocalError(validationError);
        return;
      }
    } else {
      const validationError = validateAuthSignInInput({
        email: cleanEmail,
        password,
      });
      if (validationError) {
        setLocalError(validationError);
        return;
      }
    }

    const rate = checkSlidingWindowRateLimit(`auth-${mode}`);
    if (!rate.allowed) {
      setLocalError(rate.message || 'Too many attempts right now. Please wait and try again.');
      return;
    }

    setSubmitting(true);
    try {
      const ok =
        mode === 'signup'
          ? await signUpWithEmail({
              displayName: cleanName,
              email: cleanEmail,
              password,
              confirmPassword,
              turnstileToken,
            })
          : await signInWithEmail({
              email: cleanEmail,
              password,
              turnstileToken,
            });

      setTurnstileToken('');
      setTurnstileResetKey((prev) => prev + 1);

      if (ok) {
        setPassword('');
        setConfirmPassword('');
        setStatusNotice(
          mode === 'signup'
            ? 'Account created! Your Member workspace is ready.'
            : 'Signed in successfully.'
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleGoogleSignIn = async () => {
    if (submitting || googlePending) return;
    setLocalError(null);
    setStatusNotice(null);
    clearAuthError();

    const rate = checkSlidingWindowRateLimit('auth-google');
    if (!rate.allowed) {
      setLocalError(rate.message || 'Too many attempts right now. Please wait and try again.');
      return;
    }

    setGooglePending(true);
    try {
      const ok = await signInWithGoogle();
      if (ok) {
        setStatusNotice('Signed in with Google.');
      }
    } finally {
      setGooglePending(false);
    }
  };

  const handleResendVerification = async () => {
    setStatusNotice(null);
    setLocalError(null);
    const res = await sendVerificationEmail();
    if (res.ok) setStatusNotice(res.message);
    else setLocalError(res.message);
  };

  const handleRecheck = async () => {
    if (rechecking) return;
    setRechecking(true);
    try {
      await recheckAuthStatus();
      setStatusNotice('Account role and verification status refreshed.');
    } finally {
      setRechecking(false);
    }
  };

  const turnstileReady = isTurnstileConfigured();

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#1F2937]/55 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auth-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="relative w-full max-w-md max-h-[92vh] overflow-y-auto rounded-3xl border border-[#EFE6D5] bg-white p-5 sm:p-6 shadow-xl space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#1B7A43]/10 text-[#1B7A43]">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 id="auth-modal-title" className="font-display text-lg font-bold text-[#1F2937]">
                {user ? 'Your Account & Role' : mode === 'signin' ? 'Sign In to KitchenAI' : 'Create KitchenAI Account'}
              </h2>
              <p className="text-xs text-[#5C6573]">
                {user
                  ? 'Synced bookmarks & role-based permissions'
                  : 'Optional for browsing — syncs bookmarks & unlocks staff roles'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close account dialog"
            className="rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] p-2 text-[#5C6573] hover:text-[#1F2937]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        {!authReady || checkingRole ? (
          <div className="py-10 text-center space-y-2">
            <Loader2 className="mx-auto h-6 w-6 animate-spin text-[#1B7A43]" aria-hidden="true" />
            <p className="text-xs font-semibold text-[#5C6573]">Checking account session...</p>
          </div>
        ) : user ? (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/70 p-4 space-y-2.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#5C6573]">Name</span>
                <span className="font-bold text-[#1F2937]">
                  {userProfile?.displayName || user.displayName || 'KitchenAI Member'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#5C6573]">Email</span>
                <span className="font-mono font-semibold text-[#1F2937] break-all">
                  {user.email || 'Unknown'}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#5C6573]">Assigned Role</span>
                <span
                  className={`rounded-lg px-2 py-0.5 text-[11px] font-bold ${
                    role === 'admin'
                      ? 'bg-[#1B7A43] text-white'
                      : role === 'editor'
                        ? 'bg-[#F58220] text-white'
                        : 'bg-[#ECFDF5] text-[#065F46] border border-[#A7F3D0]'
                  }`}
                >
                  {ROLE_LABELS[role]}
                </span>
              </div>
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[#5C6573]">Email Status</span>
                <span
                  className={`inline-flex items-center gap-1 font-bold ${
                    user.emailVerified ? 'text-[#15803D]' : 'text-[#B45309]'
                  }`}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {user.emailVerified ? 'Verified' : 'Pending verification'}
                </span>
              </div>
            </div>

            {!user.emailVerified && (
              <div className="rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] p-3.5 space-y-2 text-xs text-[#92400E]">
                <p className="font-semibold">
                  Verify your email to keep your account recovery ready (required for admin email sign-in).
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void handleResendVerification()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#B45309] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#92400E]"
                  >
                    <MailCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Send Verification Email</span>
                  </button>
                  <button
                    type="button"
                    disabled={rechecking}
                    onClick={() => void handleRecheck()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-[#F59E0B] bg-white px-3 py-1.5 text-[11px] font-bold text-[#92400E]"
                  >
                    <RefreshCw className={`h-3 w-3 ${rechecking ? 'animate-spin' : ''}`} aria-hidden="true" />
                    <span>Re-check Access</span>
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-wide text-[#5C6573]">
                Active Role Permissions ({permissions.length})
              </p>
              <div className="flex flex-wrap gap-1.5">
                {permissions.map((perm) => (
                  <span
                    key={perm}
                    className="rounded-lg border border-[#EFE6D5] bg-[#FFF8EE] px-2.5 py-1 text-[11px] font-semibold text-[#1F2937]"
                  >
                    {PERMISSION_LABELS[perm]}
                  </span>
                ))}
              </div>
            </div>

            {statusNotice && (
              <div
                role="status"
                className="rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2 text-xs font-semibold text-[#065F46]"
              >
                {statusNotice}
              </div>
            )}
            {(localError || authError) && (
              <div
                role="alert"
                className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2 text-xs font-semibold text-[#B91C1C]"
              >
                {localError || authError}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {isElevatedStaff && onOpenStaffPortal && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenStaffPortal();
                  }}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#156336] min-h-[42px]"
                >
                  <ShieldCheck className="h-4 w-4" aria-hidden="true" />
                  <span>{role === 'editor' ? 'Open Catalog Editor' : 'Open Admin Portal'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => void signOutUser()}
                className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-[#FEE2E2] bg-[#FEF2F2] px-4 py-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#FEE2E2]/60 min-h-[42px] ms-auto"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Mode Switch Tabs */}
            <div className="grid grid-cols-2 rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE] p-1">
              <button
                type="button"
                onClick={() => switchMode('signin')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-bold transition min-h-[38px] ${
                  mode === 'signin'
                    ? 'bg-[#1B7A43] text-white shadow-xs'
                    : 'text-[#5C6573] hover:text-[#1F2937]'
                }`}
              >
                <LogIn className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sign In</span>
              </button>
              <button
                type="button"
                onClick={() => switchMode('signup')}
                className={`inline-flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-bold transition min-h-[38px] ${
                  mode === 'signup'
                    ? 'bg-[#1B7A43] text-white shadow-xs'
                    : 'text-[#5C6573] hover:text-[#1F2937]'
                }`}
              >
                <UserPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Create Account</span>
              </button>
            </div>

            <button
              type="button"
              disabled={submitting || googlePending}
              onClick={() => void handleGoogleSignIn()}
              className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl border border-[#EFE6D5] bg-white px-4 py-2.5 text-sm font-bold text-[#1F2937] shadow-xs transition hover:border-[#1B7A43] hover:bg-[#FFF8EE]/60 disabled:opacity-60 min-h-[46px]"
            >
              {googlePending ? (
                <Loader2 className="h-4 w-4 animate-spin text-[#1B7A43]" aria-hidden="true" />
              ) : (
                <svg className="h-4 w-4 shrink-0" viewBox="0 0 24 24" aria-hidden="true">
                  <path fill="#4285F4" d="M23.745 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-8.97Z" />
                  <path fill="#34A853" d="M12 24c3.3 0 6.08-1.09 8.11-2.96l-3.88-3.05c-1.09.73-2.49 1.16-4.23 1.16-3.26 0-6.02-2.2-7-5.16H1.01v3.14C3.05 21.18 7.21 24 12 24Z" />
                  <path fill="#FBBC05" d="M5 13.99c-.25-.74-.39-1.54-.39-2.36 0-.82.14-1.62.39-2.36V6.13H1.01C.37 7.42 0 8.88 0 11.63s.37 4.21 1.01 5.5L5 13.99Z" />
                  <path fill="#EA4335" d="M12 4.75c1.79 0 3.4.62 4.67 1.82l3.5-3.5C18.07 1.19 15.3 0 12 0 7.21 0 3.05 2.82 1.01 6.87l3.99 3.14c.98-2.96 3.74-5.26 7-5.26Z" />
                </svg>
              )}
              <span>{googlePending ? 'Opening Google Sign-In...' : 'Continue with Google'}</span>
            </button>

            <div className="flex items-center gap-3 text-[11px] font-semibold uppercase tracking-wide text-[#5C6573]">
              <span className="h-px flex-1 bg-[#EFE6D5]" />
              <span>or with email</span>
              <span className="h-px flex-1 bg-[#EFE6D5]" />
            </div>

            <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5" noValidate>
              <input
                type="text"
                name="website"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
                tabIndex={-1}
                autoComplete="off"
                aria-hidden="true"
                className="pointer-events-none fixed -left-[9999px] h-0 w-0 opacity-0"
              />

              {mode === 'signup' && (
                <div>
                  <label
                    htmlFor="auth-signup-name"
                    className="block text-xs font-bold text-[#1F2937] mb-1"
                  >
                    Full Name
                  </label>
                  <input
                    id="auth-signup-name"
                    type="text"
                    autoComplete="name"
                    maxLength={80}
                    required
                    value={displayName}
                    onChange={(e) => {
                      setDisplayName(e.target.value);
                      if (localError) setLocalError(null);
                      if (authError) clearAuthError();
                    }}
                    placeholder="e.g., Amaya Perera"
                    className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none focus:ring-2 focus:ring-[#1B7A43]/20 min-h-[44px]"
                  />
                </div>
              )}

              <div>
                <label
                  htmlFor="auth-email-input"
                  className="block text-xs font-bold text-[#1F2937] mb-1"
                >
                  Email Address
                </label>
                <input
                  id="auth-email-input"
                  type="email"
                  autoComplete="email"
                  maxLength={120}
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (localError) setLocalError(null);
                    if (authError) clearAuthError();
                  }}
                  placeholder="you@example.com"
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none focus:ring-2 focus:ring-[#1B7A43]/20 min-h-[44px]"
                />
              </div>

              <div>
                <label
                  htmlFor="auth-password-input"
                  className="block text-xs font-bold text-[#1F2937] mb-1"
                >
                  Password {mode === 'signup' ? '(min 8 characters)' : ''}
                </label>
                <div className="relative">
                  <input
                    id="auth-password-input"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                    maxLength={128}
                    required
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value);
                      if (localError) setLocalError(null);
                      if (authError) clearAuthError();
                    }}
                    placeholder={mode === 'signup' ? 'At least 8 characters' : 'Enter your password'}
                    className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 ps-3.5 pe-10 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none focus:ring-2 focus:ring-[#1B7A43]/20 min-h-[44px]"
                  />
                  <button
                    type="button"
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    onClick={() => setShowPassword((prev) => !prev)}
                    className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 text-[#5C6573] hover:text-[#1F2937]"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Eye className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                </div>
              </div>

              {mode === 'signup' && (
                <div>
                  <label
                    htmlFor="auth-confirm-password"
                    className="block text-xs font-bold text-[#1F2937] mb-1"
                  >
                    Confirm Password
                  </label>
                  <input
                    id="auth-confirm-password"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    maxLength={128}
                    required
                    value={confirmPassword}
                    onChange={(e) => {
                      setConfirmPassword(e.target.value);
                      if (localError) setLocalError(null);
                      if (authError) clearAuthError();
                    }}
                    placeholder="Re-enter your password"
                    className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none focus:ring-2 focus:ring-[#1B7A43]/20 min-h-[44px]"
                  />
                </div>
              )}

              {(localError || authError) && (
                <div
                  role="alert"
                  className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-semibold text-[#B91C1C]"
                >
                  {localError || authError}
                </div>
              )}

              {statusNotice && (
                <div
                  role="status"
                  className="rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2.5 text-xs font-semibold text-[#065F46]"
                >
                  {statusNotice}
                </div>
              )}

              <div className="space-y-1.5">
                <TurnstileWidget
                  action={mode === 'signup' ? 'auth-signup' : 'auth-signin'}
                  resetKey={turnstileResetKey}
                  onVerify={(token) => setTurnstileToken(token)}
                  onExpire={() => setTurnstileToken('')}
                  onError={() => setTurnstileToken('')}
                />
                <p className="text-[11px] text-[#5C6573]">
                  {turnstileReady
                    ? 'Protected by Cloudflare Turnstile verification & rate limiting.'
                    : 'Bot timer & Turnstile check active (add VITE_TURNSTILE_SITE_KEY in Secrets to render the Cloudflare challenge).'}
                </p>
              </div>

              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#1B7A43] px-4 py-3 text-sm font-bold text-white transition hover:bg-[#156336] disabled:opacity-60 min-h-[46px]"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>{mode === 'signup' ? 'Creating account...' : 'Signing in...'}</span>
                  </>
                ) : (
                  <>
                    <Lock className="h-4 w-4" aria-hidden="true" />
                    <span>{mode === 'signup' ? 'Create Account' : 'Sign In'}</span>
                  </>
                )}
              </button>
            </form>

            <p className="text-[11px] leading-relaxed text-[#5C6573] border-t border-[#EFE6D5] pt-3">
              New accounts start as <strong>Member</strong> (syncs saved recipes). Store Editor and Admin roles are granted by an administrator.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
