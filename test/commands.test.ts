import { describe, expect, it } from 'vitest';
import { parseCommand } from '../src/router/commands';

describe('parseCommand', () => {
  it('parses research with arguments', () => {
    const parsed = parseCommand('/research BBCA.JK');
    expect(parsed).toMatchObject({ name: 'research', raw: 'research', args: 'BBCA.JK' });
  });

  it('parses news with arguments', () => {
    const parsed = parseCommand('/news perbankan');
    expect(parsed).toMatchObject({ name: 'news', raw: 'news', args: 'perbankan' });
  });

  it('parses discuss with question', () => {
    const parsed = parseCommand('/discuss di kondisi market koin apa yang naik');
    expect(parsed).toMatchObject({ name: 'discuss', raw: 'discuss', args: 'di kondisi market koin apa yang naik' });
  });

  it('strips @bot mention and keeps args', () => {
    const parsed = parseCommand('/research@hydra_trade_with_bot BTC');
    expect(parsed).toMatchObject({ name: 'research', args: 'BTC' });
  });

  it('returns unknown for unregistered commands', () => {
    expect(parseCommand('/foo bar')).toMatchObject({ name: 'unknown', raw: 'foo', args: 'bar' });
  });

  it('returns null for plain text', () => {
    expect(parseCommand('halo')).toBeNull();
  });
});
