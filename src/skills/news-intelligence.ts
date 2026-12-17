import type { FactSheet, DataEnvelope, SourceRef } from '../types';
import { nowIso } from '../lib/time';
import { fetchProvider } from '../providers/http';
import { stripUnsafeChars } from '../lib/input';
import type { Env } from '../types';

export interface GoogleNewsItem {
  title: string;
  source: string;
  url?: string;
  publishedAt: string;
}

export interface NewsCandidate {
  title: string;
  source: string;
  url?: string;
  publishedAt: string;
  relevance?: number;
}

export interface RankedNewsItem extends NewsCandidate {
  relevance: number;
}

interface GdeltArticle {
  title?: string;
  domain?: string;
  url?: string;
  seendate?: string;
}

const MAX_NEWS_ITEMS = 5;
const MAX_PER_SOURCE_DEFAULT = 2;
const TITLE_MAX = 200;
const SOURCE_MAX = 60;
const URL_MAX = 500;
const FUTURE_SKEW_MS = 5 * 60_000;
const OLD_NEWS_WARNING_DAYS = 7;

/**
 * Bersihkan judul berita dari HTML, karakter kontrol/zero-width/bidi,
 * normalisasi spasi, dan batasi panjang. Judul adalah data tidak tepercaya.
 */
export function sanitizeNewsTitle(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const withoutTags = raw.replace(/<[^>]*>/g, ' ').replace(/<[^>]*$/g, ' ');
  return stripUnsafeChars(withoutTags)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, TITLE_MAX)
    .trim();
}

/** Hanya izinkan URL http/https yang bersih; buang fragmen & parameter tracking. */
export function sanitizeNewsUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const cleaned = stripUnsafeChars(raw).replace(/\s+/g, '');
  if (!cleaned || cleaned.length > URL_MAX) return undefined;
  try {
    const url = new URL(cleaned);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined;
    if (url.username || url.password) return undefined;
    if (!url.hostname || !url.hostname.includes('.')) return undefined;
    for (const key of [...url.searchParams.keys()]) {
      if (/^(?:utm_|fbclid$|gclid$|mc_|igshid$|ref$|ref_src$)/i.test(key)) {
        url.searchParams.delete(key);
      }
    }
    url.hash = '';
    return url.toString();
  } catch {
    return undefined;
  }
}

function sanitizeSource(raw: unknown): string {
  if (typeof raw !== 'string') return 'Sumber tidak dikenal';
  const cleaned = stripUnsafeChars(raw.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, SOURCE_MAX).trim() || 'Sumber tidak dikenal';
}

function normalizeTitleKey(title: string): string {
  return title
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function normalizeUrlKey(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.replace(/\/+$/, '') || '/';
    return `${host}${path}${parsed.search}`;
  } catch {
    return undefined;
  }
}

/**
 * Dedupe (judul & URL), urutkan terbaru lebih dulu, lalu pilih dengan
 * diversitas sumber: maks `maxPerSource` item per sumber di putaran pertama,
 * sisa kuota diisi dari item terbaru yang tersisa.
 */
export function rankNewsItems(
  items: readonly NewsCandidate[],
  limit: number = MAX_NEWS_ITEMS,
  options: { nowMs?: number; maxPerSource?: number } = {},
): RankedNewsItem[] {
  const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 20);
  const maxPerSource = Math.max(1, Math.trunc(options.maxPerSource ?? MAX_PER_SOURCE_DEFAULT));
  const nowMs = options.nowMs ?? Date.now();

  const deduped: Array<{ item: RankedNewsItem; effectiveMs: number; sourceKey: string }> = [];
  const seenTitles = new Set<string>();
  const seenUrls = new Set<string>();

  for (const raw of items) {
    const title = sanitizeNewsTitle(raw.title);
    if (!title) continue;
    const titleKey = normalizeTitleKey(title);
    if (!titleKey) continue;
    const url = sanitizeNewsUrl(raw.url);
    const urlKey = normalizeUrlKey(url);
    if (seenTitles.has(titleKey) || (urlKey && seenUrls.has(urlKey))) continue;

    const publishedMs = Date.parse(raw.publishedAt);
    if (!Number.isFinite(publishedMs)) continue;
    const effectiveMs = Math.min(publishedMs, nowMs + FUTURE_SKEW_MS);
    const source = sanitizeSource(raw.source);

    seenTitles.add(titleKey);
    if (urlKey) seenUrls.add(urlKey);
    deduped.push({
      item: {
        title,
        source,
        ...(url ? { url } : {}),
        publishedAt: new Date(publishedMs).toISOString(),
        relevance: typeof raw.relevance === 'number' ? raw.relevance : 0,
      },
      effectiveMs,
      sourceKey: source.toLowerCase(),
    });
  }

  deduped.sort(
    (a, b) =>
      b.effectiveMs - a.effectiveMs ||
      (b.item.relevance ?? 0) - (a.item.relevance ?? 0) ||
      a.item.title.localeCompare(b.item.title),
  );

  const perSource = new Map<string, number>();
  const picked: typeof deduped = [];
  const pickedSet = new Set<number>();

  for (let i = 0; i < deduped.length && picked.length < safeLimit; i += 1) {
    const entry = deduped[i]!;
    const count = perSource.get(entry.sourceKey) ?? 0;
    if (count >= maxPerSource) continue;
    perSource.set(entry.sourceKey, count + 1);
    picked.push(entry);
    pickedSet.add(i);
  }
  for (let i = 0; i < deduped.length && picked.length < safeLimit; i += 1) {
    if (pickedSet.has(i)) continue;
    picked.push(deduped[i]!);
  }

  // Kembalikan urutan kronologis setelah pemilihan beragam.
  picked.sort(
    (a, b) =>
      b.effectiveMs - a.effectiveMs ||
      (b.item.relevance ?? 0) - (a.item.relevance ?? 0) ||
      a.item.title.localeCompare(b.item.title),
  );

  return picked.map((entry, index) => ({
    ...entry.item,
    relevance: safeLimit - index,
  }));
}

function buildNewsLimitations(
  sheet: FactSheet,
  items: readonly RankedNewsItem[],
  nowMs: number,
): void {
  const newest = items[0];
  const newestMs = newest ? Date.parse(newest.publishedAt) : Number.NaN;
  if (Number.isFinite(newestMs) && nowMs - newestMs > OLD_NEWS_WARNING_DAYS * 86_400_000) {
    sheet.limitations.push({
      code: 'NEWS_OLD',
      text: `Berita terbaru yang ditemukan berumur lebih dari ${OLD_NEWS_WARNING_DAYS} hari; periksa tanggal dan sumber asli.`,
    });
  }
}

/**
 * Skill: news-intelligence
 * Berita terbaru via Google News RSS (primary) dengan fallback GDELT DOC 2.0 (artlist).
 * Topik bebas: /news perbankan, /news saham di amerika, dll.
 * Judul/URL disanitasi, item didedupe, diurutkan menurut recency, dan sumber didiversifikasi.
 */
export async function runNewsIntelligence(
  env: Env,
  query: string,
): Promise<DataEnvelope<FactSheet>> {
  const normalized = query.trim().toLowerCase();
  if (normalized.length < 2) {
    throw new Error('QUERY_TOO_SHORT: minimal 2 karakter untuk query berita.');
  }
  const nowMs = Date.now();

  const factSheet: FactSheet = {
    request: {
      id: crypto.randomUUID(),
      command: 'news',
      locale: 'id',
      generatedAt: nowIso(),
    },
    asset: { symbol: normalized, assetClass: 'stock', currency: 'IDR' },
    computed: {},
    news: [],
    sources: [] as SourceRef[],
    limitations: [],
    failedProviders: [],
  };

  // 1) Google News RSS (ambil kandidat lebih banyak untuk dedupe/recency/diversitas)
  const googleRes = await fetchProvider<any>(
    'googlenews',
    'news',
    { symbol: normalized, assetClass: 'stock', param: normalized, cacheTtlSeconds: 600 },
    { env },
  );
  if (!googleRes.envelope.note) {
    const xml = googleRes.envelope.data as string;
    const rawItems = parseGoogleNewsRss(xml, 15);
    const items = rankNewsItems(rawItems, MAX_NEWS_ITEMS, { nowMs });
    if (items.length > 0) {
      factSheet.news = items.map((item) => ({
        title: item.title,
        source: item.source,
        publishedAt: item.publishedAt,
        ...(item.url ? { url: item.url } : {}),
        relevance: item.relevance,
      }));
      factSheet.sources.push({
        id: 1,
        name: 'Google News RSS (agregator; bukan sumber resmi)',
        asOf: googleRes.envelope.asOf,
        fetchedAt: googleRes.envelope.fetchedAt,
        freshness: 'live',
        quality: ['unofficial'],
      });
      factSheet.limitations.push({
        code: 'NEWS_AGGREGATION',
        text: `${factSheet.news.length} berita teratas dari Google News (agregator; verifikasi ke sumber media asli).`,
      });
      buildNewsLimitations(factSheet, items, nowMs);
      if (googleRes.envelope.warning === 'STALE_CACHE') {
        factSheet.limitations.push({
          code: 'STALE_CACHE',
          text: `Provider gagal; memakai cache berita terakhir (diambil ${googleRes.envelope.fetchedAt}).`,
        });
        factSheet.failedProviders.push('googlenews:news');
      }
      return {
        data: factSheet,
        source: 'news-intelligence',
        asOf: googleRes.envelope.asOf,
        fetchedAt: googleRes.envelope.fetchedAt,
        freshness: googleRes.envelope.warning === 'STALE_CACHE' ? 'stale' : 'live',
        quality: ['unofficial'],
      };
    }
  }

  // 2) Fallback: GDELT DOC 2.0 (artlist)
  const gdeltRes = await fetchProvider<any>(
    'gdelt',
    'news',
    { symbol: normalized, assetClass: 'stock', param: normalized, cacheTtlSeconds: 900 },
    { env },
  );
  if (!gdeltRes.envelope.note) {
    const raw = gdeltRes.envelope.data as any;
    const articles: GdeltArticle[] = Array.isArray(raw?.articles) ? raw.articles : [];
    const candidates: NewsCandidate[] = articles.map((item) => ({
      title: typeof item.title === 'string' ? item.title : '',
      source: typeof item.domain === 'string' ? item.domain : 'GDELT',
      ...(typeof item.url === 'string' ? { url: item.url } : {}),
      publishedAt: parseGdeltDate(item.seendate),
    }));
    const items = rankNewsItems(candidates, MAX_NEWS_ITEMS, { nowMs });
    if (items.length > 0) {
      factSheet.news = items.map((item) => ({
        title: item.title,
        source: item.source,
        publishedAt: item.publishedAt,
        ...(item.url ? { url: item.url } : {}),
        relevance: item.relevance,
      }));
      factSheet.sources.push({
        id: 1,
        name: 'GDELT DOC 2.0 (artlist)',
        asOf: gdeltRes.envelope.asOf,
        fetchedAt: gdeltRes.envelope.fetchedAt,
        freshness: gdeltRes.envelope.freshness,
        quality: gdeltRes.envelope.quality,
      });
      factSheet.limitations.push({
        code: 'NEWS_AGGREGATION',
        text: `${factSheet.news.length} berita terbaru dari agregator GDELT (bukan sumber resmi).`,
      });
      buildNewsLimitations(factSheet, items, nowMs);
      return {
        data: factSheet,
        source: 'news-intelligence',
        asOf: gdeltRes.envelope.asOf,
        fetchedAt: gdeltRes.envelope.fetchedAt,
        freshness: gdeltRes.envelope.freshness,
        quality: gdeltRes.envelope.quality,
      };
    }
  }

  // Semua provider gagal / tidak ada hasil
  if (googleRes.envelope.note) {
    factSheet.failedProviders.push('googlenews:news');
  }
  if (gdeltRes.envelope.note) {
    factSheet.failedProviders.push('gdelt:news');
  }
  factSheet.limitations.push({
    code: 'NEWS_NO_RESULTS',
    text: `Tidak ada berita untuk "${normalized}".`,
  });

  return {
    data: factSheet,
    source: 'news-intelligence',
    asOf: nowIso(),
    fetchedAt: nowIso(),
    freshness: 'stale',
    quality: ['unofficial'],
  };
}

// ---------- Google News RSS parsing (dependency-free, workers-safe) ----------

function tagValue(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`);
  const m = re.exec(block);
  return m ? decodeXmlEntities(m[1] ?? '') : '';
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&#(\d{1,7});/g, (_m, code: string) => {
      const n = Number(code);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    })
    .replace(/&#x([0-9a-f]{1,6});/gi, (_m, code: string) => {
      const n = Number.parseInt(code, 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : ' ';
    })
    .replace(/&amp;/g, '&');
}

function parseRfc822Date(value: string): string {
  const t = Date.parse(value);
  return Number.isNaN(t) ? nowIso() : new Date(t).toISOString();
}

/** Parse item dari RSS Google News. Batas `limit` item. Judul/URL disanitasi. */
export function parseGoogleNewsRss(xml: string, limit = 5): GoogleNewsItem[] {
  if (typeof xml !== 'string' || !xml) return [];
  const items: GoogleNewsItem[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null) {
    if (items.length >= limit) break;
    const block = m[1] ?? '';
    const rawTitle = tagValue(block, 'title');
    const link = tagValue(block, 'link');
    const pubDate = tagValue(block, 'pubDate');
    const rawSource = tagValue(block, 'source').trim();
    const sourceTag = rawSource ? sanitizeSource(rawSource) : 'Google News';
    let title = sanitizeNewsTitle(rawTitle);
    if (!title) continue;
    if (rawSource) {
      const suffix = ` - ${sourceTag}`;
      if (title.toLowerCase().endsWith(suffix.toLowerCase())) {
        title = title.slice(0, title.length - suffix.length).trim();
      }
    }
    if (!title) continue;
    const url = sanitizeNewsUrl(link);
    items.push({
      title,
      source: sourceTag,
      ...(url ? { url } : {}),
      publishedAt: pubDate ? parseRfc822Date(pubDate) : nowIso(),
    });
  }
  return items;
}

/** GDELT `seendate` format: 20261215T120000Z */
function parseGdeltDate(value: unknown): string {
  if (typeof value !== 'string') return nowIso();
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/.exec(value);
  if (!m) {
    const parsed = Date.parse(value);
    return Number.isNaN(parsed) ? nowIso() : new Date(parsed).toISOString();
  }
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? nowIso() : new Date(parsed).toISOString();
}
