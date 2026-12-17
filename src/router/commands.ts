import type { Role } from '../types';
import type { Permission } from '../auth/permissions';
import type { DbUser } from '../db/repositories/users';
import { escapeHtml } from '../telegram/format';

export type CommandName =
  | 'start'
  | 'help'
  | 'whoami'
  | 'research'
  | 'news'
  | 'ta'
  | 'discuss'
  | 'deep'
  | 'status'
  | 'unknown';

export interface ParsedCommand {
  name: CommandName;
  raw: string;
  args: string;
}

export function parseCommand(text: string): ParsedCommand | null {
  const trimmed = text.trim();
  if (!trimmed.startsWith('/')) return null;
  const [head, ...rest] = trimmed.split(/\s+/);
  const raw = (head ?? '').slice(1).split('@')[0]?.toLowerCase() ?? '';
  const args = rest.join(' ').trim();

  switch (raw) {
    case 'start':
      return { name: 'start', raw, args };
    case 'help':
      return { name: 'help', raw, args };
    case 'whoami':
      return { name: 'whoami', raw, args };
    case 'research':
      return { name: 'research', raw, args };
    case 'news':
      return { name: 'news', raw, args };
    case 'ta':
      return { name: 'ta', raw, args };
    case 'discuss':
      return { name: 'discuss', raw, args };
    case 'deep':
      return { name: 'deep', raw, args };
    case 'status':
      return { name: 'status', raw, args };
    default:
      return { name: 'unknown', raw, args };
  }
}

export function startText(displayName: string): string {
  return [
    `Halo ${escapeHtml(displayName)} 👋`,
    '',
    'Saya <b>HYDRA</b>, asisten riset keuangan privat untuk saham (IDX & global), forex, reksa dana, komoditas, indeks, dan kripto.',
    '',
    'Yang bisa saya lakukan:',
    '• Ringkasan harga, indikator teknikal, dan berita',
    '• Menjelaskan angka dan asumsinya',
    '• Menunjukkan sumber dan waktu data',
    '',
    'Yang tidak saya lakukan: memberi rekomendasi beli/jual, mengeksekusi order, atau mengelola wallet.',
    '',
    'Ketik /help untuk daftar perintah.',
    'Format umum: /research <aset>, /news <topik>, /ta <aset>. Contoh: /research kaspa, /research USDIDR, /research AAPL, /news saham di amerika, /ta BBCA.JK',
  ].join('\n');
}

export function helpText(role: Role): string {
  const lines = [
    '<b>Perintah</b>',
    '/start — sapaan dan kemampuan',
    '/help — bantuan',
    '/whoami — ID, peran, dan izin Anda',
    '/research &lt;aset&gt; — riset aset apa pun. Contoh: /research BBCA.JK, /research kaspa, /research USDIDR, /research AAPL',
    '/news &lt;topik&gt; — berita topik apa pun. Contoh: /news saham di amerika',
    '/ta &lt;aset&gt; — analisis teknikal aset apa pun. Contoh: /ta BBCA.JK, /ta kaspa',
    '/discuss &lt;pertanyaan&gt; — diskusi cepat berbasis data, mis. /discuss di kondisi market koin apa yang naik',
    '/deep &lt;pertanyaan&gt; — analisis mendalam (async, beberapa detik), mis. /deep prospek BBCA jangka menengah',
    '/status — status model, cache, dan sistem (owner)',
  ];
  lines.push('', 'Format umum: /research <aset>, /news <topik>, /ta <aset>. Bisa mengetik simbol/ticker apa pun tanpa batas daftar.');
  lines.push('', 'Batas: riset informasi, bukan nasihat keuangan.');
  return lines.join('\n');
}

export function whoamiText(user: DbUser, permissions: readonly Permission[]): string {
  const perms = user.role === 'owner' ? 'semua (owner)' : permissions.join(', ') || '-';
  return [
    '<b>Identitas</b>',
    `Telegram ID: <code>${user.telegram_id}</code>`,
    `Peran: ${user.role}`,
    `Status: ${user.status}`,
    `Izin: ${escapeHtml(perms)}`,
  ].join('\n');
}
