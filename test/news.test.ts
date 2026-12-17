import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/types';
import {
  parseGoogleNewsRss,
  rankNewsItems,
  runNewsIntelligence,
  sanitizeNewsTitle,
  sanitizeNewsUrl,
} from '../src/skills/news-intelligence';

afterEach(() => {
  vi.unstubAllGlobals();
});

const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
<channel>
<item>
<title>Pengaruh Suku Bunga The Fed terhadap Saham Amerika - Ajaib</title>
<link>https://news.google.com/rss/articles/ABC123</link>
<source url="https://example.com">Ajaib</source>
<pubDate>Wed, 16 Dec 2026 08:03:45 GMT</pubDate>
</item>
<item>
<title>BBCA naik setelah laporan keuangan - Kontribusi</title>
<link>https://news.google.com/rss/articles/DEF456</link>
<pubDate>Thu, 17 Dec 2026 09:00:00 GMT</pubDate>
</item>
</channel>
</rss>`;

describe('parseGoogleNewsRss', () => {
  it('extracts title, source, url and publishedAt; strips " - Source" from title', () => {
    const items = parseGoogleNewsRss(xml, 5);
    expect(items).toHaveLength(2);
    expect(items[0]?.title).toBe('Pengaruh Suku Bunga The Fed terhadap Saham Amerika');
    expect(items[0]?.source).toBe('Ajaib');
    expect(items[0]?.url).toBe('https://news.google.com/rss/articles/ABC123');
    expect(items[0]?.publishedAt).toBe(new Date('2026-12-16T08:03:45Z').toISOString());
    expect(items[1]?.source).toBe('Google News');
    expect(items[1]?.url).toBe('https://news.google.com/rss/articles/DEF456');
  });

  it('respects limit', () => {
    const items = parseGoogleNewsRss(xml, 1);
    expect(items).toHaveLength(1);
  });

  it('sanitizes HTML/control characters in titles and rejects unsafe URLs', () => {
    const dirty = `<rss><channel><item>
      <title><![CDATA[<b>Harga</b> saham\u202E naik &amp; turun\u200B]]> - Media</title>
      <link>javascript:alert(1)</link>
      <source url="https://example.com">Media</source>
      <pubDate>Wed, 16 Dec 2026 08:03:45 GMT</pubDate>
    </item></channel></rss>`;
    const items = parseGoogleNewsRss(dirty, 5);
    expect(items).toHaveLength(1);
    expect(items[0]?.title).toBe('Harga saham naik & turun');
    expect(items[0]?.url).toBeUndefined();
    expect(items[0]?.source).toBe('Media');
  });
});

describe('news hardening', () => {
  it('sanitizes titles and URLs', () => {
    expect(sanitizeNewsTitle('  <i>Judul</i>\u0000   <script>x</script>  ')).toBe('Judul x');
    expect(sanitizeNewsTitle('a'.repeat(300))).toHaveLength(200);
    expect(sanitizeNewsTitle(123)).toBe('');

    expect(sanitizeNewsUrl('https://example.com/berita/1?utm_source=x&id=7#bagian')).toBe(
      'https://example.com/berita/1?id=7',
    );
    expect(sanitizeNewsUrl('http://example.com/a')).toBe('http://example.com/a');
    expect(sanitizeNewsUrl('javascript:alert(1)')).toBeUndefined();
    expect(sanitizeNewsUrl('data:text/html,<h1>x</h1>')).toBeUndefined();
    expect(sanitizeNewsUrl('https://user:pass@example.com/a')).toBeUndefined();
    expect(sanitizeNewsUrl('https://localhost/a')).toBeUndefined();
    expect(sanitizeNewsUrl(`https://example.com/${'a'.repeat(600)}`)).toBeUndefined();
    expect(sanitizeNewsUrl(undefined)).toBeUndefined();
  });

  it('dedupes by title/URL, sorts by recency, and diversifies sources while filling quota', () => {
    const nowMs = Date.parse('2026-12-17T12:00:00.000Z');
    const items = rankNewsItems(
      [
        { title: 'Berita A', source: 'Media A', url: 'https://a.example/1?utm_source=x', publishedAt: '2026-12-16T10:00:00.000Z' },
        { title: 'Berita A', source: 'Media B', url: 'https://b.example/9', publishedAt: '2026-12-17T11:00:00.000Z' }, // duplikat judul
        { title: 'Berita B', source: 'Media B', url: 'https://a.example/1', publishedAt: '2026-12-17T10:00:00.000Z' }, // duplikat URL
        { title: 'Berita C', source: 'Media B', url: 'https://b.example/2', publishedAt: '2026-12-17T09:00:00.000Z' },
        { title: 'Berita D', source: 'Media B', url: 'https://b.example/3', publishedAt: '2026-12-17T08:00:00.000Z' },
        { title: 'Berita E', source: 'Media B', url: 'https://b.example/4', publishedAt: '2026-12-17T07:00:00.000Z' },
        { title: 'Berita F', source: 'Media C', url: 'https://c.example/5', publishedAt: '2026-12-17T06:00:00.000Z' },
        { title: 'Berita G', source: 'Media D', url: 'https://d.example/6', publishedAt: 'invalid-date' },
      ],
      5,
      { nowMs, maxPerSource: 2 },
    );
    expect(items.map((i) => i.title)).toEqual(['Berita C', 'Berita D', 'Berita E', 'Berita F', 'Berita A']);
    expect(items.map((i) => i.relevance)).toEqual([5, 4, 3, 2, 1]);
    expect(items[4]?.url).toBe('https://a.example/1');
    expect(rankNewsItems([], 5)).toEqual([]);
  });

  it('shows provider name on runNewsIntelligence', async () => {
    const fetchMock = vi.fn(async () => new Response('<rss></rss>', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await runNewsIntelligence({} as Env, 'topik');
    expect(result.data.news).toEqual([]);
    expect(result.data.limitations.map((l) => l.code)).toContain('NEWS_NO_RESULTS');
    expect(result.freshness).toBe('stale');
  });

  it('runNewsIntelligence returns ranked deduped items from Google News RSS', async () => {
    const rss = `<rss><channel>
      <item><title>Topik lama - Media A</title><link>https://news.google.com/rss/articles/OLD</link><source>Media A</source><pubDate>Wed, 16 Dec 2026 01:00:00 GMT</pubDate></item>
      <item><title>Topik baru - Media A</title><link>https://news.google.com/rss/articles/NEW</link><source>Media A</source><pubDate>Thu, 17 Dec 2026 09:00:00 GMT</pubDate></item>
      <item><title>Topik baru - Media B</title><link>https://news.google.com/rss/articles/DUP</link><source>Media B</source><pubDate>Thu, 17 Dec 2026 08:00:00 GMT</pubDate></item>
    </channel></rss>`;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(rss, { status: 200, headers: { 'content-type': 'application/rss+xml' } }),
      ),
    );
    const result = await runNewsIntelligence({} as Env, 'saham');
    expect(result.data.news?.map((n) => n.title)).toEqual(['Topik baru', 'Topik lama']);
    expect(result.data.news?.map((n) => n.source)).toEqual(['Media A', 'Media A']);
    expect(result.data.sources[0]?.name).toContain('Google News RSS');
    expect(result.data.limitations.map((l) => l.code)).toContain('NEWS_AGGREGATION');
  });
});
