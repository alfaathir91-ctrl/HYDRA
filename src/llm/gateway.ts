import type { FactSheet, LlmRequest, LlmResult } from '../types';
import type { Env } from '../types';
import { nowIso } from '../lib/time';

export interface LlmGateway {
  route(task: 'intent' | 'synthesis' | 'repair'): ModelRoute;
  complete(route: ModelRoute, req: LlmRequest): Promise<LlmResult>;
}

export interface ModelRoute {
  model: string;
  provider: 'openrouter' | 'gemini' | 'groq';
}

export class OpenRouterGateway implements LlmGateway {
  constructor(
    public readonly apiKey: string,
    public readonly intentModel: string = 'openrouter/auto',
    public readonly synthModel: string = 'openrouter/auto',
  ) {}

  route(task: 'intent' | 'synthesis' | 'repair'): ModelRoute {
    const modelMap: Record<'intent' | 'synthesis' | 'repair', string> = {
      intent: this.intentModel,
      synthesis: this.synthModel,
      repair: this.synthModel,
    };
    return { model: modelMap[task], provider: 'openrouter' };
  }

  async complete(route: ModelRoute, req: LlmRequest): Promise<LlmResult> {
    const url = 'https://openrouter.ai/api/v1/chat/completions';
    const payload = {
      model: route.model,
      messages: req.messages,
      max_tokens: req.maxTokens,
      temperature: req.temperature ?? 0.7,
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`OpenRouter ${res.status}: ${txt}`);
    }

    const data = (await res.json()) as {
      choices: Array<{ message: { content: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
      model?: string;
    };
    const content = data.choices[0]?.message?.content ?? '';
    const fullModel = data.model ?? route.model;

    return {
      text: content,
      usage: {
        promptTokens: data.usage?.prompt_tokens ?? 0,
        completionTokens: data.usage?.completion_tokens ?? 0,
        totalTokens: data.usage?.total_tokens ?? 0,
      },
      model: fullModel,
    };
  }
}

export class GeminiGateway implements LlmGateway {
  constructor(public readonly apiKey: string) {}

  route(task: 'intent' | 'synthesis' | 'repair'): ModelRoute {
    return { model: 'gemini-1.5-flash', provider: 'gemini' };
  }

  async complete(route: ModelRoute, req: LlmRequest): Promise<LlmResult> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${route.model}:generateContent?key=${this.apiKey}`;
    const payload = {
      contents: req.messages.map((m) => ({ role: m.role, parts: [{ text: m.content }] })),
      generationConfig: {
        maxOutputTokens: req.maxTokens,
        temperature: req.temperature ?? 0.7,
      },
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Gemini ${res.status}: ${txt}`);
    }

    const data = (await res.json()) as any;
    const text =
      data.candidates?.[0]?.content?.parts?.[0]?.text ??
      data.candidates?.[0]?.content?.parts?.[0]?.text ?? '';

    return {
      text,
      usage: data.usageMetrics ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      model: data.model ?? route.model,
    };
  }
}

export class GroqGateway implements LlmGateway {
  constructor(
    public readonly apiKey: string,
    public readonly model: string = 'llama-3.1-8b-instant',
  ) {}

  route(task: 'intent' | 'synthesis' | 'repair'): ModelRoute {
    return { model: this.model, provider: 'groq' };
  }

  async complete(route: ModelRoute, req: LlmRequest): Promise<LlmResult> {
    const url = 'https://api.groq.com/openai/v1/chat/completions';
    const payload = {
      model: route.model,
      messages: req.messages,
      max_tokens: req.maxTokens ?? 512,
      temperature: req.temperature ?? 0.7,
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`Groq ${res.status}: ${txt}`);
    }
    const data = (await res.json()) as any;
    const text = data.choices?.[0]?.message?.content ?? '';
    return {
      text,
      usage: data.usage ?? { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      model: data.model ?? route.model,
    };
  }
}

// Factory: pilih gateway dari env
export function createLlmGateway(): LlmGateway {
  const provider = process.env.LLM_PROVIDER ?? 'openrouter';
  if (provider === 'gemini') {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw new Error('GEMINI_API_KEY missing');
    return new GeminiGateway(key);
  }
  const key = process.env.OPENROUTER_API_KEY;
  if (!key) throw new Error('OPENROUTER_API_KEY missing');
  return new OpenRouterGateway(key);
}

/** Factory untuk Workers: baca kredensial dari binding Env. */
export function createLlmGatewayFromEnv(env: Env): LlmGateway | undefined {
  if (env.OPENROUTER_API_KEY) return new OpenRouterGateway(env.OPENROUTER_API_KEY);
  if (env.GROQ_API_KEY) return new GroqGateway(env.GROQ_API_KEY);
  if (env.GEMINI_API_KEY) return new GeminiGateway(env.GEMINI_API_KEY);
  return undefined;
}