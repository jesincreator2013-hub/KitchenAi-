import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { isUidAuthorizedByConfig } from '../config/adminConfig';
import {
  type AppPermission,
  type AppRole,
  getPermissionsForRole,
  hasPermission as checkRolePermission,
  isElevatedStaffRole,
  mapFirebaseAuthError,
  resolveEffectiveRole,
  validateAuthSignInInput,
  validateAuthSignUpInput,
} from '../config/rbac';
import { verifyClientTurnstileToken } from '../components/TurnstileWidget';
import {
  checkAdminAllowlistDoc,
  ensureUserAccountDocs,
  getUserAccountState,
  syncUserSavedRecipesFirestore,
  type UserPrivateDoc,
  type UserProfileDoc,
} from '../services/adminFirestore';
import { auth, googleAuthProvider, testConnection } from '../services/firebase';
import { trimText } from '../utils/formSecurity';

export interface AuthContextValue {
  authReady: boolean;
  user: User | null;
  userProfile: UserProfileDoc | null;
  userPrivate: UserPrivateDoc | null;
  role: AppRole;
  permissions: AppPermission[];
  hasPermission: (permission: AppPermission) => boolean;
  isElevatedStaff: boolean;
  checkingRole: boolean;
  isAuthorizedAdmin: boolean;
  adminAuthReason: string;
  authError: string | null;
  clearAuthError: () => void;
  signUpWithEmail: (params: {
    displayName: string;
    email: string;
    password: string;
    confirmPassword: string;
    turnstileToken: string;
  }) => Promise<boolean>;
  signInWithEmail: (params: {
    email: string;
    password: string;
    turnstileToken?: string;
    skipTurnstile?: boolean;
  }) => Promise<boolean>;
  signInWithGoogle: () => Promise<boolean>;
  signOutUser: () => Promise<void>;
  sendVerificationEmail: () => Promise<{ ok: boolean; message: string }>;
  recheckAuthStatus: () => Promise<void>;
  syncSavedRecipeIds: (recipeIds: string[]) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [userProfile, setUserProfile] = useState<UserProfileDoc | null>(null);
  const [userPrivate, setUserPrivate] = useState<UserPrivateDoc | null>(null);
  const [assignedRole, setAssignedRole] = useState<string | null>(null);
  const [checkingRole, setCheckingRole] = useState(false);
  const [isAuthorizedAdmin, setIsAuthorizedAdmin] = useState(false);
  const [adminAuthReason, setAdminAuthReason] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const evaluateUser = useCallback(async (currentUser: User | null) => {
    if (!currentUser) {
      setUserProfile(null);
      setUserPrivate(null);
      setAssignedRole(null);
      setIsAuthorizedAdmin(false);
      setAdminAuthReason('');
      setCheckingRole(false);
      return;
    }

    setCheckingRole(true);
    try {
      const directCheck = isUidAuthorizedByConfig({
        uid: currentUser.uid,
        email: currentUser.email,
        emailVerified: currentUser.emailVerified,
      });

      let adminAuthorized = directCheck.authorized;
      let reason = directCheck.reason;

      if (!adminAuthorized) {
        const hasAllowlistDoc = await checkAdminAllowlistDoc(currentUser.uid);
        const allowlistCheck = isUidAuthorizedByConfig({
          uid: currentUser.uid,
          email: currentUser.email,
          emailVerified: currentUser.emailVerified,
          hasAdminAllowlistDoc: hasAllowlistDoc,
        });
        adminAuthorized = allowlistCheck.authorized;
        reason = allowlistCheck.reason;
      }

      const accountState = await getUserAccountState(currentUser.uid);
      const roleFromServer =
        accountState.assignedRole?.role ?? accountState.profile?.role ?? 'member';

      if (!adminAuthorized && roleFromServer === 'editor') {
        reason = currentUser.emailVerified
          ? 'Signed in with Store Editor access for catalog publishing.'
          : 'Access denied: Store Editor email is not verified yet. Verify your email or sign in with Google.';
      }

      setUserProfile(accountState.profile);
      setUserPrivate(accountState.privateInfo);
      setAssignedRole(roleFromServer);
      setIsAuthorizedAdmin(adminAuthorized);
      setAdminAuthReason(reason);
    } catch {
      setUserProfile(null);
      setUserPrivate(null);
      setAssignedRole('member');
      setIsAuthorizedAdmin(false);
      setAdminAuthReason('Access denied: unable to verify account role.');
    } finally {
      setCheckingRole(false);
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
        setUserProfile(null);
        setUserPrivate(null);
        setAssignedRole(null);
        setIsAuthorizedAdmin(false);
        setAuthReady(true);
        setCheckingRole(false);
      }
    );
    return unsubscribe;
  }, [evaluateUser]);

  const role: AppRole = useMemo(
    () =>
      resolveEffectiveRole({
        isSignedIn: Boolean(user),
        isAuthorizedAdmin,
        assignedRole,
        emailVerified: Boolean(user?.emailVerified),
      }),
    [user, isAuthorizedAdmin, assignedRole]
  );

  const permissions = useMemo(() => getPermissionsForRole(role), [role]);
  const isElevatedStaff = useMemo(() => isElevatedStaffRole(role), [role]);

  const hasPermission = useCallback(
    (permission: AppPermission) => checkRolePermission(role, permission),
    [role]
  );

  const signUpWithEmail = useCallback(
    async (params: {
      displayName: string;
      email: string;
      password: string;
      confirmPassword: string;
      turnstileToken: string;
    }): Promise<boolean> => {
      const validationError = validateAuthSignUpInput(params);
      if (validationError) {
        setAuthError(validationError);
        return false;
      }

      setAuthError(null);
      const turnstileCheck = await verifyClientTurnstileToken(
        params.turnstileToken,
        'auth-signup'
      );
      if (!turnstileCheck.ok) {
        setAuthError(turnstileCheck.message || 'Security check failed. Please try again.');
        return false;
      }

      const cleanName = trimText(params.displayName, 80);
      const cleanEmail = trimText(params.email, 120);

      try {
        const credential = await createUserWithEmailAndPassword(
          auth,
          cleanEmail,
          params.password
        );
        try {
          await updateProfile(credential.user, { displayName: cleanName });
        } catch {
          // Non-fatal profile name sync failure
        }
        await ensureUserAccountDocs({
          uid: credential.user.uid,
          displayName: cleanName,
          email: cleanEmail,
        });
        void sendEmailVerification(credential.user).catch(() => {
          // Non-blocking verification email dispatch
        });
        setUser(credential.user);
        await evaluateUser(credential.user);
        return true;
      } catch (err) {
        setAuthError(mapFirebaseAuthError(err));
        return false;
      }
    },
    [evaluateUser]
  );

  const signInWithEmail = useCallback(
    async (params: {
      email: string;
      password: string;
      turnstileToken?: string;
      skipTurnstile?: boolean;
    }): Promise<boolean> => {
      const validationError = validateAuthSignInInput(params);
      if (validationError) {
        setAuthError(validationError);
        return false;
      }

      setAuthError(null);
      if (!params.skipTurnstile) {
        const turnstileCheck = await verifyClientTurnstileToken(
          params.turnstileToken ?? '',
          'auth-signin'
        );
        if (!turnstileCheck.ok) {
          setAuthError(turnstileCheck.message || 'Security check failed. Please try again.');
          return false;
        }
      }

      const cleanEmail = trimText(params.email, 120);
      try {
        const credential = await signInWithEmailAndPassword(auth, cleanEmail, params.password);
        await ensureUserAccountDocs({
          uid: credential.user.uid,
          displayName: credential.user.displayName,
          email: credential.user.email || cleanEmail,
        });
        setUser(credential.user);
        await evaluateUser(credential.user);
        return true;
      } catch (err) {
        setAuthError(mapFirebaseAuthError(err));
        return false;
      }
    },
    [evaluateUser]
  );

  const signInWithGoogle = useCallback(async (): Promise<boolean> => {
    setAuthError(null);
    try {
      const credential = await signInWithPopup(auth, googleAuthProvider);
      await ensureUserAccountDocs({
        uid: credential.user.uid,
        displayName: credential.user.displayName,
        email: credential.user.email,
      });
      setUser(credential.user);
      await evaluateUser(credential.user);
      return true;
    } catch (err) {
      setAuthError(mapFirebaseAuthError(err));
      return false;
    }
  }, [evaluateUser]);

  const signOutUser = useCallback(async () => {
    setAuthError(null);
    await signOut(auth);
    setUser(null);
    setUserProfile(null);
    setUserPrivate(null);
    setAssignedRole(null);
    setIsAuthorizedAdmin(false);
    setAdminAuthReason('');
  }, []);

  const sendVerificationEmail = useCallback(async (): Promise<{
    ok: boolean;
    message: string;
  }> => {
    if (!auth.currentUser) {
      return { ok: false, message: 'Sign in first to verify your email address.' };
    }
    try {
      await sendEmailVerification(auth.currentUser);
      return {
        ok: true,
        message: 'Verification link sent. Check your inbox and click Re-check Access after confirming.',
      };
    } catch (err) {
      return { ok: false, message: mapFirebaseAuthError(err) };
    }
  }, []);

  const recheckAuthStatus = useCallback(async () => {
    if (!auth.currentUser) return;
    await auth.currentUser.reload();
    await auth.currentUser.getIdToken(true);
    setUser(auth.currentUser);
    await evaluateUser(auth.currentUser);
  }, [evaluateUser]);

  const syncSavedRecipeIds = useCallback(
    async (recipeIds: string[]) => {
      if (!user) return;
      await syncUserSavedRecipesFirestore(user.uid, user.email || '', recipeIds);
      setUserPrivate((prev) => ({
        email: prev?.email || user.email || '',
        savedRecipeIds: recipeIds.slice(0, 100),
        updatedAt: prev?.updatedAt ?? null,
      }));
    },
    [user]
  );

  const clearAuthError = useCallback(() => setAuthError(null), []);

  return (
    <AuthContext.Provider
      value={{
        authReady,
        user,
        userProfile,
        userPrivate,
        role,
        permissions,
        hasPermission,
        isElevatedStaff,
        checkingRole,
        isAuthorizedAdmin,
        adminAuthReason,
        authError,
        clearAuthError,
        signUpWithEmail,
        signInWithEmail,
        signInWithGoogle,
        signOutUser,
        sendVerificationEmail,
        recheckAuthStatus,
        syncSavedRecipeIds,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }
  return ctx;
}

export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}
