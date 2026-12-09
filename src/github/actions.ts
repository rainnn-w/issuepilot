import type {
  ApplyLabelsResult,
  GitHubRateLimitInfo,
  RepoLabel,
} from '../shared/types';
import { getCachedRepoLabels, setCachedRepoLabels } from '../storage';
import { GitHubApiError, GitHubClient } from './client';

interface RawGitHubLabel {
  name: string;
  color?: string;
  description?: string | null;
}

interface RawGitHubIssue {
  updated_at?: string;
  comments?: number;
  labels?: Array<string | { name?: string }>;
}

export interface IssueSupplementResult {
  updatedAt?: string;
  totalCommentCount?: number;
  repoLabels?: RepoLabel[];
  existingLabels?: string[];
  rateLimit?: GitHubRateLimitInfo;
}

export async function fetchRepoLabels(
  client: GitHubClient,
  owner: string,
  repo: string,
): Promise<{ labels: RepoLabel[]; rateLimit?: GitHubRateLimitInfo }> {
  const labels: RepoLabel[] = [];
  let latestRateLimit: GitHubRateLimitInfo | undefined;

  for (let page = 1; page <= 2; page++) {
    const path = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/labels?per_page=100&page=${page}`;
    const res = await client.request<RawGitHubLabel[]>(path);
    latestRateLimit = res.rateLimit;

    for (const item of res.data) {
      labels.push({
        name: item.name,
        color: item.color ?? 'ededed',
        description: item.description ?? '',
      });
    }

    if (res.data.length < 100) {
      break;
    }
  }

  await setCachedRepoLabels(`${owner}/${repo}`, labels);
  return { labels, rateLimit: latestRateLimit };
}

export async function fetchIssueSupplement(
  client: GitHubClient,
  owner: string,
  repo: string,
  issueNumber: number,
): Promise<IssueSupplementResult> {
  const result: IssueSupplementResult = {};

  try {
    const issueRes = await client.request<RawGitHubIssue>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}`,
    );
    result.updatedAt = issueRes.data.updated_at;
    result.totalCommentCount = issueRes.data.comments;
    result.existingLabels = (issueRes.data.labels ?? [])
      .map((l) => (typeof l === 'string' ? l : l?.name ?? ''))
      .filter(Boolean);
    result.rateLimit = issueRes.rateLimit;
  } catch {
    // Non-critical: DOM context already has baseline issue metadata
  }

  try {
    const repoFullName = `${owner}/${repo}`;
    const cachedLabels = await getCachedRepoLabels(repoFullName);
    if (cachedLabels !== null) {
      result.repoLabels = cachedLabels;
    } else {
      const fetched = await fetchRepoLabels(client, owner, repo);
      result.repoLabels = fetched.labels;
      if (fetched.rateLimit) {
        result.rateLimit = fetched.rateLimit;
      }
    }
  } catch {
    // Non-critical: proceed without repo labels list
  }

  return result;
}

export async function applyIssueLabels(
  client: GitHubClient,
  owner: string,
  repo: string,
  issueNumber: number,
  labels: string[],
  hasPat: boolean,
): Promise<ApplyLabelsResult> {
  if (!hasPat || !client.hasPat()) {
    return {
      ok: false,
      appliedLabels: [],
      fallbackMode: 'needs_pat',
      message: 'A GitHub PAT with issue write permissions is required to apply labels.',
    };
  }

  const uniqueLabels = Array.from(
    new Set(labels.map((l) => l.trim()).filter(Boolean)),
  );
  if (uniqueLabels.length === 0) {
    return {
      ok: true,
      appliedLabels: [],
      message: 'No labels selected to apply.',
    };
  }

  try {
    await client.request<unknown>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${issueNumber}/labels`,
      {
        method: 'POST',
        body: { labels: uniqueLabels },
      },
    );
    return {
      ok: true,
      appliedLabels: uniqueLabels,
      message: `Applied ${uniqueLabels.length} label(s).`,
    };
  } catch (err) {
    if (err instanceof GitHubApiError) {
      let fallbackMode: ApplyLabelsResult['fallbackMode'] = 'error';
      if (err.code === 'unauthorized' || err.code === 'forbidden') {
        fallbackMode = 'insufficient_scope';
      } else if (err.code === 'rate_limited') {
        fallbackMode = 'rate_limited';
      }
      return {
        ok: false,
        appliedLabels: [],
        fallbackMode,
        message: err.message,
      };
    }

    return {
      ok: false,
      appliedLabels: [],
      fallbackMode: 'error',
      message: err instanceof Error ? err.message : 'Failed to apply labels.',
    };
  }
}

export async function testGitHubConnection(
  pat: string,
): Promise<{ ok: boolean; message: string; rateLimit?: GitHubRateLimitInfo }> {
  const client = new GitHubClient(pat);

  try {
    if (client.hasPat()) {
      const res = await client.request<{ login?: string }>('/user');
      const login = res.data.login ?? 'authenticated-user';
      return {
        ok: true,
        message: `Connected as @${login}`,
        rateLimit: res.rateLimit,
      };
    }

    const res = await client.request<unknown>('/rate_limit');
    const remaining = res.rateLimit.remaining ?? '?';
    const limit = res.rateLimit.limit ?? '?';
    return {
      ok: true,
      message: `Public GitHub API reachable (${remaining}/${limit} remaining)`,
      rateLimit: res.rateLimit,
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'GitHub connection test failed.',
      rateLimit: err instanceof GitHubApiError ? err.rateLimit : undefined,
    };
  }
}
