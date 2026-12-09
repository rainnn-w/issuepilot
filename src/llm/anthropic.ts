import type { ProviderConfig } from '../shared/types';
import type { LLMChatParams, LLMProvider, LLMResponse, LLMToolCall } from './types';

function normalizeAnthropicEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/v1/messages')) {
    return trimmed;
  }
  if (trimmed.endsWith('/v1')) {
    return `${trimmed}/messages`;
  }
  return `${trimmed}/v1/messages`;
}

type AnthropicContentBlock =
  | { type: 'text'; text: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_result'; tool_use_id: string; content: string };

export class AnthropicProvider implements LLMProvider {
  private readonly config: ProviderConfig;

  constructor(config: ProviderConfig) {
    this.config = config;
  }

  async chat(params: LLMChatParams): Promise<LLMResponse> {
    const url = normalizeAnthropicEndpoint(this.config.baseUrl);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-api-key': this.config.apiKey.trim(),
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };

    const mappedMessages: Array<{
      role: 'user' | 'assistant';
      content: string | AnthropicContentBlock[];
    }> = [];

    for (const msg of params.messages) {
      if (msg.role === 'system') {
        continue;
      }

      if (msg.role === 'assistant') {
        const blocks: AnthropicContentBlock[] = [];
        if (msg.content) {
          blocks.push({ type: 'text', text: msg.content });
        }
        if (msg.toolCalls && msg.toolCalls.length > 0) {
          for (const tc of msg.toolCalls) {
            blocks.push({
              type: 'tool_use',
              id: tc.id,
              name: tc.name,
              input: tc.arguments,
            });
          }
        }
        mappedMessages.push({
          role: 'assistant',
          content: blocks.length > 0 ? blocks : [{ type: 'text', text: '' }],
        });
      } else if (msg.role === 'tool') {
        const toolResultBlock: AnthropicContentBlock = {
          type: 'tool_result',
          tool_use_id: msg.toolCallId ?? '',
          content: msg.content,
        };
        const prev = mappedMessages[mappedMessages.length - 1];
        if (prev && prev.role === 'user' && Array.isArray(prev.content)) {
          prev.content.push(toolResultBlock);
        } else {
          mappedMessages.push({
            role: 'user',
            content: [toolResultBlock],
          });
        }
      } else {
        const prev = mappedMessages[mappedMessages.length - 1];
        if (prev && prev.role === 'user') {
          if (Array.isArray(prev.content)) {
            prev.content.push({ type: 'text', text: msg.content });
          } else {
            prev.content = [
              { type: 'text', text: prev.content },
              { type: 'text', text: msg.content },
            ];
          }
        } else {
          mappedMessages.push({
            role: 'user',
            content: msg.content,
          });
        }
      }
    }

    const body: Record<string, unknown> = {
      model: this.config.model,
      max_tokens: 4096,
      system: params.systemPrompt,
      messages: mappedMessages,
    };

    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools.map((t) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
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
      throw new Error(`Anthropic API error (${res.status}): ${errorText || res.statusText}`);
    }

    const data = (await res.json()) as {
      content?: Array<{
        type?: string;
        text?: string;
        id?: string;
        name?: string;
        input?: Record<string, unknown>;
      }>;
      stop_reason?: string;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
      };
    };

    const textParts: string[] = [];
    const toolCalls: LLMToolCall[] = [];

    for (const block of data.content ?? []) {
      if (block.type === 'text' && block.text) {
        textParts.push(block.text);
      } else if (block.type === 'tool_use' && block.name) {
        toolCalls.push({
          id: block.id || `tool_${toolCalls.length}`,
          name: block.name,
          arguments: block.input ?? {},
        });
      }
    }

    const promptTokens = data.usage?.input_tokens ?? 0;
    const completionTokens = data.usage?.output_tokens ?? 0;

    return {
      content: textParts.join('\n').trim(),
      toolCalls,
      usage: {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
      },
      finishReason: data.stop_reason ?? 'end_turn',
    };
  }
}
