import {useEffect, useMemo, useState} from 'react';
import {
  ArrowLeft,
  Bookmark,
  BookmarkCheck,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Loader2,
  Sparkles,
  Square,
  Volume2,
} from 'lucide-react';
import {
  getBookmarkedChapterFallback,
  loadBookChaptersOnDemand,
  saveCookbookOffline,
  updateCookbookBookmark,
} from '../services/cookbookService';
import {speakWithWordHighlight, stopBrowserTTS} from '../services/voiceService';
import type {
  CookbookChapter,
  CookbookItem,
  CookbookTheme,
  VoiceSettings,
} from '../types/kitchen';

interface BookReaderProps {
  book: CookbookItem;
  languageCode: string;
  voiceSettings: VoiceSettings;
  onClose: () => void;
  onSavedOffline: (updated: CookbookItem) => void;
  onExtractRecipe: (chapterText: string, bookTitle: string, chapterTitle: string) => Promise<void>;
}

const THEME_STYLES: Record<
  CookbookTheme,
  {
    wrapper: string;
    bar: string;
    paper: string;
    muted: string;
    border: string;
    buttonBg: string;
  }
> = {
  cream: {
    wrapper: 'bg-[#FFF8EE] text-[#1F2937]',
    bar: 'bg-[#FFFDF9]/95 border-[#EFE6D5]',
    paper: 'bg-[#FFFDF9] border-[#EFE6D5] text-[#1F2937]',
    muted: 'text-[#5C6573]',
    border: 'border-[#EFE6D5]',
    buttonBg: 'bg-white text-[#1F2937] border-[#EFE6D5] hover:border-[#1B7A43]',
  },
  sepia: {
    wrapper: 'bg-[#EFE3C8] text-[#3B2F23]',
    bar: 'bg-[#F7EEDB]/95 border-[#DECBA8]',
    paper: 'bg-[#FAF3E3] border-[#DECBA8] text-[#3B2F23]',
    muted: 'text-[#6E5A44]',
    border: 'border-[#DECBA8]',
    buttonBg: 'bg-[#FFF9ED] text-[#3B2F23] border-[#DECBA8] hover:border-[#854D0E]',
  },
  dark: {
    wrapper: 'bg-[#141417] text-[#F4F4F5]',
    bar: 'bg-[#1C1C21]/95 border-[#2E2E36]',
    paper: 'bg-[#1C1C21] border-[#2E2E36] text-[#F4F4F5]',
    muted: 'text-[#A1A1AA]',
    border: 'border-[#2E2E36]',
    buttonBg: 'bg-[#27272D] text-[#F4F4F5] border-[#3F3F46] hover:border-[#34D399]',
  },
};

export function BookReader({
  book,
  languageCode,
  voiceSettings,
  onClose,
  onSavedOffline,
  onExtractRecipe,
}: BookReaderProps) {
  const [chapters, setChapters] = useState<CookbookChapter[]>(() => book.chapters ?? []);
  const [loading, setLoading] = useState(!book.chapters || book.chapters.length === 0);
  const [loadNotice, setLoadNotice] = useState<string | null>(null);
  const [chapterIdx, setChapterIdx] = useState(() => getBookmarkedChapterFallback(book));
  const [bookmarkedIdx, setBookmarkedIdx] = useState<number>(() =>
    typeof book.bookmarkedChapter === 'number'
      ? book.bookmarkedChapter
      : getBookmarkedChapterFallback(book)
  );
  const [fontSize, setFontSize] = useState(17);
  const [theme, setTheme] = useState<CookbookTheme>('cream');
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [activeWordIdx, setActiveWordIdx] = useState(-1);
  const [savingOffline, setSavingOffline] = useState(false);
  const [savedOffline, setSavedOffline] = useState(Boolean(book.savedOffline));
  const [extracting, setExtracting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (book.chapters && book.chapters.length > 0) {
      setChapters(book.chapters);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadNotice(null);
    void loadBookChaptersOnDemand(book)
      .then((res) => {
        if (cancelled) return;
        setChapters(res.chapters);
        setChapterIdx((prev) => Math.min(prev, Math.max(0, res.chapters.length - 1)));
        if (res.error) setLoadNotice(res.error);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [book]);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
      stopBrowserTTS();
    };
  }, []);

  const currentChapter = chapters[chapterIdx] ?? chapters[0];
  const styles = THEME_STYLES[theme];

  const chapterWords = useMemo(() => {
    if (!currentChapter?.content) return [];
    return currentChapter.content.split(/\s+/).filter(Boolean);
  }, [currentChapter?.content]);

  const progressPercent =
    chapters.length > 0 ? Math.round(((chapterIdx + 1) / chapters.length) * 100) : 0;

  const handleToggleSpeak = () => {
    if (isSpeaking) {
      stopBrowserTTS();
      setIsSpeaking(false);
      setActiveWordIdx(-1);
      return;
    }
    if (!currentChapter?.content) return;
    setIsSpeaking(true);
    setActiveWordIdx(0);
    speakWithWordHighlight({
      text: `${currentChapter.title}. ${currentChapter.content.slice(0, 1800)}`,
      languageCode: book.language || languageCode,
      persona: voiceSettings.persona,
      rate: voiceSettings.rate,
      pitch: voiceSettings.pitch,
      preferredVoiceURI: voiceSettings.preferredVoiceURI,
      onWordIndex: (idx) => setActiveWordIdx(idx),
      onEnd: () => {
        setIsSpeaking(false);
        setActiveWordIdx(-1);
      },
    });
  };

  const handleBookmarkChapter = async () => {
    setBookmarkedIdx(chapterIdx);
    const updatedBook: CookbookItem = {
      ...book,
      chapters,
      bookmarkedChapter: chapterIdx,
    };
    await updateCookbookBookmark(book.id, chapterIdx);
    if (savedOffline) {
      await saveCookbookOffline(updatedBook);
      onSavedOffline({...updatedBook, savedOffline: true});
    }
    setLoadNotice(`Bookmarked "${currentChapter?.title || `Page ${chapterIdx + 1}`}"`);
  };

  const handleSaveForOffline = async () => {
    if (savingOffline || chapters.length === 0) return;
    setSavingOffline(true);
    try {
      const updatedBook: CookbookItem = {
        ...book,
        chapters,
        savedOffline: true,
        bookmarkedChapter: bookmarkedIdx,
      };
      await saveCookbookOffline(updatedBook);
      setSavedOffline(true);
      onSavedOffline(updatedBook);
      setLoadNotice('Saved chapters to local IndexedDB for offline reading.');
    } finally {
      setSavingOffline(false);
    }
  };

  const handleExtract = async () => {
    if (!currentChapter || extracting) return;
    setExtracting(true);
    try {
      await onExtractRecipe(currentChapter.content, book.title, currentChapter.title);
    } finally {
      setExtracting(false);
    }
  };

  const goToChapter = (nextIdx: number) => {
    stopBrowserTTS();
    setIsSpeaking(false);
    setActiveWordIdx(-1);
    setChapterIdx(Math.max(0, Math.min(chapters.length - 1, nextIdx)));
    window.scrollTo({top: 0, behavior: 'smooth'});
  };

  return (
    <div
      className={`fixed inset-0 z-40 flex h-dvh w-screen flex-col overflow-y-auto overscroll-contain ${styles.wrapper}`}
      role="dialog"
      aria-label={`Reading ${book.title}`}
    >
      {/* Top Reader Controls Bar */}
      <header className={`sticky top-0 z-20 border-b backdrop-blur-md ${styles.bar}`}>
        <div className="mx-auto flex max-w-4xl flex-wrap items-center justify-between gap-2 px-4 py-2.5">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                stopBrowserTTS();
                onClose();
              }}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold min-h-[38px] whitespace-nowrap shrink-0 ${styles.buttonBg}`}
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Library</span>
            </button>
            <div className="min-w-0">
              <p className="truncate text-xs sm:text-sm font-bold">{book.title}</p>
              <p className={`truncate text-[11px] ${styles.muted}`}>{book.author}</p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {/* Font Size A- / A+ */}
            <div className={`flex items-center rounded-xl border p-0.5 ${styles.border}`}>
              <button
                type="button"
                aria-label="Decrease font size"
                onClick={() => setFontSize((s) => Math.max(14, s - 2))}
                className="rounded-lg px-2 py-1 text-xs font-bold min-h-[32px]"
              >
                A-
              </button>
              <span className={`px-1 text-[11px] tabular-nums ${styles.muted}`}>{fontSize}</span>
              <button
                type="button"
                aria-label="Increase font size"
                onClick={() => setFontSize((s) => Math.min(24, s + 2))}
                className="rounded-lg px-2 py-1 text-xs font-bold min-h-[32px]"
              >
                A+
              </button>
            </div>

            {/* Cream / Sepia / Dark Theme Selector */}
            <div className={`flex items-center rounded-xl border p-0.5 ${styles.border}`}>
              {(['cream', 'sepia', 'dark'] as CookbookTheme[]).map((t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => setTheme(t)}
                  className={`rounded-lg px-2.5 py-1 text-[11px] font-bold capitalize min-h-[32px] ${
                    theme === t ? 'bg-[#1B7A43] text-white' : ''
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>

            {/* Bookmark */}
            <button
              type="button"
              onClick={() => void handleBookmarkChapter()}
              aria-label="Bookmark current chapter"
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-bold min-h-[36px] ${
                bookmarkedIdx === chapterIdx
                  ? 'border-[#1B7A43] bg-[#1B7A43]/15 text-[#1B7A43]'
                  : styles.buttonBg
              }`}
            >
              {bookmarkedIdx === chapterIdx ? (
                <BookmarkCheck className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Bookmark className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span className="hidden sm:inline">Bookmark</span>
            </button>

            {/* Save for Offline */}
            <button
              type="button"
              disabled={savingOffline || loading || chapters.length === 0}
              onClick={() => void handleSaveForOffline()}
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-bold min-h-[36px] disabled:opacity-50 ${
                savedOffline
                  ? 'border-[#1B7A43] bg-[#1B7A43]/15 text-[#1B7A43]'
                  : styles.buttonBg
              }`}
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{savedOffline ? 'Saved Offline' : savingOffline ? 'Saving...' : 'Save for Offline'}</span>
            </button>

            {/* Read Aloud (TTS) */}
            <button
              type="button"
              disabled={loading || !currentChapter}
              onClick={handleToggleSpeak}
              className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1.5 text-xs font-bold min-h-[36px] ${
                isSpeaking
                  ? 'border-[#F58220] bg-[#F58220] text-white'
                  : styles.buttonBg
              }`}
            >
              {isSpeaking ? (
                <>
                  <Square className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Stop</span>
                </>
              ) : (
                <>
                  <Volume2 className="h-3.5 w-3.5 text-[#1B7A43]" aria-hidden="true" />
                  <span>Read Aloud</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Hairline reading progress */}
        <div className="h-0.5 w-full bg-black/5">
          <div
            className="h-full bg-[#1B7A43] transition-all duration-300"
            style={{width: `${progressPercent}%`}}
          />
        </div>
      </header>

      {/* Main Single-Chapter Paginated Canvas */}
      <main className="mx-auto w-full max-w-3xl flex-1 px-4 py-6 sm:px-6">
        {loadNotice && (
          <p className={`mb-4 rounded-xl border px-3.5 py-2 text-xs font-medium ${styles.border} ${styles.paper}`}>
            {loadNotice}
          </p>
        )}

        {loading ? (
          <div className={`flex flex-col items-center justify-center rounded-3xl border p-12 text-center ${styles.paper}`}>
            <Loader2 className="h-7 w-7 animate-spin text-[#1B7A43]" aria-hidden="true" />
            <p className="mt-3 text-sm font-bold">Loading chapter on demand...</p>
            <p className={`mt-1 text-xs ${styles.muted}`}>
              Keeping browser memory light by loading only what you read.
            </p>
          </div>
        ) : currentChapter ? (
          <article className={`rounded-3xl border p-6 sm:p-10 shadow-xs ${styles.paper}`}>
            <div className="flex flex-wrap items-center justify-between gap-2 pb-4 border-b border-current/10">
              <div className="min-w-0">
                <p className={`text-[11px] font-semibold uppercase tracking-widest ${styles.muted} tabular-nums`}>
                  Chapter {chapterIdx + 1} of {chapters.length}
                </p>
                <h2 className="mt-1 font-display text-2xl font-bold leading-snug">
                  {currentChapter.title}
                </h2>
              </div>

              <button
                type="button"
                disabled={extracting}
                onClick={() => void handleExtract()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#1B7A43] px-4 py-2.5 text-xs font-bold text-white shadow-xs transition hover:bg-[#156336] disabled:opacity-60 min-h-[42px] whitespace-nowrap"
              >
                {extracting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5 text-[#FBBF24]" aria-hidden="true" />
                )}
                <span>{extracting ? 'Extracting Recipe...' : 'Extract Recipe into KitchenAI'}</span>
              </button>
            </div>

            {isSpeaking ? (
              <div
                className="mx-auto mt-6 max-w-2xl font-serif leading-relaxed"
                style={{fontSize: `${fontSize}px`, lineHeight: 1.78}}
              >
                {chapterWords.map((word, idx) => (
                  <span
                    key={`${idx}-${word}`}
                    className={
                      idx === activeWordIdx
                        ? 'rounded bg-[#F58220]/30 px-0.5 font-semibold'
                        : undefined
                    }
                  >
                    {word}{' '}
                  </span>
                ))}
              </div>
            ) : (
              <div
                className="mx-auto mt-6 max-w-2xl space-y-4 font-serif whitespace-pre-line"
                style={{fontSize: `${fontSize}px`, lineHeight: 1.78}}
              >
                {currentChapter.content}
              </div>
            )}

            {book.externalUrl && (
              <div className={`mt-8 flex flex-wrap items-center justify-between gap-2 border-t pt-4 text-xs ${styles.border} ${styles.muted}`}>
                <span>Public-domain / catalog reference link</span>
                <a
                  href={book.externalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-bold text-[#1B7A43] hover:underline"
                >
                  <span>Open Original Source</span>
                  <ExternalLink className="h-3 w-3" aria-hidden="true" />
                </a>
              </div>
            )}
          </article>
        ) : null}

        {/* Chapter Pagination Footer */}
        {!loading && chapters.length > 0 && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              disabled={chapterIdx <= 0}
              onClick={() => goToChapter(chapterIdx - 1)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-4 py-2.5 text-xs font-bold disabled:opacity-40 min-h-[42px] ${styles.buttonBg}`}
            >
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
              <span>Previous</span>
            </button>

            <select
              aria-label="Select chapter"
              value={chapterIdx}
              onChange={(e) => goToChapter(Number(e.target.value))}
              className={`max-w-[230px] rounded-xl border px-3 py-2 text-xs font-semibold min-h-[42px] ${styles.buttonBg}`}
            >
              {chapters.map((ch, idx) => (
                <option key={ch.id} value={idx}>
                  {idx + 1}. {ch.title.slice(0, 40)}
                </option>
              ))}
            </select>

            <button
              type="button"
              disabled={chapterIdx >= chapters.length - 1}
              onClick={() => goToChapter(chapterIdx + 1)}
              className={`inline-flex items-center gap-1.5 rounded-xl border px-4 py-2.5 text-xs font-bold disabled:opacity-40 min-h-[42px] ${styles.buttonBg}`}
            >
              <span>Next</span>
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
