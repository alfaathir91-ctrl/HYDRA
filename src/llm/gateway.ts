import type { LlmRequest, LlmResult } from '../types';
import type { Env } from '../types';

export interface LlmGateway {
  route(task: 'intent' | 'synthesis' | 'repair'): ModelRoute;
  complete(route: ModelRoute, req: LlmRequest): Promise<LlmResult>;
}

export interface ModelRoute {
  model: string;
  provider: 'gemini' | 'groq';
}

export interface GatewayOptions {
  timeoutMs?: number;
}

export class GeminiGateway implements LlmGateway {
  private readonly timeoutMs: number;
  constructor(
    public readonly apiKey: string,
    public readonly model: string = 'gemini-flash-lite-latest',
    opts: GatewayOptions = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? 3500;
  }

  route(_task: 'intent' | 'synthesis' | 'repair'): ModelRoute {
    return { model: this.model, provider: 'gemini' };
  }

  async complete(route: ModelRoute, req: LlmRequest): Promise<LlmResult> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${route.model}:generateContent`;
    const systemParts = req.messages
      .filter((m) => m.role === 'system')
      .map((m) => ({ text: m.content }));
    const contents = req.messages
      .filter((m) => m.role !== 'system')
      .map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      }));
    const payload = {
      contents,
      ...(systemParts.length > 0 ? { systemInstruction: { parts: systemParts } } : {}),
      generationConfig: {
        ...(req.maxTokens !== undefined ? { maxOutputTokens: req.maxTokens } : {}),
        temperature: req.temperature ?? 0.7,
        ...(req.json ? { responseMimeType: 'application/json' } : {}),
      },
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': this.apiKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Gemini ${res.status}: ${txt.slice(0, 300)}`);
    }

    const data = (await res.json()) as any;
    const parts: any[] = data.candidates?.[0]?.content?.parts ?? [];
    const text = parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('');
    if (!text.trim()) throw new Error('Gemini empty response');

    return {
      text,
      usage: {
        promptTokens: data.usageMetadata?.promptTokenCount ?? 0,
        completionTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
        totalTokens: data.usageMetadata?.totalTokenCount ?? 0,
      },
      model: data.modelVersion ?? route.model,
    };
  }
}

export class GroqGateway implements LlmGateway {
  private readonly timeoutMs: number;
  private readonly reasoningEffort: 'low' | 'medium' | 'high';

  constructor(
    public readonly apiKey: string,
    public readonly model: string = 'openai/gpt-oss-20b',
    opts: GatewayOptions & { reasoningEffort?: 'low' | 'medium' | 'high' } = {},
  ) {
    this.timeoutMs = opts.timeoutMs ?? 3500;
    this.reasoningEffort = opts.reasoningEffort ?? 'low';
  }

  route(_task: 'intent' | 'synthesis' | 'repair'): ModelRoute {
    return { model: this.model, provider: 'groq' };
  }

  async complete(route: ModelRoute, req: LlmRequest): Promise<LlmResult> {
    const url = 'https://api.groq.com/openai/v1/chat/completions';
    const payload: Record<string, unknown> = {
      model: route.model,
      messages: req.messages,
      max_tokens: req.maxTokens ?? 512,
      temperature: req.temperature ?? 0.7,
    };
    // gpt-oss di Groq mendukung reasoning_effort; "low" memangkas waktu jawab.
    if (route.model.includes('gpt-oss')) payload.reasoning_effort = this.reasoningEffort;
    if (req.json && route.model.includes('gpt-oss')) {
      payload.response_format = { type: 'json_object' };
    }
    const doFetch = (bodyPayload: Record<string, unknown>) =>
      fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(bodyPayload),
        signal: AbortSignal.timeout(this.timeoutMs),
      });

    let res = await doFetch(payload);
    if (!res.ok) {
      const txt = await res.text();
      // Groq kadang menolak JSON mode gpt-oss dengan 400 json_validate_failed
      // meski output model sebenarnya dapat diparsing. Coba sekali tanpa
      // response_format; parser kita sudah menerima JSON di dalam teks.
      const canRetryAsText =
        req.json &&
        route.model.includes('gpt-oss') &&
        res.status === 400 &&
        /Failed to validate JSON|json_validate_failed/i.test(txt);
      if (!canRetryAsText) {
        throw new Error(`Groq ${res.status}: ${txt.slice(0, 300)}`);
      }
      const textPayload = { ...payload };
      delete textPayload.response_format;
      res = await doFetch(textPayload);
      if (!res.ok) {
        const retryText = await res.text();
        throw new Error(`Groq ${res.status}: ${retryText.slice(0, 300)}`);
      }
    }
    const data = (await res.json()) as any;
    const text = data.choices?.[0]?.message?.content ?? '';
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('Groq empty response');
    }
    return {
      text,
      usage: data.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      model: data.model ?? route.model,
    };
  }
}

/** Factory untuk Workers: baca kredensial dari binding Env. */
export function createLlmGatewayFromEnv(env: Env): LlmGateway | undefined {
  if (env.GROQ_API_KEY) return new GroqGateway(env.GROQ_API_KEY, env.GROQ_MODEL ?? 'openai/gpt-oss-20b');
  if (env.GEMINI_API_KEY) return new GeminiGateway(env.GEMINI_API_KEY, env.GEMINI_MODEL ?? 'gemini-flash-lite-latest');
  return undefined;
}
