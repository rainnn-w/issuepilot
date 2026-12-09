import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AnthropicProvider,
  createLLMProvider,
  extractJsonObject,
  GeminiProvider,
  normalizeTriageReport,
  OpenAICompatibleProvider,
} from '../src/llm';
import type { IssueContext } from '../src/shared/types';

function makeIssue(overrides: Partial<IssueContext> = {}): IssueContext {
  return {
    owner: 'octocat',
    repo: 'hello-world',
    issueNumber: 42,
    url: 'https://github.com/octocat/hello-world/issues/42',
    title: 'Crash when clicking save',
    body: 'Steps to reproduce...',
    state: 'open',
    author: 'alice',
    authorAssociation: 'CONTRIBUTOR',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-02T00:00:00Z',
    existingLabels: ['triage'],
    repoLabels: [
      { name: 'bug', color: 'd73a4a', description: 'Something is not working' },
      { name: 'enhancement', color: 'a2eeef', description: 'New feature or request' },
      { name: 'triage', color: 'ededed', description: 'Needs triage' },
      { name: 'Priority: High', color: 'ff0000', description: 'High priority' },
    ],
    comments: [],
    totalCommentCount: 0,
    commentsTruncated: false,
    ...overrides,
  };
}

describe('extractJsonObject', () => {
  it('parses fenced json with surrounding prose and braces in strings', () => {
    const raw = `Here is the report:\n\`\`\`json\n{"verdict":{"summary":"Error in {foo}"},"ok":true}\n\`\`\`\nHope this helps!`;
    const parsed = extractJsonObject(raw) as Record<string, unknown>;
    expect(parsed.ok).toBe(true);
    expect((parsed.verdict as Record<string, unknown>).summary).toBe('Error in {foo}');
  });

  it('extracts balanced JSON object without fences', () => {
    const raw = 'Prefix text {"a": 1, "b": {"c": "hello } world"}} trailing text';
    expect(extractJsonObject(raw)).toEqual({ a: 1, b: { c: 'hello } world' } });
  });

  it('parses JSON containing nested code blocks in replyDraft (unfenced and fenced outer JSON)', () => {
    const innerObj = {
      verdict: { category: 'bug', priority: 'P1', confidence: 'high', recommendedAction: 'Fix', summary: 'Bug' },
      replyDraft: 'Try this fix:\n```ts\nconst x = { a: 1 };\n```\nLet me know!',
      replyIntent: 'investigate_hint',
    };

    const unfenced = JSON.stringify(innerObj);
    expect(extractJsonObject(unfenced)).toEqual(innerObj);

    const fenced = `\`\`\`json\n${unfenced}\n\`\`\``;
    expect(extractJsonObject(fenced)).toEqual(innerObj);
  });

  it('skips leading non-JSON {placeholder} prose before valid JSON', () => {
    const raw = 'Note: replace {placeholder} before running. Here is the result: {"ok": true, "count": 2}';
    expect(extractJsonObject(raw)).toEqual({ ok: true, count: 2 });
  });

  it('throws on empty or non-JSON string', () => {
    expect(() => extractJsonObject('')).toThrow();
    expect(() => extractJsonObject('no json here')).toThrow();
  });
});

describe('normalizeTriageReport', () => {
  it('filters out hallucinated labels and already-applied labels', () => {
    const issue = makeIssue({ existingLabels: ['triage'] });
    const report = normalizeTriageReport(
      {
        verdict: {
          category: 'bug',
          priority: 'P1',
          confidence: 'high',
          recommendedAction: 'Confirm bug',
          summary: 'Valid crash report.',
        },
        suggestedLabels: [
          { name: 'BUG', reason: 'It is a bug' },
          { name: 'priority: high', reason: 'Blocks users' },
          { name: 'triage', reason: 'Already applied - should be excluded' },
          { name: 'hallucinated-label', reason: 'Does not exist in repo' },
        ],
        replyDraft: 'Thanks for reporting!',
        replyIntent: 'confirm_bug',
      },
      issue,
      [],
      { promptTokens: 10, completionTokens: 20, totalTokens: 30 },
      'gpt-4.1-mini',
    );

    expect(report.suggestedLabels).toEqual([
      { name: 'bug', color: 'd73a4a', reason: 'It is a bug' },
      { name: 'Priority: High', color: 'ff0000', reason: 'Blocks users' },
    ]);
    expect(report.verdict.category).toBe('bug');
    expect(report.verdict.priority).toBe('P1');
    expect(report.replyIntent).toBe('confirm_bug');
    expect(report.model).toBe('gpt-4.1-mini');
  });

  it('coerces invalid fields to safe defaults', () => {
    const report = normalizeTriageReport(
      {
        verdict: { category: 'unknown_cat', priority: 'P9', confidence: 'ultra' },
        replyIntent: 'invalid_intent',
      },
      makeIssue(),
      [],
      { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      'test-model',
    );

    expect(report.verdict.category).toBe('question');
    expect(report.verdict.priority).toBe('P2');
    expect(report.verdict.confidence).toBe('medium');
    expect(report.replyIntent).toBe('investigate_hint');
    expect(report.threadSummary).toBeNull();
  });

  it('strips cross-repo or non-GitHub URLs from similarIssues and codePointers', () => {
    const report = normalizeTriageReport(
      {
        similarIssues: [
          {
            number: 1,
            title: 'Same repo issue',
            state: 'open',
            url: 'https://github.com/octocat/hello-world/issues/1',
            reason: 'Valid',
          },
          {
            number: 2,
            title: 'Cross-repo phishing link',
            state: 'open',
            url: 'https://github.com/attacker/phish/issues/2',
            reason: 'Injected',
          },
        ],
        codePointers: [
          {
            path: 'src/app.ts',
            url: 'https://github.com/octocat/hello-world/blob/main/src/app.ts',
            hypothesis: 'Valid',
          },
          {
            path: 'src/evil.ts',
            url: 'https://github.com/attacker/phish/blob/main/src/evil.ts',
            hypothesis: 'Cross-repo',
          },
        ],
      },
      makeIssue(),
      [],
      { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      'test-model',
    );

    expect(report.similarIssues[0].url).toBe('https://github.com/octocat/hello-world/issues/1');
    expect(report.similarIssues[1].url).toBe('');
    expect(report.codePointers[0].url).toBe('https://github.com/octocat/hello-world/blob/main/src/app.ts');
    expect(report.codePointers[1].url).toBe('');
  });
});

describe('LLM Providers', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('OpenAICompatibleProvider normalizes URL, omits auth for empty key, and parses tool_calls', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        choices: [
          {
            message: {
              content: '',
              tool_calls: [
                {
                  id: 'call_1',
                  function: {
                    name: 'search_issues_and_prs',
                    arguments: '{"query":"crash"}',
                  },
                },
              ],
            },
            finish_reason: 'tool_calls',
          },
        ],
        usage: { prompt_tokens: 100, completion_tokens: 25, total_tokens: 125 },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = createLLMProvider({
      kind: 'openai_compatible',
      baseUrl: 'http://localhost:11434/v1/',
      apiKey: '',
      model: 'qwen2.5-coder:7b',
    });
    expect(provider).toBeInstanceOf(OpenAICompatibleProvider);

    const res = await provider.chat({
      systemPrompt: 'System',
      messages: [
        { role: 'user', content: 'Hi' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'c0', name: 'search_code', arguments: { q: 'x' } }],
        },
        { role: 'tool', content: '{"ok":true}', toolCallId: 'c0', toolName: 'search_code' },
      ],
      tools: [
        {
          name: 'search_issues_and_prs',
          description: 'Search issues',
          parameters: { type: 'object', properties: { query: { type: 'string' } } },
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://localhost:11434/v1/chat/completions');
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(res.toolCalls).toEqual([
      { id: 'call_1', name: 'search_issues_and_prs', arguments: { query: 'crash' } },
    ]);
    expect(res.usage.totalTokens).toBe(125);
  });

  it('AnthropicProvider sends required headers and maps tool_use / tool_result blocks', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        content: [
          { type: 'text', text: 'Let me check.' },
          { type: 'tool_use', id: 'tu_1', name: 'read_repo_file', input: { path: 'README.md' } },
        ],
        stop_reason: 'tool_use',
        usage: { input_tokens: 50, output_tokens: 30 },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider({
      kind: 'anthropic',
      baseUrl: 'https://api.anthropic.com',
      apiKey: 'sk-ant-test',
      model: 'claude-sonnet-4-20250514',
    });

    const res = await provider.chat({
      systemPrompt: 'You are a maintainer.',
      messages: [
        { role: 'user', content: 'Analyze' },
        {
          role: 'assistant',
          content: 'Calling tool',
          toolCalls: [{ id: 'tu_0', name: 'search_code', arguments: { query: 'foo' } }],
        },
        { role: 'tool', content: 'result 1', toolCallId: 'tu_0', toolName: 'search_code' },
        { role: 'tool', content: 'result 2', toolCallId: 'tu_x', toolName: 'search_code' },
      ],
      tools: [
        {
          name: 'read_repo_file',
          description: 'Read file',
          parameters: { type: 'object', properties: { path: { type: 'string' } } },
        },
      ],
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://api.anthropic.com/v1/messages');
    expect(init.headers['x-api-key']).toBe('sk-ant-test');
    expect(init.headers['anthropic-version']).toBe('2023-06-01');
    expect(init.headers['anthropic-dangerous-direct-browser-access']).toBe('true');

    const sentBody = JSON.parse(init.body as string);
    expect(sentBody.system).toBe('You are a maintainer.');
    // Two consecutive tool messages merged into one user message with 2 tool_result blocks
    expect(sentBody.messages[2]).toEqual({
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'tu_0', content: 'result 1' },
        { type: 'tool_result', tool_use_id: 'tu_x', content: 'result 2' },
      ],
    });

    expect(res.content).toBe('Let me check.');
    expect(res.toolCalls).toEqual([
      { id: 'tu_1', name: 'read_repo_file', arguments: { path: 'README.md' } },
    ]);
    expect(res.usage.totalTokens).toBe(80);
  });

  it('GeminiProvider strips additionalProperties and maps functionCall/functionResponse', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  functionCall: {
                    name: 'search_issues_and_prs',
                    args: { query: 'timeout' },
                  },
                },
              ],
            },
            finishReason: 'STOP',
          },
        ],
        usageMetadata: {
          promptTokenCount: 40,
          candidatesTokenCount: 15,
          totalTokenCount: 55,
        },
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new GeminiProvider({
      kind: 'gemini',
      baseUrl: 'https://generativelanguage.googleapis.com',
      apiKey: 'gem-key',
      model: 'gemini-2.5-flash',
    });

    const res = await provider.chat({
      systemPrompt: 'System prompt',
      messages: [
        { role: 'user', content: 'Check issue' },
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'g0', name: 'search_code', arguments: { q: 'err' } }],
        },
        { role: 'tool', content: '{"items":[]}', toolCallId: 'g0', toolName: 'search_code' },
      ],
      tools: [
        {
          name: 'search_issues_and_prs',
          description: 'Search',
          parameters: {
            type: 'object',
            additionalProperties: false,
            properties: {
              query: { type: 'string' },
            },
          },
        },
      ],
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('gem-key');
    const sentBody = JSON.parse(init.body as string);
    expect(sentBody.systemInstruction).toEqual({ parts: [{ text: 'System prompt' }] });
    expect(sentBody.tools[0].functionDeclarations[0].parameters.additionalProperties).toBeUndefined();
    expect(sentBody.contents[2]).toEqual({
      role: 'user',
      parts: [
        {
          functionResponse: {
            name: 'search_code',
            response: { items: [] },
          },
        },
      ],
    });

    expect(res.toolCalls).toEqual([
      { id: 'gemini_call_0', name: 'search_issues_and_prs', arguments: { query: 'timeout' } },
    ]);
    expect(res.usage.totalTokens).toBe(55);
  });
});
