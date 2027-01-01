import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ADMIN_UID_PLACEHOLDER,
  isAdminRoutePath,
  isSafeCatalogImageUrl,
  isUidAuthorizedByConfig,
  isValidFirestoreId,
  validateAdminSettingsInput,
  validateCatalogItemInput,
  validateInquiryInput,
  validateOrderInput,
} from './adminConfig';

test('isValidFirestoreId enforces length and allowed characters', () => {
  assert.equal(isValidFirestoreId('item_123-abc'), true);
  assert.equal(isValidFirestoreId(''), false);
  assert.equal(isValidFirestoreId('bad id with spaces'), false);
  assert.equal(isValidFirestoreId('bad/slash'), false);
  assert.equal(isValidFirestoreId('a'.repeat(129)), false);
});

test('isSafeCatalogImageUrl allows empty and http/https URLs only', () => {
  assert.equal(isSafeCatalogImageUrl(''), true);
  assert.equal(isSafeCatalogImageUrl('http://example.com/photo.jpg'), true);
  assert.equal(isSafeCatalogImageUrl('https://example.com/photo.jpg'), true);
  assert.equal(isSafeCatalogImageUrl('/src/assets/dish.jpg'), false);
  assert.equal(isSafeCatalogImageUrl('//evil.com/photo.jpg'), false);
  assert.equal(isSafeCatalogImageUrl('javascript:alert(1)'), false);
  assert.equal(isSafeCatalogImageUrl('data:image/svg+xml,<svg/>'), false);
});

test('validateCatalogItemInput rejects invalid titles, negative prices, and unsafe image URLs', () => {
  const valid = {
    title: 'Kalu Dodol Pack',
    description: 'Traditional Sri Lankan sweet',
    category: 'Sweets',
    cuisine: 'Sri Lankan',
    priceText: 'LKR 950',
    imageUrl: 'https://example.com/dodol.jpg',
    whatsappNote: 'Order via WhatsApp',
    isPublished: true,
  };
  assert.equal(validateCatalogItemInput(valid), null);
  assert.ok(validateCatalogItemInput({ ...valid, title: 'A' }));
  assert.ok(validateCatalogItemInput({ ...valid, priceText: '-50' }));
  assert.ok(validateCatalogItemInput({ ...valid, priceText: 'LKR -100' }));
  assert.ok(validateCatalogItemInput({ ...valid, imageUrl: 'javascript:void(0)' }));
});

test('validateOrderInput enforces WhatsApp phone pattern, non-negative total, and valid statuses', () => {
  const valid = {
    customerName: 'Nimal',
    customerPhone: '+94 77 123 4567',
    itemSummary: '2x Kavum Box',
    totalText: 'LKR 1,800',
    status: 'new' as const,
    notes: 'Evening pickup',
  };
  assert.equal(validateOrderInput(valid), null);
  assert.ok(validateOrderInput({ ...valid, customerName: '' }));
  assert.ok(validateOrderInput({ ...valid, customerPhone: 'not-a-phone!' }));
  assert.ok(validateOrderInput({ ...valid, totalText: '-200' }));
});

test('validateAdminSettingsInput and validateInquiryInput reject malformed inputs', () => {
  assert.equal(
    validateAdminSettingsInput({ storeName: 'KitchenAI Shop', whatsappNumber: '+94 77 000 0000', announcement: '' }),
    null
  );
  assert.ok(validateAdminSettingsInput({ storeName: '', whatsappNumber: '', announcement: '' }));
  assert.ok(validateAdminSettingsInput({ storeName: 'Shop', whatsappNumber: 'abc@123', announcement: '' }));

  assert.equal(
    validateInquiryInput({ name: 'Asha', contact: '+94771234567', message: 'Do you deliver to Colombo?' }),
    null
  );
  assert.equal(
    validateInquiryInput({ name: 'Asha', contact: 'asha@example.com', message: 'Do you deliver to Colombo?' }),
    null
  );
  assert.ok(validateInquiryInput({ name: 'A', contact: '12', message: 'hi' }));
  assert.ok(validateInquiryInput({ name: 'Asha', contact: 'not-email-or-phone', message: 'Hello there!' }));
});

test('isAdminRoutePath detects /admin and #/admin cleanly', () => {
  assert.equal(isAdminRoutePath('/admin', ''), true);
  assert.equal(isAdminRoutePath('/admin/', ''), true);
  assert.equal(isAdminRoutePath('/', '#/admin'), true);
  assert.equal(isAdminRoutePath('/', '#admin'), true);
  assert.equal(isAdminRoutePath('/', ''), false);
  assert.equal(isAdminRoutePath('/recipes', ''), false);
});

test('isUidAuthorizedByConfig blocks unverified email spoofing and placeholder UID', () => {
  // Placeholder UID must never grant access
  assert.equal(
    isUidAuthorizedByConfig({
      uid: ADMIN_UID_PLACEHOLDER,
      email: 'attacker@example.com',
      emailVerified: true,
      configuredUid: ADMIN_UID_PLACEHOLDER,
      configuredEmail: 'admin@example.com',
    }).authorized,
    false
  );

  // Unverified matching email must be denied (anti-spoofing)
  assert.equal(
    isUidAuthorizedByConfig({
      uid: 'u123',
      email: 'admin@example.com',
      emailVerified: false,
      configuredUid: ADMIN_UID_PLACEHOLDER,
      configuredEmail: 'admin@example.com',
    }).authorized,
    false
  );

  // Verified matching email is authorized
  assert.equal(
    isUidAuthorizedByConfig({
      uid: 'u123',
      email: 'ADMIN@example.com',
      emailVerified: true,
      configuredUid: ADMIN_UID_PLACEHOLDER,
      configuredEmail: 'admin@example.com',
    }).authorized,
    true
  );

  // Real matching UID is authorized
  assert.equal(
    isUidAuthorizedByConfig({
      uid: 'realUid999',
      email: 'owner@example.com',
      emailVerified: false,
      configuredUid: 'realUid999',
      configuredEmail: 'admin@example.com',
    }).authorized,
    true
  );

  // Allowlist doc authorizes user
  assert.equal(
    isUidAuthorizedByConfig({
      uid: 'delegatedAdmin',
      email: 'other@example.com',
      emailVerified: false,
      hasAdminAllowlistDoc: true,
      configuredUid: ADMIN_UID_PLACEHOLDER,
      configuredEmail: 'admin@example.com',
    }).authorized,
    true
  );
});
