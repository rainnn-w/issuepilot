import type { ProviderConfig } from '../shared/types';
import { AnthropicProvider } from './anthropic';
import { GeminiProvider } from './gemini';
import { OpenAICompatibleProvider } from './openai';
import type { LLMProvider } from './types';

export * from './types';
export { extractJsonObject, normalizeTriageReport } from './json-extract';
export { OpenAICompatibleProvider } from './openai';
export { AnthropicProvider } from './anthropic';
export { GeminiProvider } from './gemini';

export function createLLMProvider(config: ProviderConfig): LLMProvider {
  switch (config.kind) {
    case 'anthropic':
      return new AnthropicProvider(config);
    case 'gemini':
      return new GeminiProvider(config);
    case 'openai_compatible':
    default:
      return new OpenAICompatibleProvider(config);
  }
}

export async function testLLMConnection(
  config: ProviderConfig,
): Promise<{ ok: boolean; message: string }> {
  if (!config.baseUrl.trim() || !config.model.trim()) {
    return { ok: false, message: 'Base URL and model name are required.' };
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const provider = createLLMProvider(config);
    const res = await provider.chat({
      systemPrompt: 'You are a connectivity test assistant.',
      messages: [{ role: 'user', content: 'Reply with "OK".' }],
      signal: controller.signal,
    });
    const preview = res.content.trim().slice(0, 80) || 'Connected';
    return {
      ok: true,
      message: `Connected (${config.model}): ${preview}`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, message };
  } finally {
    clearTimeout(timeout);
  }
}
