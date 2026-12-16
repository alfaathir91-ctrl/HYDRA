import { describe, expect, it } from 'vitest';
import { parseGoogleNewsRss } from '../src/skills/news-intelligence';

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
});
