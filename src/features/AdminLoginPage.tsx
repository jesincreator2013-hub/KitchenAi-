import { useRef, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  LogOut,
  MailCheck,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { ROLE_LABELS } from '../config/rbac';
import { useAdminAuth } from '../context/AdminAuthContext';
import { getFirebaseProjectInfo } from '../services/firebase';
import {
  checkBotProtection,
  checkSlidingWindowRateLimit,
  isValidEmail,
  trimText,
} from '../utils/formSecurity';
import {
  TurnstileWidget,
  verifyClientTurnstileToken,
} from '../components/TurnstileWidget';

interface AdminLoginPageProps {
  onBackToApp: () => void;
}

export function AdminLoginPage({ onBackToApp }: AdminLoginPageProps) {
  const {
    authReady,
    user,
    checkingAdmin,
    isElevatedStaff,
    role,
    adminAuthReason,
    authError,
    clearAuthError,
    signInAdmin,
    signInWithGoogle,
    sendVerificationEmail,
    signOutAdmin,
    recheckAdminStatus,
  } = useAdminAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [localError, setLocalError] = useState<string | null>(null);
  const [verificationMsg, setVerificationMsg] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [googlePending, setGooglePending] = useState(false);
  const [sendingVerification, setSendingVerification] = useState(false);
  const [copiedUid, setCopiedUid] = useState(false);
  const [rechecking, setRechecking] = useState(false);
  const formLoadedAtRef = useRef<number>(Date.now());

  const projectInfo = getFirebaseProjectInfo();

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setLocalError(null);

    const botCheck = checkBotProtection({
      honeypotValue: honeypot,
      formLoadedAtMs: formLoadedAtRef.current,
    });
    if (!botCheck.allowed) {
      if (botCheck.blockedSilently) return;
      setLocalError(botCheck.message || 'Please wait a moment before submitting the form.');
      return;
    }

    const cleanEmail = trimText(email, 120);
    if (!isValidEmail(cleanEmail)) {
      setLocalError('Please enter a valid admin email address.');
      return;
    }
    if (password.length < 6) {
      setLocalError('Password must be at least 6 characters.');
      return;
    }

    const rate = checkSlidingWindowRateLimit('admin-login');
    if (!rate.allowed) {
      setLocalError(rate.message || 'Too many attempts right now. Please wait a moment and try again.');
      return;
    }

    setSubmitting(true);
    try {
      const turnstileCheck = await verifyClientTurnstileToken(turnstileToken, 'admin-login');
      if (!turnstileCheck.ok) {
        setLocalError(turnstileCheck.message || 'Security check failed. Please try again.');
        setTurnstileToken('');
        setTurnstileResetKey((prev) => prev + 1);
        return;
      }

      await signInAdmin(cleanEmail, password);
      setTurnstileToken('');
      setTurnstileResetKey((prev) => prev + 1);
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopyUid = async () => {
    if (!user?.uid) return;
    try {
      await navigator.clipboard.writeText(user.uid);
      setCopiedUid(true);
      window.setTimeout(() => setCopiedUid(false), 2200);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleGoogleSignIn = async () => {
    if (submitting || googlePending) return;
    setLocalError(null);
    clearAuthError();
    const rate = checkSlidingWindowRateLimit('admin-google-login');
    if (!rate.allowed) {
      setLocalError(rate.message || 'Too many attempts right now. Please wait a moment and try again.');
      return;
    }
    setGooglePending(true);
    try {
      await signInWithGoogle();
    } finally {
      setGooglePending(false);
    }
  };

  const handleSendVerification = async () => {
    if (sendingVerification) return;
    setSendingVerification(true);
    setVerificationMsg(null);
    try {
      const res = await sendVerificationEmail();
      setVerificationMsg(res.message);
    } finally {
      setSendingVerification(false);
    }
  };

  const handleRecheck = async () => {
    if (rechecking) return;
    setRechecking(true);
    try {
      await recheckAdminStatus();
    } finally {
      setRechecking(false);
    }
  };

  if (!authReady || checkingAdmin) {
    return (
      <div className="min-h-screen bg-[#FFF8EE] px-4 py-12 flex items-center justify-center">
        <div className="w-full max-w-md rounded-3xl border border-[#EFE6D5] bg-white p-8 text-center shadow-xs">
          <Loader2 className="mx-auto h-7 w-7 animate-spin text-[#1B7A43]" aria-hidden="true" />
          <p className="mt-3 text-sm font-semibold text-[#1F2937]">
            Checking administrator session...
          </p>
          <p className="mt-1 text-xs text-[#5C6573]">
            Customers never need to sign in to browse recipes or order via WhatsApp.
          </p>
        </div>
      </div>
    );
  }

  // Signed in, but NOT an authorized staff role (admin or editor) -> clear "Access denied" state
  if (user && !isElevatedStaff) {
    return (
      <div className="min-h-screen bg-[#FFF8EE] px-4 py-10 flex items-center justify-center">
        <div className="w-full max-w-lg rounded-3xl border border-[#FECACA] bg-white p-6 sm:p-8 shadow-xs space-y-5">
          <div className="flex items-start gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]">
              <ShieldAlert className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[#1F2937]">Access denied</h1>
              <p className="mt-1 text-sm text-[#4B5563]">
                {adminAuthReason || 'This account is not authorized to access the staff/admin portal.'}
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/70 p-4 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#5C6573]">Signed in as</span>
              <span className="font-mono font-semibold text-[#1F2937] break-all">
                {user.email || 'Unknown'}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#5C6573]">Current Role</span>
              <span className="rounded-md bg-[#FFF8EE] border border-[#EFE6D5] px-2 py-0.5 font-bold text-[#1F2937]">
                {ROLE_LABELS[role]}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-semibold text-[#5C6573]">Email verified</span>
              <span className={`font-bold ${user.emailVerified ? 'text-[#15803D]' : 'text-[#B45309]'}`}>
                {user.emailVerified ? 'Yes' : 'No'}
              </span>
            </div>
            <div className="pt-2 border-t border-[#EFE6D5] space-y-1.5">
              <span className="block font-semibold text-[#5C6573]">Your Firebase User UID</span>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate rounded-lg border border-[#EFE6D5] bg-white px-2.5 py-1.5 text-[11px] text-[#1F2937]">
                  {user.uid}
                </code>
                <button
                  type="button"
                  onClick={() => void handleCopyUid()}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#EFE6D5] bg-white px-2.5 py-1.5 text-[11px] font-bold text-[#1B7A43] hover:border-[#1B7A43] min-h-[34px]"
                >
                  {copiedUid ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
                  <span>{copiedUid ? 'Copied' : 'Copy UID'}</span>
                </button>
              </div>
              <p className="text-[11px] text-[#5C6573]">
                To grant this account admin access, paste this UID in place of{' '}
                <code className="font-mono font-bold text-[#1F2937]">ADMIN_UID_HERE</code> inside{' '}
                <code className="font-mono">firestore.rules</code> (Firebase Project:{' '}
                <span className="font-semibold">{projectInfo.projectId}</span>) and publish.
              </p>
            </div>
          </div>

          {verificationMsg && (
            <div
              role="status"
              className="rounded-2xl border border-[#A7F3D0] bg-[#ECFDF5] px-3.5 py-2.5 text-xs font-semibold text-[#065F46]"
            >
              {verificationMsg}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            {!user.emailVerified && (
              <button
                type="button"
                disabled={sendingVerification}
                onClick={() => void handleSendVerification()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#B45309] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#92400E] disabled:opacity-60 min-h-[42px]"
              >
                <MailCheck className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{sendingVerification ? 'Sending...' : 'Send Verification Email'}</span>
              </button>
            )}
            <button
              type="button"
              disabled={rechecking}
              onClick={() => void handleRecheck()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-xs font-bold text-white hover:bg-[#156336] disabled:opacity-60 min-h-[42px]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${rechecking ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Re-check Access</span>
            </button>
            <button
              type="button"
              onClick={() => void signOutAdmin()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#FEE2E2] bg-[#FEF2F2] px-4 py-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#FEE2E2]/60 min-h-[42px]"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sign Out</span>
            </button>
            <button
              type="button"
              onClick={onBackToApp}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-white px-4 py-2.5 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] min-h-[42px] ms-auto"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Back to KitchenAI</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FFF8EE] px-4 py-10 flex items-center justify-center">
      <div className="w-full max-w-md space-y-4">
        <button
          type="button"
          onClick={onBackToApp}
          className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-white px-3.5 py-2 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] min-h-[38px]"
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Back to KitchenAI</span>
        </button>

        <div className="rounded-3xl border border-[#EFE6D5] bg-white p-6 sm:p-8 shadow-xs space-y-5">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[#1B7A43]/10 text-[#1B7A43]">
              <ShieldCheck className="h-6 w-6" aria-hidden="true" />
            </div>
            <div>
              <h1 className="font-display text-xl font-bold text-[#1F2937]">Staff &amp; Admin Login</h1>
              <p className="text-xs text-[#5C6573]">
                Authorized Store Editors and Administrators only.
              </p>
            </div>
          </div>

          <div className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/70 px-3.5 py-2.5 text-xs text-[#4B5563]">
            Customers do <strong>not</strong> need to sign in to view recipes or contact the store.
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
            <span>or staff email sign-in</span>
            <span className="h-px flex-1 bg-[#EFE6D5]" />
          </div>

          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4" noValidate>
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
            <div>
              <label htmlFor="admin-email" className="block text-xs font-bold text-[#1F2937] mb-1.5">
                Admin Email
              </label>
              <input
                id="admin-email"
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
                placeholder="admin@yourdomain.com"
                className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none focus:ring-2 focus:ring-[#1B7A43]/20 min-h-[44px]"
              />
            </div>

            <div>
              <label htmlFor="admin-password" className="block text-xs font-bold text-[#1F2937] mb-1.5">
                Password
              </label>
              <div className="relative">
                <input
                  id="admin-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (localError) setLocalError(null);
                    if (authError) clearAuthError();
                  }}
                  placeholder="Enter admin password"
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 ps-3.5 pe-10 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none focus:ring-2 focus:ring-[#1B7A43]/20 min-h-[44px]"
                />
                <button
                  type="button"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  onClick={() => setShowPassword((prev) => !prev)}
                  className="absolute end-2.5 top-1/2 -translate-y-1/2 p-1 text-[#5C6573] hover:text-[#1F2937]"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" aria-hidden="true" /> : <Eye className="h-4 w-4" aria-hidden="true" />}
                </button>
              </div>
            </div>

            {(localError || authError) && (
              <div
                role="alert"
                className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-3.5 py-2.5 text-xs font-semibold text-[#B91C1C]"
              >
                {localError || authError}
              </div>
            )}

            <TurnstileWidget
              action="admin-login"
              resetKey={turnstileResetKey}
              onVerify={(token) => setTurnstileToken(token)}
              onExpire={() => setTurnstileToken('')}
              onError={() => setTurnstileToken('')}
              className="pt-1"
            />

            <button
              type="submit"
              disabled={submitting}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#1B7A43] px-4 py-3 text-sm font-bold text-white transition hover:bg-[#156336] disabled:opacity-60 min-h-[46px]"
            >
              {submitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  <span>Signing in...</span>
                </>
              ) : (
                <>
                  <Lock className="h-4 w-4" aria-hidden="true" />
                  <span>Sign In as Admin</span>
                </>
              )}
            </button>
          </form>

          <p className="text-[11px] leading-relaxed text-[#5C6573] border-t border-[#EFE6D5] pt-3">
            Admin accounts are created manually inside Firebase Console (never auto-created here).
            Access is enforced server-side by <code className="font-mono">firestore.rules</code>.
          </p>
        </div>
      </div>
    </div>
  );
}
