import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
} from 'firebase/firestore';
import {
  type AdminSettingsInput,
  type AuditTargetType,
  type CatalogItemInput,
  type InquiryInput,
  type InquiryStatus,
  type OrderInput,
  BLUEPRINT_LIMITS,
  validateAdminSettingsInput,
  validateCatalogItemInput,
  validateInquiryInput,
  validateOrderInput,
} from '../config/adminConfig';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import {
  checkBotProtection,
  checkSlidingWindowRateLimit,
  trimText,
} from '../utils/formSecurity';

export interface CatalogItemDoc extends CatalogItemInput {
  id: string;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
  updatedBy?: string;
}

export interface OrderDoc extends OrderInput {
  id: string;
  channel: 'whatsapp';
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
  updatedBy?: string;
}

export interface AdminSettingsDoc extends AdminSettingsInput {
  id: string;
  updatedAt?: Timestamp | null;
  updatedBy?: string;
}

export interface InquiryDoc extends InquiryInput {
  id: string;
  status: InquiryStatus;
  adminNotes?: string;
  createdAt?: Timestamp | null;
}

export interface AuditLogDoc {
  id: string;
  action: string;
  targetType: AuditTargetType;
  targetId: string;
  summary: string;
  actorUid: string;
  actorEmail: string;
  createdAt?: Timestamp | null;
}

function getRequiredAdminUid(): { uid: string; email: string } {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('Authentication required. Please sign in as an administrator.');
  }
  return {
    uid: user.uid,
    email: String(user.email || '').slice(0, 120),
  };
}

async function writeAuditLog(
  action: string,
  targetType: AuditTargetType,
  targetId: string,
  summary: string
): Promise<void> {
  const { uid, email } = getRequiredAdminUid();
  const safeId = targetId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, BLUEPRINT_LIMITS.idMax) || 'unknown';
  try {
    await addDoc(collection(db, 'auditLogs'), {
      action: action.slice(0, BLUEPRINT_LIMITS.actionMax),
      targetType,
      targetId: safeId,
      summary: summary.slice(0, BLUEPRINT_LIMITS.summaryMax),
      actorUid: uid,
      actorEmail: email,
      createdAt: serverTimestamp(),
    });
  } catch (err) {
    // Non-fatal so main admin write isn't masked; still surfaces structured diagnostic
    console.warn('[auditLogs] Failed to record audit log:', err);
  }
}

export async function checkAdminAllowlistDoc(uid: string): Promise<boolean> {
  if (!uid) return false;
  const path = `admins/${uid}`;
  try {
    const snap = await getDoc(doc(db, 'admins', uid));
    return snap.exists() && snap.data()?.role === 'admin';
  } catch (err) {
    // Permission denied means user is not allowlisted — treat cleanly as false
    const msg = err instanceof Error ? err.message : String(err);
    if (/permission|insufficient/i.test(msg)) {
      return false;
    }
    console.warn(`[${path}] Admin allowlist check unavailable:`, msg);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Public Catalog Reads (No Login Required for Customers)
// ---------------------------------------------------------------------------
export async function listPublishedCatalogItems(): Promise<CatalogItemDoc[]> {
  const path = 'catalogItems';
  try {
    const q = query(
      collection(db, path),
      where('isPublished', '==', true),
      limit(50)
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<CatalogItemDoc, 'id'>),
    }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

// ---------------------------------------------------------------------------
// Admin-Only Catalog CRUD
// ---------------------------------------------------------------------------
export async function listAllCatalogItemsAdmin(): Promise<CatalogItemDoc[]> {
  const path = 'catalogItems';
  try {
    const q = query(collection(db, path), orderBy('updatedAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<CatalogItemDoc, 'id'>),
    }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createCatalogItem(input: CatalogItemInput): Promise<string> {
  const validationError = validateCatalogItemInput(input);
  if (validationError) throw new Error(validationError);
  const { uid } = getRequiredAdminUid();
  const path = 'catalogItems';
  try {
    const payload = {
      title: input.title.trim(),
      description: input.description.trim(),
      category: input.category.trim(),
      cuisine: input.cuisine.trim(),
      priceText: input.priceText.trim(),
      imageUrl: input.imageUrl.trim(),
      whatsappNote: input.whatsappNote.trim(),
      isPublished: Boolean(input.isPublished),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    };
    const ref = await addDoc(collection(db, path), payload);
    await writeAuditLog('create_item', 'catalogItem', ref.id, `Added catalog item "${payload.title}"`);
    return ref.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateCatalogItem(id: string, input: CatalogItemInput): Promise<void> {
  const validationError = validateCatalogItemInput(input);
  if (validationError) throw new Error(validationError);
  const { uid } = getRequiredAdminUid();
  const path = `catalogItems/${id}`;
  try {
    const payload = {
      title: input.title.trim(),
      description: input.description.trim(),
      category: input.category.trim(),
      cuisine: input.cuisine.trim(),
      priceText: input.priceText.trim(),
      imageUrl: input.imageUrl.trim(),
      whatsappNote: input.whatsappNote.trim(),
      isPublished: Boolean(input.isPublished),
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    };
    await updateDoc(doc(db, 'catalogItems', id), payload);
    await writeAuditLog('update_item', 'catalogItem', id, `Updated catalog item "${payload.title}"`);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteCatalogItem(id: string, title = ''): Promise<void> {
  getRequiredAdminUid();
  const path = `catalogItems/${id}`;
  try {
    await deleteDoc(doc(db, 'catalogItems', id));
    await writeAuditLog('delete_item', 'catalogItem', id, `Deleted catalog item "${title || id}"`);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Admin-Only WhatsApp Orders CRUD
// ---------------------------------------------------------------------------
export async function listOrdersAdmin(): Promise<OrderDoc[]> {
  const path = 'orders';
  try {
    const q = query(collection(db, path), orderBy('updatedAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<OrderDoc, 'id'>),
    }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function createOrderAdmin(input: OrderInput): Promise<string> {
  const validationError = validateOrderInput(input);
  if (validationError) throw new Error(validationError);
  const { uid } = getRequiredAdminUid();
  const path = 'orders';
  try {
    const payload = {
      customerName: input.customerName.trim(),
      customerPhone: input.customerPhone.trim(),
      itemSummary: input.itemSummary.trim(),
      totalText: input.totalText.trim(),
      channel: 'whatsapp' as const,
      status: input.status,
      notes: input.notes.trim(),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    };
    const ref = await addDoc(collection(db, path), payload);
    await writeAuditLog('create_order', 'order', ref.id, `Recorded WhatsApp order for ${payload.customerName}`);
    return ref.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateOrderAdmin(id: string, input: OrderInput): Promise<void> {
  const validationError = validateOrderInput(input);
  if (validationError) throw new Error(validationError);
  const { uid } = getRequiredAdminUid();
  const path = `orders/${id}`;
  try {
    const payload = {
      customerName: input.customerName.trim(),
      customerPhone: input.customerPhone.trim(),
      itemSummary: input.itemSummary.trim(),
      totalText: input.totalText.trim(),
      channel: 'whatsapp' as const,
      status: input.status,
      notes: input.notes.trim(),
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    };
    await updateDoc(doc(db, 'orders', id), payload);
    await writeAuditLog('update_order', 'order', id, `Updated order status to "${payload.status}"`);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteOrderAdmin(id: string): Promise<void> {
  getRequiredAdminUid();
  const path = `orders/${id}`;
  try {
    await deleteDoc(doc(db, 'orders', id));
    await writeAuditLog('delete_order', 'order', id, `Deleted order ${id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Admin-Only Store Settings
// ---------------------------------------------------------------------------
export async function getAdminSettings(): Promise<AdminSettingsDoc | null> {
  const path = 'adminSettings/store';
  try {
    const snap = await getDoc(doc(db, 'adminSettings', 'store'));
    if (!snap.exists()) return null;
    return {
      id: snap.id,
      ...(snap.data() as Omit<AdminSettingsDoc, 'id'>),
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, path);
  }
}

export interface PublicStoreAnnouncement {
  storeName: string;
  announcement: string;
}

export async function getPublicStoreAnnouncement(): Promise<PublicStoreAnnouncement | null> {
  try {
    const snap = await getDoc(doc(db, 'publicStore', 'announcement'));
    if (!snap.exists()) return null;
    const data = snap.data() as { storeName?: unknown; announcement?: unknown };
    return {
      storeName: typeof data.storeName === 'string' ? data.storeName.trim() : 'KitchenAI Store',
      announcement: typeof data.announcement === 'string' ? data.announcement.trim() : '',
    };
  } catch {
    return null;
  }
}

export async function saveAdminSettings(input: AdminSettingsInput): Promise<void> {
  const validationError = validateAdminSettingsInput(input);
  if (validationError) throw new Error(validationError);
  const { uid } = getRequiredAdminUid();
  const path = 'adminSettings/store';
  try {
    const payload = {
      storeName: input.storeName.trim(),
      whatsappNumber: input.whatsappNumber.trim(),
      announcement: input.announcement.trim(),
      updatedAt: serverTimestamp(),
      updatedBy: uid,
    };
    await setDoc(doc(db, 'adminSettings', 'store'), payload);
    // Mirror non-PII fields only so customers can see the announcement without exposing WhatsApp numbers.
    try {
      await setDoc(doc(db, 'publicStore', 'announcement'), {
        storeName: payload.storeName,
        announcement: payload.announcement,
        updatedAt: serverTimestamp(),
        updatedBy: uid,
      });
    } catch {
      // Non-fatal if rules have not been republished yet.
    }
    await writeAuditLog('update_settings', 'settings', 'store', `Saved settings for "${payload.storeName}"`);
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

// ---------------------------------------------------------------------------
// Public Create-Only Inquiries + Admin-Only Management
// ---------------------------------------------------------------------------
export async function submitPublicInquiry(
  input: InquiryInput,
  botMeta?: { honeypotValue?: string; formLoadedAtMs?: number }
): Promise<string> {
  if (botMeta) {
    const botCheck = checkBotProtection({
      honeypotValue: botMeta.honeypotValue,
      formLoadedAtMs: botMeta.formLoadedAtMs,
    });
    if (!botCheck.allowed) {
      if (botCheck.blockedSilently) return '';
      throw new Error(botCheck.message || 'Please wait a moment before submitting the form.');
    }
  }
  const rateCheck = checkSlidingWindowRateLimit('public-inquiry');
  if (!rateCheck.allowed) {
    throw new Error(rateCheck.message || 'Too many submissions right now. Please wait a moment and try again.');
  }
  const cleaned: InquiryInput = {
    name: trimText(input.name),
    contact: trimText(input.contact),
    message: trimText(input.message),
  };
  const validationError = validateInquiryInput(cleaned);
  if (validationError) throw new Error(validationError);
  const path = 'inquiries';
  try {
    const payload = {
      name: cleaned.name,
      contact: cleaned.contact,
      message: cleaned.message,
      status: 'new' as const,
      createdAt: serverTimestamp(),
    };
    const ref = await addDoc(collection(db, path), payload);
    return ref.id;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function listInquiriesAdmin(): Promise<InquiryDoc[]> {
  const path = 'inquiries';
  try {
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<InquiryDoc, 'id'>),
    }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}

export async function updateInquiryStatusAdmin(
  id: string,
  status: InquiryStatus,
  adminNotes: string
): Promise<void> {
  getRequiredAdminUid();
  const path = `inquiries/${id}`;
  try {
    await updateDoc(doc(db, 'inquiries', id), {
      status,
      adminNotes: adminNotes.trim().slice(0, BLUEPRINT_LIMITS.adminNotesMax),
    });
    await writeAuditLog('update_inquiry', 'inquiry', id, `Marked inquiry as "${status}"`);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteInquiryAdmin(id: string): Promise<void> {
  getRequiredAdminUid();
  const path = `inquiries/${id}`;
  try {
    await deleteDoc(doc(db, 'inquiries', id));
    await writeAuditLog('delete_inquiry', 'inquiry', id, `Deleted inquiry ${id}`);
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// ---------------------------------------------------------------------------
// Admin-Only Audit Logs
// ---------------------------------------------------------------------------
export async function listAuditLogsAdmin(): Promise<AuditLogDoc[]> {
  const path = 'auditLogs';
  try {
    const q = query(collection(db, path), orderBy('createdAt', 'desc'), limit(50));
    const snap = await getDocs(q);
    return snap.docs.map((d) => ({
      id: d.id,
      ...(d.data() as Omit<AuditLogDoc, 'id'>),
    }));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, path);
  }
}
