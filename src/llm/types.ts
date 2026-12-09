import type { TokenUsage } from '../shared/types';

export interface LLMToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LLMToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface LLMMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCalls?: LLMToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface LLMResponse {
  content: string;
  toolCalls: LLMToolCall[];
  usage: TokenUsage;
  finishReason: string;
}

export interface LLMChatParams {
  systemPrompt: string;
  messages: LLMMessage[];
  tools?: LLMToolDefinition[];
  signal?: AbortSignal;
}

export interface LLMProvider {
  chat(params: LLMChatParams): Promise<LLMResponse>;
}
