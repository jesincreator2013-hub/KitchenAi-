import {useEffect, useMemo, useRef, useState, type ChangeEvent} from 'react';
import {
  ArrowLeft,
  BookOpen,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from 'lucide-react';
import {BookReader} from '../components/BookReader';
import {
  deleteOfflineCookbook,
  fetchGutendexCookbooks,
  fetchOpenLibraryCookbooks,
  listOfflineCookbooks,
  parseUploadedCookbookFile,
  STARTER_COOKBOOKS,
} from '../services/cookbookService';
import type {CookbookItem, VoiceSettings} from '../types/kitchen';
import {useDebouncedValue} from '../hooks/useDebouncedValue';

interface CookbooksViewProps {
  isOnline: boolean;
  languageCode: string;
  voiceSettings: VoiceSettings;
  onBack: () => void;
  onExtractRecipe: (chapterText: string, bookTitle: string, chapterTitle: string) => Promise<void>;
}

const TOPIC_CHIPS = [
  {id: '', label: 'All Classics'},
  {id: 'Sri Lankan', label: 'Sri Lankan'},
  {id: 'Indian', label: 'Indian'},
  {id: 'Italian', label: 'Italian'},
  {id: 'Baking', label: 'Baking'},
];

function CookbookCover({book}: {book: CookbookItem}) {
  const [imgFailed, setImgFailed] = useState(false);

  if (book.coverUrl && !imgFailed) {
    return (
      <img
        src={book.coverUrl}
        alt={`${book.title} cover`}
        width={640}
        height={480}
        loading="lazy"
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setImgFailed(true)}
        className="aspect-[4/3] w-full object-cover bg-[#F7EFE1]"
      />
    );
  }

  return (
    <div className="flex aspect-[4/3] w-full flex-col justify-between bg-gradient-to-br from-[#F7EFE1] via-[#EFE3CC] to-[#E5D3B3] p-4 text-[#1F2937]">
      <span className="text-[10px] font-bold uppercase tracking-widest text-[#78350F]">
        {book.source === 'uploaded'
          ? 'Local File'
          : book.source === 'starter'
            ? 'Classic Starter'
            : book.source === 'gutendex'
              ? 'Public Domain'
              : 'Open Library'}
      </span>
      <div>
        <p className="line-clamp-2 font-display text-base font-bold leading-snug text-[#1F2937]">
          {book.title}
        </p>
        <p className="mt-1 truncate text-[11px] font-medium text-[#5C6573]">{book.author}</p>
      </div>
    </div>
  );
}

export function CookbooksView({
  isOnline,
  languageCode,
  voiceSettings,
  onBack,
  onExtractRecipe,
}: CookbooksViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query, 280);
  const [activeTopic, setActiveTopic] = useState('');
  const [offlineBooks, setOfflineBooks] = useState<CookbookItem[]>([]);
  const [gutendexBooks, setGutendexBooks] = useState<CookbookItem[]>([]);
  const [openLibraryBooks, setOpenLibraryBooks] = useState<CookbookItem[]>([]);
  const [loadingOnline, setLoadingOnline] = useState(false);
  const [gutendexError, setGutendexError] = useState<string | null>(null);
  const [openLibError, setOpenLibError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadNotice, setUploadNotice] = useState<string | null>(null);
  const [activeBook, setActiveBook] = useState<CookbookItem | null>(null);

  const loadOfflineLibrary = async () => {
    const stored = await listOfflineCookbooks();
    setOfflineBooks(stored);
  };

  useEffect(() => {
    void loadOfflineLibrary();
  }, []);

  const catalogReqRef = useRef(0);

  const loadOnlineCatalogs = async (searchText: string) => {
    if (!isOnline) {
      setLoadingOnline(false);
      return;
    }
    const reqId = ++catalogReqRef.current;
    setLoadingOnline(true);
    setGutendexError(null);
    setOpenLibError(null);

    try {
      const [gutRes, olRes] = await Promise.all([
        fetchGutendexCookbooks(searchText),
        fetchOpenLibraryCookbooks(searchText),
      ]);

      if (reqId !== catalogReqRef.current) return;

      setGutendexBooks(gutRes.books);
      if (gutRes.error) setGutendexError(gutRes.error);

      setOpenLibraryBooks(olRes.books);
      if (olRes.error) setOpenLibError(olRes.error);
    } catch {
      if (reqId === catalogReqRef.current) {
        setGutendexError('Unable to load public catalogs right now.');
      }
    } finally {
      if (reqId === catalogReqRef.current) {
        setLoadingOnline(false);
      }
    }
  };

  useEffect(() => {
    if (isOnline) {
      void loadOnlineCatalogs('');
    }
    return () => {
      catalogReqRef.current++;
    };
  }, [isOnline]);

  const handleSearchSubmit = (topicOverride?: string) => {
    const term = topicOverride !== undefined ? topicOverride : query;
    if (topicOverride !== undefined) {
      setActiveTopic(topicOverride);
      setQuery(topicOverride);
    }
    void loadOnlineCatalogs(term);
  };

  const handleFileUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploading(true);
    setUploadNotice(null);
    try {
      const savedBook = await parseUploadedCookbookFile(file);
      await loadOfflineLibrary();
      setUploadNotice(`Saved "${savedBook.title}" locally in IndexedDB (${savedBook.chapters?.length ?? 1} chapters).`);
      setActiveBook(savedBook);
    } catch (err) {
      setUploadNotice(
        err instanceof Error
          ? `Could not read file: ${err.message}`
          : 'Could not read uploaded cookbook file.'
      );
    } finally {
      setUploading(false);
    }
  };

  const handleDeleteOffline = async (id: string) => {
    await deleteOfflineCookbook(id);
    await loadOfflineLibrary();
  };

  const combinedOffline = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    const map = new Map<string, CookbookItem>();
    for (const b of STARTER_COOKBOOKS) map.set(b.id, b);
    for (const b of offlineBooks) map.set(b.id, b);
    const list = Array.from(map.values());
    if (!q) return list;
    return list.filter(
      (b) =>
        b.title.toLowerCase().includes(q) ||
        b.author.toLowerCase().includes(q) ||
        (b.description || '').toLowerCase().includes(q)
    );
  }, [offlineBooks, debouncedQuery]);

  return (
    <div className="space-y-7">
      {activeBook && (
        <BookReader
          book={activeBook}
          languageCode={languageCode}
          voiceSettings={voiceSettings}
          onClose={() => setActiveBook(null)}
          onSavedOffline={(updated) => {
            setActiveBook(updated);
            void loadOfflineLibrary();
          }}
          onExtractRecipe={onExtractRecipe}
        />
      )}

      {/* Header & Local Upload Bar */}
      <section className="rounded-3xl border border-[#EFE6D5] bg-white p-5 sm:p-7 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onBack}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-3 py-2 text-xs font-bold text-[#1F2937] hover:border-[#1B7A43] min-h-[40px]"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Back</span>
            </button>
            <div>
              <h1 className="font-display text-xl sm:text-2xl font-bold text-[#1F2937]">
                Cookbooks Library &amp; Offline Reader
              </h1>
              <p className="text-xs text-[#5C6573]">
                Free public-domain classics, Open Library editions, and private local .txt, .md, .html, .epub, or .pdf uploads.
              </p>
            </div>
          </div>

          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.md,.markdown,.html,.htm,.epub,.pdf"
              onChange={(e) => void handleFileUpload(e)}
              className="hidden"
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-2 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-[#156336] disabled:opacity-60 min-h-[44px]"
            >
              {uploading ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Upload className="h-4 w-4" aria-hidden="true" />
              )}
              <span>{uploading ? 'Importing Book...' : 'Upload Cookbook (Offline IndexedDB)'}</span>
            </button>
          </div>
        </div>

        {/* Search & Quick Cuisine Shelf Chips */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5C6573]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleSearchSubmit();
              }}
              placeholder="Search cookbooks (e.g., Sri Lankan, Italian, bread, pastry)..."
              aria-label="Search cookbooks"
              className="w-full rounded-2xl border border-[#EFE6D5] bg-[#FFF8EE]/60 py-2.5 ps-10 pe-4 text-sm text-[#1F2937] focus:border-[#1B7A43] focus:outline-none min-h-[44px]"
            />
          </div>
          <button
            type="button"
            disabled={!isOnline || loadingOnline}
            onClick={() => handleSearchSubmit()}
            className="inline-flex items-center justify-center gap-1.5 rounded-2xl border border-[#1B7A43] bg-white px-5 py-2.5 text-xs font-bold text-[#1B7A43] hover:bg-[#1B7A43] hover:text-white transition disabled:opacity-50 min-h-[44px]"
          >
            {loadingOnline ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <Globe className="h-4 w-4" aria-hidden="true" />
            )}
            <span>Search Public Catalogs</span>
          </button>
        </div>

        <div className="flex gap-1.5 overflow-x-auto pb-1">
          {TOPIC_CHIPS.map((chip) => {
            const active = activeTopic === chip.id;
            return (
              <button
                key={chip.id || 'all'}
                type="button"
                onClick={() => handleSearchSubmit(chip.id)}
                className={`shrink-0 whitespace-nowrap rounded-xl px-3.5 py-2 text-xs font-bold transition min-h-[38px] ${
                  active
                    ? 'bg-[#1B7A43] text-white'
                    : 'border border-[#EFE6D5] bg-[#FFF8EE]/70 text-[#5C6573] hover:text-[#1F2937]'
                }`}
              >
                {chip.label}
              </button>
            );
          })}
        </div>

        {uploadNotice && (
          <p className="rounded-xl border border-[#D1FAE5] bg-[#ECFDF5] px-3.5 py-2.5 text-xs font-semibold text-[#065F46]">
            {uploadNotice}
          </p>
        )}
      </section>

      {/* Shelf 1: Offline Library & User Uploads */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-bold text-[#1F2937]">Offline Library &amp; Classic Starters</h2>
            <p className="text-xs text-[#5C6573]">
              Instant chapter-by-chapter reading stored locally in IndexedDB — works with zero internet.
            </p>
          </div>
          <span className="text-xs font-semibold text-[#5C6573] tabular-nums">
            {combinedOffline.length} books
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {combinedOffline.map((book) => (
            <article
              key={book.id}
              className="flex flex-col overflow-hidden rounded-3xl border border-[#EFE6D5] bg-white"
            >
              <CookbookCover book={book} />
              <div className="flex flex-1 flex-col p-4">
                <p className="text-xs text-[#5C6573]">
                  {book.source === 'uploaded' ? 'Local Upload' : 'Offline Ready'} ·{' '}
                  {book.chapters?.length ?? 1} chapters
                </p>
                <h3 className="mt-1 font-display text-base font-bold leading-snug text-[#1F2937]">
                  {book.title}
                </h3>
                <p className="mt-1 line-clamp-2 text-xs text-[#5C6573]">{book.description || book.author}</p>
                <div className="mt-auto flex items-center gap-2 pt-4">
                  <button
                    type="button"
                    onClick={() => setActiveBook(book)}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-[#1B7A43] px-3 py-2 text-xs font-bold text-white min-h-[40px]"
                  >
                    <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Read Offline</span>
                  </button>
                  {book.source !== 'starter' && (
                    <button
                      type="button"
                      aria-label={`Remove ${book.title}`}
                      onClick={() => void handleDeleteOffline(book.id)}
                      className="inline-flex items-center justify-center rounded-xl border border-[#FEE2E2] bg-[#FEF2F2] px-3 py-2 text-[#DC2626] min-h-[40px]"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>

      {/* Shelf 2: Project Gutenberg Public-Domain Cookbooks (Gutendex API) */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-[#1F2937]">Public-Domain Cookbooks (Project Gutenberg)</h2>
            <p className="text-xs text-[#5C6573]">
              Live free books via Gutendex (English, Italian, French, Spanish) — loaded chapter-by-chapter on demand.
            </p>
          </div>
          {isOnline && (
            <button
              type="button"
              disabled={loadingOnline}
              onClick={() => void loadOnlineCatalogs(query)}
              className="inline-flex items-center gap-1 rounded-xl border border-[#EFE6D5] bg-white px-3 py-1.5 text-xs font-bold text-[#1B7A43]"
            >
              <RefreshCw className={`h-3 w-3 ${loadingOnline ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          )}
        </div>

        {!isOnline ? (
          <p className="rounded-2xl border border-[#EFE6D5] bg-white p-5 text-xs text-[#5C6573]">
            Offline right now — use your Offline Library &amp; Classic Starters above.
          </p>
        ) : gutendexError ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[#FDE68A] bg-[#FFFBEB] p-4 text-xs text-[#92400E]">
            <span>{gutendexError}</span>
            <button
              type="button"
              onClick={() => void loadOnlineCatalogs(query)}
              className="rounded-lg border border-[#B45309]/30 bg-white px-3 py-1.5 font-bold"
            >
              Retry
            </button>
          </div>
        ) : loadingOnline && gutendexBooks.length === 0 ? (
          <p className="rounded-2xl border border-[#EFE6D5] bg-white p-5 text-xs text-[#5C6573]">
            Loading public-domain cookbooks from Gutendex...
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {gutendexBooks.slice(0, 8).map((book) => (
              <article
                key={book.id}
                className="flex flex-col overflow-hidden rounded-3xl border border-[#EFE6D5] bg-white"
              >
                <CookbookCover book={book} />
                <div className="flex flex-1 flex-col p-4">
                  <p className="text-[11px] text-[#5C6573]">
                    {book.author} · {(book.language || 'en').toUpperCase()}
                  </p>
                  <h3 className="mt-1 line-clamp-2 font-display text-sm font-bold text-[#1F2937]">
                    {book.title}
                  </h3>
                  <div className="mt-auto flex items-center gap-2 pt-3">
                    <button
                      type="button"
                      onClick={() => setActiveBook(book)}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#1B7A43] px-3 py-2 text-xs font-bold text-white min-h-[38px]"
                    >
                      <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Read</span>
                    </button>
                    {book.externalUrl && (
                      <a
                        href={book.externalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open ${book.title} on Project Gutenberg`}
                        className="inline-flex items-center justify-center rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-2.5 py-2 text-[#5C6573] hover:text-[#1F2937] min-h-[38px]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>

      {/* Shelf 3: World Cookbooks (Open Library API) */}
      <section className="space-y-3">
        <div>
          <h2 className="text-lg font-bold text-[#1F2937]">World Cookbooks (Open Library)</h2>
          <p className="text-xs text-[#5C6573]">
            Live catalog search across Sri Lankan, Indian, Italian, and baking traditions.
          </p>
        </div>

        {!isOnline ? null : openLibError ? (
          <p className="rounded-2xl border border-[#EFE6D5] bg-white p-4 text-xs text-[#5C6573]">
            {openLibError}
          </p>
        ) : loadingOnline && openLibraryBooks.length === 0 ? (
          <p className="rounded-2xl border border-[#EFE6D5] bg-white p-5 text-xs text-[#5C6573]">
            Searching Open Library cookbooks...
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {openLibraryBooks.slice(0, 12).map((book) => (
              <article
                key={book.id}
                className="flex flex-col overflow-hidden rounded-3xl border border-[#EFE6D5] bg-white"
              >
                <CookbookCover book={book} />
                <div className="flex flex-1 flex-col p-4">
                  <p className="truncate text-[11px] text-[#5C6573]">
                    {book.author}
                    {book.publishYear ? ` · ${book.publishYear}` : ''}
                  </p>
                  <h3 className="mt-1 line-clamp-2 font-display text-sm font-bold text-[#1F2937]">
                    {book.title}
                  </h3>
                  <div className="mt-auto flex items-center gap-2 pt-3">
                    <button
                      type="button"
                      onClick={() => setActiveBook(book)}
                      className="inline-flex flex-1 items-center justify-center gap-1 rounded-xl border border-[#1B7A43] bg-white px-3 py-2 text-xs font-bold text-[#1B7A43] hover:bg-[#1B7A43] hover:text-white transition min-h-[38px]"
                    >
                      <BookOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Open Guide</span>
                    </button>
                    {book.externalUrl && (
                      <a
                        href={book.externalUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`View ${book.title} on Open Library`}
                        className="inline-flex items-center justify-center rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] px-2.5 py-2 text-[#5C6573] hover:text-[#1F2937] min-h-[38px]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                      </a>
                    )}
                  </div>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
