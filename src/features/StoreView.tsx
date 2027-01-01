import {useEffect, useMemo, useRef, useState, type FormEvent} from 'react';
import {
  CheckCircle2,
  Loader2,
  MessageSquare,
  Search,
  Send,
  ShoppingBag,
  Sparkles,
} from 'lucide-react';
import {isSafeCatalogImageUrl, validateInquiryInput} from '../config/adminConfig';
import {
  listPublishedCatalogItems,
  submitPublicInquiry,
  type CatalogItemDoc,
} from '../services/adminFirestore';
import {
  checkBotProtection,
  checkSlidingWindowRateLimit,
  toSafeErrorMessage,
  trimText,
} from '../utils/formSecurity';
import {useDebouncedValue} from '../hooks/useDebouncedValue';
import {
  TurnstileWidget,
  verifyClientTurnstileToken,
} from '../components/TurnstileWidget';

interface StoreViewProps {
  isOnline: boolean;
}

export function StoreView({isOnline}: StoreViewProps) {
  const [items, setItems] = useState<CatalogItemDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const debouncedSearch = useDebouncedValue(search, 280);
  const [categoryFilter, setCategoryFilter] = useState('All');

  // Public inquiry form state (no login required, inquiry form only — no WhatsApp buttons)
  const [name, setName] = useState('');
  const [contact, setContact] = useState('');
  const [message, setMessage] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [turnstileToken, setTurnstileToken] = useState('');
  const [turnstileResetKey, setTurnstileResetKey] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const formLoadedAtRef = useRef<number>(Date.now());
  const inquirySectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    if (!isOnline) {
      setLoading(false);
      setLoadError('You are offline. Reconnect to browse store items or send an inquiry.');
      return;
    }
    setLoading(true);
    setLoadError(null);
    listPublishedCatalogItems()
      .then((docs) => {
        if (!cancelled) setItems(docs);
      })
      .catch((err) => {
        if (!cancelled) {
          setLoadError(
            toSafeErrorMessage(err, 'Store items are temporarily unavailable. You can still send an inquiry below.')
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOnline]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      if (item.category?.trim()) set.add(item.category.trim());
    }
    return ['All', ...Array.from(set)];
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = debouncedSearch.trim().toLowerCase();
    return items.filter((item) => {
      if (categoryFilter !== 'All' && item.category?.trim() !== categoryFilter) {
        return false;
      }
      if (!q) return true;
      return `${item.title} ${item.description} ${item.category} ${item.cuisine}`
        .toLowerCase()
        .includes(q);
    });
  }, [items, debouncedSearch, categoryFilter]);

  const handleAskAboutItem = (item: CatalogItemDoc) => {
    const priceSuffix = item.priceText ? ` (${item.priceText})` : '';
    setMessage(`Hi, I would like to ask about "${item.title}"${priceSuffix}. Please share availability and details.`);
    setFormSuccess(null);
    setFormError(null);
    inquirySectionRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'});
  };

  const handleSubmitInquiry = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setFormError(null);
    setFormSuccess(null);

    if (!isOnline) {
      setFormError('You appear to be offline. Please reconnect to send your inquiry.');
      return;
    }

    const botCheck = checkBotProtection({
      honeypotValue: honeypot,
      formLoadedAtMs: formLoadedAtRef.current,
    });
    if (!botCheck.allowed) {
      if (botCheck.blockedSilently) {
        setFormSuccess('Thank you! Your inquiry has been received.');
        return;
      }
      setFormError(botCheck.message || 'Please wait a moment before submitting the form.');
      return;
    }

    const input = {
      name: trimText(name, 80),
      contact: trimText(contact, 120),
      message: trimText(message, 1000),
    };
    const validationErr = validateInquiryInput(input);
    if (validationErr) {
      setFormError(validationErr);
      return;
    }

    const rate = checkSlidingWindowRateLimit('store-inquiry');
    if (!rate.allowed) {
      setFormError(rate.message || 'Too many submissions right now. Please wait a moment and try again.');
      return;
    }

    setSubmitting(true);
    try {
      const turnstileCheck = await verifyClientTurnstileToken(turnstileToken, 'store-inquiry');
      if (!turnstileCheck.ok) {
        setFormError(turnstileCheck.message || 'Security check failed. Please try again.');
        setTurnstileToken('');
        setTurnstileResetKey((prev) => prev + 1);
        return;
      }

      await submitPublicInquiry(input, {
        honeypotValue: honeypot,
        formLoadedAtMs: formLoadedAtRef.current,
      });
      setFormSuccess('Thank you! Your inquiry was sent. Our team will get back to you soon.');
      setName('');
      setContact('');
      setMessage('');
      setHoneypot('');
      setTurnstileToken('');
      setTurnstileResetKey((prev) => prev + 1);
      formLoadedAtRef.current = Date.now();
    } catch (err) {
      setFormError(toSafeErrorMessage(err, 'Could not send your inquiry right now. Please try again.'));
      setTurnstileToken('');
      setTurnstileResetKey((prev) => prev + 1);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Subtle Store Header */}
      <section className="rounded-3xl border border-[#EFE6D5] bg-gradient-to-br from-white via-[#FFFDF9] to-[#ECFDF5]/60 p-6 sm:p-8 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="max-w-xl space-y-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-[#1B7A43]">
              <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Kitchen Store</span>
            </span>
            <h1 className="font-display text-2xl sm:text-3xl font-bold text-[#1F2937]">
              Curated Kitchen Goods &amp; Pantry Items
            </h1>
            <p className="text-sm text-[#5C6573]">
              Browse freely with no account needed. Have a question or want to order? Send us a quick inquiry below.
            </p>
          </div>
          <button
            type="button"
            onClick={() => inquirySectionRef.current?.scrollIntoView({behavior: 'smooth', block: 'start'})}
            className="inline-flex items-center gap-2 rounded-xl bg-[#1B7A43] px-5 py-3 text-sm font-bold text-white transition hover:bg-[#156336] min-h-[44px]"
          >
            <MessageSquare className="h-4 w-4" aria-hidden="true" />
            <span>Send an Inquiry</span>
          </button>
        </div>
      </section>

      {/* Search & Category Filter */}
      {items.length > 0 && (
        <section className="space-y-3">
          <div className="relative">
            <Search
              className="pointer-events-none absolute start-4 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5C6573]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search store items..."
              aria-label="Search store items"
              className="w-full rounded-2xl border border-[#EFE6D5] bg-white ps-11 pe-4 py-3 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[46px]"
            />
          </div>

          {categories.length > 1 && (
            <div className="flex flex-wrap gap-2">
              {categories.map((cat) => {
                const active = categoryFilter === cat;
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`rounded-xl px-3.5 py-2 text-xs font-bold transition min-h-[36px] ${
                      active
                        ? 'bg-[#1B7A43] text-white'
                        : 'border border-[#EFE6D5] bg-white text-[#5C6573] hover:border-[#1B7A43]'
                    }`}
                  >
                    {cat}
                  </button>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Catalog Grid */}
      <section>
        {loading ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2].map((i) => (
              <div key={i} className="rounded-3xl border border-[#EFE6D5] bg-white overflow-hidden">
                <div className="aspect-[4/3] w-full animate-pulse bg-[#EFE6D5]" />
                <div className="p-5 space-y-2.5">
                  <div className="h-4 w-2/3 animate-pulse rounded bg-[#EFE6D5]" />
                  <div className="h-3 w-full animate-pulse rounded bg-[#F5EFE3]" />
                  <div className="h-9 w-full animate-pulse rounded-xl bg-[#F5EFE3]" />
                </div>
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div className="rounded-3xl border border-[#FDE68A] bg-[#FFFBEB] p-6 text-center space-y-1.5">
            <p className="text-sm font-bold text-[#92400E]">{loadError}</p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="rounded-3xl border border-dashed border-[#E6DAC4] bg-white p-10 text-center space-y-2">
            <Sparkles className="mx-auto h-7 w-7 text-[#1B7A43]" aria-hidden="true" />
            <p className="text-base font-bold text-[#1F2937]">
              {items.length === 0 ? 'No store items published yet' : 'No matching items found'}
            </p>
            <p className="text-xs text-[#5C6573] max-w-sm mx-auto">
              {items.length === 0
                ? 'Published catalog items will appear here automatically. You can still send a product question below.'
                : 'Try clearing your search or choosing another category.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
            {filteredItems.map((item) => {
              const safeImg = item.imageUrl && isSafeCatalogImageUrl(item.imageUrl) ? item.imageUrl : '';
              return (
                <article
                  key={item.id}
                  className="group flex flex-col overflow-hidden rounded-3xl border border-[#EFE6D5] bg-white transition hover:border-[#1B7A43]/60 hover:shadow-md"
                >
                  <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#EFE6D5]">
                    {safeImg ? (
                      <img
                        src={safeImg}
                        alt={item.title}
                        width={640}
                        height={480}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                      />
                    ) : (
                      <div className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-[#ECFDF5] via-[#FFF8EE] to-[#FEF3C7] p-4 text-center">
                        <ShoppingBag className="h-8 w-8 text-[#1B7A43]" aria-hidden="true" />
                        <span className="mt-2 text-xs font-semibold text-[#5C6573]">
                          {item.category || 'Kitchen Item'}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-1 flex-col p-5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <h2 className="font-display text-lg font-bold text-[#1F2937] leading-snug">
                        {item.title}
                      </h2>
                      {item.priceText && (
                        <span className="shrink-0 text-sm font-bold text-[#1B7A43] tabular-nums">
                          {item.priceText}
                        </span>
                      )}
                    </div>

                    {(item.category || item.cuisine) && (
                      <p className="text-xs font-medium text-[#5C6573]">
                        {[item.category, item.cuisine].filter(Boolean).join(' · ')}
                      </p>
                    )}

                    {item.description && (
                      <p className="text-xs leading-relaxed text-[#4B5563] line-clamp-3">
                        {item.description}
                      </p>
                    )}

                    <div className="pt-3 mt-auto">
                      <button
                        type="button"
                        onClick={() => handleAskAboutItem(item)}
                        className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1B7A43]/10 px-4 py-2.5 text-xs font-bold text-[#1B7A43] transition hover:bg-[#1B7A43] hover:text-white min-h-[40px]"
                      >
                        <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Ask about this item</span>
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Public Inquiry Form (No login required; NO WhatsApp buttons) */}
      <section
        ref={inquirySectionRef}
        className="rounded-3xl border border-[#EFE6D5] bg-white p-6 sm:p-8 shadow-xs space-y-5"
      >
        <div className="space-y-1">
          <h2 className="font-display text-xl font-bold text-[#1F2937]">
            Product &amp; Order Inquiry
          </h2>
          <p className="text-xs text-[#5C6573]">
            Send your question or order request directly. No account needed.
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmitInquiry(e)} className="space-y-4" noValidate>
          {/* Hidden honeypot field */}
          <input
            type="text"
            name="website"
            value={honeypot}
            onChange={(e) => setHoneypot(e.target.value)}
            tabIndex={-1}
            autoComplete="off"
            aria-hidden="true"
            className="pointer-events-none fixed -left-[9999px] h-0 w-0 opacity-0"
          />

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <label htmlFor="inq-name" className="block text-xs font-bold text-[#1F2937] mb-1.5">
                Your Name
              </label>
              <input
                id="inq-name"
                type="text"
                maxLength={80}
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Nimal Perera"
                className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[44px]"
              />
            </div>

            <div>
              <label htmlFor="inq-contact" className="block text-xs font-bold text-[#1F2937] mb-1.5">
                Email or Phone Number
              </label>
              <input
                id="inq-contact"
                type="text"
                maxLength={120}
                required
                value={contact}
                onChange={(e) => setContact(e.target.value)}
                placeholder="you@example.com or +94 77 123 4567"
                className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[44px]"
              />
            </div>
          </div>

          <div>
            <label htmlFor="inq-message" className="block text-xs font-bold text-[#1F2937] mb-1.5">
              Message
            </label>
            <textarea
              id="inq-message"
              rows={4}
              maxLength={1000}
              required
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Tell us which item you are interested in, quantity, or any questions..."
              className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE]/60 px-3.5 py-2.5 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none"
            />
          </div>

          {formError && (
            <div
              role="alert"
              className="rounded-xl border border-[#FECACA] bg-[#FEF2F2] px-4 py-2.5 text-xs font-semibold text-[#B91C1C]"
            >
              {formError}
            </div>
          )}

          {formSuccess && (
            <div
              role="status"
              className="flex items-center gap-2 rounded-xl border border-[#A7F3D0] bg-[#ECFDF5] px-4 py-2.5 text-xs font-semibold text-[#065F46]"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{formSuccess}</span>
            </div>
          )}

          <TurnstileWidget
            action="store-inquiry"
            resetKey={turnstileResetKey}
            onVerify={(token) => setTurnstileToken(token)}
            onExpire={() => setTurnstileToken('')}
            onError={() => setTurnstileToken('')}
            className="pt-1"
          />

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-[#1B7A43] px-6 py-3 text-sm font-bold text-white transition hover:bg-[#156336] disabled:opacity-60 min-h-[46px]"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Sending...</span>
              </>
            ) : (
              <>
                <Send className="h-4 w-4" aria-hidden="true" />
                <span>Send Inquiry</span>
              </>
            )}
          </button>
        </form>
      </section>
    </div>
  );
}
