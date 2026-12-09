import type { GitHubRateLimitInfo } from '../shared/types';

export type GitHubErrorCode =
  | 'unauthorized'
  | 'forbidden'
  | 'rate_limited'
  | 'not_found'
  | 'unprocessable'
  | 'network'
  | 'http_error';

export class GitHubApiError extends Error {
  readonly status: number;
  readonly code: GitHubErrorCode;
  readonly rateLimit?: GitHubRateLimitInfo;

  constructor(
    message: string,
    status: number,
    code: GitHubErrorCode,
    rateLimit?: GitHubRateLimitInfo,
  ) {
    super(message);
    this.name = 'GitHubApiError';
    this.status = status;
    this.code = code;
    this.rateLimit = rateLimit;
  }
}

export interface GitHubRequestOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export interface GitHubResponse<T> {
  data: T;
  status: number;
  rateLimit: GitHubRateLimitInfo;
  headers: Headers;
}

const GITHUB_API_BASE = 'https://api.github.com';

function parseHeaderNumber(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw === null || raw.trim() === '') return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseRateLimitHeaders(headers: Headers): GitHubRateLimitInfo {
  const remaining = parseHeaderNumber(headers, 'X-RateLimit-Remaining');
  const limit = parseHeaderNumber(headers, 'X-RateLimit-Limit');
  const resetSeconds = parseHeaderNumber(headers, 'X-RateLimit-Reset');

  return {
    remaining,
    limit,
    resetAt: resetSeconds !== null ? resetSeconds * 1000 : null,
  };
}

function sanitizeMessage(message: string, pat: string): string {
  if (!pat) return message;
  return message.split(pat).join('[REDACTED]');
}

function classifyHttpError(
  status: number,
  rateLimit: GitHubRateLimitInfo,
  message: string,
  headers: Headers,
): GitHubErrorCode {
  if (status === 401) return 'unauthorized';
  if (status === 429) return 'rate_limited';
  if (status === 403) {
    if (
      rateLimit.remaining === 0 ||
      headers.get('Retry-After') !== null ||
      /rate\s*limit/i.test(message)
    ) {
      return 'rate_limited';
    }
    return 'forbidden';
  }
  if (status === 404) return 'not_found';
  if (status === 422) return 'unprocessable';
  return 'http_error';
}

export class GitHubClient {
  private readonly pat: string;
  private readonly fetchImpl?: typeof fetch;

  constructor(pat?: string, fetchImpl?: typeof fetch) {
    this.pat = pat?.trim() ?? '';
    this.fetchImpl = fetchImpl;
  }

  hasPat(): boolean {
    return this.pat.length > 0;
  }

  async request<T>(
    path: string,
    options: GitHubRequestOptions = {},
  ): Promise<GitHubResponse<T>> {
    const url = path.startsWith('http://') || path.startsWith('https://')
      ? path
      : `${GITHUB_API_BASE}${path.startsWith('/') ? path : `/${path}`}`;

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(url);
    } catch {
      throw new GitHubApiError(
        'Refusing to send request to non-GitHub API host.',
        0,
        'http_error',
      );
    }
    if (parsedUrl.protocol !== 'https:' || parsedUrl.hostname !== 'api.github.com') {
      throw new GitHubApiError(
        'Refusing to send request to non-GitHub API host.',
        0,
        'http_error',
      );
    }

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...options.headers,
    };

    if (this.pat) {
      headers.Authorization = `Bearer ${this.pat}`;
    }

    const init: RequestInit = {
      method: options.method ?? 'GET',
      headers,
      signal: options.signal,
    };

    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }

    const fetcher = this.fetchImpl ?? globalThis.fetch;

    let response: Response;
    try {
      response = await fetcher(url, init);
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw err;
      }
      const rawMsg = err instanceof Error ? err.message : 'Network request failed';
      throw new GitHubApiError(
        sanitizeMessage(rawMsg, this.pat),
        0,
        'network',
      );
    }

    const rateLimit = parseRateLimitHeaders(response.headers);

    if (!response.ok) {
      let apiMessage = response.statusText || `GitHub API error (${response.status})`;
      try {
        const text = await response.text();
        if (text) {
          const parsed = JSON.parse(text) as { message?: unknown };
          if (typeof parsed?.message === 'string' && parsed.message.trim()) {
            apiMessage = parsed.message;
          }
        }
      } catch {
        // Ignore body parse errors on failed responses
      }

      const safeMessage = sanitizeMessage(apiMessage, this.pat);
      const code = classifyHttpError(
        response.status,
        rateLimit,
        safeMessage,
        response.headers,
      );
      throw new GitHubApiError(safeMessage, response.status, code, rateLimit);
    }

    if (response.status === 204) {
      return {
        data: undefined as T,
        status: response.status,
        rateLimit,
        headers: response.headers,
      };
    }

    const data = (await response.json()) as T;
    return {
      data,
      status: response.status,
      rateLimit,
      headers: response.headers,
    };
  }
}
