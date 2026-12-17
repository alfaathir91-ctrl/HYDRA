import { describe, expect, it } from 'vitest';
import type { Env, LlmRequest, LlmResult } from '../src/types';
import type { LlmGateway, ModelRoute } from '../src/llm/gateway';
import type { DiscussFactSheet } from '../src/skills/discuss-grounding';
import { runDiscuss } from '../src/discuss/engine';
import { createMemoryD1 } from './helpers/sqlite-d1';

const sheet: DiscussFactSheet = {
  version: 2,
  topic: 'Kondisi market kripto (50 koin teratas)',
  intentKind: 'crypto_market',
  asOf: '2026-12-17T04:00:00.000Z',
  generatedAt: '2026-12-17T04:00:00.000Z',
  facts: [
    { id: 'F1', label: 'gain', text: 'SOL (Solana) termasuk perubahan 24 jam teratas di antara 50 koin teratas: harga $123,45, perubahan 24 jam +5,67%.', numerics: [123.45, 5.67] },
    { id: 'F2', label: 'gain', text: 'BTC (Bitcoin) termasuk perubahan 24 jam teratas di antara 50 koin teratas: harga $45.051,23, perubahan 24 jam +1,25%.', numerics: [45051.23, 1.25] },
    { id: 'F3', label: 'breadth', text: 'Dari 50 koin teratas, 30 koin mencatat perubahan 24 jam positif dan 20 koin negatif.', numerics: [50, 30, 20, 24] },
  ],
  sources: ['CoinPaprika (tickers 50 koin teratas, tidak resmi)'],
  limitations: ['Hanya mencakup 50 koin teratas menurut kapitalisasi pasar CoinPaprika.'],
};

const VALID_ANSWER =
  'Dalam 24 jam terakhir, SOL memimpin kenaikan di antara 50 koin teratas dengan +5,67% [F1]. BTC juga positif +1,25% [F2], dengan 30 koin naik dan 20 koin turun [F3].';

function fakeGateway(
  responses: Array<{ text: string } | Error>,
  onCall?: (req: LlmRequest, callIndex: number) => void,
): LlmGateway & { calls: number } {
  let i = 0;
  const gateway = {
    calls: 0,
    route(): ModelRoute {
      return { model: 'eval-model', provider: 'groq' };
    },
    async complete(_route: ModelRoute, req: LlmRequest): Promise<LlmResult> {
      onCall?.(req, i);
      const item = responses[Math.min(i, responses.length - 1)]!;
      i += 1;
      gateway.calls += 1;
      if (item instanceof Error) throw item;
      return {
        text: item.text,
        usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
        model: 'eval-model',
      };
    },
  };
  return gateway;
}

const env = {} as Env;

describe('golden eval: /discuss grounding, validation, repair, fallback', () => {
  it('accepts a grounded, cited, compliant JSON answer', async () => {
    const gateway = fakeGateway([
      { text: JSON.stringify({ answer: VALID_ANSWER, facts: ['F1', 'F2', 'F3'] }) },
    ]);
    const result = await runDiscuss(env, 'koin apa yang naik hari ini?', {
      factSheet: sheet,
      gateways: [gateway],
    });
    expect(result.meta.source).toBe('llm');
    expect(result.meta.attempts).toBe(1);
    expect(result.meta.factIds).toEqual(['F1', 'F2', 'F3']);
    expect(gateway.calls).toBe(1);
    expect(result.text).toContain('SOL memimpin kenaikan');
    expect(result.text).toContain('Batas: riset informasi, bukan nasihat keuangan.');
    expect(result.text).toMatch(/🕒 .*17 Des 2026/);
  });

  it('repairs an untraced number on the second attempt with a repair hint', async () => {
    const reqs: LlmRequest[] = [];
    const gateway = fakeGateway(
      [
        { text: JSON.stringify({ answer: 'SOL melonjak 99% dalam sehari [F1].', facts: ['F1'] }) },
        { text: JSON.stringify({ answer: VALID_ANSWER, facts: ['F1', 'F2', 'F3'] }) },
      ],
      (req) => reqs.push(req),
    );
    const result = await runDiscuss(env, 'koin apa yang naik?', {
      factSheet: sheet,
      gateways: [gateway],
    });
    expect(result.meta.source).toBe('llm');
    expect(result.meta.attempts).toBe(2);
    expect(gateway.calls).toBe(2);
    expect(reqs).toHaveLength(2);
    expect(reqs[0]!.messages[1]!.content).not.toContain('PERBAIKAN');
    expect(reqs[1]!.messages[1]!.content).toContain('PERBAIKAN');
    expect(reqs[1]!.messages[1]!.content).toContain('UNTRACED_NUMBER');
    expect(result.text).not.toContain('99%');
  });

  it('falls back to deterministic template after two unknown-citation failures', async () => {
    const gateway = fakeGateway([
      { text: JSON.stringify({ answer: 'SOL naik +5,67% [F9].', facts: ['F9'] }) },
      { text: JSON.stringify({ answer: 'SOL naik +5,67% [F9].', facts: ['F9'] }) },
    ]);
    const result = await runDiscuss(env, 'koin apa yang naik?', {
      factSheet: sheet,
      gateways: [gateway],
    });
    expect(result.meta.source).toBe('fallback');
    expect(result.meta.attempts).toBe(2);
    expect(result.meta.validationCodes).toContain('INVALID_CITATION');
    expect(gateway.calls).toBe(2);
    expect(result.text).toContain('ringkasan otomatis');
    expect(result.text).toContain('[F1]');
    expect(result.text).not.toContain('[F9]');
    expect(result.text).toContain('Batas: riset informasi, bukan nasihat keuangan.');
    expect(result.text).toMatch(/🕒 .*17 Des 2026/);
  });

  it('rejects buy/sell recommendations via banned phrase validation and falls back', async () => {
    const gateway = fakeGateway([
      { text: JSON.stringify({ answer: 'Sebaiknya beli SOL sekarang juga [F1].', facts: ['F1'] }) },
      { text: JSON.stringify({ answer: 'Sebaiknya beli SOL sekarang juga [F1].', facts: ['F1'] }) },
    ]);
    const result = await runDiscuss(env, 'koin apa yang naik?', {
      factSheet: sheet,
      gateways: [gateway],
    });
    expect(result.meta.source).toBe('fallback');
    expect(result.meta.validationCodes).toContain('BANNED_PHRASE');
    expect(result.text).not.toContain('Sebaiknya beli');
    expect(result.text).toContain('ringkasan otomatis');
    expect(result.text).toContain('Batas: riset informasi, bukan nasihat keuangan.');
  });

  it('recovers from invalid JSON once and falls back after repeated invalid JSON', async () => {
    const repair = fakeGateway([
      { text: 'maaf bukan json' },
      { text: JSON.stringify({ answer: VALID_ANSWER, facts: ['F1', 'F2', 'F3'] }) },
    ]);
    const ok = await runDiscuss(env, 'koin apa yang naik?', {
      factSheet: sheet,
      gateways: [repair],
    });
    expect(ok.meta.source).toBe('llm');
    expect(ok.meta.attempts).toBe(2);

    const broken = fakeGateway([{ text: 'maaf bukan json' }]);
    const failed = await runDiscuss(env, 'koin apa yang naik?', {
      factSheet: sheet,
      gateways: [broken],
    });
    expect(failed.meta.source).toBe('fallback');
    expect(failed.meta.validationCodes?.[0]).toContain('INVALID_JSON');
    expect(failed.text).toContain('ringkasan otomatis');
    expect(failed.text).toContain('Batas: riset informasi, bukan nasihat keuangan.');
  });

  it('respects the global daily LLM cap before calling any gateway', async () => {
    const { db } = createMemoryD1();
    await db
      .prepare("INSERT INTO usage_daily (day, user_id, kind, count) VALUES (?1, 'global', 'llm_call', 2)")
      .bind(new Date().toISOString().slice(0, 10))
      .run();
    const gateway = fakeGateway([{ text: JSON.stringify({ answer: VALID_ANSWER, facts: ['F1'] }) }]);
    const result = await runDiscuss({ DB: db } as unknown as Env, 'koin apa yang naik?', {
      factSheet: sheet,
      gateways: [gateway],
      globalDailyCap: 2,
    });
    expect(gateway.calls).toBe(0);
    expect(result.meta.source).toBe('fallback');
    expect(result.meta.globalCapReached).toBe(true);
    expect(result.meta.lastError).toBe('LLM_GLOBAL_CAP');
    expect(result.text).toContain('ringkasan otomatis');
    expect(result.text).toContain('Batas: riset informasi, bukan nasihat keuangan.');
  });

  it('returns deterministic template without LLM when no gateway is configured', async () => {
    const result = await runDiscuss(env, 'koin apa yang naik?', {
      factSheet: sheet,
      gateways: [],
    });
    expect(result.meta.source).toBe('no_llm');
    expect(result.meta.attempts).toBe(0);
    expect(result.text).toContain('ringkasan otomatis');
    expect(result.text).toContain('Batas: riset informasi, bukan nasihat keuangan.');
    expect(result.text).toMatch(/🕒 .*17 Des 2026/);
  });
});
