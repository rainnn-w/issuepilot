import type { ExtensionSettings, ProviderKind } from './types';
import { detectDefaultLocale } from './i18n';

export const MAX_AGENT_TOOL_ROUNDS = 4;
export const MAX_CACHE_ENTRIES = 100;
export const REPO_LABELS_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const MAX_FILE_READ_CHARS = 8000;
export const MAX_FILE_READ_LINES = 200;
export const MAX_COMMENT_BODY_CHARS = 2000;
export const MAX_ISSUE_BODY_CHARS = 8000;

export const PROVIDER_PRESETS: Record<
  string,
  { label: string; kind: ProviderKind; baseUrl: string; defaultModel: string }
> = {
  openai: {
    label: 'OpenAI',
    kind: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
  },
  deepseek: {
    label: 'DeepSeek (OpenAI Compatible)',
    kind: 'openai_compatible',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
  },
  openrouter: {
    label: 'OpenRouter',
    kind: 'openai_compatible',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4.1-mini',
  },
  ollama: {
    label: 'Local Ollama',
    kind: 'openai_compatible',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5-coder:7b',
  },
  anthropic: {
    label: 'Anthropic Claude',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    defaultModel: 'claude-sonnet-4-20250514',
  },
  gemini: {
    label: 'Google Gemini',
    kind: 'gemini',
    baseUrl: 'https://generativelanguage.googleapis.com',
    defaultModel: 'gemini-2.5-flash',
  },
};

const DEFAULT_LOCALE = detectDefaultLocale();

export const DEFAULT_SETTINGS: ExtensionSettings = {
  provider: {
    kind: 'openai_compatible',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4.1-mini',
  },
  githubPat: '',
  replyLanguage: DEFAULT_LOCALE,
  uiLocale: DEFAULT_LOCALE,
  playbooks: {},
};
