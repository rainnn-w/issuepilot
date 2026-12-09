import { describe, expect, it, vi } from 'vitest';
import {
  applyIssueLabels,
  executeGitHubTool,
  fetchIssueSupplement,
  fetchRepoLabels,
  fetchRepoPlaybookSources,
  fetchRepoReleaseAndPrContext,
  GitHubApiError,
  GitHubClient,
  testGitHubConnection,
} from '../src/github';
import { MAX_FILE_READ_CHARS, MAX_FILE_READ_LINES } from '../src/shared/constants';
import { setCachedRepoLabels } from '../src/storage';

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function makeJsonResponse(
  body: unknown,
  init: { status?: number; headers?: Record<string, string> } = {},
): Response {
  const status = init.status ?? 200;
  return new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
}

describe('github/client', () => {
  it('sets required headers and omits Authorization when PAT is empty', async () => {
    const fetchMock = vi.fn(async () =>
      makeJsonResponse(
        { ok: true },
        {
          headers: {
            'X-RateLimit-Remaining': '58',
            'X-RateLimit-Limit': '60',
            'X-RateLimit-Reset': '1700000000',
          },
        },
      ),
    );

    const client = new GitHubClient('', fetchMock);
    const res = await client.request<{ ok: boolean }>('/rate_limit');

    expect(res.data.ok).toBe(true);
    expect(res.rateLimit).toEqual({
      remaining: 58,
      limit: 60,
      resetAt: 1700000000 * 1000,
    });

    const [, reqInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = reqInit.headers as Record<string, string>;
    expect(headers.Accept).toBe('application/vnd.github+json');
    expect(headers['X-GitHub-Api-Version']).toBe('2022-11-28');
    expect(headers.Authorization).toBeUndefined();
  });

  it('includes Bearer token when PAT is provided and redacts PAT from errors', async () => {
    const secretPat = 'ghp_super_secret_token_123';
    const fetchMock = vi.fn(async () =>
      makeJsonResponse(
        { message: `Bad credentials for ${secretPat}` },
        { status: 401 },
      ),
    );

    const client = new GitHubClient(secretPat, fetchMock);
    await expect(client.request('/user')).rejects.toThrowError(GitHubApiError);

    try {
      await client.request('/user');
    } catch (err) {
      const apiErr = err as GitHubApiError;
      expect(apiErr.status).toBe(401);
      expect(apiErr.code).toBe('unauthorized');
      expect(apiErr.message).not.toContain(secretPat);
      expect(apiErr.message).toContain('[REDACTED]');
    }

    const [, reqInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const headers = reqInit.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${secretPat}`);
  });

  it('classifies rate limit and HTTP error codes accurately', async () => {
    const rateLimitedFetch = vi.fn(async () =>
      makeJsonResponse(
        { message: 'API rate limit exceeded' },
        {
          status: 403,
          headers: {
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Limit': '60',
            'X-RateLimit-Reset': '1700000100',
          },
        },
      ),
    );

    const client = new GitHubClient('', rateLimitedFetch);
    try {
      await client.request('/repos/a/b');
      expect.unreachable('Should have thrown');
    } catch (err) {
      const apiErr = err as GitHubApiError;
      expect(apiErr.code).toBe('rate_limited');
      expect(apiErr.rateLimit?.remaining).toBe(0);
    }

    const networkClient = new GitHubClient(
      '',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    await expect(networkClient.request('/repos/a/b')).rejects.toMatchObject({
      code: 'network',
      status: 0,
    });
  });

  it('refuses non-api.github.com and non-HTTPS URLs before sending requests', async () => {
    const fetchMock = vi.fn();
    const client = new GitHubClient('ghp_secret_pat', fetchMock);

    for (const badUrl of [
      'https://evil.example.com/user',
      'http://api.github.com/user',
      'https://api.github.com.evil.com/user',
    ]) {
      await expect(client.request(badUrl)).rejects.toMatchObject({
        name: 'GitHubApiError',
        status: 0,
        code: 'http_error',
        message: 'Refusing to send request to non-GitHub API host.',
      });
    }

    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('github/tools', () => {
  it('search_issues_and_prs scopes strictly to repo and maps items', async () => {
    const fetchMock = vi.fn(async () =>
      makeJsonResponse({
        items: [
          {
            number: 12,
            title: 'Crash on startup',
            state: 'open',
            html_url: 'https://github.com/acme/app/issues/12',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-02T00:00:00Z',
            comments: 4,
            labels: [{ name: 'bug' }],
            body: 'Stack trace here',
          },
          {
            number: 15,
            title: 'Fix crash on startup',
            state: 'closed',
            pull_request: { url: 'https://api.github.com/repos/acme/app/pulls/15' },
            html_url: 'https://github.com/acme/app/pull/15',
            created_at: '2026-01-02T00:00:00Z',
            updated_at: '2026-01-03T00:00:00Z',
            comments: 1,
            labels: ['fix'],
            body: null,
          },
        ],
      }),
    );

    const client = new GitHubClient('', fetchMock);
    const result = (await executeGitHubTool(
      'search_issues_and_prs',
      { query: 'startup crash', state: 'open', type: 'issue', limit: 5 },
      { client, owner: 'acme', repo: 'app', hasPat: false },
    )) as { items: Array<Record<string, unknown>> };

    const [url] = fetchMock.mock.calls[0] as unknown as [string];
    expect(url).toContain(
      encodeURIComponent('startup crash repo:acme/app is:open is:issue'),
    );
    expect(url).toContain('per_page=5');

    expect(result.items).toHaveLength(2);
    expect(result.items[0]).toMatchObject({
      number: 12,
      isPullRequest: false,
      labels: ['bug'],
      bodyPreview: 'Stack trace here',
    });
    expect(result.items[1]).toMatchObject({
      number: 15,
      isPullRequest: true,
      labels: ['fix'],
      bodyPreview: '',
    });
  });

  it('search_code degrades gracefully without PAT and executes with PAT', async () => {
    const fetchMock = vi.fn(async () =>
      makeJsonResponse({
        items: [
          {
            path: 'src/auth.ts',
            html_url: 'https://github.com/acme/app/blob/main/src/auth.ts',
            text_matches: [{ fragment: 'export function verifyToken() {}' }],
          },
        ],
      }),
    );
    const client = new GitHubClient('', fetchMock);

    const degraded = await executeGitHubTool(
      'search_code',
      { query: 'verifyToken' },
      { client, owner: 'acme', repo: 'app', hasPat: false },
    );
    expect(degraded).toEqual({
      degraded: true,
      reason: 'NO_PAT',
      message:
        'Code Search requires a GitHub PAT. Use read_repo_file on known paths from stack traces or skip code search.',
    });
    expect(fetchMock).not.toHaveBeenCalled();

    const patClient = new GitHubClient('ghp_test_pat', fetchMock);
    const ok = await executeGitHubTool(
      'search_code',
      { query: 'verifyToken', path: 'src/' },
      { client: patClient, owner: 'acme', repo: 'app', hasPat: true },
    );
    expect(ok).toEqual({
      degraded: false,
      items: [
        {
          path: 'src/auth.ts',
          htmlUrl: 'https://github.com/acme/app/blob/main/src/auth.ts',
          matches: ['export function verifyToken() {}'],
        },
      ],
    });

    const [url, reqInit] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toContain(encodeURIComponent('verifyToken repo:acme/app path:src/'));
    expect((reqInit.headers as Record<string, string>).Accept).toBe(
      'application/vnd.github.text-match+json',
    );
  });

  it('read_repo_file rejects path traversal and decodes UTF-8 base64 accurately', async () => {
    const client = new GitHubClient('', vi.fn());

    for (const badPath of [
      '../secret.txt',
      '%2e%2e/secret.txt',
      'src//file.ts',
      '/etc/passwd',
      'src\\file.ts',
      'a\0b',
      './foo.ts',
    ]) {
      await expect(
        executeGitHubTool(
          'read_repo_file',
          { path: badPath },
          { client, owner: 'acme', repo: 'app', hasPat: false },
        ),
      ).rejects.toThrow(/Invalid file path/);
    }

    const utf8Text = 'line1: 你好世界\nline2: 🚀 IssuePilot\nline3: café';
    const fetchMock = vi.fn(async () =>
      makeJsonResponse({
        type: 'file',
        path: 'docs/readme.md',
        encoding: 'base64',
        content: encodeUtf8Base64(utf8Text),
        html_url: 'https://github.com/acme/app/blob/main/docs/readme.md',
      }),
    );

    const utfClient = new GitHubClient('', fetchMock);
    const res = (await executeGitHubTool(
      'read_repo_file',
      { path: 'docs/readme.md', start_line: 1, end_line: 2 },
      { client: utfClient, owner: 'acme', repo: 'app', hasPat: false },
    )) as Record<string, unknown>;

    expect(res).toEqual({
      path: 'docs/readme.md',
      totalLines: 3,
      startLine: 1,
      endLine: 2,
      truncated: false,
      content: 'line1: 你好世界\nline2: 🚀 IssuePilot',
      htmlUrl: 'https://github.com/acme/app/blob/main/docs/readme.md',
    });
  });

  it('read_repo_file clamps to MAX_FILE_READ_LINES and MAX_FILE_READ_CHARS', async () => {
    const manyLines = Array.from({ length: 250 }, (_, i) => `line ${i + 1}: ${'x'.repeat(60)}`).join('\n');
    const fetchMock = vi.fn(async () =>
      makeJsonResponse({
        type: 'file',
        path: 'big.txt',
        encoding: 'base64',
        content: encodeUtf8Base64(manyLines),
        html_url: 'https://github.com/acme/app/blob/main/big.txt',
      }),
    );

    const client = new GitHubClient('', fetchMock);
    const res = (await executeGitHubTool(
      'read_repo_file',
      { path: 'big.txt' },
      { client, owner: 'acme', repo: 'app', hasPat: false },
    )) as { endLine: number; truncated: boolean; content: string; totalLines: number };

    expect(res.totalLines).toBe(250);
    expect(res.endLine).toBe(MAX_FILE_READ_LINES);
    expect(res.truncated).toBe(true);
    expect(res.content.length).toBeLessThanOrEqual(MAX_FILE_READ_CHARS);
  });

  it('degrades gracefully with PAT guidance when GitHub API rate limit is exceeded', async () => {
    const fetchMock = vi.fn(async () =>
      makeJsonResponse(
        { message: 'API rate limit exceeded for 1.2.3.4.' },
        {
          status: 403,
          headers: {
            'X-RateLimit-Remaining': '0',
            'X-RateLimit-Limit': '60',
            'X-RateLimit-Reset': '1700000100',
          },
        },
      ),
    );
    const client = new GitHubClient('', fetchMock);
    const res = await executeGitHubTool(
      'read_repo_file',
      { path: 'src/upload.js' },
      { client, owner: 'acme', repo: 'app', hasPat: false },
    );

    expect(res).toMatchObject({
      degraded: true,
      reason: 'RATE_LIMITED',
    });
    expect((res as { message: string }).message).toContain('GitHub PAT');
  });
});

describe('github/actions', () => {
  it('fetchRepoLabels paginates up to 2 pages and caches labels', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => ({
      name: `label-${i}`,
      color: 'ffffff',
      description: null,
    }));
    const page2 = [{ name: 'label-100', color: '000000', description: 'Last' }];

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(makeJsonResponse(page1))
      .mockResolvedValueOnce(makeJsonResponse(page2));

    const client = new GitHubClient('', fetchMock);
    const { labels } = await fetchRepoLabels(client, 'acme', 'app');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(labels).toHaveLength(101);
    expect(labels[100]).toEqual({ name: 'label-100', color: '000000', description: 'Last' });
  });

  it('fetchIssueSupplement uses cached labels and never throws on errors', async () => {
    await setCachedRepoLabels('acme/app', [
      { name: 'bug', color: 'd73a4a', description: '' },
    ]);

    const fetchMock = vi.fn(async () => {
      throw new Error('Network down');
    });
    const client = new GitHubClient('', fetchMock);

    const supplement = await fetchIssueSupplement(client, 'acme', 'app', 1);
    expect(supplement.repoLabels).toEqual([
      { name: 'bug', color: 'd73a4a', description: '' },
    ]);
    expect(supplement.updatedAt).toBeUndefined();
  });

  it('fetchRepoReleaseAndPrContext fetches releases and merged PRs and caches them', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/releases')) {
        return makeJsonResponse([
          {
            tag_name: 'v2.3.1',
            name: 'Release 2.3.1',
            published_at: '2026-12-01T00:00:00Z',
            html_url: 'https://github.com/acme/rel/releases/tag/v2.3.1',
            body: 'Fixes large upload crash',
          },
        ]);
      }
      return makeJsonResponse([
        {
          number: 128,
          title: 'Fix streaming upload buffer',
          merged_at: '2026-11-30T00:00:00Z',
          html_url: 'https://github.com/acme/rel/pull/128',
        },
        {
          number: 129,
          title: 'Closed without merge',
          merged_at: null,
          html_url: 'https://github.com/acme/rel/pull/129',
        },
      ]);
    });

    const client = new GitHubClient('', fetchMock as unknown as typeof fetch);
    const first = await fetchRepoReleaseAndPrContext(client, 'acme', 'rel');
    expect(first.releases).toHaveLength(1);
    expect(first.releases[0].tagName).toBe('v2.3.1');
    expect(first.mergedPrs).toHaveLength(1);
    expect(first.mergedPrs[0].number).toBe(128);

    // Second call should hit cache without extra network requests
    const callsAfterFirst = fetchMock.mock.calls.length;
    const second = await fetchRepoReleaseAndPrContext(client, 'acme', 'rel');
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
    expect(second.mergedPrs[0].number).toBe(128);
  });

  it('fetchRepoPlaybookSources reads ISSUE_TEMPLATE, CONTRIBUTING.md, and SECURITY.md', async () => {
    await setCachedRepoLabels('acme/docs', [{ name: 'bug', color: 'd73a4a', description: '' }]);
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/contents/.github/ISSUE_TEMPLATE')) {
        return makeJsonResponse([{ type: 'file', path: '.github/ISSUE_TEMPLATE/bug.yml' }]);
      }
      if (u.includes('ISSUE_TEMPLATE/bug.yml')) {
        return makeJsonResponse({
          type: 'file',
          path: '.github/ISSUE_TEMPLATE/bug.yml',
          encoding: 'base64',
          content: encodeUtf8Base64('name: Bug Report\nbody:\n  - id: repro'),
        });
      }
      if (u.endsWith('/contents/CONTRIBUTING.md')) {
        return makeJsonResponse({
          type: 'file',
          path: 'CONTRIBUTING.md',
          encoding: 'base64',
          content: encodeUtf8Base64('Please ask questions in Discussions.'),
        });
      }
      if (u.endsWith('/contents/SECURITY.md')) {
        return makeJsonResponse({
          type: 'file',
          path: 'SECURITY.md',
          encoding: 'base64',
          content: encodeUtf8Base64('Report security bugs privately.'),
        });
      }
      return makeJsonResponse({ message: 'Not Found' }, { status: 404 });
    });

    const client = new GitHubClient('', fetchMock as unknown as typeof fetch);
    const sources = await fetchRepoPlaybookSources(client, 'acme', 'docs');
    expect(sources.files.map((f) => f.path)).toEqual([
      '.github/ISSUE_TEMPLATE/bug.yml',
      'CONTRIBUTING.md',
      'SECURITY.md',
    ]);
    expect(sources.labels).toEqual(['bug']);
  });

  it('applyIssueLabels handles needs_pat, success, insufficient_scope, and rate_limited', async () => {
    const clientNoPat = new GitHubClient('');
    expect(
      await applyIssueLabels(clientNoPat, 'acme', 'app', 1, ['bug'], false),
    ).toMatchObject({
      ok: false,
      appliedLabels: [],
      fallbackMode: 'needs_pat',
    });

    const okClient = new GitHubClient(
      'pat',
      vi.fn(async () => makeJsonResponse([{ name: 'bug' }])),
    );
    expect(
      await applyIssueLabels(okClient, 'acme', 'app', 1, ['bug', 'bug', 'P1'], true),
    ).toMatchObject({
      ok: true,
      appliedLabels: ['bug', 'P1'],
    });

    const forbiddenClient = new GitHubClient(
      'pat',
      vi.fn(async () => makeJsonResponse({ message: 'Resource not accessible' }, { status: 403 })),
    );
    expect(
      await applyIssueLabels(forbiddenClient, 'acme', 'app', 1, ['bug'], true),
    ).toMatchObject({
      ok: false,
      fallbackMode: 'insufficient_scope',
    });

    const rateClient = new GitHubClient(
      'pat',
      vi.fn(async () => makeJsonResponse({ message: 'Too many requests' }, { status: 429 })),
    );
    expect(
      await applyIssueLabels(rateClient, 'acme', 'app', 1, ['bug'], true),
    ).toMatchObject({
      ok: false,
      fallbackMode: 'rate_limited',
    });

    const unauthorizedClient = new GitHubClient(
      'pat',
      vi.fn(async () => makeJsonResponse({ message: 'Bad credentials' }, { status: 401 })),
    );
    expect(
      await applyIssueLabels(unauthorizedClient, 'acme', 'app', 1, ['bug'], true),
    ).toMatchObject({
      ok: false,
      appliedLabels: [],
      fallbackMode: 'insufficient_scope',
    });

    const notFoundClient = new GitHubClient(
      'pat',
      vi.fn(async () => makeJsonResponse({ message: 'Not Found' }, { status: 404 })),
    );
    expect(
      await applyIssueLabels(notFoundClient, 'acme', 'app', 1, ['bug'], true),
    ).toMatchObject({
      ok: false,
      appliedLabels: [],
      fallbackMode: 'error',
    });

    const networkErrorClient = new GitHubClient(
      'pat',
      vi.fn(async () => {
        throw new TypeError('Network failure');
      }),
    );
    expect(
      await applyIssueLabels(networkErrorClient, 'acme', 'app', 1, ['bug'], true),
    ).toMatchObject({
      ok: false,
      appliedLabels: [],
      fallbackMode: 'error',
    });

    const unusedFetch = vi.fn();
    const emptyLabelsClient = new GitHubClient('pat', unusedFetch);
    expect(
      await applyIssueLabels(emptyLabelsClient, 'acme', 'app', 1, ['', '   '], true),
    ).toEqual({
      ok: true,
      appliedLabels: [],
      message: 'No labels selected to apply.',
    });
    expect(unusedFetch).not.toHaveBeenCalled();
  });

  it('testGitHubConnection tests /user with PAT and /rate_limit without PAT', async () => {
    const originalFetch = globalThis.fetch;
    try {
      globalThis.fetch = vi.fn(async (url) => {
        if (String(url).endsWith('/user')) {
          return makeJsonResponse({ login: 'octocat' });
        }
        return makeJsonResponse(
          {},
          { headers: { 'X-RateLimit-Remaining': '59', 'X-RateLimit-Limit': '60' } },
        );
      }) as typeof fetch;

      const withPat = await testGitHubConnection('ghp_123');
      expect(withPat.ok).toBe(true);
      expect(withPat.message).toContain('@octocat');

      const withoutPat = await testGitHubConnection('');
      expect(withoutPat.ok).toBe(true);
      expect(withoutPat.message).toContain('59/60');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
