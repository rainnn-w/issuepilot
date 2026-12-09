import type { ProviderConfig } from '../shared/types';
import type { LLMChatParams, LLMProvider, LLMResponse, LLMToolCall } from './types';

function normalizeGeminiEndpoint(baseUrl: string, model: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  const base = trimmed.endsWith('/v1beta') ? trimmed : `${trimmed}/v1beta`;
  return `${base}/models/${encodeURIComponent(model)}:generateContent`;
}

function stripAdditionalProperties(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(stripAdditionalProperties);
  }
  if (schema && typeof schema === 'object') {
    const result: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
      if (key === 'additionalProperties') {
        continue;
      }
      result[key] = stripAdditionalProperties(value);
    }
    return result;
  }
  return schema;
}

function wrapToolResponse(content: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(content);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return { result: parsed };
  } catch {
    return { result: content };
  }
}

type GeminiPart =
  | { text: string }
  | { functionCall: { name: string; args: Record<string, unknown> } }
  | { functionResponse: { name: string; response: Record<string, unknown> } };

export class GeminiProvider implements LLMProvider {
  private readonly config: ProviderConfig;

  constructor(config: ProviderConfig) {
    this.config = config;
  }

  async chat(params: LLMChatParams): Promise<LLMResponse> {
    const url = normalizeGeminiEndpoint(this.config.baseUrl, this.config.model);

    const contents: Array<{ role: 'user' | 'model'; parts: GeminiPart[] }> = [];

    for (const msg of params.messages) {
      if (msg.role === 'system') {
        continue;
      }

      if (msg.role === 'assistant') {
        const parts: GeminiPart[] = [];
        if (msg.content) {
          parts.push({ text: msg.content });
        }
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          for (const tc of msg.toolCalls) {
            parts.push({
              functionCall: {
                name: tc.name,
                args: tc.arguments,
              },
            });
          }
        }
        contents.push({
          role: 'model',
          parts: parts.length > 0 ? parts : [{ text: '' }],
        });
      } else if (msg.role === 'tool') {
        const part: GeminiPart = {
          functionResponse: {
            name: msg.toolName || 'tool',
            response: wrapToolResponse(msg.content),
          },
        };
        const prev = contents[contents.length - 1];
        if (prev && prev.role === 'user') {
          prev.parts.push(part);
        } else {
          contents.push({ role: 'user', parts: [part] });
        }
      } else {
        const part: GeminiPart = { text: msg.content };
        const prev = contents[contents.length - 1];
        if (prev && prev.role === 'user') {
          prev.parts.push(part);
        } else {
          contents.push({ role: 'user', parts: [part] });
        }
      }
    }

    const body: Record<string, unknown> = {
      systemInstruction: {
        parts: [{ text: params.systemPrompt }],
      },
      contents,
      generationConfig: {
        temperature: 0.2,
      },
    };

    if (params.tools && params.tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: params.tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: stripAdditionalProperties(t.parameters),
          })),
        },
      ];
    }

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    const apiKey = this.config.apiKey.trim();
    if (apiKey) {
      headers['x-goog-api-key'] = apiKey;
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`Gemini API error (${res.status}): ${errorText || res.statusText}`);
    }

    const data = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            functionCall?: {
              name?: string;
              args?: Record<string, unknown>;
            };
          }>;
        };
        finishReason?: string;
      }>;
      usageMetadata?: {
        promptTokenCount?: number;
        candidatesTokenCount?: number;
        totalTokenCount?: number;
      };
    };

    const candidate = data.candidates?.[0];
    const parts = candidate?.content?.parts ?? [];
    const textParts: string[] = [];
    const toolCalls: LLMToolCall[] = [];

    for (const part of parts) {
      if (part.text) {
        textParts.push(part.text);
      }
      if (part.functionCall?.name) {
        toolCalls.push({
          id: `gemini_call_${toolCalls.length}`,
          name: part.functionCall.name,
          arguments: part.functionCall.args ?? {},
        });
      }
    }

    const promptTokens = data.usageMetadata?.promptTokenCount ?? 0;
    const completionTokens = data.usageMetadata?.candidatesTokenCount ?? 0;
    const totalTokens = data.usageMetadata?.totalTokenCount ?? promptTokens + completionTokens;

    return {
      content: textParts.join('\n').trim(),
      toolCalls,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens,
      },
      finishReason: candidate?.finishReason ?? 'STOP',
    };
  }
}
