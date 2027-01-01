import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';
import { isUidAuthorizedByConfig } from '../config/adminConfig';
import { checkAdminAllowlistDoc } from '../services/adminFirestore';
import { auth, testConnection } from '../services/firebase';

export interface AdminAuthContextValue {
  authReady: boolean;
  user: User | null;
  checkingAdmin: boolean;
  isAuthorizedAdmin: boolean;
  adminAuthReason: string;
  authError: string | null;
  clearAuthError: () => void;
  signInAdmin: (email: string, password: string) => Promise<boolean>;
  signOutAdmin: () => Promise<void>;
  recheckAdminStatus: () => Promise<void>;
}

const AdminAuthContext = createContext<AdminAuthContextValue | null>(null);

function mapFirebaseAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code || '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid admin email or password.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled in Firebase Console.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled yet. Enable it in Firebase Console → Build → Authentication → Sign-in method.';
    case 'auth/too-many-requests':
      return 'Too many failed attempts. Please wait a few minutes and try again.';
    case 'auth/network-request-failed':
      return 'Network error while contacting Firebase Auth. Check your internet connection.';
    default: {
      const msg = err instanceof Error ? err.message : 'Unable to sign in right now.';
      return msg.length > 160 ? `${msg.slice(0, 157)}...` : msg;
    }
  }
}

export function AdminAuthProvider({ children }: { children: React.ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [checkingAdmin, setCheckingAdmin] = useState(false);
  const [isAuthorizedAdmin, setIsAuthorizedAdmin] = useState(false);
  const [adminAuthReason, setAdminAuthReason] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const evaluateUser = useCallback(async (currentUser: User | null) => {
    if (!currentUser) {
      setIsAuthorizedAdmin(false);
      setAdminAuthReason('');
      setCheckingAdmin(false);
      return;
    }

    setCheckingAdmin(true);
    try {
      // Fast config check first (UID or verified email)
      const directCheck = isUidAuthorizedByConfig({
        uid: currentUser.uid,
        email: currentUser.email,
        emailVerified: currentUser.emailVerified,
      });

      if (directCheck.authorized) {
        setIsAuthorizedAdmin(true);
        setAdminAuthReason(directCheck.reason);
        return;
      }

      // Check server-managed /admins/{uid} allowlist document
      const hasDoc = await checkAdminAllowlistDoc(currentUser.uid);
      const finalCheck = isUidAuthorizedByConfig({
        uid: currentUser.uid,
        email: currentUser.email,
        emailVerified: currentUser.emailVerified,
        hasAdminAllowlistDoc: hasDoc,
      });
      setIsAuthorizedAdmin(finalCheck.authorized);
      setAdminAuthReason(finalCheck.reason);
    } catch {
      setIsAuthorizedAdmin(false);
      setAdminAuthReason('Access denied: unable to verify administrator permissions.');
    } finally {
      setCheckingAdmin(false);
    }
  }, []);

  useEffect(() => {
    void testConnection();
    const unsubscribe = onAuthStateChanged(
      auth,
      (firebaseUser) => {
        setUser(firebaseUser);
        setAuthReady(true);
        void evaluateUser(firebaseUser);
      },
      () => {
        setUser(null);
        setIsAuthorizedAdmin(false);
        setAuthReady(true);
        setCheckingAdmin(false);
      }
    );
    return unsubscribe;
  }, [evaluateUser]);

  const signInAdmin = useCallback(
    async (email: string, password: string): Promise<boolean> => {
      const cleanEmail = email.trim();
      if (!cleanEmail || !password) {
        setAuthError('Please enter both your admin email and password.');
        return false;
      }
      setAuthError(null);
      try {
        // Strictly sign in only — NEVER auto-create admin accounts from frontend
        const credential = await signInWithEmailAndPassword(auth, cleanEmail, password);
        await evaluateUser(credential.user);
        return true;
      } catch (err) {
        setAuthError(mapFirebaseAuthError(err));
        return false;
      }
    },
    [evaluateUser]
  );

  const signOutAdmin = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
    setUser(null);
    setIsAuthorizedAdmin(false);
    setAdminAuthReason('');
  }, []);

  const recheckAdminStatus = useCallback(async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    setUser(auth.currentUser);
    await evaluateUser(auth.currentUser);
  }, [evaluateUser]);

  return (
    <AdminAuthContext.Provider
      value={{
        authReady,
        user,
        checkingAdmin,
        isAuthorizedAdmin,
        adminAuthReason,
        authError,
        clearAuthError: () => setAuthError(null),
        signInAdmin,
        signOutAdmin,
        recheckAdminStatus,
      }}
    >
      {children}
    </AdminAuthContext.Provider>
  );
}

export function useAdminAuth(): AdminAuthContextValue {
  const ctx = useContext(AdminAuthContext);
  if (!ctx) {
    throw new Error('useAdminAuth must be used inside AdminAuthProvider.');
  }
  return ctx;
}
