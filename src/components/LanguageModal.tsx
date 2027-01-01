import {useMemo, useState} from 'react';
import {AnimatePresence, motion} from 'framer-motion';
import {Check, Globe, Search, X} from 'lucide-react';
import {LANGUAGES_200} from '../data/languages200';
import {listCachedLanguageCodes} from '../services/i18nCache';
import {useDebouncedValue} from '../hooks/useDebouncedValue';
import type {LanguageEntry} from '../types/kitchen';

interface LanguageModalProps {
  open: boolean;
  selectedCode: string;
  onSelect: (lang: LanguageEntry) => void;
  onClose: () => void;
  searchPlaceholder: string;
  title: string;
}

export function LanguageModal({
  open,
  selectedCode,
  onSelect,
  onClose,
  searchPlaceholder,
  title,
}: LanguageModalProps) {
  const [query, setQuery] = useState('');
  const debouncedQuery = useDebouncedValue(query, 250);
  const [regionFilter, setRegionFilter] = useState<string>('All');

  const cachedCodes = useMemo(() => new Set(listCachedLanguageCodes()), [open]);

  const regions = useMemo(() => {
    const uniq = Array.from(new Set(LANGUAGES_200.map((l) => l.region)));
    return ['All', ...uniq];
  }, []);

  const filtered = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    return LANGUAGES_200.filter((lang) => {
      if (regionFilter !== 'All' && lang.region !== regionFilter) return false;
      if (!q) return true;
      return (
        lang.englishName.toLowerCase().includes(q) ||
        lang.nativeName.toLowerCase().includes(q) ||
        lang.code.toLowerCase().includes(q) ||
        lang.region.toLowerCase().includes(q)
      );
    });
  }, [debouncedQuery, regionFilter]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/45 sm:items-center sm:p-4"
          initial={{opacity: 0}}
          animate={{opacity: 1}}
          exit={{opacity: 0}}
          onClick={onClose}
          role="dialog"
          aria-modal="true"
          aria-label={title}
        >
          <motion.div
            className="flex max-h-[86vh] w-full flex-col rounded-t-3xl bg-[#FFF8EE] shadow-2xl sm:max-w-xl sm:rounded-3xl border border-[#EFE6D5] overflow-hidden pb-safe"
            initial={{y: 48, opacity: 0.9}}
            animate={{y: 0, opacity: 1}}
            exit={{y: 48, opacity: 0}}
            transition={{type: 'spring', stiffness: 360, damping: 32}}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Mobile grab handle */}
            <div className="mx-auto mt-2.5 h-1.5 w-10 rounded-full bg-[#DFD3BD] sm:hidden" />

            <div className="flex items-center justify-between px-5 pt-4 pb-3 border-b border-[#EFE6D5]">
              <div className="flex items-center gap-2.5">
                <Globe className="h-5 w-5 text-[#1B7A43]" aria-hidden="true" />
                <div>
                  <h2 className="text-lg font-bold text-[#1F2937] leading-tight">{title}</h2>
                  <p className="text-xs text-[#5C6573] tabular-nums">
                    {LANGUAGES_200.length} languages &amp; dialects · Auto RTL mirroring
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close language picker"
                className="flex h-11 w-11 items-center justify-center rounded-full text-[#5C6573] hover:bg-white transition"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="px-5 pt-3 pb-2 space-y-3 bg-white border-b border-[#EFE6D5]">
              <div className="relative">
                <Search className="pointer-events-none absolute start-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[#5C6573]" />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={searchPlaceholder}
                  aria-label={searchPlaceholder}
                  className="w-full rounded-xl border border-[#EFE6D5] bg-[#FFF8EE] py-3 ps-10 pe-4 text-sm text-[#1F2937] placeholder:text-[#6B7280] focus:border-[#1B7A43] focus:outline-none focus:ring-2 focus:ring-[#1B7A43]/20 min-h-[44px]"
                />
              </div>

              <div className="flex gap-1.5 overflow-x-auto pb-1 no-scrollbar">
                {regions.map((region) => (
                  <button
                    key={region}
                    type="button"
                    onClick={() => setRegionFilter(region)}
                    className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-xs font-semibold transition min-h-[36px] ${
                      regionFilter === region
                        ? 'bg-[#1B7A43] text-white'
                        : 'bg-[#FFF8EE] text-[#5C6573] hover:text-[#1F2937]'
                    }`}
                  >
                    {region}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-3 py-2 divide-y divide-[#EFE6D5]/70">
              {filtered.length === 0 ? (
                <div className="py-12 text-center text-sm text-[#5C6573]">
                  No language matched &ldquo;{query}&rdquo;.
                </div>
              ) : (
                filtered.map((lang) => {
                  const isSelected = lang.code === selectedCode;
                  const isOfflineReady = lang.prebundled || cachedCodes.has(lang.code);
                  return (
                    <button
                      key={lang.code}
                      type="button"
                      onClick={() => {
                        onSelect(lang);
                        onClose();
                      }}
                      className={`flex w-full items-center justify-between gap-3 rounded-xl px-3.5 py-3 text-start transition min-h-[52px] ${
                        isSelected ? 'bg-[#1B7A43]/10' : 'hover:bg-white'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-[#1F2937] truncate">
                            {lang.nativeName}
                          </span>
                          <span className="text-xs text-[#5C6573] truncate">
                            {lang.englishName}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-[#5C6573]">
                          <span className="font-mono uppercase">{lang.code}</span>
                          <span aria-hidden="true">·</span>
                          <span>{lang.region}</span>
                          {lang.rtl && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-semibold text-[#B45309]">RTL</span>
                            </>
                          )}
                          {isOfflineReady && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="font-semibold text-[#1B7A43]">Offline</span>
                            </>
                          )}
                        </div>
                      </div>
                      {isSelected && (
                        <Check className="h-5 w-5 shrink-0 text-[#1B7A43]" aria-hidden="true" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
