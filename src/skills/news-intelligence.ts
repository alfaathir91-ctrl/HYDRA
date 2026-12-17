import type { FactSheet, DataEnvelope, SourceRef } from '../types';
import { nowIso } from '../lib/time';
import { fetchProvider } from '../providers/http';
import type { Env } from '../types';

export interface GoogleNewsItem {
  title: string;
  source: string;
  url?: string;
  publishedAt: string;
}

interface GdeltArticle {
  title?: string;
  domain?: string;
  url?: string;
  seendate?: string;
}

/**
 * Skill: news-intelligence
 * Berita terbaru via Google News RSS (primary) dengan fallback GDELT DOC 2.0 (artlist).
 * Topik bebas: /news perbankan, /news saham di amerika, dll.
 */
export async function runNewsIntelligence(
  env: Env,
  query: string,
): Promise<DataEnvelope<FactSheet>> {
  const normalized = query.trim().toLowerCase();
  if (normalized.length < 2) {
    throw new Error('QUERY_TOO_SHORT: minimal 2 karakter untuk query berita.');
  }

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

  // 1) Google News RSS
  const googleRes = await fetchProvider<any>(
    'googlenews',
    'news',
    { symbol: normalized, assetClass: 'stock', param: normalized, cacheTtlSeconds: 600 },
    { env },
  );
  if (!googleRes.envelope.note) {
    const xml = googleRes.envelope.data as string;
    const items = parseGoogleNewsRss(xml, 5);
    if (items.length > 0) {
      factSheet.news = items.map((item, i) => ({
        title: item.title,
        source: item.source,
        publishedAt: item.publishedAt,
        url: item.url,
        relevance: 5 - i,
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
    if (articles.length > 0) {
      factSheet.news = articles.slice(0, 5).map((item, i) => ({
        title: typeof item.title === 'string' ? item.title : 'Tanpa judul',
        source: typeof item.domain === 'string' ? item.domain : 'GDELT',
        publishedAt: parseGdeltDate(item.seendate),
        url: typeof item.url === 'string' ? item.url : undefined,
        relevance: 5 - i,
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
    .replace(/&amp;/g, '&');
}

function parseRfc822Date(value: string): string {
  const t = Date.parse(value);
  return Number.isNaN(t) ? nowIso() : new Date(t).toISOString();
}

/** Parse sedatan item dari RSS Google News. Batas `limit` item. */
export function parseGoogleNewsRss(xml: string, limit = 5): GoogleNewsItem[] {
  const items: GoogleNewsItem[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(xml)) !== null) {
    if (items.length >= limit) break;
    const block = m[1] ?? '';
    const rawTitle = tagValue(block, 'title').trim();
    if (!rawTitle) continue;
    const link = tagValue(block, 'link').trim();
    const pubDate = tagValue(block, 'pubDate').trim();
    const sourceTag = tagValue(block, 'source').trim();
    let title = rawTitle;
    if (sourceTag) {
      const suffix = ` - ${sourceTag}`;
      if (title.endsWith(suffix)) {
        title = title.slice(0, title.length - suffix.length);
      }
    }
    title = title.trim();
    if (!title) continue;
    items.push({
      title,
      source: sourceTag || 'Google News',
      url: link || undefined,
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
  return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
}
