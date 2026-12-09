import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LLMChatParams, LLMProvider, LLMResponse } from '../src/llm/types';
import type { AgentTraceStep, IssueContext } from '../src/shared/types';

const mockExecuteGitHubTool = vi.fn();

vi.mock('../src/github', () => ({
  GitHubClient: class MockGitHubClient {
    constructor(_pat?: string) {}
  },
  GITHUB_TOOL_DEFINITIONS: [
    {
      name: 'search_issues_and_prs',
      description: 'Search issues and PRs',
      parameters: { type: 'object', properties: { query: { type: 'string' } } },
    },
  ],
  executeGitHubTool: (...args: unknown[]) => mockExecuteGitHubTool(...args),
}));

import {
  bootstrapRepoPlaybook,
  buildAiFixPrompt,
  rewriteReply,
  runBatchPreTriage,
  runTriageAgent,
  translateTriageReport,
} from '../src/agent';
import { GitHubClient } from '../src/github';

function makeIssue(): IssueContext {
  return {
    owner: 'acme',
    repo: 'widget',
    issueNumber: 101,
    url: 'https://github.com/acme/widget/issues/101',
    title: 'Button does not respond',
    body: 'Clicking submit does nothing on Chrome.',
    state: 'open',
    author: 'bob',
    authorAssociation: 'NONE',
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T01:00:00Z',
    existingLabels: [],
    repoLabels: [
      { name: 'bug', color: 'd73a4a', description: 'Bug' },
      { name: 'needs-repro', color: 'fbca04', description: 'Needs repro' },
    ],
    comments: [],
    totalCommentCount: 0,
    commentsTruncated: false,
  };
}

describe('runTriageAgent', () => {
  beforeEach(() => {
    mockExecuteGitHubTool.mockReset();
  });

  it('enforces 4-round hard cap, runs final synthesis without tools, and accumulates token usage', async () => {
    let callCount = 0;
    const seenToolCounts: number[] = [];

    const provider: LLMProvider = {
      async chat(params: LLMChatParams): Promise<LLMResponse> {
        callCount++;
        seenToolCounts.push(params.tools ? params.tools.length : 0);

        // Rounds 1..4 all return a tool call
        if (callCount <= 4) {
          return {
            content: '',
            toolCalls: [
              {
                id: `tc_${callCount}`,
                name: 'search_issues_and_prs',
                arguments: { query: `round ${callCount}` },
              },
            ],
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
            finishReason: 'tool_calls',
          };
        }

        // Round 5 is the forced final synthesis with tools: undefined
        return {
          content: JSON.stringify({
            verdict: {
              category: 'bug',
              priority: 'P1',
              confidence: 'high',
              recommendedAction: 'Ask for repro',
              summary: 'Likely regression in submit handler.',
            },
            threadSummary: null,
            completeness: { provided: ['Browser'], missing: ['Console logs'] },
            similarIssues: [],
            codePointers: [],
            suggestedLabels: [
              { name: 'bug', reason: 'Reported crash' },
              { name: 'fake-label', reason: 'Should be stripped' },
            ],
            replyDraft: 'Could you share console logs?',
            replyIntent: 'ask_repro',
          }),
          toolCalls: [],
          usage: { promptTokens: 20, completionTokens: 30, totalTokens: 50 },
          finishReason: 'stop',
        };
      },
    };

    mockExecuteGitHubTool.mockResolvedValue({
      items: [],
    });

    const traceEvents: AgentTraceStep[] = [];
    const statuses: string[] = [];

    const report = await runTriageAgent({
      issue: makeIssue(),
      provider,
      modelName: 'gpt-4.1-mini',
      githubClient: new GitHubClient(''),
      hasPat: false,
      playbook: null,
      replyLanguage: 'en-US',
      onStatus: (s) => statuses.push(`${s.phase}:${s.round}`),
      onTraceStep: (step) => traceEvents.push(step),
    });

    // 4 tool rounds + 1 synthesis round = 5 LLM calls
    expect(callCount).toBe(5);
    expect(seenToolCounts).toEqual([1, 1, 1, 1, 0]);
    expect(mockExecuteGitHubTool).toHaveBeenCalledTimes(4);
    expect(report.tokenUsage).toEqual({
      promptTokens: 60,
      completionTokens: 50,
      totalTokens: 110,
    });
    expect(report.suggestedLabels).toEqual([
      { name: 'bug', color: 'd73a4a', reason: 'Reported crash' },
    ]);
    expect(report.trace.length).toBe(5); // 4 tool steps + 1 final_synthesis
    expect(statuses).toContain('synthesizing:4');
    expect(traceEvents.some((s) => s.status === 'running')).toBe(true);
  });

  it('parses direct JSON response on round 1 without extra synthesis call', async () => {
    let callCount = 0;
    const provider: LLMProvider = {
      async chat(): Promise<LLMResponse> {
        callCount++;
        return {
          content: JSON.stringify({
            verdict: {
              category: 'question',
              priority: 'P3',
              confidence: 'medium',
              recommendedAction: 'Answer',
              summary: 'Simple usage question.',
            },
            suggestedLabels: [{ name: 'needs-repro', reason: 'Missing repro' }],
            replyDraft: 'Please check docs.',
            replyIntent: 'redirect_discussion',
          }),
          toolCalls: [],
          usage: { promptTokens: 15, completionTokens: 25, totalTokens: 40 },
          finishReason: 'stop',
        };
      },
    };

    const report = await runTriageAgent({
      issue: makeIssue(),
      provider,
      modelName: 'claude-sonnet-4-20250514',
      githubClient: new GitHubClient(''),
      hasPat: false,
      playbook: null,
      replyLanguage: 'auto',
    });

    expect(callCount).toBe(1);
    expect(report.verdict.category).toBe('question');
    expect(report.suggestedLabels[0].name).toBe('needs-repro');
  });

  it('exits exploration early and jumps to synthesis when a tool hits RATE_LIMITED', async () => {
    let callCount = 0;
    const provider: LLMProvider = {
      async chat(params: LLMChatParams): Promise<LLMResponse> {
        callCount++;
        if (callCount === 1) {
          return {
            content: '',
            toolCalls: [{ id: 'tc_1', name: 'read_repo_file', arguments: { path: 'src/upload.js' } }],
            usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 },
            finishReason: 'tool_calls',
          };
        }
        expect(params.tools).toBeUndefined();
        return {
          content: JSON.stringify({
            verdict: {
              category: 'bug',
              priority: 'P1',
              confidence: 'medium',
              recommendedAction: 'Confirm upload size limit',
              summary: 'Synthesized after GitHub rate limit.',
            },
            replyDraft: 'Thanks for the report!',
            replyIntent: 'investigate_hint',
          }),
          toolCalls: [],
          usage: { promptTokens: 15, completionTokens: 20, totalTokens: 35 },
          finishReason: 'stop',
        };
      },
    };

    mockExecuteGitHubTool.mockResolvedValueOnce({
      degraded: true,
      reason: 'RATE_LIMITED',
      message: 'Unauthenticated GitHub API rate limit exceeded.',
    });

    const report = await runTriageAgent({
      issue: makeIssue(),
      provider,
      modelName: 'gpt-4.1-mini',
      githubClient: new GitHubClient(''),
      hasPat: false,
      playbook: null,
      replyLanguage: 'en-US',
    });

    expect(callCount).toBe(2);
    expect(mockExecuteGitHubTool).toHaveBeenCalledTimes(1);
    expect(report.trace[0].status).toBe('degraded');
    expect(report.verdict.summary).toBe('Synthesized after GitHub rate limit.');
  });

  it('honors AbortSignal and aborts before/during execution', async () => {
    const controller = new AbortController();
    const provider: LLMProvider = {
      async chat(): Promise<LLMResponse> {
        controller.abort();
        return {
          content: '',
          toolCalls: [{ id: '1', name: 'search_issues_and_prs', arguments: { query: 'x' } }],
          usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
          finishReason: 'tool_calls',
        };
      },
    };

    await expect(
      runTriageAgent({
        issue: makeIssue(),
        provider,
        modelName: 'gpt-4.1-mini',
        githubClient: new GitHubClient(''),
        hasPat: false,
        playbook: null,
        replyLanguage: 'en-US',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(mockExecuteGitHubTool).not.toHaveBeenCalled();
  });

  it('throws AbortError if signal aborts while provider.chat is in flight and returns toolCalls: []', async () => {
    const controller = new AbortController();
    const provider: LLMProvider = {
      async chat(): Promise<LLMResponse> {
        controller.abort();
        return {
          content: JSON.stringify({
            verdict: {
              category: 'bug',
              priority: 'P1',
              confidence: 'high',
              recommendedAction: 'Fix',
              summary: 'Should not be returned after abort.',
            },
            replyDraft: 'Draft',
            replyIntent: 'confirm_bug',
          }),
          toolCalls: [],
          usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
          finishReason: 'stop',
        };
      },
    };

    await expect(
      runTriageAgent({
        issue: makeIssue(),
        provider,
        modelName: 'gpt-4.1-mini',
        githubClient: new GitHubClient(''),
        hasPat: false,
        playbook: null,
        replyLanguage: 'en-US',
        signal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('rewriteReply', () => {
  it('calls provider without tools and returns trimmed markdown', async () => {
    const provider: LLMProvider = {
      async chat(params: LLMChatParams): Promise<LLMResponse> {
        expect(params.tools).toBeUndefined();
        return {
          content: '  Thanks! Could you share your Node.js version?  ',
          toolCalls: [],
          usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
          finishReason: 'stop',
        };
      },
    };

    const draft = await rewriteReply({
      issue: makeIssue(),
      report: {
        verdict: {
          category: 'bug',
          priority: 'P2',
          confidence: 'medium',
          recommendedAction: 'Ask repro',
          summary: 'Missing details.',
        },
        threadSummary: null,
        completeness: { provided: [], missing: ['Node version'] },
        similarIssues: [],
        codePointers: [],
        suggestedLabels: [],
        replyDraft: 'Old draft',
        replyIntent: 'ask_repro',
        trace: [],
        tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        generatedAt: '2026-01-01T00:00:00Z',
        model: 'gpt-4.1-mini',
      },
      intent: 'ask_repro',
      customInstruction: 'Ask for Node.js version',
      playbook: null,
      replyLanguage: 'en-US',
      provider,
    });

    expect(draft).toBe('Thanks! Could you share your Node.js version?');
  });
});

describe('translateTriageReport', () => {
  it('translates prose fields to zh-CN while preserving URLs, label names, and metadata', async () => {
    const provider: LLMProvider = {
      async chat(params: LLMChatParams): Promise<LLMResponse> {
        expect(params.tools).toBeUndefined();
        return {
          content: JSON.stringify({
            summary: '大文件上传触发内存溢出崩溃。',
            recommendedAction: '要求补充文件大小与浏览器版本并关联 #7。',
            threadSummary: null,
            provided: ['崩溃现象'],
            missing: ['文件大小'],
            similarReasons: ['与大文件上传崩溃重复'],
            codeHypotheses: ['上传缓冲区未分片导致 OOM'],
            labelReasons: ['属于崩溃类缺陷'],
            replyDraft: '感谢反馈，请补充上传文件大小。',
          }),
          toolCalls: [],
          usage: { promptTokens: 50, completionTokens: 40, totalTokens: 90 },
          finishReason: 'stop',
        };
      },
    };

    const translated = await translateTriageReport({
      targetLocale: 'zh-CN',
      provider,
      report: {
        verdict: {
          category: 'bug',
          priority: 'P1',
          confidence: 'high',
          recommendedAction: 'Ask for file size and link #7.',
          summary: 'Large file upload triggers OOM crash.',
        },
        threadSummary: null,
        completeness: { provided: ['Crash symptom'], missing: ['File size'] },
        similarIssues: [
          {
            number: 7,
            title: 'Crash uploading large files',
            state: 'open',
            isPullRequest: false,
            url: 'https://github.com/acme/widget/issues/7',
            reason: 'Duplicate large upload crash',
          },
        ],
        codePointers: [
          {
            path: 'src/upload.js',
            lineRange: 'L10-L25',
            url: 'https://github.com/acme/widget/blob/main/src/upload.js#L10-L25',
            hypothesis: 'Upload buffer lacks chunking',
          },
        ],
        suggestedLabels: [{ name: 'bug', color: 'd73a4a', reason: 'Crash defect' }],
        replyDraft: 'Thanks! Please share file size.',
        replyIntent: 'ask_repro',
        trace: [],
        tokenUsage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
        generatedAt: '2026-01-01T00:00:00Z',
        model: 'gpt-4.1-mini',
      },
    });

    expect(translated.verdict.summary).toBe('大文件上传触发内存溢出崩溃。');
    expect(translated.completeness.missing).toEqual(['文件大小']);
    expect(translated.similarIssues[0].url).toBe('https://github.com/acme/widget/issues/7');
    expect(translated.similarIssues[0].reason).toBe('与大文件上传崩溃重复');
    expect(translated.codePointers[0].path).toBe('src/upload.js');
    expect(translated.codePointers[0].hypothesis).toBe('上传缓冲区未分片导致 OOM');
    expect(translated.suggestedLabels[0].name).toBe('bug');
    expect(translated.suggestedLabels[0].reason).toBe('属于崩溃类缺陷');
    expect(translated.replyDraft).toBe('感谢反馈，请补充上传文件大小。');
    expect(translated.tokenUsage.totalTokens).toBe(110);
  });
});

describe('bootstrapRepoPlaybook', () => {
  it('synthesizes playbook rules from governance files and returns source file list', async () => {
    const provider: LLMProvider = {
      async chat(params: LLMChatParams): Promise<LLMResponse> {
        expect(params.tools).toBeUndefined();
        expect(params.messages[0].content).toContain('.github/ISSUE_TEMPLATE/bug.yml');
        expect(params.messages[0].content).toContain('SECURITY.md');
        return {
          content: '- Bug 必须附带最小复现与版本号\n- 安全漏洞请走 GitHub Security Advisory',
          toolCalls: [],
          usage: { promptTokens: 80, completionTokens: 30, totalTokens: 110 },
          finishReason: 'stop',
        };
      },
    };

    const res = await bootstrapRepoPlaybook({
      owner: 'acme',
      repo: 'widget',
      sources: {
        files: [
          { path: '.github/ISSUE_TEMPLATE/bug.yml', content: 'required: repro, version' },
          { path: 'SECURITY.md', content: 'Report vulnerabilities via Security Advisory.' },
        ],
        labels: ['bug', 'security'],
      },
      provider,
      locale: 'zh-CN',
    });

    expect(res.sourceFiles).toEqual(['.github/ISSUE_TEMPLATE/bug.yml', 'SECURITY.md']);
    expect(res.rules).toContain('Security Advisory');
  });
});

describe('runBatchPreTriage', () => {
  it('screens multiple issues in one call, normalizes flags, and sorts highest priority first', async () => {
    const provider: LLMProvider = {
      async chat(params: LLMChatParams): Promise<LLMResponse> {
        expect(params.tools).toBeUndefined();
        return {
          content: JSON.stringify({
            results: [
              {
                number: 12,
                priority: 'P3',
                category: 'question',
                flags: [],
                oneLineReason: 'Simple config question',
              },
              {
                number: 15,
                priority: 'P1',
                category: 'bug',
                flags: ['missing_repro'],
                duplicateOf: 7,
                oneLineReason: 'Crash on upload, likely duplicate of #7',
              },
              {
                number: 999, // unknown issue number should be ignored
                priority: 'P0',
                category: 'security',
                flags: ['high_priority'],
                oneLineReason: 'Hallucinated issue',
              },
            ],
          }),
          toolCalls: [],
          usage: { promptTokens: 120, completionTokens: 60, totalTokens: 180 },
          finishReason: 'stop',
        };
      },
    };

    const { results, tokenUsage } = await runBatchPreTriage({
      owner: 'acme',
      repo: 'widget',
      items: [
        { number: 12, title: 'How to configure?', url: 'https://github.com/acme/widget/issues/12', labels: [], commentCount: 0, author: 'a' },
        { number: 15, title: 'Crash on upload', url: 'https://github.com/acme/widget/issues/15', labels: [], commentCount: 1, author: 'b' },
      ],
      playbook: null,
      provider,
      locale: 'en-US',
    });

    expect(tokenUsage.totalTokens).toBe(180);
    expect(results).toHaveLength(2);
    // P1 sorted ahead of P3
    expect(results[0]).toMatchObject({
      number: 15,
      priority: 'P1',
      duplicateOf: 7,
    });
    expect(results[0].flags).toContain('high_priority');
    expect(results[0].flags).toContain('possible_duplicate');
    expect(results[0].flags).toContain('missing_repro');
    expect(results[1].number).toBe(12);
  });
});

describe('buildAiFixPrompt', () => {
  it('assembles a structured Chinese and English coding-agent prompt with code pointers and test checklist', () => {
    const report = {
      verdict: {
        category: 'bug' as const,
        priority: 'P1' as const,
        confidence: 'high' as const,
        recommendedAction: 'Fix upload buffer',
        summary: 'Large upload triggers crash in save_upload.',
      },
      threadSummary: null,
      completeness: { provided: ['Symptom'], missing: ['File size'] },
      regressionCheck: null,
      similarIssues: [
        {
          number: 7,
          title: 'Crash uploading large files',
          state: 'open' as const,
          isPullRequest: false,
          url: 'https://github.com/acme/widget/issues/7',
          reason: 'Duplicate symptom',
        },
      ],
      codePointers: [
        {
          path: 'app/upload.py',
          lineRange: 'L3-L13',
          url: 'https://github.com/acme/widget/blob/main/app/upload.py#L3-L13',
          hypothesis: 'Buffers entire file before MAX_BYTES check',
        },
      ],
      suggestedLabels: [],
      replyDraft: '',
      replyIntent: 'confirm_bug' as const,
      trace: [],
      tokenUsage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      generatedAt: '2026-01-01T00:00:00Z',
      model: 'gpt-4.1-mini',
    };

    const zhPrompt = buildAiFixPrompt({
      issue: makeIssue(),
      report,
      playbook: {
        repoFullName: 'acme/widget',
        rules: '所有修复必须附带回归测试',
        autoAnalyze: false,
        updatedAt: '2026-01-01T00:00:00Z',
      },
      locale: 'zh-CN',
      mode: 'fix_and_test',
    });

    expect(zhPrompt).toContain('app/upload.py:L3-L13');
    expect(zhPrompt).toContain('#7');
    expect(zhPrompt).toContain('所有修复必须附带回归测试');
    expect(zhPrompt).toContain('补充测试');

    const enInvestigate = buildAiFixPrompt({
      issue: makeIssue(),
      report,
      locale: 'en-US',
      mode: 'investigate_only',
    });

    expect(enInvestigate).toContain('do not edit files yet');
    expect(enInvestigate).toContain('app/upload.py:L3-L13');
  });
});
