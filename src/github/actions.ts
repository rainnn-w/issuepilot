import type {
  ApplyLabelsResult,
  GitHubRateLimitInfo,
  RecentMergedPrSummary,
  RepoLabel,
  RepoReleaseSummary,
} from '../shared/types';
import {
  getCachedRepoActivity,
  getCachedRepoLabels,
  setCachedRepoActivity,
  setCachedRepoLabels,
} from '../storage';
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
  recentReleases?: RepoReleaseSummary[];
  recentMergedPrs?: RecentMergedPrSummary[];
  rateLimit?: GitHubRateLimitInfo;
}

export interface RepoPlaybookSourceFile {
  path: string;
  content: string;
}

export interface RepoPlaybookSources {
  files: RepoPlaybookSourceFile[];
  labels: string[];
}

interface RawGitHubRelease {
  tag_name?: string;
  name?: string | null;
  published_at?: string | null;
  created_at?: string | null;
  html_url?: string;
  body?: string | null;
}

interface RawGitHubPull {
  number: number;
  title: string;
  merged_at?: string | null;
  html_url: string;
}

interface RawGitHubContentItem {
  type?: string;
  name?: string;
  path?: string;
  encoding?: string;
  content?: string;
}

function decodeBase64Utf8Safe(base64Content: string): string {
  const cleaned = base64Content.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export async function fetchRepoReleaseAndPrContext(
  client: GitHubClient,
  owner: string,
  repo: string,
  signal?: AbortSignal,
): Promise<{
  releases: RepoReleaseSummary[];
  mergedPrs: RecentMergedPrSummary[];
  rateLimit?: GitHubRateLimitInfo;
}> {
  const repoFullName = `${owner}/${repo}`;
  const cached = await getCachedRepoActivity(repoFullName);
  if (cached !== null) {
    return { releases: cached.releases, mergedPrs: cached.mergedPrs };
  }

  let latestRateLimit: GitHubRateLimitInfo | undefined;
  let releases: RepoReleaseSummary[] = [];
  let mergedPrs: RecentMergedPrSummary[] = [];

  const [releasesRes, pullsRes] = await Promise.allSettled([
    client.request<RawGitHubRelease[]>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=5`,
      { signal },
    ),
    client.request<RawGitHubPull[]>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/pulls?state=closed&sort=updated&direction=desc&per_page=15`,
      { signal },
    ),
  ]);

  if (releasesRes.status === 'fulfilled' && Array.isArray(releasesRes.value.data)) {
    latestRateLimit = releasesRes.value.rateLimit;
    releases = releasesRes.value.data
      .filter((r) => Boolean(r.tag_name))
      .slice(0, 5)
      .map((r) => ({
        tagName: r.tag_name ?? '',
        name: r.name?.trim() || r.tag_name || '',
        publishedAt: r.published_at ?? r.created_at ?? '',
        url: r.html_url ?? '',
        bodyPreview: (r.body ?? '').trim().slice(0, 400),
      }));
  }

  if (pullsRes.status === 'fulfilled' && Array.isArray(pullsRes.value.data)) {
    latestRateLimit = pullsRes.value.rateLimit;
    mergedPrs = pullsRes.value.data
      .filter((p) => Boolean(p.merged_at))
      .slice(0, 8)
      .map((p) => ({
        number: p.number,
        title: p.title,
        mergedAt: p.merged_at ?? '',
        url: p.html_url,
      }));
  }

  if (releasesRes.status === 'fulfilled' || pullsRes.status === 'fulfilled') {
    await setCachedRepoActivity(repoFullName, { releases, mergedPrs });
  }

  return { releases, mergedPrs, rateLimit: latestRateLimit };
}

async function readOptionalRepoFile(
  client: GitHubClient,
  owner: string,
  repo: string,
  filePath: string,
  maxChars: number,
  signal?: AbortSignal,
): Promise<RepoPlaybookSourceFile | null> {
  try {
    const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
    const res = await client.request<RawGitHubContentItem | RawGitHubContentItem[]>(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}`,
      { signal },
    );
    if (Array.isArray(res.data) || res.data.type !== 'file') return null;
    if (res.data.encoding !== 'base64' || typeof res.data.content !== 'string') return null;
    const text = decodeBase64Utf8Safe(res.data.content).trim();
    if (!text) return null;
    return {
      path: res.data.path ?? filePath,
      content: text.slice(0, maxChars),
    };
  } catch {
    return null;
  }
}

export async function fetchRepoPlaybookSources(
  client: GitHubClient,
  owner: string,
  repo: string,
  signal?: AbortSignal,
): Promise<RepoPlaybookSources> {
  const files: RepoPlaybookSourceFile[] = [];

  const [templateDirRes, contribRoot, contribGh, securityRoot, securityGh, labelsRes] =
    await Promise.allSettled([
      client.request<RawGitHubContentItem[]>(
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/.github/ISSUE_TEMPLATE`,
        { signal },
      ),
      readOptionalRepoFile(client, owner, repo, 'CONTRIBUTING.md', 3000, signal),
      readOptionalRepoFile(client, owner, repo, '.github/CONTRIBUTING.md', 3000, signal),
      readOptionalRepoFile(client, owner, repo, 'SECURITY.md', 2000, signal),
      readOptionalRepoFile(client, owner, repo, '.github/SECURITY.md', 2000, signal),
      (async () => {
        const cached = await getCachedRepoLabels(`${owner}/${repo}`);
        if (cached !== null) return cached;
        return (await fetchRepoLabels(client, owner, repo)).labels;
      })(),
    ]);

  if (templateDirRes.status === 'fulfilled' && Array.isArray(templateDirRes.value.data)) {
    const templatePaths = templateDirRes.value.data
      .filter(
        (item) =>
          item.type === 'file' &&
          typeof item.path === 'string' &&
          /\.(md|ya?ml)$/i.test(item.path),
      )
      .slice(0, 3)
      .map((item) => item.path as string);

    const templateFiles = await Promise.all(
      templatePaths.map((p) => readOptionalRepoFile(client, owner, repo, p, 2500, signal)),
    );
    for (const f of templateFiles) {
      if (f) files.push(f);
    }
  }

  const contrib =
    (contribRoot.status === 'fulfilled' ? contribRoot.value : null) ??
    (contribGh.status === 'fulfilled' ? contribGh.value : null);
  if (contrib) files.push(contrib);

  const security =
    (securityRoot.status === 'fulfilled' ? securityRoot.value : null) ??
    (securityGh.status === 'fulfilled' ? securityGh.value : null);
  if (security) files.push(security);

  const labels =
    labelsRes.status === 'fulfilled' ? labelsRes.value.map((l) => l.name) : [];

  return { files, labels };
}

export async function fetchOpenIssuesPreviews(
  client: GitHubClient,
  owner: string,
  repo: string,
  signal?: AbortSignal,
): Promise<Map<number, string>> {
  const previews = new Map<number, string>();
  try {
    const res = await client.request<
      Array<{ number: number; body?: string | null; pull_request?: unknown }>
    >(
      `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues?state=open&per_page=30`,
      { signal },
    );
    for (const item of res.data ?? []) {
      if (item.pull_request) continue;
      if (typeof item.body === 'string' && item.body.trim()) {
        previews.set(item.number, item.body.trim().slice(0, 320));
      }
    }
  } catch {
    // Non-critical: fall back to title/label metadata extracted from DOM
  }
  return previews;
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

  try {
    const activity = await fetchRepoReleaseAndPrContext(client, owner, repo);
    result.recentReleases = activity.releases;
    result.recentMergedPrs = activity.mergedPrs;
    if (activity.rateLimit) {
      result.rateLimit = activity.rateLimit;
    }
  } catch {
    // Non-critical: proceed without release/PR regression context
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
