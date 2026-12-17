import { afterEach, describe, expect, it, vi } from 'vitest';
import { GroqGateway } from '../src/llm/gateway';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GroqGateway JSON fallback', () => {
  it('retries once without response_format when Groq rejects JSON mode', async () => {
    const bodies: string[] = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(String(init?.body ?? ''));
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            error: { message: 'Failed to validate JSON. Please adjust your prompt.' },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"answer":"ok","facts":[]}' } }],
          usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
          model: 'openai/gpt-oss-20b',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const gateway = new GroqGateway('test-key', 'openai/gpt-oss-20b', { timeoutMs: 1000 });
    const result = await gateway.complete(gateway.route('synthesis'), {
      messages: [{ role: 'user', content: 'jawab JSON' }],
      json: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(bodies[0]).toContain('"response_format"');
    expect(bodies[1]).not.toContain('"response_format"');
    expect(result.text).toBe('{"answer":"ok","facts":[]}');
  });

  it('does not retry ordinary Groq errors', async () => {
    const fetchMock = vi.fn(async () =>
      new Response('unauthorized', { status: 401 }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const gateway = new GroqGateway('test-key', 'openai/gpt-oss-20b', { timeoutMs: 1000 });
    await expect(
      gateway.complete(gateway.route('synthesis'), {
        messages: [{ role: 'user', content: 'hi' }],
        json: true,
      }),
    ).rejects.toThrow('Groq 401');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws on empty content so the next provider can be tried', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '' } }],
            usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      ),
    );
    const gateway = new GroqGateway('test-key', 'openai/gpt-oss-20b', { timeoutMs: 1000 });
    await expect(
      gateway.complete(gateway.route('synthesis'), {
        messages: [{ role: 'user', content: 'hi' }],
        json: true,
      }),
    ).rejects.toThrow('Groq empty response');
  });
});
