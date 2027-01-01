import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {
  getPermissionsForRole,
  hasPermission,
  isElevatedStaffRole,
  mapFirebaseAuthError,
  resolveEffectiveRole,
  validateAuthSignInInput,
  validateAuthSignUpInput,
  validateRoleAssignmentInput,
} from '../config/rbac';
import {isUidAuthorizedByConfig} from '../config/adminConfig';

describe('RBAC permissions & effective role resolution', () => {
  it('grants public browse & AI access to guests but blocks workspace sync and staff permissions', () => {
    assert.equal(hasPermission('guest', 'browse:public'), true);
    assert.equal(hasPermission('guest', 'use:ai_chef'), true);
    assert.equal(hasPermission('guest', 'sync:account_workspace'), false);
    assert.equal(hasPermission('guest', 'manage:catalog'), false);
    assert.equal(hasPermission('guest', 'manage:roles'), false);
    assert.equal(isElevatedStaffRole('guest'), false);
  });

  it('grants workspace sync to members without catalog or admin permissions', () => {
    assert.equal(hasPermission('member', 'sync:account_workspace'), true);
    assert.equal(hasPermission('member', 'manage:catalog'), false);
    assert.equal(hasPermission('member', 'manage:orders'), false);
    assert.equal(hasPermission('member', 'manage:roles'), false);
    assert.equal(isElevatedStaffRole('member'), false);
  });

  it('grants catalog management to editors while keeping orders, inquiries, settings, and roles admin-only', () => {
    assert.equal(hasPermission('editor', 'manage:catalog'), true);
    assert.equal(hasPermission('editor', 'sync:account_workspace'), true);
    assert.equal(hasPermission('editor', 'manage:orders'), false);
    assert.equal(hasPermission('editor', 'manage:inquiries'), false);
    assert.equal(hasPermission('editor', 'manage:settings'), false);
    assert.equal(hasPermission('editor', 'manage:roles'), false);
    assert.equal(isElevatedStaffRole('editor'), true);
  });

  it('grants all permissions to admins', () => {
    const perms = getPermissionsForRole('admin');
    assert.ok(perms.includes('manage:roles'));
    assert.ok(perms.includes('manage:orders'));
    assert.ok(perms.includes('manage:catalog'));
    assert.equal(hasPermission('admin', 'view:audit_logs'), true);
    assert.equal(isElevatedStaffRole('admin'), true);
  });

  it('resolves effective roles safely with zero privilege escalation for anonymous or unverified sessions', () => {
    assert.equal(
      resolveEffectiveRole({isSignedIn: false, isAuthorizedAdmin: true, assignedRole: 'admin'}),
      'guest'
    );
    assert.equal(
      resolveEffectiveRole({isSignedIn: true, isAuthorizedAdmin: false, assignedRole: null}),
      'member'
    );
    assert.equal(
      resolveEffectiveRole({isSignedIn: true, isAuthorizedAdmin: false, assignedRole: 'editor'}),
      'editor'
    );
    assert.equal(
      resolveEffectiveRole({
        isSignedIn: true,
        isAuthorizedAdmin: false,
        assignedRole: 'editor',
        emailVerified: false,
      }),
      'member'
    );
    assert.equal(
      resolveEffectiveRole({
        isSignedIn: true,
        isAuthorizedAdmin: false,
        assignedRole: 'editor',
        emailVerified: true,
      }),
      'editor'
    );
    assert.equal(
      resolveEffectiveRole({isSignedIn: true, isAuthorizedAdmin: true, assignedRole: 'member'}),
      'admin'
    );
  });

  it('requires verified email or allowlist doc before authorizing admin email', () => {
    const unverified = isUidAuthorizedByConfig({
      uid: 'uid_1',
      email: 'jesincreator2013@gmail.com',
      emailVerified: false,
    });
    assert.equal(unverified.authorized, false);

    const verified = isUidAuthorizedByConfig({
      uid: 'uid_1',
      email: 'jesincreator2013@gmail.com',
      emailVerified: true,
    });
    assert.equal(verified.authorized, true);
  });
});

describe('Auth & Role assignment validation helpers', () => {
  it('maps Google popup & Email/Password Firebase Auth errors cleanly', () => {
    assert.match(mapFirebaseAuthError({code: 'auth/popup-closed-by-user'}), /closed/i);
    assert.match(mapFirebaseAuthError({code: 'auth/popup-blocked'}), /pop-up/i);
    assert.match(mapFirebaseAuthError({code: 'auth/account-exists-with-different-credential'}), /different sign-in method/i);
    assert.match(mapFirebaseAuthError({code: 'auth/operation-not-allowed'}), /Continue with Google/i);
    assert.match(mapFirebaseAuthError({code: 'auth/email-already-in-use'}), /already exists/i);
    assert.equal(mapFirebaseAuthError(null), 'Unable to authenticate right now.');
  });

  it('validates sign-up name, email, password strength, and confirmation match', () => {
    assert.ok(
      validateAuthSignUpInput({
        displayName: 'A',
        email: 'cook@example.com',
        password: 'password123',
        confirmPassword: 'password123',
      })
    );
    assert.ok(
      validateAuthSignUpInput({
        displayName: 'Home Cook',
        email: 'not-an-email',
        password: 'password123',
        confirmPassword: 'password123',
      })
    );
    assert.ok(
      validateAuthSignUpInput({
        displayName: 'Home Cook',
        email: 'cook@example.com',
        password: 'short',
        confirmPassword: 'short',
      })
    );
    assert.ok(
      validateAuthSignUpInput({
        displayName: 'Home Cook',
        email: 'cook@example.com',
        password: 'password123',
        confirmPassword: 'different123',
      })
    );
    assert.equal(
      validateAuthSignUpInput({
        displayName: 'Home Cook',
        email: 'cook@example.com',
        password: 'password123',
        confirmPassword: 'password123',
      }),
      null
    );
  });

  it('validates sign-in email and password', () => {
    assert.ok(validateAuthSignInInput({email: 'bad', password: 'password123'}));
    assert.ok(validateAuthSignInInput({email: 'cook@example.com', password: '123'}));
    assert.equal(validateAuthSignInInput({email: 'cook@example.com', password: 'password123'}), null);
  });

  it('validates admin role assignment targets and roles', () => {
    assert.ok(validateRoleAssignmentInput({targetUid: 'bad uid/with/slash', role: 'editor'}));
    assert.ok(validateRoleAssignmentInput({targetUid: 'user_123', role: 'superadmin'}));
    assert.equal(validateRoleAssignmentInput({targetUid: 'user_123', role: 'editor'}), null);
    assert.equal(validateRoleAssignmentInput({targetUid: 'user_123', role: 'member'}), null);
  });
});
