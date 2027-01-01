import React from 'react';
import { type User } from 'firebase/auth';
import { type AppPermission, type AppRole } from '../config/rbac';
import { AuthProvider, useAuth, useOptionalAuth } from './AuthContext';

export interface AdminAuthContextValue {
  authReady: boolean;
  user: User | null;
  checkingAdmin: boolean;
  isAuthorizedAdmin: boolean;
  isElevatedStaff: boolean;
  role: AppRole;
  hasPermission: (permission: AppPermission) => boolean;
  adminAuthReason: string;
  authError: string | null;
  clearAuthError: () => void;
  signInAdmin: (email: string, password: string) => Promise<boolean>;
  signInWithGoogle: () => Promise<boolean>;
  sendVerificationEmail: () => Promise<{ ok: boolean; message: string }>;
  signOutAdmin: () => Promise<void>;
  recheckAdminStatus: () => Promise<void>;
}

export function AdminAuthProvider({ children }: { children: React.ReactNode }) {
  const existing = useOptionalAuth();
  if (existing) {
    return <>{children}</>;
  }
  return <AuthProvider>{children}</AuthProvider>;
}

export function useAdminAuth(): AdminAuthContextValue {
  const ctx = useAuth();
  return {
    authReady: ctx.authReady,
    user: ctx.user,
    checkingAdmin: ctx.checkingRole,
    isAuthorizedAdmin: ctx.isAuthorizedAdmin,
    isElevatedStaff: ctx.isElevatedStaff,
    role: ctx.role,
    hasPermission: ctx.hasPermission,
    adminAuthReason: ctx.adminAuthReason,
    authError: ctx.authError,
    clearAuthError: ctx.clearAuthError,
    signInAdmin: (email: string, password: string) =>
      ctx.signInWithEmail({ email, password, skipTurnstile: true }),
    signInWithGoogle: ctx.signInWithGoogle,
    sendVerificationEmail: ctx.sendVerificationEmail,
    signOutAdmin: ctx.signOutUser,
    recheckAdminStatus: ctx.recheckAuthStatus,
  };
}
