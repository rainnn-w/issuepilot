import { MAX_FILE_READ_CHARS, MAX_FILE_READ_LINES } from '../shared/constants';
import { GitHubApiError, type GitHubClient } from './client';

export interface GitHubToolDefinition {
  name: 'search_issues_and_prs' | 'search_code' | 'read_repo_file';
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required: string[];
  };
}

export const GITHUB_TOOL_DEFINITIONS: GitHubToolDefinition[] = [
  {
    name: 'search_issues_and_prs',
    description:
      'Search issues and pull requests within the current GitHub repository to find duplicates, related issues, or prior fixes.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Search keywords or error message.',
        },
        state: {
          type: 'string',
          enum: ['open', 'closed', 'all'],
          description: 'Filter by issue/PR state.',
        },
        type: {
          type: 'string',
          enum: ['issue', 'pr', 'all'],
          description: 'Filter by issues or pull requests.',
        },
        limit: {
          type: 'number',
          description: 'Maximum results to return (1-20, default 10).',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'search_code',
    description:
      'Search source code in the current GitHub repository. Requires a GitHub PAT; returns a degraded notice if no PAT is configured.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Code symbol, error string, or identifier to search for.',
        },
        path: {
          type: 'string',
          description: 'Optional directory or file path prefix filter.',
        },
        limit: {
          type: 'number',
          description: 'Maximum results to return (1-20, default 10).',
        },
      },
      required: ['query'],
    },
  },
  {
    name: 'read_repo_file',
    description:
      'Read a file from the current GitHub repository by relative path, optionally specifying start_line and end_line (max 200 lines per read).',
    parameters: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'Relative path inside the repository (e.g. "src/index.ts").',
        },
        start_line: {
          type: 'number',
          description: '1-based starting line number (default 1).',
        },
        end_line: {
          type: 'number',
          description: '1-based ending line number (clamped to 200 lines from start_line).',
        },
      },
      required: ['path'],
    },
  },
];

export interface GitHubToolContext {
  client: GitHubClient;
  owner: string;
  repo: string;
  hasPat: boolean;
  signal?: AbortSignal;
}

interface RawSearchIssuesResponse {
  items: Array<{
    number: number;
    title: string;
    state: 'open' | 'closed';
    pull_request?: unknown;
    html_url: string;
    created_at: string;
    updated_at: string;
    comments: number;
    labels?: Array<string | { name?: string }>;
    body?: string | null;
  }>;
}

interface RawSearchCodeResponse {
  items: Array<{
    path: string;
    html_url: string;
    text_matches?: Array<{ fragment?: string }>;
  }>;
}

interface RawContentsResponse {
  type?: string;
  path?: string;
  encoding?: string;
  content?: string;
  html_url?: string;
}

function clampLimit(raw: unknown, fallback = 10): number {
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.min(20, Math.max(1, Math.floor(num)));
}

function decodeBase64Utf8(base64Content: string): string {
  const cleaned = base64Content.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function validateRepoFilePath(rawPath: unknown): string {
  if (typeof rawPath !== 'string' || !rawPath.trim()) {
    throw new Error('Invalid file path: path must be a non-empty string.');
  }
  const path = rawPath.trim();
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    throw new Error('Invalid file path: malformed percent-encoding.');
  }
  const hasUnsafeSegmentOrChars = (candidate: string): boolean =>
    candidate.includes('\0') ||
    candidate.startsWith('/') ||
    candidate.includes('\\') ||
    candidate.split('/').some((seg) => seg === '..' || seg === '.' || seg === '');
  if (hasUnsafeSegmentOrChars(path) || hasUnsafeSegmentOrChars(decoded)) {
    throw new Error(
      'Invalid file path: path traversal, backslashes, null bytes, empty segments, and leading slashes are not allowed.',
    );
  }
  return path;
}

async function runSearchIssuesAndPrs(
  args: Record<string, unknown>,
  ctx: GitHubToolContext,
) {
  const rawQuery = typeof args.query === 'string' ? args.query.trim() : '';
  const query = rawQuery.replace(/\b(?:repo|org|user):\S+/gi, '').trim();
  if (!query) {
    throw new Error('search_issues_and_prs requires a non-empty query.');
  }

  const qualifiers: string[] = [`repo:${ctx.owner}/${ctx.repo}`];
  if (args.state === 'open' || args.state === 'closed') {
    qualifiers.push(`is:${args.state}`);
  }
  if (args.type === 'issue') {
    qualifiers.push('is:issue');
  } else if (args.type === 'pr') {
    qualifiers.push('is:pr');
  }

  const perPage = clampLimit(args.limit, 10);
  const fullQuery = `${query} ${qualifiers.join(' ')}`;
  const path = `/search/issues?q=${encodeURIComponent(fullQuery)}&per_page=${perPage}`;

  const { data } = await ctx.client.request<RawSearchIssuesResponse>(path, {
    signal: ctx.signal,
  });

  return {
    items: (data.items ?? []).map((item) => ({
      number: item.number,
      title: item.title,
      state: item.state,
      isPullRequest: Boolean(item.pull_request),
      url: item.html_url,
      createdAt: item.created_at,
      updatedAt: item.updated_at,
      comments: item.comments,
      labels: (item.labels ?? [])
        .map((l) => (typeof l === 'string' ? l : l?.name ?? ''))
        .filter(Boolean),
      bodyPreview: (item.body ?? '').slice(0, 300),
    })),
  };
}

async function runSearchCode(
  args: Record<string, unknown>,
  ctx: GitHubToolContext,
) {
  if (!ctx.hasPat || !ctx.client.hasPat()) {
    return {
      degraded: true,
      reason: 'NO_PAT',
      message:
        'Code Search requires a GitHub PAT. Use read_repo_file on known paths from stack traces or skip code search.',
    };
  }

  const rawQuery = typeof args.query === 'string' ? args.query.trim() : '';
  const query = rawQuery.replace(/\b(?:repo|org|user):\S+/gi, '').trim();
  if (!query) {
    throw new Error('search_code requires a non-empty query.');
  }

  const qualifiers: string[] = [`repo:${ctx.owner}/${ctx.repo}`];
  if (typeof args.path === 'string' && args.path.trim()) {
    qualifiers.push(`path:${args.path.trim()}`);
  }

  const perPage = clampLimit(args.limit, 10);
  const fullQuery = `${query} ${qualifiers.join(' ')}`;
  const path = `/search/code?q=${encodeURIComponent(fullQuery)}&per_page=${perPage}`;

  const { data } = await ctx.client.request<RawSearchCodeResponse>(path, {
    headers: {
      Accept: 'application/vnd.github.text-match+json',
    },
    signal: ctx.signal,
  });

  return {
    degraded: false,
    items: (data.items ?? []).map((item) => ({
      path: item.path,
      htmlUrl: item.html_url,
      matches: (item.text_matches ?? [])
        .map((m) => m.fragment ?? '')
        .filter(Boolean),
    })),
  };
}

async function runReadRepoFile(
  args: Record<string, unknown>,
  ctx: GitHubToolContext,
) {
  const safePath = validateRepoFilePath(args.path);
  const encodedPath = safePath.split('/').map(encodeURIComponent).join('/');
  const endpoint = `/repos/${encodeURIComponent(ctx.owner)}/${encodeURIComponent(ctx.repo)}/contents/${encodedPath}`;

  const { data } = await ctx.client.request<RawContentsResponse | RawContentsResponse[]>(
    endpoint,
    { signal: ctx.signal },
  );

  if (Array.isArray(data) || data.type === 'dir') {
    throw new Error(`Path "${safePath}" is a directory, not a file.`);
  }

  if (data.encoding !== 'base64' || typeof data.content !== 'string') {
    throw new Error(`Unsupported or empty file encoding for "${safePath}".`);
  }

  const decoded = decodeBase64Utf8(data.content);
  const lines = decoded.split(/\r?\n/);
  const totalLines = lines.length;

  const rawStart =
    typeof args.start_line === 'number' ? args.start_line : Number(args.start_line);
  const startLine = Number.isFinite(rawStart) && rawStart >= 1
    ? Math.min(totalLines, Math.floor(rawStart))
    : 1;

  const hasExplicitEnd =
    args.end_line !== undefined &&
    args.end_line !== null &&
    Number.isFinite(Number(args.end_line));
  const requestedEnd = hasExplicitEnd
    ? Math.min(totalLines, Math.floor(Number(args.end_line)))
    : totalLines;

  const maxAllowedEnd = Math.min(totalLines, startLine + MAX_FILE_READ_LINES - 1);
  const endLine = Math.max(startLine, Math.min(requestedEnd, maxAllowedEnd));

  const slicedContent = lines.slice(startLine - 1, endLine).join('\n');
  const charTruncated = slicedContent.length > MAX_FILE_READ_CHARS;
  const lineTruncated = endLine < requestedEnd;
  const content = charTruncated
    ? slicedContent.slice(0, MAX_FILE_READ_CHARS)
    : slicedContent;

  return {
    path: data.path ?? safePath,
    totalLines,
    startLine,
    endLine,
    truncated: lineTruncated || charTruncated,
    content,
    htmlUrl: data.html_url ?? '',
  };
}

export async function executeGitHubTool(
  toolName: string,
  args: Record<string, unknown>,
  ctx: GitHubToolContext,
): Promise<unknown> {
  try {
    switch (toolName) {
      case 'search_issues_and_prs':
        return await runSearchIssuesAndPrs(args, ctx);
      case 'search_code':
        return await runSearchCode(args, ctx);
      case 'read_repo_file':
        return await runReadRepoFile(args, ctx);
      default:
        throw new Error(`Unknown GitHub tool: ${toolName}`);
    }
  } catch (err) {
    if (err instanceof GitHubApiError && err.code === 'rate_limited') {
      const resetHint = err.rateLimit?.resetAt
        ? ` Resets around ${new Date(err.rateLimit.resetAt).toISOString()}.`
        : '';
      return {
        degraded: true,
        reason: 'RATE_LIMITED',
        resetAt: err.rateLimit?.resetAt ?? null,
        message: ctx.hasPat
          ? `GitHub API rate limit exceeded.${resetHint} Proceed with final synthesis using available context.`
          : `Unauthenticated GitHub API rate limit exceeded (60 req/hr per IP).${resetHint} Add a GitHub PAT in Settings for 5,000 req/hr. Proceed with final synthesis using available context.`,
      };
    }
    throw err;
  }
}
