import {isValidEmail, trimText} from '../utils/formSecurity';

export const APP_ROLES = ['guest', 'member', 'editor', 'admin'] as const;
export type AppRole = (typeof APP_ROLES)[number];

export const ASSIGNABLE_ROLES = ['member', 'editor'] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export const APP_PERMISSIONS = [
  'browse:public',
  'use:ai_chef',
  'sync:account_workspace',
  'manage:catalog',
  'view:orders',
  'manage:orders',
  'manage:inquiries',
  'manage:settings',
  'manage:roles',
  'view:audit_logs',
] as const;

export type AppPermission = (typeof APP_PERMISSIONS)[number];

const ROLE_PERMISSION_MAP: Record<AppRole, readonly AppPermission[]> = {
  guest: ['browse:public', 'use:ai_chef'],
  member: ['browse:public', 'use:ai_chef', 'sync:account_workspace'],
  editor: ['browse:public', 'use:ai_chef', 'sync:account_workspace', 'manage:catalog'],
  admin: [...APP_PERMISSIONS],
};

export const ROLE_LABELS: Record<AppRole, string> = {
  guest: 'Guest',
  member: 'Member',
  editor: 'Store Editor',
  admin: 'Administrator',
};

export function getPermissionsForRole(role: AppRole): AppPermission[] {
  return [...(ROLE_PERMISSION_MAP[role] ?? ROLE_PERMISSION_MAP.guest)];
}

export function hasPermission(role: AppRole, permission: AppPermission): boolean {
  const list = ROLE_PERMISSION_MAP[role];
  return Array.isArray(list) ? list.includes(permission) : false;
}

export function isElevatedStaffRole(role: AppRole): boolean {
  return role === 'admin' || role === 'editor';
}

export function resolveEffectiveRole(params: {
  isSignedIn: boolean;
  isAuthorizedAdmin: boolean;
  assignedRole?: string | null;
  emailVerified?: boolean;
}): AppRole {
  if (!params.isSignedIn) return 'guest';
  if (params.isAuthorizedAdmin || params.assignedRole === 'admin') return 'admin';
  const isVerified = params.emailVerified !== false;
  if (params.assignedRole === 'editor' && isVerified) return 'editor';
  return 'member';
}

export function mapFirebaseAuthError(err: unknown): string {
  const code = (err as {code?: string})?.code || '';
  switch (code) {
    case 'auth/email-already-in-use':
      return 'An account with this email already exists. Please sign in instead.';
    case 'auth/weak-password':
      return 'Password is too weak. Please choose at least 8 characters.';
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'Invalid email or password.';
    case 'auth/invalid-email':
      return 'Please enter a valid email address.';
    case 'auth/user-disabled':
      return 'This account has been disabled.';
    case 'auth/operation-not-allowed':
      return 'Email/Password sign-in is not enabled yet. Try Continue with Google or enable Email/Password in Firebase Authentication.';
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return 'Google sign-in popup was closed before completing. Please try again.';
    case 'auth/popup-blocked':
      return 'Pop-up was blocked by your browser. Please allow pop-ups for this site and try again.';
    case 'auth/account-exists-with-different-credential':
      return 'An account already exists with the same email using a different sign-in method.';
    case 'auth/unauthorized-domain':
      return 'This domain is not authorized for sign-in yet in Firebase Authentication.';
    case 'auth/too-many-requests':
      return 'Too many attempts right now. Please wait a few minutes and try again.';
    case 'auth/network-request-failed':
      return 'Network error while contacting authentication service. Check your internet connection.';
    default: {
      const msg = err instanceof Error ? err.message : 'Unable to authenticate right now.';
      return msg.length > 160 ? `${msg.slice(0, 157)}...` : msg;
    }
  }
}

export function validateAuthSignUpInput(input: {
  displayName: string;
  email: string;
  password: string;
  confirmPassword: string;
}): string | null {
  const displayName = trimText(input.displayName, 80);
  if (displayName.length < 2 || displayName.length > 80) {
    return 'Full name must be between 2 and 80 characters.';
  }
  const email = trimText(input.email, 120);
  if (!isValidEmail(email)) {
    return 'Please enter a valid email address.';
  }
  if (!input.password || input.password.length < 8) {
    return 'Password must be at least 8 characters long.';
  }
  if (input.password.length > 128) {
    return 'Password must be 128 characters or fewer.';
  }
  if (input.password !== input.confirmPassword) {
    return 'Passwords do not match.';
  }
  return null;
}

export function validateAuthSignInInput(input: {
  email: string;
  password: string;
}): string | null {
  const email = trimText(input.email, 120);
  if (!isValidEmail(email)) {
    return 'Please enter a valid email address.';
  }
  if (!input.password || input.password.length < 6) {
    return 'Password must be at least 6 characters.';
  }
  return null;
}

export function validateRoleAssignmentInput(input: {
  targetUid: string;
  role: string;
  note?: string;
}): string | null {
  const uid = trimText(input.targetUid, 128);
  if (!uid || !/^[a-zA-Z0-9_-]{1,128}$/.test(uid)) {
    return 'Target User UID must be a valid Firebase UID (letters, numbers, _, -).';
  }
  if (input.role !== 'member' && input.role !== 'editor') {
    return 'Role must be either "member" or "editor".';
  }
  if (input.note && trimText(input.note).length > 200) {
    return 'Role note must be 200 characters or fewer.';
  }
  return null;
}
