// Admin authorization & blueprint-synced validation constants.
// NOTE: Client-side checks are strictly for UX routing.
// Real security is enforced exclusively on Google's servers by firestore.rules.
import {
  isValidEmailOrPhone,
  isValidHttpUrl,
  isValidNonNegativePriceText,
  isValidPhone,
} from '../utils/formSecurity';

export const ADMIN_UID_PLACEHOLDER = 'ADMIN_UID_HERE';
export const CONFIGURED_ADMIN_UID = (
  (typeof import.meta !== 'undefined' && (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_ADMIN_UID) ||
  ADMIN_UID_PLACEHOLDER
).trim();

// Initial bootstrapped admin email (requires emailVerified === true in firestore.rules)
export const CONFIGURED_ADMIN_EMAIL = 'jesincreator2013@gmail.com';

export const BLUEPRINT_LIMITS = {
  idMax: 128,
  titleMin: 2,
  titleMax: 120,
  descriptionMax: 1000,
  categoryMax: 60,
  cuisineMax: 60,
  priceTextMax: 40,
  imageUrlMax: 500,
  whatsappNoteMax: 200,
  customerNameMin: 1,
  customerNameMax: 120,
  customerPhoneMax: 30,
  itemSummaryMin: 1,
  itemSummaryMax: 500,
  totalTextMax: 40,
  notesMax: 500,
  storeNameMin: 1,
  storeNameMax: 100,
  whatsappNumberMax: 25,
  announcementMax: 300,
  inquiryNameMin: 2,
  inquiryNameMax: 80,
  inquiryContactMin: 5,
  inquiryContactMax: 120,
  inquiryMessageMin: 5,
  inquiryMessageMax: 1000,
  adminNotesMax: 500,
  actionMin: 2,
  actionMax: 80,
  summaryMax: 240,
} as const;

export const ORDER_STATUSES = ['new', 'confirmed', 'preparing', 'completed', 'cancelled'] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const INQUIRY_STATUSES = ['new', 'reviewed', 'resolved'] as const;
export type InquiryStatus = (typeof INQUIRY_STATUSES)[number];

export type AuditTargetType = 'catalogItem' | 'order' | 'inquiry' | 'settings' | 'role';

export interface CatalogItemInput {
  title: string;
  description: string;
  category: string;
  cuisine: string;
  priceText: string;
  imageUrl: string;
  whatsappNote: string;
  isPublished: boolean;
}

export interface OrderInput {
  customerName: string;
  customerPhone: string;
  itemSummary: string;
  totalText: string;
  status: OrderStatus;
  notes: string;
}

export interface AdminSettingsInput {
  storeName: string;
  whatsappNumber: string;
  announcement: string;
}

export interface InquiryInput {
  name: string;
  contact: string;
  message: string;
}

export function isValidFirestoreId(id: string): boolean {
  return (
    typeof id === 'string' &&
    id.length >= 1 &&
    id.length <= BLUEPRINT_LIMITS.idMax &&
    /^[a-zA-Z0-9_-]+$/.test(id)
  );
}

export function isSafeCatalogImageUrl(url: string): boolean {
  return isValidHttpUrl(url, true);
}

export function isSafePhonePattern(phone: string, maxLen: number): boolean {
  const clean = String(phone ?? '').trim();
  if (!clean) return true;
  if (clean.length > maxLen) return false;
  return isValidPhone(clean, true);
}

export function validateCatalogItemInput(input: CatalogItemInput): string | null {
  const title = input.title.trim();
  if (title.length < BLUEPRINT_LIMITS.titleMin || title.length > BLUEPRINT_LIMITS.titleMax) {
    return `Title must be between ${BLUEPRINT_LIMITS.titleMin} and ${BLUEPRINT_LIMITS.titleMax} characters.`;
  }
  if (input.description.trim().length > BLUEPRINT_LIMITS.descriptionMax) {
    return `Description must be ${BLUEPRINT_LIMITS.descriptionMax} characters or fewer.`;
  }
  if (input.category.trim().length > BLUEPRINT_LIMITS.categoryMax) {
    return `Category must be ${BLUEPRINT_LIMITS.categoryMax} characters or fewer.`;
  }
  if (input.cuisine.trim().length > BLUEPRINT_LIMITS.cuisineMax) {
    return `Cuisine must be ${BLUEPRINT_LIMITS.cuisineMax} characters or fewer.`;
  }
  if (input.priceText.trim().length > BLUEPRINT_LIMITS.priceTextMax) {
    return `Price text must be ${BLUEPRINT_LIMITS.priceTextMax} characters or fewer.`;
  }
  if (!isValidNonNegativePriceText(input.priceText, true)) {
    return 'Price must be zero or a positive amount (no negative values).';
  }
  if (!isSafeCatalogImageUrl(input.imageUrl)) {
    return 'Image URL must be empty or start with http:// or https://.';
  }
  if (input.whatsappNote.trim().length > BLUEPRINT_LIMITS.whatsappNoteMax) {
    return `WhatsApp note must be ${BLUEPRINT_LIMITS.whatsappNoteMax} characters or fewer.`;
  }
  return null;
}

export function validateOrderInput(input: OrderInput): string | null {
  const name = input.customerName.trim();
  if (name.length < BLUEPRINT_LIMITS.customerNameMin || name.length > BLUEPRINT_LIMITS.customerNameMax) {
    return `Customer name must be between ${BLUEPRINT_LIMITS.customerNameMin} and ${BLUEPRINT_LIMITS.customerNameMax} characters.`;
  }
  if (!isSafePhonePattern(input.customerPhone, BLUEPRINT_LIMITS.customerPhoneMax)) {
    return 'Please enter a valid phone number (7–15 digits).';
  }
  const summary = input.itemSummary.trim();
  if (summary.length < BLUEPRINT_LIMITS.itemSummaryMin || summary.length > BLUEPRINT_LIMITS.itemSummaryMax) {
    return `Order items must be between ${BLUEPRINT_LIMITS.itemSummaryMin} and ${BLUEPRINT_LIMITS.itemSummaryMax} characters.`;
  }
  if (input.totalText.trim().length > BLUEPRINT_LIMITS.totalTextMax) {
    return `Total text must be ${BLUEPRINT_LIMITS.totalTextMax} characters or fewer.`;
  }
  if (!isValidNonNegativePriceText(input.totalText, true)) {
    return 'Order total cannot be negative.';
  }
  if (!ORDER_STATUSES.includes(input.status)) {
    return 'Invalid order status.';
  }
  if (input.notes.trim().length > BLUEPRINT_LIMITS.notesMax) {
    return `Notes must be ${BLUEPRINT_LIMITS.notesMax} characters or fewer.`;
  }
  return null;
}

export function validateAdminSettingsInput(input: AdminSettingsInput): string | null {
  const storeName = input.storeName.trim();
  if (storeName.length < BLUEPRINT_LIMITS.storeNameMin || storeName.length > BLUEPRINT_LIMITS.storeNameMax) {
    return `Store name must be between ${BLUEPRINT_LIMITS.storeNameMin} and ${BLUEPRINT_LIMITS.storeNameMax} characters.`;
  }
  const wa = input.whatsappNumber.trim();
  if (wa && !isSafePhonePattern(wa, BLUEPRINT_LIMITS.whatsappNumberMax)) {
    return 'Please enter a valid WhatsApp phone number (7–15 digits, max 25 characters).';
  }
  if (input.announcement.trim().length > BLUEPRINT_LIMITS.announcementMax) {
    return `Announcement must be ${BLUEPRINT_LIMITS.announcementMax} characters or fewer.`;
  }
  return null;
}

export function validateInquiryInput(input: InquiryInput): string | null {
  const name = input.name.trim();
  if (name.length < BLUEPRINT_LIMITS.inquiryNameMin || name.length > BLUEPRINT_LIMITS.inquiryNameMax) {
    return `Name must be between ${BLUEPRINT_LIMITS.inquiryNameMin} and ${BLUEPRINT_LIMITS.inquiryNameMax} characters.`;
  }
  const contact = input.contact.trim();
  if (!isValidEmailOrPhone(contact)) {
    return 'Please enter a valid email address or phone number.';
  }
  const message = input.message.trim();
  if (message.length < BLUEPRINT_LIMITS.inquiryMessageMin || message.length > BLUEPRINT_LIMITS.inquiryMessageMax) {
    return `Message must be between ${BLUEPRINT_LIMITS.inquiryMessageMin} and ${BLUEPRINT_LIMITS.inquiryMessageMax} characters.`;
  }
  return null;
}

export function isAdminRoutePath(pathname: string, hash: string): boolean {
  const cleanPath = String(pathname || '').replace(/\/+$/, '').toLowerCase();
  const cleanHash = String(hash || '').replace(/\/+$/, '').toLowerCase();
  return cleanPath === '/admin' || cleanHash === '#/admin' || cleanHash === '#admin';
}

export function isUidAuthorizedByConfig(params: {
  uid: string;
  email?: string | null;
  emailVerified?: boolean;
  hasAdminAllowlistDoc?: boolean;
  configuredUid?: string;
  configuredEmail?: string;
}): { authorized: boolean; reason: string } {
  const uid = String(params.uid || '').trim();
  const cfgUid = String(params.configuredUid ?? CONFIGURED_ADMIN_UID).trim();
  const cfgEmail = String(params.configuredEmail ?? CONFIGURED_ADMIN_EMAIL).trim().toLowerCase();
  const userEmail = String(params.email || '').trim().toLowerCase();

  if (!uid) {
    return { authorized: false, reason: 'No authenticated user.' };
  }
  if (cfgUid && cfgUid !== ADMIN_UID_PLACEHOLDER && uid === cfgUid) {
    return { authorized: true, reason: 'Authorized by Admin UID.' };
  }
  if (params.emailVerified === true && userEmail && userEmail === cfgEmail) {
    return { authorized: true, reason: 'Authorized by verified admin email.' };
  }
  if (params.hasAdminAllowlistDoc === true) {
    return { authorized: true, reason: 'Authorized by /admins allowlist document.' };
  }
  if (userEmail && userEmail === cfgEmail && params.emailVerified !== true) {
    return {
      authorized: false,
      reason: 'Access denied: admin email is not verified yet. Verify your email or paste your User UID into firestore.rules.',
    };
  }
  return {
    authorized: false,
    reason: 'Access denied: this account does not have administrator privileges.',
  };
}
