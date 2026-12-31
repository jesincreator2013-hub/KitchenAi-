import type {CookbookChapter, CookbookItem} from '../types/kitchen';
import {FAST_LOOKUP_TIMEOUT_MS} from '../utils/safeFetch';

const COOKBOOK_DB_NAME = 'kitchenai_cookbooks_v1';
const COOKBOOK_STORE = 'books';
const FALLBACK_STORAGE_KEY = 'kitchenai_cookbooks_fallback_v1';

/**
 * Tiny curated public-domain & classic starter guides (~4KB total, zero JS bloat)
 * so the Cookbooks Reader works offline immediately on first visit.
 */
export const STARTER_COOKBOOKS: CookbookItem[] = [
  {
    id: 'starter-beeton-essentials',
    title: "Mrs. Beeton's Everyday Sauces & Pantry",
    author: 'Isabella Beeton (Public Domain Classic)',
    source: 'starter',
    language: 'en',
    publishYear: 1861,
    description:
      'Selected foundational public-domain chapters on stocks, silky pan sauces, and simple steamed puddings.',
    savedOffline: true,
    chapters: [
      {
        id: 'beeton-1',
        title: 'Chapter 1: Golden Onion & White Roux Sauce',
        content: `A well-tempered white sauce forms the base of dozens of economical suppers. Melt 2 tbsp butter or vegetable oil gently in a clean saucepan over low heat without browning it.

Ingredients:
2 tbsp butter or neutral oil
2 tbsp plain wheat flour
1.5 cups warm milk or light stock
1 small onion, finely minced
0.5 tsp salt
0.25 tsp freshly ground white or black pepper

Method:
Soften the finely minced onion in the warm butter for 4 minutes until sweet and translucent. Stir in the flour smoothly and cook for 2 minutes until pale and sandy. Pour in warm milk gradually while whisking constantly so no lumps form, then simmer gently for 5 minutes until glossy and thick enough to coat the back of a spoon.`,
      },
      {
        id: 'beeton-2',
        title: 'Chapter 2: Quick Simmered Tomato & Herb Sauce',
        content: `When ripe tomatoes are plentiful, simmer them quickly with sweet aromatics rather than boiling hard.

Ingredients:
500 g ripe tomatoes, chopped
1 medium onion, sliced thin
2 cloves garlic, crushed
2 tbsp olive oil or butter
1 tsp sugar
1 tsp salt
Handful of fresh basil or thyme leaves

Method:
Warm the oil in a wide skillet and cook onion and garlic gently for 5 minutes. Add the tomatoes, salt, and sugar. Simmer uncovered for 12 to 15 minutes until reduced to a bright, jammy sauce. Tear in fresh herbs off the heat.`,
      },
      {
        id: 'beeton-3',
        title: 'Chapter 3: Everyday Stovetop Sponge Pudding',
        content: `When an oven is unavailable, a covered heavy pot steams a light, tender sponge cake reliably on the stove.

Ingredients:
1 cup self-raising flour
0.5 cup sugar
2 large eggs
0.5 cup soft butter or coconut oil
0.25 cup warm milk
1 tsp vanilla essence

Method:
Cream the butter and sugar until pale, beat in the eggs one at a time, then fold in flour and milk gently. Pour into a greased heatproof bowl covered loosely with foil. Set on a trivet inside a lidded pot with 2 inches of simmering water and steam gently for 30 minutes until a toothpick emerges clean.`,
      },
    ],
  },
  {
    id: 'starter-ceylon-pantry',
    title: 'Ceylon & South Asian Home Pantry Manual',
    author: 'KitchenAI Heritage Collection',
    source: 'starter',
    language: 'en',
    publishYear: 2025,
    description:
      'Compact kitchen reference on mustard-seed tempering, creamy lentil dhal, and fresh sambols.',
    savedOffline: true,
    chapters: [
      {
        id: 'ceylon-1',
        title: 'Chapter 1: Art of Tempering Spices (Thempadau)',
        content: `Whole spices bloom fastest in warm oil when added from largest to smallest. Heat 1.5 tbsp coconut oil over medium flame. Drop in 0.5 tsp black mustard seeds; as soon as they begin to pop, add sliced red shallots, 2 cloves garlic, a sprig of curry leaves, and 1 crushed dried red chili. Stir for 30 seconds just until fragrant and pour immediately over cooked dhal or vegetables.`,
      },
      {
        id: 'ceylon-2',
        title: 'Chapter 2: Everyday Creamy Parippu (Red Lentil Dhal)',
        content: `Ingredients:
1 cup red lentils (masoor dhal), rinsed well
1 small red onion, sliced
2 cloves garlic, sliced
1 green chili, split
0.5 tsp turmeric powder
0.5 tsp curry powder
1 cup thin coconut milk
0.5 cup thick coconut milk
1 tsp salt

Method:
Simmer rinsed lentils with onion, garlic, green chili, turmeric, curry powder, and thin coconut milk for 12 to 14 minutes until soft and tender. Stir in thick coconut milk and salt, bring just to a gentle bubble for 2 minutes, and finish with a hot curry-leaf tempering.`,
      },
      {
        id: 'ceylon-3',
        title: 'Chapter 3: Five-Minute Pol Sambol',
        content: `Ingredients:
1.5 cups freshly grated coconut
1.5 tsp chili flakes or chili powder
4 shallots, finely chopped
0.5 tsp sea salt
1 fresh lime, juiced

Method:
Grind chili flakes, shallots, and salt together in a mortar or bowl until juicy and aromatic. Fold through freshly grated coconut by hand so the flakes turn vibrant crimson, then squeeze fresh lime juice across the top right before serving with rice or warm flatbread.`,
      },
    ],
  },
];

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#(\d+);/g, (_m, dec) => {
      const code = Number(dec);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    });
}

export function stripHtmlToCleanText(html: string): string {
  const withoutScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style[\s\S]*?<\/style>/gi, '\n')
    .replace(/<head[\s\S]*?<\/head>/gi, '\n');

  const withBreaks = withoutScripts
    .replace(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, _lvl, inner) => `\n\n## ${inner.replace(/<[^>]+>/g, '').trim()}\n\n`)
    .replace(/<\/(h[1-6]|p|div|li|tr|blockquote|section|article)>/gi, '\n\n')
    .replace(/<(br|hr)\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');

  return decodeHtmlEntities(withBreaks)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripGutenbergEnvelope(raw: string): string {
  const startMatch = raw.match(/\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG[\s\S]*?\*\*\*/i);
  let trimmed = startMatch && typeof startMatch.index === 'number'
    ? raw.slice(startMatch.index + startMatch[0].length)
    : raw;

  const endMatch = trimmed.match(/\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG/i);
  if (endMatch && typeof endMatch.index === 'number') {
    trimmed = trimmed.slice(0, endMatch.index);
  }
  return trimmed.trim();
}

/**
 * Splits a text, Markdown, or HTML cookbook into paginated readable chapters so the DOM and memory
 * stay tiny (only one chapter rendered at a time). Pure & deterministic.
 */
export function splitBookTextIntoChapters(
  rawText: string,
  options?: {isHtml?: boolean; maxCharsPerChunk?: number; maxChapters?: number}
): CookbookChapter[] {
  const maxChars = options?.maxCharsPerChunk ?? 2200;
  const maxChapters = options?.maxChapters ?? 120;

  const normalized = stripGutenbergEnvelope(
    options?.isHtml ? stripHtmlToCleanText(rawText) : rawText
  )
    .replace(/\r\n/g, '\n')
    .trim();

  if (!normalized) {
    return [
      {
        id: 'ch-1',
        title: 'Chapter 1',
        content: 'No readable text content found in this file.',
      },
    ];
  }

  // Try splitting along Markdown headers or CHAPTER boundaries first
  const sectionPattern = /(?:^|\n)(#{1,3}\s+[^\n]+|CHAPTER\s+[IVXLC\d]+[^\n]*)/gi;
  const matches = Array.from(normalized.matchAll(sectionPattern));

  const sections: Array<{title: string; body: string}> = [];
  if (matches.length >= 2) {
    const intro = normalized.slice(0, matches[0].index ?? 0).trim();
    if (intro.length > 80) {
      sections.push({title: 'Introduction', body: intro});
    }
    for (let i = 0; i < matches.length; i++) {
      const m = matches[i];
      const start = (m.index ?? 0) + m[0].length;
      const end = i + 1 < matches.length ? (matches[i + 1].index ?? normalized.length) : normalized.length;
      const heading = m[1].replace(/^#+\s*/, '').trim();
      const body = normalized.slice(start, end).trim();
      if (body.length > 20) {
        sections.push({title: heading || `Section ${i + 1}`, body});
      }
    }
  } else {
    sections.push({title: 'Chapter', body: normalized});
  }

  // Ensure no single chapter is oversized (keep page rendering snappy & memory tiny)
  const chapters: CookbookChapter[] = [];
  for (const sec of sections) {
    if (chapters.length >= maxChapters) break;
    if (sec.body.length <= maxChars * 1.4) {
      chapters.push({
        id: `ch-${chapters.length + 1}`,
        title: sec.title === 'Chapter' ? `Page ${chapters.length + 1}` : sec.title,
        content: sec.body,
      });
      continue;
    }

    const paragraphs = sec.body.split(/\n{2,}/);
    let buffer = '';
    let partIdx = 1;
    for (const para of paragraphs) {
      if (buffer.length + para.length + 2 > maxChars && buffer.length > 250) {
        chapters.push({
          id: `ch-${chapters.length + 1}`,
          title:
            sec.title === 'Chapter'
              ? `Page ${chapters.length + 1}`
              : `${sec.title} (Part ${partIdx})`,
          content: buffer.trim(),
        });
        partIdx += 1;
        buffer = para;
        if (chapters.length >= maxChapters) break;
      } else {
        buffer = buffer ? `${buffer}\n\n${para}` : para;
      }
    }
    if (buffer.trim() && chapters.length < maxChapters) {
      chapters.push({
        id: `ch-${chapters.length + 1}`,
        title:
          sec.title === 'Chapter'
            ? `Page ${chapters.length + 1}`
            : partIdx > 1
              ? `${sec.title} (Part ${partIdx})`
              : sec.title,
        content: buffer.trim(),
      });
    }
  }

  return chapters.length > 0
    ? chapters
    : [{id: 'ch-1', title: 'Page 1', content: normalized.slice(0, maxChars)}];
}

/**
 * Extracts dish title + probable ingredient lines from a cookbook chapter so KitchenAI can
 * build a scaled, priced interactive recipe card even offline.
 */
export function extractRecipeSeedFromChapter(
  chapterText: string,
  bookTitle: string
): {dishTitle: string; ingredients: string[]; promptText: string} {
  const lines = chapterText
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  const firstHeading =
    lines.find((l) => l.length >= 4 && l.length <= 72 && !/^(ingredients|method|directions|note)/i.test(l)) ||
    bookTitle;

  const cleanTitle = firstHeading
    .replace(/^(chapter\s+\d+[:.\s-]*|page\s+\d+[:.\s-]*|#+\s*)/i, '')
    .trim() || bookTitle;

  const ingMatches: string[] = [];
  const ingredientLineRe =
    /(?:^\d|\b(?:cup|cups|tbsp|tsp|oz|lb|g|kg|ml|clove|cloves|pinch|handful|egg|eggs|flour|sugar|butter|oil|milk|salt|pepper|onion|garlic|tomato|rice|chicken|coconut|lentils|chili)\b)/i;

  for (const line of lines) {
    if (line.length > 90) continue;
    if (/^(method|directions|steps?|chapter)\b/i.test(line)) break;
    if (ingredientLineRe.test(line) && !/^(ingredients?):?$/i.test(line)) {
      const cleaned = line
        .replace(/^[-*•\d./\s]+(?:cups?|tbsp|tsp|oz|lb|g|kg|ml|large|small|medium)?\s*/i, '')
        .split(',')[0]
        .trim();
      if (cleaned.length >= 2 && cleaned.length <= 40 && !ingMatches.includes(cleaned)) {
        ingMatches.push(cleaned);
      }
    }
    if (ingMatches.length >= 8) break;
  }

  return {
    dishTitle: cleanTitle,
    ingredients: ingMatches.length > 0 ? ingMatches : ['flour', 'butter', 'onion', 'salt'],
    promptText: `Recipe "${cleanTitle}" from cookbook "${bookTitle}":\n${chapterText.slice(0, 900)}`,
  };
}

/**
 * Pure minimal PDF text extraction using browser-native DecompressionStream('deflate')
 * so PDF cookbooks never need a heavy multi-MB worker library.
 */
export async function extractTextFromPdfBuffer(buffer: ArrayBuffer): Promise<string> {
  const bytes = new Uint8Array(buffer);
  const latin = new TextDecoder('latin1').decode(bytes);
  const chunks: string[] = [];

  const extractPdfStringOps = (source: string) => {
    const btBlocks = source.match(/BT[\s\S]*?ET/g) ?? [source];
    for (const block of btBlocks) {
      const tjMatches = block.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)\s*(?:Tj|'|")/g);
      for (const m of tjMatches) {
        const unescaped = m[1]
          .replace(/\\n/g, '\n')
          .replace(/\\r/g, ' ')
          .replace(/\\t/g, ' ')
          .replace(/\\([()\\])/g, '$1');
        if (unescaped.trim()) chunks.push(unescaped);
      }
      const tjArrays = block.matchAll(/\[([\s\S]*?)\]\s*TJ/g);
      for (const arr of tjArrays) {
        const inner = Array.from(arr[1].matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g))
          .map((x) => x[1].replace(/\\([()\\])/g, '$1'))
          .join('');
        if (inner.trim()) chunks.push(inner);
      }
    }
  };

  // Try extracting uncompressed text operators first
  extractPdfStringOps(latin);

  // Also decompress FlateDecode streams via native DecompressionStream if supported
  if (typeof DecompressionStream !== 'undefined') {
    let cursor = 0;
    let streamCount = 0;
    while (streamCount < 60) {
      const streamIdx = latin.indexOf('stream', cursor);
      if (streamIdx === -1) break;
      const endIdx = latin.indexOf('endstream', streamIdx + 6);
      if (endIdx === -1) break;

      let dataStart = streamIdx + 6;
      if (latin[dataStart] === '\r') dataStart += 1;
      if (latin[dataStart] === '\n') dataStart += 1;

      const headerSlice = latin.slice(Math.max(0, streamIdx - 180), streamIdx);
      if (/\/FlateDecode/i.test(headerSlice) && endIdx > dataStart) {
        streamCount += 1;
        try {
          const slice = bytes.slice(dataStart, endIdx);
          const ds = new DecompressionStream('deflate');
          const writer = ds.writable.getWriter();
          void writer.write(slice);
          void writer.close();
          const decompressed = await new Response(ds.readable).text();
          extractPdfStringOps(decompressed);
        } catch {
          // ignore non-text/image streams
        }
      }
      cursor = endIdx + 9;
    }
  }

  return chunks
    .join(' ')
    .replace(/\s{2,}/g, ' ')
    .replace(/([.!?])\s+/g, '$1\n\n')
    .trim();
}

/**
 * Lazy-loads `epubjs` only when the user actually uploads or opens an `.epub` cookbook!
 */
export async function parseEpubFileOnDemand(file: File): Promise<{
  title: string;
  author: string;
  chapters: CookbookChapter[];
}> {
  const buf = await file.arrayBuffer();
  const mod = await import('epubjs');
  const ePubFactory = (mod.default ?? mod) as unknown as (data: ArrayBuffer) => {
    ready: Promise<void>;
    loaded: {metadata: Promise<{title?: string; creator?: string}>};
    spine: {spineItems?: Array<{href: string; idref?: string}>};
    load: (path: string) => Promise<Document | string>;
    destroy?: () => void;
  };

  const book = ePubFactory(buf);
  await book.ready;
  const meta = await book.loaded.metadata.catch(() => ({title: undefined, creator: undefined}));
  const spineItems = book.spine?.spineItems ?? [];
  const chapters: CookbookChapter[] = [];

  for (let i = 0; i < Math.min(spineItems.length, 60); i++) {
    const item = spineItems[i];
    try {
      const doc = await book.load(item.href);
      const rawHtml =
        typeof doc === 'string'
          ? doc
          : (doc as Document)?.body?.innerHTML || (doc as Document)?.documentElement?.innerHTML || '';
      const clean = stripHtmlToCleanText(rawHtml);
      if (clean.length > 40) {
        chapters.push({
          id: `epub-${i + 1}`,
          title: `Chapter ${chapters.length + 1}`,
          content: clean,
        });
      }
    } catch {
      // skip unreadable spine fragment
    }
  }

  book.destroy?.();

  const fallbackTitle = file.name.replace(/\.epub$/i, '');
  return {
    title: meta?.title?.trim() || fallbackTitle,
    author: meta?.creator?.trim() || 'Uploaded EPUB',
    chapters:
      chapters.length > 0
        ? chapters
        : [{id: 'epub-1', title: fallbackTitle, content: 'EPUB opened locally. No plain text sections detected.'}],
  };
}

export async function parseUploadedCookbookFile(file: File): Promise<CookbookItem> {
  const lower = file.name.toLowerCase();
  const baseTitle = file.name.replace(/\.(txt|md|markdown|html|htm|epub|pdf)$/i, '').trim() || 'My Cookbook';

  let title = baseTitle;
  let author = 'Personal Upload';
  let chapters: CookbookChapter[];

  if (lower.endsWith('.epub')) {
    const parsed = await parseEpubFileOnDemand(file);
    title = parsed.title;
    author = parsed.author;
    chapters = parsed.chapters;
  } else if (lower.endsWith('.pdf')) {
    const buf = await file.arrayBuffer();
    const extracted = await extractTextFromPdfBuffer(buf);
    chapters = splitBookTextIntoChapters(
      extracted ||
        `${baseTitle}\n\nThis PDF uses scanned images rather than selectable text. Use KitchenAI Live Chef camera to scan any page!`,
      {isHtml: false}
    );
  } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
    const raw = await file.text();
    chapters = splitBookTextIntoChapters(raw, {isHtml: true});
  } else {
    const raw = await file.text();
    chapters = splitBookTextIntoChapters(raw, {isHtml: false});
  }

  const book: CookbookItem = {
    id: `upload-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    title,
    author,
    source: 'uploaded',
    language: 'en',
    description: `Local offline cookbook · ${chapters.length} chapter${chapters.length > 1 ? 's' : ''}`,
    chapters,
    savedOffline: true,
    bookmarkedChapter: 0,
    updatedAt: new Date().toISOString(),
  };

  await saveCookbookOffline(book);
  return book;
}

// ---------- IndexedDB Local Cookbook Persistence ----------

function openCookbookDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(COOKBOOK_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(COOKBOOK_STORE)) {
          db.createObjectStore(COOKBOOK_STORE, {keyPath: 'id'});
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readFallbackStorage(): CookbookItem[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(FALLBACK_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as CookbookItem[]) : [];
  } catch {
    return [];
  }
}

function writeFallbackStorage(books: CookbookItem[]): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(FALLBACK_STORAGE_KEY, JSON.stringify(books.slice(0, 20)));
    }
  } catch {
    // ignore quota errors
  }
}

export async function listOfflineCookbooks(): Promise<CookbookItem[]> {
  const db = await openCookbookDb();
  if (!db) return readFallbackStorage();

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(COOKBOOK_STORE, 'readonly');
      const store = tx.objectStore(COOKBOOK_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        const items = (req.result as CookbookItem[] | undefined) ?? [];
        items.sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
        resolve(items);
      };
      req.onerror = () => resolve(readFallbackStorage());
    } catch {
      resolve(readFallbackStorage());
    }
  });
}

export async function saveCookbookOffline(book: CookbookItem): Promise<void> {
  const toSave: CookbookItem = {
    ...book,
    savedOffline: true,
    updatedAt: new Date().toISOString(),
  };

  const db = await openCookbookDb();
  if (!db) {
    const existing = readFallbackStorage().filter((b) => b.id !== toSave.id);
    writeFallbackStorage([toSave, ...existing]);
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(COOKBOOK_STORE, 'readwrite');
      tx.objectStore(COOKBOOK_STORE).put(toSave);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function deleteOfflineCookbook(id: string): Promise<void> {
  const db = await openCookbookDb();
  if (!db) {
    writeFallbackStorage(readFallbackStorage().filter((b) => b.id !== id));
    return;
  }

  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(COOKBOOK_STORE, 'readwrite');
      tx.objectStore(COOKBOOK_STORE).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function updateCookbookBookmark(bookId: string, chapterIndex: number): Promise<void> {
  const all = await listOfflineCookbooks();
  const target = all.find((b) => b.id === bookId);
  if (target) {
    await saveCookbookOffline({...target, bookmarkedChapter: chapterIndex});
  } else {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(`kitchenai_book_bm_${bookId}`, String(chapterIndex));
      }
    } catch {
      // ignore
    }
  }
}

export function getBookmarkedChapterFallback(book: CookbookItem): number {
  if (typeof book.bookmarkedChapter === 'number') return book.bookmarkedChapter;
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(`kitchenai_book_bm_${book.id}`);
      const n = raw ? Number(raw) : 0;
      return Number.isFinite(n) ? n : 0;
    }
  } catch {
    // ignore
  }
  return 0;
}

// ---------- Online Free Public-Domain & Open Library Catalogs ----------

export async function fetchGutendexCookbooks(
  query = ''
): Promise<{books: CookbookItem[]; error?: string}> {
  const baseUrl = 'https://gutendex.com/books/?topic=cooking&languages=en,it,fr,es';
  const url = query.trim()
    ? `${baseUrl}&search=${encodeURIComponent(query.trim())}`
    : baseUrl;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FAST_LOOKUP_TIMEOUT_MS);
  try {
    const res = await fetch(url, {signal: controller.signal});
    if (!res.ok) {
      return {books: [], error: `Gutendex returned HTTP ${res.status}`};
    }
    const data = (await res.json()) as {
      results?: Array<{
        id: number;
        title?: string;
        authors?: Array<{name?: string}>;
        languages?: string[];
        formats?: Record<string, string>;
        subjects?: string[];
      }>;
    };

    const books: CookbookItem[] = (data.results ?? []).slice(0, 16).map((row) => {
      const formats = row.formats ?? {};
      const readHtmlUrl =
        formats['text/html'] ||
        formats['text/html; charset=utf-8'] ||
        formats['text/html; charset=iso-8859-1'];
      const readTextUrl =
        formats['text/plain; charset=utf-8'] ||
        formats['text/plain; charset=us-ascii'] ||
        formats['text/plain'];
      const epubUrl = formats['application/epub+zip'];
      const coverUrl = formats['image/jpeg'];

      return {
        id: `gut-${row.id}`,
        title: row.title || 'Public-Domain Cookbook',
        author: row.authors?.[0]?.name || 'Project Gutenberg Archive',
        source: 'gutendex',
        language: row.languages?.[0] || 'en',
        coverUrl,
        description: (row.subjects ?? []).slice(0, 2).join(' · ') || 'Public-domain cooking text',
        readHtmlUrl,
        readTextUrl,
        epubUrl,
        externalUrl: `https://www.gutenberg.org/ebooks/${row.id}`,
      };
    });

    return {books};
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Gutendex catalog timed out (5s) — tap Retry or browse Classic & Open Library shelves.'
        : 'Gutendex archive temporarily unavailable.';
    return {books: [], error: msg};
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchOpenLibraryCookbooks(
  query = ''
): Promise<{books: CookbookItem[]; error?: string}> {
  const clean = query.trim();
  const qParam = clean ? `cookbook ${clean}` : 'cookbook';
  const url = `https://openlibrary.org/search.json?q=${encodeURIComponent(qParam)}&limit=16`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FAST_LOOKUP_TIMEOUT_MS);
  try {
    const res = await fetch(url, {signal: controller.signal});
    if (!res.ok) {
      return {books: [], error: `Open Library returned HTTP ${res.status}`};
    }
    const data = (await res.json()) as {
      docs?: Array<{
        key?: string;
        title?: string;
        author_name?: string[];
        cover_i?: number;
        first_publish_year?: number;
        language?: string[];
      }>;
    };

    const books: CookbookItem[] = (data.docs ?? []).slice(0, 16).map((doc, idx) => ({
      id: `ol-${(doc.key || String(idx)).replace(/\W+/g, '-')}`,
      title: doc.title || 'Cookbook',
      author: doc.author_name?.[0] || 'Unknown Author',
      source: 'openlibrary',
      language: doc.language?.[0] || 'en',
      publishYear: doc.first_publish_year,
      coverUrl: doc.cover_i ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : undefined,
      description: doc.first_publish_year
        ? `Open Library catalog · First published ${doc.first_publish_year}`
        : 'Open Library culinary catalog',
      externalUrl: doc.key ? `https://openlibrary.org${doc.key}` : undefined,
    }));

    return {books};
  } catch (err) {
    const msg =
      err instanceof Error && err.name === 'AbortError'
        ? 'Open Library search timed out.'
        : 'Open Library search unavailable offline.';
    return {books: [], error: msg};
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches full chapters lazily on demand only when a user opens a book in BookReader.
 * Never preloads entire libraries into memory.
 */
export async function loadBookChaptersOnDemand(book: CookbookItem): Promise<{
  chapters: CookbookChapter[];
  error?: string;
}> {
  if (book.chapters && book.chapters.length > 0) {
    return {chapters: book.chapters};
  }

  const targetUrl = book.readTextUrl || book.readHtmlUrl;
  if (targetUrl) {
    const isHtml = !book.readTextUrl && Boolean(book.readHtmlUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FAST_LOOKUP_TIMEOUT_MS);
    try {
      const proxyUrl = `/api/cookbooks/fetch?url=${encodeURIComponent(targetUrl)}`;
      const res = await fetch(proxyUrl, {signal: controller.signal});
      if (res.ok) {
        const data = (await res.json()) as {text?: string; isHtml?: boolean};
        if (data.text && data.text.trim().length > 40) {
          return {
            chapters: splitBookTextIntoChapters(data.text, {
              isHtml: Boolean(data.isHtml ?? isHtml),
            }),
          };
        }
      }
    } catch {
      // fall through cleanly to fallback card
    } finally {
      clearTimeout(timer);
    }
  }

  // Clean lightweight reading card for Open Library metadata records or offline external links
  return {
    chapters: [
      {
        id: `${book.id}-overview`,
        title: book.title,
        content: `${book.title}\nBy ${book.author}${book.publishYear ? ` (${book.publishYear})` : ''}\n\n${
          book.description || 'Culinary reference from the Open Library & Public-Domain catalog.'
        }\n\nYou can read the external edition directly via the source link above, upload your own downloaded TXT / MD / HTML / EPUB / PDF copy into Offline Library, or click "Extract Recipe into KitchenAI" right now to build an interactive KitchenAI recipe inspired by "${book.title}"!`,
      },
    ],
    error: targetUrl
      ? 'Could not fetch full remote book text (host slow or offline). Showing book guide summary.'
      : undefined,
  };
}
