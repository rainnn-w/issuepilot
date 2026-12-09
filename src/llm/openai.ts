import type { ProviderConfig } from '../shared/types';
import type { LLMChatParams, LLMProvider, LLMResponse, LLMToolCall } from './types';

function normalizeOpenAIEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

function safeParseArguments(rawArgs: unknown): Record<string, unknown> {
  if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
    return rawArgs as Record<string, unknown>;
  }
  if (typeof rawArgs === 'string' && rawArgs.trim()) {
    try {
      const parsed: unknown = JSON.parse(rawArgs);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export class OpenAICompatibleProvider implements LLMProvider {
  private readonly config: ProviderConfig;

  constructor(config: ProviderConfig) {
    this.config = config;
  }

  async chat(params: LLMChatParams): Promise<LLMResponse> {
    const url = normalizeOpenAIEndpoint(this.config.baseUrl);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    const apiKey = this.config.apiKey.trim();
    if (apiKey) {
      headers['Authorization'] = `Bearer ${apiKey}`;
    }

    const mappedMessages: Array<Record<string, unknown>> = [
      { role: 'system', content: params.systemPrompt },
    ];

    for (const msg of params.messages) {
      if (msg.role === 'assistant' && msg.toolCalls && msg.toolCalls.length > 0) {
        mappedMessages.push({
          role: 'assistant',
          content: msg.content || null,
          tool_calls: msg.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: {
              name: tc.name,
              arguments: JSON.stringify(tc.arguments),
            },
          })),
        });
      } else if (msg.role === 'tool') {
        mappedMessages.push({
          role: 'tool',
          tool_call_id: msg.toolCallId ?? '',
          content: msg.content,
        });
      } else {
        mappedMessages.push({
          role: msg.role,
          content: msg.content,
        });
      }
    }

    const isReasoningModel = /^(?:o1|o3|o4)(?:$|-)/i.test(this.config.model.trim());
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: mappedMessages,
      ...(isReasoningModel ? {} : { temperature: 0.2 }),
    };

    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        },
      }));
    }

    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: params.signal,
    });

    if (!res.ok) {
      const errorText = await res.text().catch(() => '');
      throw new Error(`OpenAI-compatible API error (${res.status}): ${errorText || res.statusText}`);
    }

    const data = (await res.json()) as {
      choices?: Array<{
        message?: {
          content?: string | null;
          tool_calls?: Array<{
            id?: string;
            function?: {
              name?: string;
              arguments?: unknown;
            };
          }>;
        };
        finish_reason?: string;
      }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };

    const choice = data.choices?.[0];
    const message = choice?.message;
    const toolCalls: LLMToolCall[] = (message?.tool_calls ?? []).map((tc, idx) => ({
      id: tc.id || `call_${idx}`,
      name: tc.function?.name || '',
      arguments: safeParseArguments(tc.function?.arguments),
    }));

    const promptTokens = data.usage?.prompt_tokens ?? 0;
    const completionTokens = data.usage?.completion_tokens ?? 0;
    const totalTokens = data.usage?.total_tokens ?? promptTokens + completionTokens;

    return {
      content: message?.content ?? '',
      toolCalls,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens,
      },
      finishReason: choice?.finish_reason ?? 'stop',
    };
  }
}
