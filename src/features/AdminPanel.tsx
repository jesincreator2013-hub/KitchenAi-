import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  Activity,
  ArrowLeft,
  ClipboardList,
  History,
  Loader2,
  LogOut,
  MessageSquare,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  BLUEPRINT_LIMITS,
  INQUIRY_STATUSES,
  ORDER_STATUSES,
  type AdminSettingsInput,
  type CatalogItemInput,
  type InquiryStatus,
  type OrderInput,
  type OrderStatus,
} from '../config/adminConfig';
import {
  ASSIGNABLE_ROLES,
  ROLE_LABELS,
  type AppPermission,
  type AssignableRole,
} from '../config/rbac';
import { useAdminAuth } from '../context/AdminAuthContext';
import {
  assignUserRoleAdmin,
  createCatalogItem,
  createOrderAdmin,
  deleteCatalogItem,
  deleteInquiryAdmin,
  deleteOrderAdmin,
  getAdminSettings,
  listAllCatalogItemsAdmin,
  listAuditLogsAdmin,
  listInquiriesAdmin,
  listOrdersAdmin,
  listUserProfilesAndRolesAdmin,
  saveAdminSettings,
  updateCatalogItem,
  updateInquiryStatusAdmin,
  updateOrderAdmin,
  type AdminManagedUserRow,
  type AuditLogDoc,
  type CatalogItemDoc,
  type InquiryDoc,
  type OrderDoc,
} from '../services/adminFirestore';
import { AdminLoginPage } from './AdminLoginPage';
import { toSafeErrorMessage } from '../utils/formSecurity';
import { isTurnstileConfigured } from '../components/TurnstileWidget';

type AdminTab = 'catalog' | 'orders' | 'inquiries' | 'settings' | 'roles' | 'logs' | 'status';

interface HealthCheckSnapshot {
  appLoaded: boolean;
  online: boolean;
  checkedAt: string;
  serverTimestamp: string | null;
  backendReachable: boolean;
  dbStatus: string;
  recipeCount: number | null;
  configured: Record<string, boolean>;
}

interface AdminPanelProps {
  onBackToApp: () => void;
}

const EMPTY_ITEM_FORM: CatalogItemInput = {
  title: '',
  description: '',
  category: 'Sweets',
  cuisine: 'Sri Lankan',
  priceText: '',
  imageUrl: '',
  whatsappNote: '',
  isPublished: true,
};

const EMPTY_ORDER_FORM: OrderInput = {
  customerName: '',
  customerPhone: '',
  itemSummary: '',
  totalText: '',
  status: 'new',
  notes: '',
};

const EMPTY_SETTINGS_FORM: AdminSettingsInput = {
  storeName: 'KitchenAI Store',
  whatsappNumber: '',
  announcement: '',
};

function formatFriendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.trim().startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as { error?: string; path?: string };
      if (parsed?.error && /permission|insufficient/i.test(parsed.error)) {
        return `Permission denied on ${parsed.path || 'the database'}. Ensure your real Admin UID is pasted in firestore.rules and published.`;
      }
    } catch {
      // fall through to safe generic formatting
    }
  }
  return toSafeErrorMessage(err, 'Something went wrong. Please try again.');
}

function formatTimestamp(ts?: { toDate?: () => Date } | null): string {
  try {
    if (ts && typeof ts.toDate === 'function') {
      return ts.toDate().toLocaleString();
    }
  } catch {
    // ignore
  }
  return 'Just now';
}

export function AdminPanel({ onBackToApp }: AdminPanelProps) {
  const {
    authReady,
    user,
    checkingAdmin,
    isAuthorizedAdmin,
    isElevatedStaff,
    role,
    hasPermission,
    signOutAdmin,
  } = useAdminAuth();
  const [tab, setTab] = useState<AdminTab>('catalog');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [catalogItems, setCatalogItems] = useState<CatalogItemDoc[]>([]);
  const [orders, setOrders] = useState<OrderDoc[]>([]);
  const [inquiries, setInquiries] = useState<InquiryDoc[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDoc[]>([]);
  const [managedUsers, setManagedUsers] = useState<AdminManagedUserRow[]>([]);

  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [itemForm, setItemForm] = useState<CatalogItemInput>(EMPTY_ITEM_FORM);

  const [editingOrderId, setEditingOrderId] = useState<string | null>(null);
  const [orderForm, setOrderForm] = useState<OrderInput>(EMPTY_ORDER_FORM);

  const [settingsForm, setSettingsForm] = useState<AdminSettingsInput>(EMPTY_SETTINGS_FORM);
  const [roleForm, setRoleForm] = useState<{
    targetUid: string;
    displayName: string;
    role: AssignableRole;
    note: string;
  }>({
    targetUid: '',
    displayName: '',
    role: 'editor',
    note: '',
  });
  const [inquiryNotesDraft, setInquiryNotesDraft] = useState<Record<string, string>>({});
  const [healthStatus, setHealthStatus] = useState<HealthCheckSnapshot | null>(null);

  const showNotice = (msg: string) => {
    setErrorMsg(null);
    setNotice(msg);
    window.setTimeout(() => setNotice((prev) => (prev === msg ? null : prev)), 3500);
  };

  const loadTabData = useCallback(
    async (targetTab: AdminTab) => {
      if (!user || !isElevatedStaff) return;
      setLoading(true);
      setErrorMsg(null);
      try {
        if (targetTab === 'catalog' && hasPermission('manage:catalog')) {
          setCatalogItems(await listAllCatalogItemsAdmin());
        } else if (targetTab === 'orders' && hasPermission('manage:orders')) {
          setOrders(await listOrdersAdmin());
        } else if (targetTab === 'inquiries' && hasPermission('manage:inquiries')) {
          const list = await listInquiriesAdmin();
          setInquiries(list);
          setInquiryNotesDraft(
            Object.fromEntries(list.map((inq) => [inq.id, inq.adminNotes || '']))
          );
        } else if (targetTab === 'settings' && hasPermission('manage:settings')) {
          const s = await getAdminSettings();
          if (s) {
            setSettingsForm({
              storeName: s.storeName,
              whatsappNumber: s.whatsappNumber,
              announcement: s.announcement,
            });
          }
        } else if (targetTab === 'roles' && hasPermission('manage:roles')) {
          setManagedUsers(await listUserProfilesAndRolesAdmin());
        } else if (targetTab === 'logs' && hasPermission('view:audit_logs')) {
          setAuditLogs(await listAuditLogsAdmin());
        } else if (targetTab === 'status' && isAuthorizedAdmin) {
          const online = typeof navigator !== 'undefined' ? navigator.onLine : true;
          const checkedAt = new Date().toISOString();
          try {
            const res = await fetch('/api/health', { cache: 'no-store' });
            if (!res.ok) {
              throw new Error('Health endpoint unavailable');
            }
            const data = (await res.json()) as {
              ok?: boolean;
              timestamp?: string;
              db?: { status?: string; recipeCount?: number };
              configured?: Record<string, unknown>;
            };
            const safeFlags: Record<string, boolean> = {};
            if (data.configured && typeof data.configured === 'object') {
              for (const [k, v] of Object.entries(data.configured)) {
                safeFlags[k] = Boolean(v);
              }
            }
            safeFlags.VITE_TURNSTILE_SITE_KEY = isTurnstileConfigured();
            setHealthStatus({
              appLoaded: true,
              online,
              checkedAt,
              serverTimestamp: typeof data.timestamp === 'string' ? data.timestamp : null,
              backendReachable: Boolean(data.ok),
              dbStatus: data.db?.status || 'unknown',
              recipeCount: typeof data.db?.recipeCount === 'number' ? data.db.recipeCount : null,
              configured: safeFlags,
            });
          } catch {
            setHealthStatus({
              appLoaded: true,
              online,
              checkedAt,
              serverTimestamp: null,
              backendReachable: false,
              dbStatus: 'unreachable',
              recipeCount: null,
              configured: {
                VITE_TURNSTILE_SITE_KEY: isTurnstileConfigured(),
              },
            });
          }
        }
      } catch (err) {
        setErrorMsg(formatFriendlyError(err));
      } finally {
        setLoading(false);
      }
    },
    [user, isElevatedStaff, isAuthorizedAdmin, hasPermission]
  );

  useEffect(() => {
    if (authReady && !checkingAdmin && user && isElevatedStaff) {
      void loadTabData(tab);
    }
  }, [authReady, checkingAdmin, user, isElevatedStaff, tab, loadTabData]);

  // Strict route guard — redirect unauthenticated or non-staff users to Staff/Admin Login
  if (!authReady || checkingAdmin || !user || !isElevatedStaff) {
    return <AdminLoginPage onBackToApp={onBackToApp} />;
  }

  const handleSaveCatalogItem = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      if (editingItemId) {
        await updateCatalogItem(editingItemId, itemForm);
        showNotice('Catalog item updated.');
      } else {
        await createCatalogItem(itemForm);
        showNotice('Catalog item added.');
      }
      setEditingItemId(null);
      setItemForm(EMPTY_ITEM_FORM);
      await loadTabData('catalog');
    } catch (err) {
      setErrorMsg(formatFriendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteCatalogItem = async (item: CatalogItemDoc) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await deleteCatalogItem(item.id, item.title);
      if (editingItemId === item.id) {
        setEditingItemId(null);
        setItemForm(EMPTY_ITEM_FORM);
      }
      showNotice(`Deleted "${item.title}".`);
      await loadTabData('catalog');
    } catch (err) {
      setErrorMsg(formatFriendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveOrder = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      if (editingOrderId) {
        await updateOrderAdmin(editingOrderId, orderForm);
        showNotice('WhatsApp order updated.');
      } else {
        await createOrderAdmin(orderForm);
        showNotice('WhatsApp order recorded.');
      }
      setEditingOrderId(null);
      setOrderForm(EMPTY_ORDER_FORM);
      await loadTabData('orders');
    } catch (err) {
      setErrorMsg(formatFriendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleQuickOrderStatus = async (order: OrderDoc, status: OrderStatus) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await updateOrderAdmin(order.id, {
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        itemSummary: order.itemSummary,
        totalText: order.totalText,
        status,
        notes: order.notes,
      });
      showNotice(`Order marked as ${status}.`);
      await loadTabData('orders');
    } catch (err) {
      setErrorMsg(formatFriendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteOrder = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await deleteOrderAdmin(id);
      if (editingOrderId === id) {
        setEditingOrderId(null);
        setOrderForm(EMPTY_ORDER_FORM);
      }
      showNotice('Order deleted.');
      await loadTabData('orders');
    } catch (err) {
      setErrorMsg(formatFriendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateInquiry = async (inq: InquiryDoc, status: InquiryStatus) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await updateInquiryStatusAdmin(inq.id, status, inquiryNotesDraft[inq.id] ?? inq.adminNotes ?? '');
      showNotice(`Inquiry marked as ${status}.`);
      await loadTabData('inquiries');
    } catch (err) {
      setErrorMsg(formatFriendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteInquiry = async (id: string) => {
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await deleteInquiryAdmin(id);
      showNotice('Inquiry deleted.');
      await loadTabData('inquiries');
    } catch (err) {
      setErrorMsg(formatFriendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSettings = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await saveAdminSettings(settingsForm);
      showNotice('Store settings saved.');
    } catch (err) {
      setErrorMsg(formatFriendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRoleAssignment = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !hasPermission('manage:roles')) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      await assignUserRoleAdmin(roleForm);
      showNotice(`Assigned "${ROLE_LABELS[roleForm.role]}" role to ${roleForm.displayName || roleForm.targetUid}.`);
      setRoleForm({ targetUid: '', displayName: '', role: 'editor', note: '' });
      await loadTabData('roles');
    } catch (err) {
      setErrorMsg(formatFriendlyError(err));
    } finally {
      setBusy(false);
    }
  };

  const allTabs: Array<{
    id: AdminTab;
    label: string;
    icon: typeof Package;
    allowed: boolean;
  }> = [
    { id: 'catalog', label: 'Catalog Items', icon: Package, allowed: hasPermission('manage:catalog') },
    { id: 'orders', label: 'WhatsApp Orders', icon: ClipboardList, allowed: hasPermission('manage:orders') },
    { id: 'inquiries', label: 'Inquiries', icon: MessageSquare, allowed: hasPermission('manage:inquiries') },
    { id: 'settings', label: 'Store Settings', icon: Settings, allowed: hasPermission('manage:settings') },
    { id: 'roles', label: 'User Roles', icon: Users, allowed: hasPermission('manage:roles') },
    { id: 'logs', label: 'Audit Logs', icon: History, allowed: hasPermission('view:audit_logs') },
    { id: 'status', label: 'Status', icon: Activity, allowed: isAuthorizedAdmin },
  ];

  const adminTabs = allTabs.filter((t) => t.allowed);
  const activeTab: AdminTab = adminTabs.some((t) => t.id === tab)
    ? tab
    : (adminTabs[0]?.id ?? 'catalog');

  return (
    <div className="min-h-screen bg-[#FFF8EE] text-[#1F2937]">
      {/* Admin Top Header */}
      <header className="sticky top-0 z-30 border-b border-[#EFE6D5] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#1B7A43]/10 text-[#1B7A43]">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="font-display text-base sm:text-lg font-bold text-[#1F2937] truncate">
                  KitchenAI Staff Portal
                </h1>
                <span
                  className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                    role === 'admin'
                      ? 'bg-[#1B7A43] text-white'
                      : 'bg-[#F58220] text-white'
                  }`}
                >
                  {ROLE_LABELS[role]}
                </span>
              </div>
              <p className="text-[11px] text-[#5C6573] truncate">{user.email}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadTabData(activeTab)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-white px-3 py-2 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] disabled:opacity-60 min-h-[38px]"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span className="hidden sm:inline">Refresh</span>
            </button>
            <button
              type="button"
              onClick={onBackToApp}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3 py-2 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] min-h-[38px]"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Customer View</span>
            </button>
            <button
              type="button"
              onClick={() => void signOutAdmin()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#FEE2E2] bg-[#FEF2F2] px-3 py-2 text-xs font-bold text-[#DC2626] hover:bg-[#FEE2E2]/60 min-h-[38px]"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-6 space-y-5">
        {/* Tabs */}
        <nav aria-label="Admin sections" className="flex gap-2 overflow-x-auto pb-1">
          {adminTabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl px-3.5 py-2.5 text-xs font-bold transition min-h-[42px] border ${
                  active
                    ? 'border-[#1B7A43] bg-[#1B7A43] text-white'
                    : 'border-[#EFE6D5] bg-white text-[#4B5563] hover:border-[#1B7A43]/60'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{t.label}</span>
              </button>
            );
          })}
        </nav>

        {notice && (
          <div
            role="status"
            className="rounded-2xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-2.5 text-xs font-semibold text-[#065F46]"
          >
            {notice}
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="rounded-2xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-xs font-semibold text-[#B91C1C]"
          >
            {errorMsg}
          </div>
        )}

        {/* TAB 1: Catalog Items */}
        {activeTab === 'catalog' && hasPermission('manage:catalog') && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <form
              onSubmit={(e) => void handleSaveCatalogItem(e)}
              className="lg:col-span-5 rounded-3xl border border-[#EFE6D5] bg-white p-5 space-y-3 h-fit"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-[#1F2937]">
                  {editingItemId ? 'Edit Catalog Item' : 'Add Catalog Item'}
                </h2>
                {editingItemId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingItemId(null);
                      setItemForm(EMPTY_ITEM_FORM);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#EFE6D5] px-2 py-1 text-[11px] font-semibold text-[#5C6573]"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                    Cancel
                  </button>
                )}
              </div>

              <div>
                <label htmlFor="cat-title" className="block text-xs font-bold mb-1">
                  Title *
                </label>
                <input
                  id="cat-title"
                  required
                  maxLength={BLUEPRINT_LIMITS.titleMax}
                  value={itemForm.title}
                  onChange={(e) => setItemForm((p) => ({ ...p, title: e.target.value }))}
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                  placeholder="e.g., Traditional Kalu Dodol Box"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="cat-cuisine" className="block text-xs font-bold mb-1">
                    Cuisine
                  </label>
                  <input
                    id="cat-cuisine"
                    maxLength={BLUEPRINT_LIMITS.cuisineMax}
                    value={itemForm.cuisine}
                    onChange={(e) => setItemForm((p) => ({ ...p, cuisine: e.target.value }))}
                    className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                  />
                </div>
                <div>
                  <label htmlFor="cat-category" className="block text-xs font-bold mb-1">
                    Category
                  </label>
                  <input
                    id="cat-category"
                    maxLength={BLUEPRINT_LIMITS.categoryMax}
                    value={itemForm.category}
                    onChange={(e) => setItemForm((p) => ({ ...p, category: e.target.value }))}
                    className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                  />
                </div>
              </div>

              <div>
                <label htmlFor="cat-price" className="block text-xs font-bold mb-1">
                  Display Price
                </label>
                <input
                  id="cat-price"
                  maxLength={BLUEPRINT_LIMITS.priceTextMax}
                  value={itemForm.priceText}
                  onChange={(e) => setItemForm((p) => ({ ...p, priceText: e.target.value }))}
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                  placeholder="e.g., LKR 1,200"
                />
              </div>

              <div>
                <label htmlFor="cat-desc" className="block text-xs font-bold mb-1">
                  Description
                </label>
                <textarea
                  id="cat-desc"
                  rows={3}
                  maxLength={BLUEPRINT_LIMITS.descriptionMax}
                  value={itemForm.description}
                  onChange={(e) => setItemForm((p) => ({ ...p, description: e.target.value }))}
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm"
                />
              </div>

              <div>
                <label htmlFor="cat-img" className="block text-xs font-bold mb-1">
                  Image URL (optional)
                </label>
                <input
                  id="cat-img"
                  maxLength={BLUEPRINT_LIMITS.imageUrlMax}
                  value={itemForm.imageUrl}
                  onChange={(e) => setItemForm((p) => ({ ...p, imageUrl: e.target.value }))}
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                  placeholder="https://... or /src/assets/..."
                />
              </div>

              <div>
                <label htmlFor="cat-wa" className="block text-xs font-bold mb-1">
                  WhatsApp Note (optional)
                </label>
                <input
                  id="cat-wa"
                  maxLength={BLUEPRINT_LIMITS.whatsappNoteMax}
                  value={itemForm.whatsappNote}
                  onChange={(e) => setItemForm((p) => ({ ...p, whatsappNote: e.target.value }))}
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                  placeholder="e.g., 24h notice for fresh batch"
                />
              </div>

              <label className="flex items-center gap-2 text-xs font-semibold text-[#1F2937]">
                <input
                  type="checkbox"
                  checked={itemForm.isPublished}
                  onChange={(e) => setItemForm((p) => ({ ...p, isPublished: e.target.checked }))}
                  className="h-4 w-4 accent-[#1B7A43]"
                />
                <span>Published (visible to customers without login)</span>
              </label>

              <button
                type="submit"
                disabled={busy}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#156336] disabled:opacity-60 min-h-[44px]"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
                <span>{editingItemId ? 'Update Item' : 'Add Item'}</span>
              </button>
            </form>

            <section className="lg:col-span-7 rounded-3xl border border-[#EFE6D5] bg-white p-5 space-y-3">
              <h2 className="text-base font-bold text-[#1F2937]">
                Firestore Catalog ({catalogItems.length})
              </h2>
              {loading ? (
                <div className="py-10 text-center text-xs text-[#5C6573]">Loading catalog items...</div>
              ) : catalogItems.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#EFE6D5] bg-[#FFF8EE]/40 p-8 text-center text-xs text-[#5C6573]">
                  No catalog items in Firestore yet. Add your first item using the form.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {catalogItems.map((item) => (
                    <article
                      key={item.id}
                      className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/40 p-3.5 flex flex-wrap items-start justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm font-bold text-[#1F2937]">{item.title}</h3>
                          <span
                            className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold ${
                              item.isPublished
                                ? 'bg-[#ECFDF5] text-[#065F46]'
                                : 'bg-[#FFFBEB] text-[#92400E]'
                            }`}
                          >
                            {item.isPublished ? 'Published' : 'Draft'}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-[#5C6573]">
                          {[item.cuisine, item.category, item.priceText].filter(Boolean).join(' · ')}
                        </p>
                        {item.description && (
                          <p className="mt-1 text-xs text-[#4B5563] line-clamp-2">{item.description}</p>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingItemId(item.id);
                            setItemForm({
                              title: item.title,
                              description: item.description,
                              category: item.category,
                              cuisine: item.cuisine,
                              priceText: item.priceText,
                              imageUrl: item.imageUrl,
                              whatsappNote: item.whatsappNote,
                              isPublished: item.isPublished,
                            });
                          }}
                          aria-label={`Edit ${item.title}`}
                          className="rounded-lg border border-[#EFE6D5] bg-white p-2 text-[#1B7A43] hover:border-[#1B7A43]"
                        >
                          <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                        {isAuthorizedAdmin && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteCatalogItem(item)}
                            aria-label={`Delete ${item.title}`}
                            className="rounded-lg border border-[#FEE2E2] bg-[#FEF2F2] p-2 text-[#DC2626] hover:bg-[#FEE2E2]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 2: WhatsApp Orders (Admin-Only) */}
        {activeTab === 'orders' && hasPermission('manage:orders') && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <form
              onSubmit={(e) => void handleSaveOrder(e)}
              className="lg:col-span-5 rounded-3xl border border-[#EFE6D5] bg-white p-5 space-y-3 h-fit"
            >
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-[#1F2937]">
                  {editingOrderId ? 'Edit WhatsApp Order' : 'Record WhatsApp Order'}
                </h2>
                {editingOrderId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingOrderId(null);
                      setOrderForm(EMPTY_ORDER_FORM);
                    }}
                    className="rounded-lg border border-[#EFE6D5] px-2 py-1 text-[11px] font-semibold text-[#5C6573]"
                  >
                    Cancel
                  </button>
                )}
              </div>
              <p className="text-[11px] text-[#5C6573]">
                WhatsApp orders only — no online payment gateway or fake payment screens.
              </p>

              <div>
                <label htmlFor="ord-name" className="block text-xs font-bold mb-1">
                  Customer Name *
                </label>
                <input
                  id="ord-name"
                  required
                  maxLength={BLUEPRINT_LIMITS.customerNameMax}
                  value={orderForm.customerName}
                  onChange={(e) => setOrderForm((p) => ({ ...p, customerName: e.target.value }))}
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                />
              </div>

              <div>
                <label htmlFor="ord-phone" className="block text-xs font-bold mb-1">
                  WhatsApp Number
                </label>
                <input
                  id="ord-phone"
                  maxLength={BLUEPRINT_LIMITS.customerPhoneMax}
                  value={orderForm.customerPhone}
                  onChange={(e) => setOrderForm((p) => ({ ...p, customerPhone: e.target.value }))}
                  placeholder="+94 77 123 4567"
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                />
              </div>

              <div>
                <label htmlFor="ord-items" className="block text-xs font-bold mb-1">
                  Items Ordered *
                </label>
                <textarea
                  id="ord-items"
                  required
                  rows={2}
                  maxLength={BLUEPRINT_LIMITS.itemSummaryMax}
                  value={orderForm.itemSummary}
                  onChange={(e) => setOrderForm((p) => ({ ...p, itemSummary: e.target.value }))}
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="ord-total" className="block text-xs font-bold mb-1">
                    Total
                  </label>
                  <input
                    id="ord-total"
                    maxLength={BLUEPRINT_LIMITS.totalTextMax}
                    value={orderForm.totalText}
                    onChange={(e) => setOrderForm((p) => ({ ...p, totalText: e.target.value }))}
                    placeholder="LKR 2,400"
                    className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                  />
                </div>
                <div>
                  <label htmlFor="ord-status" className="block text-xs font-bold mb-1">
                    Status
                  </label>
                  <select
                    id="ord-status"
                    value={orderForm.status}
                    onChange={(e) => setOrderForm((p) => ({ ...p, status: e.target.value as OrderStatus }))}
                    className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                  >
                    {ORDER_STATUSES.map((s) => (
                      <option key={s} value={s}>
                        {s}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="ord-notes" className="block text-xs font-bold mb-1">
                  Notes
                </label>
                <input
                  id="ord-notes"
                  maxLength={BLUEPRINT_LIMITS.notesMax}
                  value={orderForm.notes}
                  onChange={(e) => setOrderForm((p) => ({ ...p, notes: e.target.value }))}
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#156336] disabled:opacity-60 min-h-[44px]"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
                <span>{editingOrderId ? 'Update Order' : 'Save Order'}</span>
              </button>
            </form>

            <section className="lg:col-span-7 rounded-3xl border border-[#EFE6D5] bg-white p-5 space-y-3">
              <h2 className="text-base font-bold text-[#1F2937]">Orders ({orders.length})</h2>
              {loading ? (
                <div className="py-10 text-center text-xs text-[#5C6573]">Loading orders...</div>
              ) : orders.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#EFE6D5] bg-[#FFF8EE]/40 p-8 text-center text-xs text-[#5C6573]">
                  No WhatsApp orders recorded yet.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {orders.map((ord) => (
                    <article
                      key={ord.id}
                      className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/40 p-3.5 space-y-2"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold text-[#1F2937]">{ord.customerName}</h3>
                          <p className="text-xs text-[#5C6573]">
                            {ord.customerPhone || 'No phone'} · WhatsApp · {ord.totalText || 'Manual quote'}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <select
                            aria-label={`Status for ${ord.customerName}`}
                            value={ord.status}
                            disabled={busy}
                            onChange={(e) => void handleQuickOrderStatus(ord, e.target.value as OrderStatus)}
                            className="rounded-lg border border-[#EFE6D5] bg-white px-2 py-1 text-xs font-bold text-[#1F2937]"
                          >
                            {ORDER_STATUSES.map((s) => (
                              <option key={s} value={s}>
                                {s}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingOrderId(ord.id);
                              setOrderForm({
                                customerName: ord.customerName,
                                customerPhone: ord.customerPhone,
                                itemSummary: ord.itemSummary,
                                totalText: ord.totalText,
                                status: ord.status,
                                notes: ord.notes,
                              });
                            }}
                            aria-label={`Edit order for ${ord.customerName}`}
                            className="rounded-lg border border-[#EFE6D5] bg-white p-1.5 text-[#1B7A43]"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteOrder(ord.id)}
                            aria-label={`Delete order for ${ord.customerName}`}
                            className="rounded-lg border border-[#FEE2E2] bg-[#FEF2F2] p-1.5 text-[#DC2626]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      </div>
                      <p className="text-xs text-[#374151]">{ord.itemSummary}</p>
                      {ord.notes && <p className="text-[11px] text-[#5C6573]">Note: {ord.notes}</p>}
                    </article>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 3: Inquiries (Admin-Only Review) */}
        {activeTab === 'inquiries' && hasPermission('manage:inquiries') && (
          <section className="rounded-3xl border border-[#EFE6D5] bg-white p-5 space-y-3">
            <h2 className="text-base font-bold text-[#1F2937]">Customer Inquiries ({inquiries.length})</h2>
            <p className="text-xs text-[#5C6573]">
              Public visitors can only create validated inquiries. Reading, updating, and deleting are restricted to admin.
            </p>
            {loading ? (
              <div className="py-10 text-center text-xs text-[#5C6573]">Loading inquiries...</div>
            ) : inquiries.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#EFE6D5] bg-[#FFF8EE]/40 p-8 text-center text-xs text-[#5C6573]">
                No inquiries received yet.
              </div>
            ) : (
              <div className="space-y-3">
                {inquiries.map((inq) => (
                  <article key={inq.id} className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/40 p-4 space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-bold text-[#1F2937]">{inq.name}</h3>
                        <p className="text-xs text-[#5C6573]">
                          {inq.contact} · {formatTimestamp(inq.createdAt)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <select
                          aria-label={`Status for inquiry from ${inq.name}`}
                          value={inq.status}
                          disabled={busy}
                          onChange={(e) => void handleUpdateInquiry(inq, e.target.value as InquiryStatus)}
                          className="rounded-lg border border-[#EFE6D5] bg-white px-2 py-1 text-xs font-bold"
                        >
                          {INQUIRY_STATUSES.map((s) => (
                            <option key={s} value={s}>
                              {s}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleDeleteInquiry(inq.id)}
                          aria-label={`Delete inquiry from ${inq.name}`}
                          className="rounded-lg border border-[#FEE2E2] bg-[#FEF2F2] p-1.5 text-[#DC2626]"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                    <p className="text-xs text-[#374151]">{inq.message}</p>
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <input
                        aria-label={`Admin notes for ${inq.name}`}
                        maxLength={BLUEPRINT_LIMITS.adminNotesMax}
                        value={inquiryNotesDraft[inq.id] ?? ''}
                        onChange={(e) =>
                          setInquiryNotesDraft((prev) => ({ ...prev, [inq.id]: e.target.value }))
                        }
                        placeholder="Internal admin notes..."
                        className="flex-1 min-w-[180px] rounded-lg border border-[#EFE6D5] bg-white px-2.5 py-1.5 text-xs"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleUpdateInquiry(inq, inq.status)}
                        className="rounded-lg border border-[#1B7A43] bg-white px-3 py-1.5 text-xs font-bold text-[#1B7A43]"
                      >
                        Save Note
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        )}

        {/* TAB 4: Store Settings */}
        {activeTab === 'settings' && hasPermission('manage:settings') && (
          <form
            onSubmit={(e) => void handleSaveSettings(e)}
            className="max-w-xl rounded-3xl border border-[#EFE6D5] bg-white p-5 sm:p-6 space-y-4"
          >
            <div>
              <h2 className="text-base font-bold text-[#1F2937]">Admin Store Settings</h2>
              <p className="text-xs text-[#5C6573]">
                Stored in <code className="font-mono">adminSettings/store</code> (admin-only read &amp; write). Never store passwords or secret keys here.
              </p>
            </div>

            <div>
              <label htmlFor="set-name" className="block text-xs font-bold mb-1">
                Store Name *
              </label>
              <input
                id="set-name"
                required
                maxLength={BLUEPRINT_LIMITS.storeNameMax}
                value={settingsForm.storeName}
                onChange={(e) => setSettingsForm((p) => ({ ...p, storeName: e.target.value }))}
                className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
              />
            </div>

            <div>
              <label htmlFor="set-wa" className="block text-xs font-bold mb-1">
                WhatsApp Business Number
              </label>
              <input
                id="set-wa"
                maxLength={BLUEPRINT_LIMITS.whatsappNumberMax}
                value={settingsForm.whatsappNumber}
                onChange={(e) => setSettingsForm((p) => ({ ...p, whatsappNumber: e.target.value }))}
                placeholder="+94 77 123 4567"
                className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
              />
            </div>

            <div>
              <label htmlFor="set-ann" className="block text-xs font-bold mb-1">
                Internal Announcement
              </label>
              <textarea
                id="set-ann"
                rows={3}
                maxLength={BLUEPRINT_LIMITS.announcementMax}
                value={settingsForm.announcement}
                onChange={(e) => setSettingsForm((p) => ({ ...p, announcement: e.target.value }))}
                className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#156336] disabled:opacity-60 min-h-[44px]"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              <span>Save Settings</span>
            </button>
          </form>
        )}

        {/* TAB 5: Admin-Only User Roles & RBAC */}
        {activeTab === 'roles' && hasPermission('manage:roles') && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
            <form
              onSubmit={(e) => void handleSaveRoleAssignment(e)}
              className="lg:col-span-5 rounded-3xl border border-[#EFE6D5] bg-white p-5 space-y-3 h-fit"
            >
              <div>
                <h2 className="text-base font-bold text-[#1F2937]">Assign Staff or Member Role</h2>
                <p className="text-xs text-[#5C6573]">
                  Grant <strong>Store Editor</strong> access to manage catalog items without exposing orders, inquiries, or settings.
                </p>
              </div>

              <div>
                <label htmlFor="role-uid" className="block text-xs font-bold mb-1">
                  Firebase User UID *
                </label>
                <input
                  id="role-uid"
                  required
                  maxLength={128}
                  value={roleForm.targetUid}
                  onChange={(e) => setRoleForm((p) => ({ ...p, targetUid: e.target.value }))}
                  placeholder="Paste UID or pick a user on the right"
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 font-mono text-xs min-h-[42px]"
                />
              </div>

              <div>
                <label htmlFor="role-name" className="block text-xs font-bold mb-1">
                  Display Name (optional)
                </label>
                <input
                  id="role-name"
                  maxLength={80}
                  value={roleForm.displayName}
                  onChange={(e) => setRoleForm((p) => ({ ...p, displayName: e.target.value }))}
                  placeholder="e.g., Nimali Silva"
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                />
              </div>

              <div>
                <label htmlFor="role-select" className="block text-xs font-bold mb-1">
                  Assigned Role
                </label>
                <select
                  id="role-select"
                  value={roleForm.role}
                  onChange={(e) =>
                    setRoleForm((p) => ({ ...p, role: e.target.value as AssignableRole }))
                  }
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm font-semibold min-h-[42px]"
                >
                  {ASSIGNABLE_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]} ({r})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label htmlFor="role-note" className="block text-xs font-bold mb-1">
                  Internal Note (optional)
                </label>
                <input
                  id="role-note"
                  maxLength={200}
                  value={roleForm.note}
                  onChange={(e) => setRoleForm((p) => ({ ...p, note: e.target.value }))}
                  placeholder="e.g., Manages weekend sweets catalog"
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3 py-2 text-sm min-h-[42px]"
                />
              </div>

              <button
                type="submit"
                disabled={busy}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#156336] disabled:opacity-60 min-h-[44px]"
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                <span>Save Role Assignment</span>
              </button>
            </form>

            <section className="lg:col-span-7 rounded-3xl border border-[#EFE6D5] bg-white p-5 space-y-3">
              <h2 className="text-base font-bold text-[#1F2937]">
                Registered Users &amp; Roles ({managedUsers.length})
              </h2>
              <p className="text-xs text-[#5C6573]">
                User emails remain isolated inside owner-only subcollections. Only display names, UIDs, and roles are listed here.
              </p>
              {loading ? (
                <div className="py-10 text-center text-xs text-[#5C6573]">Loading user roles...</div>
              ) : managedUsers.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[#EFE6D5] bg-[#FFF8EE]/40 p-8 text-center text-xs text-[#5C6573]">
                  No registered user profiles yet. Users appear here once they create an account via Sign In.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {managedUsers.map((row) => {
                    const effective = row.assignedRole ?? row.profileRole;
                    return (
                      <article
                        key={row.uid}
                        className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/40 p-3.5 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-bold text-[#1F2937]">{row.displayName}</h3>
                            <span
                              className={`rounded-md px-2 py-0.5 text-[10px] font-bold ${
                                effective === 'editor'
                                  ? 'bg-[#FFF7ED] text-[#C2410C] border border-[#FED7AA]'
                                  : effective === 'admin'
                                    ? 'bg-[#1B7A43] text-white'
                                    : 'bg-[#ECFDF5] text-[#065F46]'
                              }`}
                            >
                              {ROLE_LABELS[effective]}
                            </span>
                          </div>
                          <p className="mt-0.5 font-mono text-[11px] text-[#5C6573] truncate">
                            UID: {row.uid}
                          </p>
                          {row.note && (
                            <p className="mt-0.5 text-[11px] text-[#4B5563]">Note: {row.note}</p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() =>
                            setRoleForm({
                              targetUid: row.uid,
                              displayName: row.displayName,
                              role: effective === 'editor' ? 'member' : 'editor',
                              note: row.note || '',
                            })
                          }
                          className="rounded-lg border border-[#1B7A43] bg-white px-3 py-1.5 text-xs font-bold text-[#1B7A43] hover:bg-[#1B7A43] hover:text-white transition"
                        >
                          Edit Role
                        </button>
                      </article>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {/* TAB 6: Immutable Audit Logs */}
        {activeTab === 'logs' && hasPermission('view:audit_logs') && (
          <section className="rounded-3xl border border-[#EFE6D5] bg-white p-5 space-y-3">
            <h2 className="text-base font-bold text-[#1F2937]">Admin Audit Logs ({auditLogs.length})</h2>
            <p className="text-xs text-[#5C6573]">
              Append-only log of catalog, order, inquiry, and settings changes. Updates are blocked in <code className="font-mono">firestore.rules</code>.
            </p>
            {loading ? (
              <div className="py-10 text-center text-xs text-[#5C6573]">Loading audit logs...</div>
            ) : auditLogs.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-[#EFE6D5] bg-[#FFF8EE]/40 p-8 text-center text-xs text-[#5C6573]">
                No admin actions recorded yet.
              </div>
            ) : (
              <div className="space-y-2">
                {auditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/40 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                  >
                    <div>
                      <span className="font-bold text-[#1F2937]">{log.summary}</span>
                      <span className="ms-2 font-mono text-[10px] text-[#5C6573]">
                        [{log.action} · {log.targetType}]
                      </span>
                    </div>
                    <span className="text-[11px] text-[#5C6573]">
                      {log.actorEmail} · {formatTimestamp(log.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* TAB 7: Read-Only Health Check & Status */}
        {activeTab === 'status' && isAuthorizedAdmin && (
          <section className="rounded-3xl border border-[#EFE6D5] bg-white p-5 sm:p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold text-[#1F2937]">System Status &amp; Health Check</h2>
                <p className="text-xs text-[#5C6573]">
                  Read-only check from <code className="font-mono">/api/health</code>. Shows boolean flags only — secret values are never displayed.
                </p>
              </div>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadTabData('status')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-4 py-2 text-xs font-bold text-white hover:bg-[#156336] disabled:opacity-60 min-h-[38px]"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>Re-check Status</span>
              </button>
            </div>

            {loading && !healthStatus ? (
              <div className="py-10 text-center text-xs text-[#5C6573]">Checking app status...</div>
            ) : healthStatus ? (
              <div className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/50 p-4">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#5C6573]">App Loaded</p>
                    <p className="mt-1 text-sm font-bold text-[#15803D]">
                      {healthStatus.appLoaded ? 'Yes — Running' : 'No'}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/50 p-4">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#5C6573]">Connection</p>
                    <p className={`mt-1 text-sm font-bold ${healthStatus.online ? 'text-[#15803D]' : 'text-[#B45309]'}`}>
                      {healthStatus.online ? 'Online' : 'Offline'}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/50 p-4">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#5C6573]">Backend /api/health</p>
                    <p className={`mt-1 text-sm font-bold ${healthStatus.backendReachable ? 'text-[#15803D]' : 'text-[#B91C1C]'}`}>
                      {healthStatus.backendReachable
                        ? `Ready (${healthStatus.dbStatus}${healthStatus.recipeCount !== null ? ` · ${healthStatus.recipeCount} recipes` : ''})`
                        : 'Unreachable'}
                    </p>
                  </div>
                  <div className="rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/50 p-4">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#5C6573]">Last Checked</p>
                    <p className="mt-1 text-xs font-mono font-semibold text-[#1F2937] break-all">
                      {healthStatus.serverTimestamp || healthStatus.checkedAt}
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-[#5C6573]">
                    Configured Environment Variables (Booleans Only)
                  </h3>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {Object.entries(healthStatus.configured).map(([name, isSet]) => (
                      <div
                        key={name}
                        className="flex items-center justify-between gap-2 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/40 px-3.5 py-2.5 text-xs"
                      >
                        <code className="font-mono font-semibold text-[#1F2937] truncate">{name}</code>
                        <span
                          className={`shrink-0 font-bold ${isSet ? 'text-[#15803D]' : 'text-[#6B7280]'}`}
                        >
                          {isSet ? 'true' : 'false'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-xs text-[#92400E] space-y-1">
                  <p className="font-bold">Manual Publishing &amp; Monitoring Note</p>
                  <p>
                    Publishing inside Google AI Studio is manual — there is no automatic CI/CD pipeline here.
                    Check basic traffic in the <strong>AI Studio Analytics</strong> tab, and follow{' '}
                    <code className="font-mono font-semibold">RELEASE_CHECKLIST.md</code> before every publish.
                  </p>
                </div>
              </div>
            ) : null}
          </section>
        )}
      </main>
    </div>
  );
}
