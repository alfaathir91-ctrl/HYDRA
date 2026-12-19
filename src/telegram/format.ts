const HTML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
};

/** Escape untrusted text for Telegram HTML parse mode. */
export function escapeHtml(input: string): string {
  return input.replace(/[&<>]/g, (ch) => HTML_ESCAPES[ch] ?? ch);
}

/**
 * Ubah teks HTML Telegram menjadi teks biasa. Dipakai sebagai fallback saat
 * Telegram menolak parse_mode HTML, supaya pesan tetap sampai (tanpa format).
 */
export function htmlToPlainText(input: string): string {
  return input
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|blockquote)>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export const TELEGRAM_MESSAGE_LIMIT = 4096;

/**
 * Split a message into chunks <= limit, preferring paragraph and line
 * boundaries. Never splits in the middle of a surrogate pair.
 */
export function chunkMessage(text: string, limit: number = TELEGRAM_MESSAGE_LIMIT): string[] {
  if (limit <= 0) throw new Error('limit must be positive');
  if (text.length <= limit) return [text];

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf('\n\n', limit);
    if (cut < limit * 0.5) cut = remaining.lastIndexOf('\n', limit);
    if (cut < limit * 0.5) cut = remaining.lastIndexOf(' ', limit);
    if (cut <= 0) cut = limit;
    // avoid splitting a surrogate pair
    const code = remaining.charCodeAt(cut - 1);
    if (code >= 0xd800 && code <= 0xdbff) cut -= 1;

    chunks.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining.length > 0) chunks.push(remaining);
  return chunks;
}
