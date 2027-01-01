# Security Specification — Admin-Only Firebase Auth & Firestore Rules

## 1. Data Invariants
1. **Customers browse without login**: `/catalogItems` supports public read (`get` and `list`) and contains zero PII.
2. **Default-deny safety net**: Every unmatched path is denied read and write (`match /{document=**} { allow read, write: if false; }`).
3. **Zero client self-promotion**: `/admins/{uid}` forbids all client writes (`allow write: if false;`). Only a trusted admin UID (`ADMIN_UID_HERE` replaced in Console), verified runtime admin email (`email_verified == true`), or console-created `/admins/{uid}` document grants `isAdmin()`.
4. **Admin-only PII isolation**: `/orders`, `/adminSettings`, `/auditLogs`, and reads/updates/deletes on `/inquiries` require `isAdmin()`.
5. **Validated public inquiries**: Anonymous/public callers may only `create` an inquiry with exact keys `['name', 'contact', 'message', 'status', 'createdAt']`, `status == 'new'`, bounded string lengths, and `createdAt == request.time`. They cannot read, list, update, or delete inquiries.
6. **Temporal & identity integrity**: Every admin write checks `updatedAt == request.time`, `createdAt == request.time` on create (immutable on update), and `updatedBy == request.auth.uid` (or `actorUid == request.auth.uid`).
7. **Strict WhatsApp channel**: `/orders` enforces `channel == 'whatsapp'` and valid workflow statuses — no online payment status spoofing.
8. **Path variable hardening**: Every single-document rule (`get`, `create`, `update`, `delete`) enforces `isValidId(id)` (`^[a-zA-Z0-9_\\-]+$`, `size() <= 128`).

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Public catalog write**: Unauthenticated `setDoc('/catalogItems/item1', { title: 'Hack', ... })` -> DENIED.
2. **Non-admin catalog write**: Signed-in non-admin user `updateDoc('/catalogItems/item1', { title: 'Tampered' })` -> DENIED.
3. **Admin self-promotion**: Signed-in user `setDoc('/admins/attackerUid', { email: 'a@b.com', role: 'admin' })` -> DENIED.
4. **Email spoofing without verification**: User with `email: 'jesincreator2013@gmail.com'` and `email_verified: false` reading `/orders` -> DENIED.
5. **Public order read (PII leak)**: Unauthenticated `getDocs('/orders')` -> DENIED.
6. **Non-admin order create**: Signed-in non-admin `setDoc('/orders/ord1', { customerName: 'Fake', ... })` -> DENIED.
7. **Shadow field on catalog item**: Admin `create` on `/catalogItems/x` including ghost field `isVerified: true` -> DENIED (`hasOnly`).
8. **Shadow field / pre-resolved inquiry**: Public `create` on `/inquiries/inq1` with `status: 'resolved'` or `adminNotes: 'fake'` -> DENIED.
9. **Public inquiry read/list**: Public `getDocs('/inquiries')` or `getDoc('/inquiries/inq1')` -> DENIED.
10. **Audit log tampering**: Admin `updateDoc('/auditLogs/log1', { summary: 'erased' })` -> DENIED (immutable log).
11. **Oversized string / ID poisoning**: Document ID longer than 128 chars or containing spaces/slashes, or `message` > 1000 chars -> DENIED.
12. **Client timestamp / author spoofing**: Admin `create` on `/catalogItems/x` with forged `createdAt` (`!= request.time`) or forged `updatedBy` (`!= request.auth.uid`) -> DENIED.
13. **User self-escalation on Sign-Up**: Newly registered user attempting `setDoc('/users/myUid', { displayName: 'Me', role: 'admin', ... })` or `setDoc('/roles/myUid', { role: 'admin', ... })` -> DENIED (`incoming().role == 'member'` on `/users/{uid}` create; `/roles/{uid}` writes restricted strictly to `isAdmin()`).
14. **Cross-user PII read**: Signed-in user A attempting `getDoc('/users/userB/private/profile')` or `list('/users')` -> DENIED.
15. **Editor overreach**: Signed-in `editor` attempting to read `/orders` or `/inquiries` or write `/roles/{uid}` -> DENIED (`editor` is strictly scoped to `/catalogItems` create/update and `'catalogItem'` audit entries).

## 3. Red Team Audit Checks
- **Shadow Update Test**: Every `create` uses `hasAll` + `hasOnly`; every `update` uses `incoming().diff(existing()).affectedKeys().hasOnly(...)` wrapped by `isValid[Entity](incoming())`.
- **Email Spoofing Test**: `request.auth.token.email_verified == true` strictly precedes `request.auth.token.email == 'jesincreator2013@gmail.com'`.
- **PII Blanket Test**: `/orders`, `/adminSettings`, `/auditLogs`, and `/inquiries` reads are restricted exclusively to `isAdmin()`. User `email` is isolated inside `/users/{uid}/private/profile` (owner or admin only) and omitted from `/users/{uid}`.
- **Query Trust Test**: No `allow list: if isSignedIn();` anywhere. Only `/catalogItems` (`isPublished == true || isEditorOrAdmin()`) allows public list; `/users`, `/roles`, `/orders`, `/adminSettings`, `/auditLogs`, and `/inquiries` restrict `list` to `isAdmin()`.
- **Value Poisoning Test**: Every `update` block begins with its `isValid[Entity](incoming())` helper enforcing type, enum, regex, and `.size()` limits on every field.
