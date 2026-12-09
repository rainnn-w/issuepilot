import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BatchTriageBar } from '../src/content/ui/BatchTriageBar';
import { DrawerApp } from '../src/content/ui/DrawerApp';
import { PlaybookModal } from '../src/content/ui/PlaybookModal';
import { PromptStudioTab } from '../src/content/ui/PromptStudioTab';
import { ReplyStudioTab } from '../src/content/ui/ReplyStudioTab';
import { TriageReportTab } from '../src/content/ui/TriageReportTab';
import { OptionsApp } from '../src/options/OptionsApp';
import { PopupApp } from '../src/popup/PopupApp';
import { DEFAULT_SETTINGS } from '../src/shared/constants';
import { TRIAGE_PORT_NAME } from '../src/shared/messages';
import type { IssueContext, TriageReport } from '../src/shared/types';

const mockIssue: IssueContext = {
  owner: 'acme',
  repo: 'widget',
  issueNumber: 42,
  url: 'https://github.com/acme/widget/issues/42',
  title: 'Button fails to submit',
  body: 'When clicking submit, nothing happens.',
  state: 'open',
  author: 'alice',
  authorAssociation: 'NONE',
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  existingLabels: [],
  repoLabels: [{ name: 'bug', color: 'd73a4a', description: 'Bug report' }],
  comments: [],
  totalCommentCount: 0,
  commentsTruncated: false,
};

const mockReport: TriageReport = {
  verdict: {
    category: 'bug',
    priority: 'P1',
    confidence: 'high',
    recommendedAction: 'Request minimal repro and confirm',
    summary: 'Likely event handler regression.',
  },
  threadSummary: {
    progress: 'Reported by user',
    consensus: 'None yet',
    blockers: 'Missing browser version',
    waitingOn: 'author',
  },
  completeness: {
    provided: ['Description'],
    missing: ['Reproduction repo'],
  },
  similarIssues: [
    {
      number: 10,
      title: 'Safe GitHub Link',
      state: 'closed',
      isPullRequest: false,
      url: 'https://github.com/acme/widget/issues/10',
      reason: 'Similar symptom',
    },
    {
      number: 11,
      title: 'Unsafe XSS Link',
      state: 'open',
      isPullRequest: false,
      url: 'javascript:alert(1)',
      reason: 'Malicious URL test',
    },
  ],
  codePointers: [
    {
      path: 'src/submit.ts',
      lineRange: '10-20',
      url: 'https://github.com/acme/widget/blob/main/src/submit.ts#L10-L20',
      hypothesis: 'Submit handler early return',
    },
    {
      path: 'src/evil.ts',
      url: 'https://evil.example.com/bad',
      hypothesis: 'Non-github URL should not be linked',
    },
  ],
  suggestedLabels: [
    {
      name: 'bug',
      color: 'd73a4a',
      reason: 'Broken submit behavior',
    },
  ],
  replyDraft: 'Thanks for reporting! Could you share a minimal reproduction?',
  replyIntent: 'ask_repro',
  trace: [
    {
      id: 'step-1',
      round: 1,
      toolName: 'search_issues_and_prs',
      argsSummary: 'query="submit"',
      status: 'success',
      resultSummary: 'Found 1 similar issue',
      durationMs: 120,
    },
  ],
  tokenUsage: {
    promptTokens: 500,
    completionTokens: 200,
    totalTokens: 700,
  },
  generatedAt: '2026-01-02T00:00:00Z',
  model: 'gpt-4.1-mini',
};

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('TriageReportTab', () => {
  it('renders only https://github.com/ links and blocks unsafe URLs', () => {
    render(
      <TriageReportTab
        locale="en-US"
        owner="acme"
        repo="widget"
        issueNumber={42}
        report={mockReport}
      />,
    );

    const safeIssueLink = screen.getByRole('link', { name: /#10 Safe GitHub Link/i });
    expect(safeIssueLink.getAttribute('href')).toBe('https://github.com/acme/widget/issues/10');

    expect(screen.queryByRole('link', { name: /#11 Unsafe XSS Link/i })).toBeNull();
    expect(screen.getByText(/#11 Unsafe XSS Link/i)).toBeTruthy();

    const safeCodeLink = screen.getByRole('link', { name: /src\/submit\.ts:10-20/i });
    expect(safeCodeLink.getAttribute('href')).toContain('https://github.com/');

    expect(screen.queryByRole('link', { name: /src\/evil\.ts/i })).toBeNull();
    expect(screen.getByText('src/evil.ts')).toBeTruthy();
  });

  it('blocks cross-repo GitHub links to prevent phishing via prompt injection', () => {
    const crossRepoReport: TriageReport = {
      ...mockReport,
      similarIssues: [
        {
          number: 99,
          title: 'Cross Repo Phish',
          state: 'open',
          isPullRequest: false,
          url: 'https://github.com/attacker/evil-repo/issues/99',
          reason: 'Should not be linked',
        },
      ],
    };

    render(
      <TriageReportTab
        locale="en-US"
        owner="acme"
        repo="widget"
        issueNumber={42}
        report={crossRepoReport}
      />,
    );

    expect(screen.queryByRole('link', { name: /#99 Cross Repo Phish/i })).toBeNull();
    expect(screen.getByText(/#99 Cross Repo Phish/i)).toBeTruthy();
  });

  it('renders Release & Regression Check card when regressionCheck is present', () => {
    const regressionReport: TriageReport = {
      ...mockReport,
      regressionCheck: {
        status: 'likely_fixed',
        summary: 'Likely fixed in v2.3.1 via PR #128.',
        relatedRelease: 'v2.3.1',
        relatedPrNumber: 128,
        relatedPrUrl: 'https://github.com/acme/widget/pull/128',
      },
    };

    render(
      <TriageReportTab
        locale="en-US"
        owner="acme"
        repo="widget"
        issueNumber={42}
        report={regressionReport}
      />,
    );

    expect(screen.getByTestId('regression-card')).toBeTruthy();
    expect(screen.getByText('Likely Already Fixed')).toBeTruthy();
    expect(screen.getByText('Release: v2.3.1')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Related PR #128/i })).toBeTruthy();
  });

  it('shows graceful PAT fallback UI when APPLY_LABELS returns needs_pat', async () => {
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({
      ok: true,
      applyResult: {
        ok: false,
        appliedLabels: [],
        fallbackMode: 'needs_pat',
        message: 'No GitHub PAT configured.',
      },
    });

    render(
      <TriageReportTab
        locale="en-US"
        owner="acme"
        repo="widget"
        issueNumber={42}
        report={mockReport}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Apply Selected Labels' }));

    await waitFor(() => {
      expect(screen.getByTestId('labels-pat-fallback')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Copy Label Names' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Focus Native Labels Picker' })).toBeTruthy();
  });
});

describe('ReplyStudioTab', () => {
  it('confirms before appending when comment box already has user draft', () => {
    const textarea = document.createElement('textarea');
    textarea.id = 'new_comment_field';
    textarea.value = 'User existing draft';
    document.body.appendChild(textarea);

    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);

    render(
      <ReplyStudioTab
        locale="en-US"
        replyDraft="AI generated reply"
        replyIntent="ask_repro"
        isRewriting={false}
        rewriteError={null}
        onRewrite={vi.fn()}
      />,
    );

    const insertBtn = screen.getByRole('button', { name: 'Insert into Comment Box' });

    // First click: user cancels -> existing draft untouched
    fireEvent.click(insertBtn);
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(textarea.value).toBe('User existing draft');

    // Second click: user confirms -> appended without overwriting
    fireEvent.click(insertBtn);
    expect(confirmSpy).toHaveBeenCalledTimes(2);
    expect(textarea.value).toBe('User existing draft\n\nAI generated reply');
  });
});

describe('DrawerApp', () => {
  it('loads settings, connects to triage port, and shows NO_API_KEY action', async () => {
    const portListeners: Array<(msg: unknown) => void> = [];
    const mockPort = {
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onMessage: {
        addListener: vi.fn((fn: (msg: unknown) => void) => portListeners.push(fn)),
        removeListener: vi.fn(),
      },
      onDisconnect: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    };

    vi.mocked(chrome.runtime.connect).mockReturnValue(mockPort as unknown as chrome.runtime.Port);
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (msg: unknown) => {
      const req = msg as { type: string };
      if (req.type === 'GET_CONTENT_CONFIG') {
        return {
          ok: true,
          uiLocale: 'en-US',
          playbooks: {},
        };
      }
      if (req.type === 'GET_CACHE_STATUS') {
        return { ok: true, cacheCount: 0, cachedEntry: null, isStale: false };
      }
      return { ok: true };
    });

    render(<DrawerApp issue={mockIssue} initialOpen={true} />);

    const analyzeBtns = await screen.findAllByRole('button', { name: 'Analyze Issue' });
    fireEvent.click(analyzeBtns[0]);

    expect(chrome.runtime.connect).toHaveBeenCalledWith({ name: TRIAGE_PORT_NAME });
    expect(mockPort.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'START_TRIAGE' }),
    );

    const sentMsg = mockPort.postMessage.mock.calls[0][0] as { requestId: string };
    act(() => {
      for (const listener of portListeners) {
        listener({
          type: 'TRIAGE_ERROR',
          requestId: sentMsg.requestId,
          code: 'NO_API_KEY',
          message: 'Missing key',
        });
      }
    });

    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy();
    });
    expect(screen.getByRole('button', { name: 'Open Settings' })).toBeTruthy();
  });

  it('does not re-run GET_CONTENT_CONFIG when locale updates', async () => {
    let configCallCount = 0;
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (msg: unknown) => {
      const req = msg as { type: string };
      if (req.type === 'GET_CONTENT_CONFIG') {
        configCallCount += 1;
        return {
          ok: true,
          uiLocale: 'zh-CN',
          playbooks: {},
        };
      }
      if (req.type === 'GET_CACHE_STATUS') {
        return { ok: true, cacheCount: 0, cachedEntry: null, isStale: false };
      }
      return { ok: true };
    });

    render(<DrawerApp issue={mockIssue} initialOpen={true} />);

    await screen.findAllByRole('button', { name: '开始分析' });
    expect(configCallCount).toBe(1);
  });

  it('sends OPEN_OPTIONS message to background when clicking Settings in drawer', async () => {
    const sendSpy = vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (msg: unknown) => {
      const req = msg as { type: string };
      if (req.type === 'GET_CONTENT_CONFIG') {
        return { ok: true, uiLocale: 'en-US', playbooks: {} };
      }
      if (req.type === 'GET_CACHE_STATUS') {
        return { ok: true, cacheCount: 0, cachedEntry: null, isStale: false };
      }
      return { ok: true, message: 'Options page opened.' };
    });

    render(<DrawerApp issue={mockIssue} initialOpen={true} />);

    const settingsBtn = await screen.findByRole('button', { name: 'Settings' });
    fireEvent.click(settingsBtn);

    expect(sendSpy).toHaveBeenCalledWith({ type: 'OPEN_OPTIONS' });
  });

  it('switches UI and translates loaded report when clicking top-right ZH/EN toggle', async () => {
    const portListeners: Array<(msg: unknown) => void> = [];
    const mockPort = {
      postMessage: vi.fn(),
      disconnect: vi.fn(),
      onMessage: {
        addListener: vi.fn((fn: (msg: unknown) => void) => portListeners.push(fn)),
        removeListener: vi.fn(),
      },
      onDisconnect: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    };

    vi.mocked(chrome.runtime.connect).mockReturnValue(mockPort as unknown as chrome.runtime.Port);
    const sendSpy = vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (msg: unknown) => {
      const req = msg as { type: string };
      if (req.type === 'GET_CONTENT_CONFIG') {
        return { ok: true, uiLocale: 'en-US', playbooks: {} };
      }
      if (req.type === 'GET_CACHE_STATUS') {
        return {
          ok: true,
          cacheCount: 1,
          cachedEntry: {
            issueKey: 'acme/widget#42',
            issueUpdatedAt: mockIssue.updatedAt,
            commentCount: 0,
            playbookHash: 'h',
            report: mockReport,
            lastAccessedAt: Date.now(),
          },
          isStale: false,
        };
      }
      if (req.type === 'SET_LOCALE') {
        return { ok: true, uiLocale: 'zh-CN' };
      }
      return { ok: true };
    });

    render(<DrawerApp issue={mockIssue} initialOpen={true} />);

    // Initially rendered in English
    expect(await screen.findByText('Likely event handler regression.')).toBeTruthy();

    // Click top-right ZH/EN toggle
    const toggleBtn = screen.getByTestId('locale-toggle');
    fireEvent.click(toggleBtn);

    expect(sendSpy).toHaveBeenCalledWith({ type: 'SET_LOCALE', locale: 'zh-CN' });
    expect(mockPort.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'TRANSLATE_REPORT', targetLocale: 'zh-CN' }),
    );

    const translateMsg = mockPort.postMessage.mock.calls[0][0] as { requestId: string };
    act(() => {
      for (const listener of portListeners) {
        listener({
          type: 'REPORT_TRANSLATE_COMPLETE',
          requestId: translateMsg.requestId,
          locale: 'zh-CN',
          report: {
            ...mockReport,
            verdict: { ...mockReport.verdict, summary: '可能是事件处理器回归问题。' },
          },
        });
      }
    });

    expect(await screen.findByText('可能是事件处理器回归问题。')).toBeTruthy();
    expect(screen.getByText('缺陷')).toBeTruthy();
  });

  it('supports drag-to-resize and double-click width reset on the drawer', async () => {
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (msg: unknown) => {
      const req = msg as { type: string };
      if (req.type === 'GET_CONTENT_CONFIG') {
        return { ok: true, uiLocale: 'zh-CN', playbooks: {} };
      }
      if (req.type === 'GET_CACHE_STATUS') {
        return { ok: true, cacheCount: 0, cachedEntry: null, isStale: false };
      }
      return { ok: true };
    });

    const originalInnerWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1400 });

    render(<DrawerApp issue={mockIssue} initialOpen={true} />);

    const drawer = await screen.findByTestId('issuepilot-drawer');
    const handle = screen.getByTestId('drawer-resize-handle');

    fireEvent.mouseDown(handle, { clientX: 980 });
    fireEvent.mouseMove(window, { clientX: 800 });
    fireEvent.mouseUp(window);

    expect(drawer.style.width).toBe('600px');

    fireEvent.doubleClick(handle);
    expect(drawer.style.width).toBe('420px');

    Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalInnerWidth });
  });
});

describe('PopupApp', () => {
  it('shows local keyless badge when baseUrl is localhost and apiKey is empty', async () => {
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (msg: unknown) => {
      const req = msg as { type: string };
      if (req.type === 'GET_SETTINGS') {
        return {
          ok: true,
          settings: {
            ...DEFAULT_SETTINGS,
            uiLocale: 'en-US',
            provider: {
              kind: 'openai_compatible',
              baseUrl: 'http://localhost:11434/v1',
              apiKey: '',
              model: 'qwen2.5-coder:14b',
            },
          },
        };
      }
      if (req.type === 'GET_CACHE_STATUS') {
        return { ok: true, cacheCount: 2 };
      }
      return { ok: true };
    });

    render(<PopupApp />);

    expect(await screen.findByText('Local (No key)')).toBeTruthy();
    expect(screen.queryByText('Not configured')).toBeNull();
  });

  it('recognizes GitHub /issues list page in popup current tab status', async () => {
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (msg: unknown) => {
      const req = msg as { type: string };
      if (req.type === 'GET_SETTINGS') {
        return { ok: true, settings: { ...DEFAULT_SETTINGS, uiLocale: 'zh-CN' } };
      }
      if (req.type === 'GET_CACHE_STATUS') {
        return { ok: true, cacheCount: 0 };
      }
      return { ok: true };
    });
    vi.mocked(chrome.tabs.query).mockResolvedValueOnce([
      { url: 'https://github.com/rainnn-w/fif-changeScore/issues' } as chrome.tabs.Tab,
    ]);

    render(<PopupApp />);

    expect(
      await screen.findByText('rainnn-w/fif-changeScore（Issue 列表页）'),
    ).toBeTruthy();
  });
});

describe('OptionsApp', () => {
  it('aborts save and shows permissionDenied when host permission is denied', async () => {
    const sendSpy = vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (msg: unknown) => {
      const req = msg as { type: string };
      if (req.type === 'GET_SETTINGS') {
        return {
          ok: true,
          settings: { ...DEFAULT_SETTINGS, uiLocale: 'en-US' },
        };
      }
      if (req.type === 'GET_CACHE_STATUS') {
        return { ok: true, cacheCount: 0 };
      }
      return { ok: true };
    });

    const originalPermissions = chrome.permissions;
    Object.defineProperty(chrome, 'permissions', {
      configurable: true,
      value: {
        contains: vi.fn().mockResolvedValue(false),
        request: vi.fn().mockResolvedValue(false),
      },
    });

    render(<OptionsApp />);

    const saveBtns = await screen.findAllByRole('button', { name: 'Save Settings' });
    expect(saveBtns).toHaveLength(1);
    fireEvent.click(saveBtns[0]);

    expect(
      await screen.findByText('Host permission was not granted for this custom API Base URL.'),
    ).toBeTruthy();
    expect(screen.getByTestId('save-toast')).toBeTruthy();
    expect(sendSpy).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'SAVE_SETTINGS' }));

    Object.defineProperty(chrome, 'permissions', {
      configurable: true,
      value: originalPermissions,
    });
  });

  it('shows toast reminder when settings are saved successfully', async () => {
    vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (msg: unknown) => {
      const req = msg as { type: string };
      if (req.type === 'GET_SETTINGS') {
        return {
          ok: true,
          settings: { ...DEFAULT_SETTINGS, uiLocale: 'en-US' },
        };
      }
      if (req.type === 'GET_CACHE_STATUS') {
        return { ok: true, cacheCount: 0 };
      }
      if (req.type === 'SAVE_SETTINGS') {
        return { ok: true, settings: DEFAULT_SETTINGS };
      }
      return { ok: true };
    });

    const originalPermissions = chrome.permissions;
    Object.defineProperty(chrome, 'permissions', {
      configurable: true,
      value: {
        contains: vi.fn().mockResolvedValue(true),
        request: vi.fn().mockResolvedValue(true),
      },
    });

    render(<OptionsApp />);

    const saveBtn = await screen.findByRole('button', { name: 'Save Settings' });
    fireEvent.click(saveBtn);

    const toast = await screen.findByTestId('save-toast');
    expect(toast.textContent).toContain('Settings saved');

    Object.defineProperty(chrome, 'permissions', {
      configurable: true,
      value: originalPermissions,
    });
  });
});

describe('PlaybookModal & BatchTriageBar', () => {
  it('bootstraps playbook rules from repository docs via BOOTSTRAP_PLAYBOOK', async () => {
    vi.mocked(chrome.runtime.sendMessage).mockResolvedValueOnce({
      ok: true,
      rules: '- Require Node version\n- Route Q&A to Discussions',
      sourceFiles: ['CONTRIBUTING.md'],
    });

    render(
      <PlaybookModal
        locale="en-US"
        repoFullName="acme/widget"
        onSaved={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId('playbook-bootstrap-btn'));

    await waitFor(() => {
      const textarea = screen.getByLabelText(/Custom triage rules/i) as HTMLTextAreaElement;
      expect(textarea.value).toContain('Route Q&A to Discussions');
    });
    expect(screen.getByText(/Synthesized from: CONTRIBUTING\.md/i)).toBeTruthy();
  });

  it('runs batch pre-triage on issues list and renders inline badges', async () => {
    const link = document.createElement('a');
    link.href = 'https://github.com/acme/widget/issues/8';
    link.textContent = 'Crash on upload';
    const li = document.createElement('li');
    li.appendChild(link);
    document.body.appendChild(li);

    vi.mocked(chrome.runtime.sendMessage).mockImplementation(async (msg: unknown) => {
      const req = msg as { type: string };
      if (req.type === 'GET_CONTENT_CONFIG') {
        return { ok: true, uiLocale: 'en-US', playbooks: {} };
      }
      if (req.type === 'BATCH_PRE_TRIAGE') {
        return {
          ok: true,
          results: [
            {
              number: 8,
              priority: 'P1',
              category: 'bug',
              flags: ['high_priority', 'missing_repro'],
              oneLineReason: 'Upload crash missing repro steps',
            },
          ],
          tokenUsage: { promptTokens: 100, completionTokens: 40, totalTokens: 140 },
        };
      }
      return { ok: true };
    });

    render(
      <BatchTriageBar
        owner="acme"
        repo="widget"
        initialOpen={true}
        rows={[
          {
            item: {
              number: 8,
              title: 'Crash on upload',
              url: 'https://github.com/acme/widget/issues/8',
              labels: [],
              commentCount: 0,
              author: 'alice',
            },
            row: li,
            titleLink: link,
          },
        ]}
      />,
    );

    fireEvent.click(await screen.findByTestId('batch-triage-run'));

    expect(await screen.findByText('Upload crash missing repro steps')).toBeTruthy();
    expect(document.querySelectorAll('[data-issuepilot-batch-badge="true"]')).toHaveLength(1);
  });

  it('switches PromptStudioTab modes and copies generated AI fix prompt to clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    render(
      <PromptStudioTab
        locale="zh-CN"
        issue={mockIssue}
        report={mockReport}
      />,
    );

    const textarea = screen.getByTestId('ai-fix-prompt-textarea') as HTMLTextAreaElement;
    expect(textarea.value).toContain('src/submit.ts:10-20');
    expect(textarea.value).toContain('补充测试');

    fireEvent.click(screen.getByTestId('prompt-mode-investigate_only'));
    expect(textarea.value).toContain('先不要修改代码');

    fireEvent.click(screen.getByTestId('copy-ai-prompt-btn'));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(expect.stringContaining('src/submit.ts:10-20'));
    });
  });
});
