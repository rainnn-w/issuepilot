import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_SETTINGS,
  MAX_CACHE_ENTRIES,
  REPO_LABELS_TTL_MS,
} from '../src/shared/constants';
import type {
  CachedTriageEntry,
  RepoLabel,
  TriageReport,
} from '../src/shared/types';
import {
  clearAllCache,
  deleteRepoPlaybook,
  evaluateCacheFreshness,
  getCacheCount,
  getCachedRepoLabels,
  getCachedReport,
  getRepoPlaybook,
  getSettings,
  saveRepoPlaybook,
  saveSettings,
  setCachedRepoLabels,
  setCachedReport,
} from '../src/storage';

function makeDummyReport(summary = 'Test summary'): TriageReport {
  return {
    verdict: {
      category: 'bug',
      priority: 'P1',
      confidence: 'high',
      recommendedAction: 'Investigate',
      summary,
    },
    threadSummary: null,
    completeness: { provided: ['steps'], missing: [] },
    similarIssues: [],
    codePointers: [],
    suggestedLabels: [{ name: 'bug', reason: 'Crash report' }],
    replyDraft: 'Thanks for reporting!',
    replyIntent: 'confirm_bug',
    trace: [],
    tokenUsage: { promptTokens: 100, completionTokens: 50, totalTokens: 150 },
    generatedAt: '2026-01-01T00:00:00Z',
    model: 'gpt-4.1-mini',
  };
}

function makeCacheEntry(
  issueKey: string,
  lastAccessedAt: number,
  overrides: Partial<CachedTriageEntry> = {},
): CachedTriageEntry {
  return {
    issueKey,
    issueUpdatedAt: '2026-01-01T00:00:00Z',
    commentCount: 3,
    playbookHash: 'abc123',
    report: makeDummyReport(issueKey),
    lastAccessedAt,
    ...overrides,
  };
}

describe('storage/settings', () => {
  it('returns DEFAULT_SETTINGS when storage is empty', async () => {
    const settings = await getSettings();
    expect(settings).toEqual({
      ...DEFAULT_SETTINGS,
      provider: { ...DEFAULT_SETTINGS.provider },
      playbooks: {},
    });
  });

  it('merges partial stored settings safely with DEFAULT_SETTINGS', async () => {
    await chrome.storage.local.set({
      issuepilot_settings_v1: {
        provider: { apiKey: 'sk-test-123' },
        replyLanguage: 'zh-CN',
        uiLocale: 'invalid-locale',
      },
    });

    const settings = await getSettings();
    expect(settings.provider.kind).toBe(DEFAULT_SETTINGS.provider.kind);
    expect(settings.provider.baseUrl).toBe(DEFAULT_SETTINGS.provider.baseUrl);
    expect(settings.provider.model).toBe(DEFAULT_SETTINGS.provider.model);
    expect(settings.provider.apiKey).toBe('sk-test-123');
    expect(settings.replyLanguage).toBe('zh-CN');
    expect(settings.uiLocale).toBe(DEFAULT_SETTINGS.uiLocale);
    expect(settings.playbooks).toEqual({});
  });

  it('saves and retrieves settings and repo playbooks', async () => {
    const initial = await getSettings();
    await saveSettings({
      ...initial,
      githubPat: 'ghp_example_pat',
    });

    const loaded = await getSettings();
    expect(loaded.githubPat).toBe('ghp_example_pat');

    await saveRepoPlaybook({
      repoFullName: 'acme/widgets',
      rules: 'Always ask for repro repo.',
      autoAnalyze: true,
      updatedAt: '2026-01-02T00:00:00Z',
    });

    const pb = await getRepoPlaybook('acme/widgets');
    expect(pb).toEqual({
      repoFullName: 'acme/widgets',
      rules: 'Always ask for repro repo.',
      autoAnalyze: true,
      updatedAt: '2026-01-02T00:00:00Z',
    });

    const afterDelete = await deleteRepoPlaybook('acme/widgets');
    expect(afterDelete.playbooks['acme/widgets']).toBeUndefined();
    expect(await getRepoPlaybook('acme/widgets')).toBeNull();
  });
});

describe('storage/cache', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns null on cache miss and updates lastAccessedAt on cache hit', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));

    expect(await getCachedReport('acme/widgets#1')).toBeNull();

    await setCachedReport(makeCacheEntry('acme/widgets#1', 1000));
    vi.setSystemTime(new Date('2026-01-01T00:05:00Z'));

    const hit = await getCachedReport('acme/widgets#1');
    expect(hit).not.toBeNull();
    expect(hit?.lastAccessedAt).toBe(new Date('2026-01-01T00:05:00Z').getTime());
    expect(await getCacheCount()).toBe(1);
  });

  it('evicts oldest lastAccessedAt entries when exceeding MAX_CACHE_ENTRIES', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(10000);

    for (let i = 1; i <= MAX_CACHE_ENTRIES; i++) {
      await setCachedReport(makeCacheEntry(`acme/repo#${i}`, i * 10));
    }
    expect(await getCacheCount()).toBe(MAX_CACHE_ENTRIES);

    // Touch issue #1 so it becomes the most recently accessed
    vi.setSystemTime(999999);
    const touched = await getCachedReport('acme/repo#1');
    expect(touched?.lastAccessedAt).toBe(999999);

    // Insert one more entry -> should evict #2 (oldest at 20), NOT #1
    await setCachedReport(makeCacheEntry('acme/repo#101', 500000));
    expect(await getCacheCount()).toBe(MAX_CACHE_ENTRIES);
    expect(await getCachedReport('acme/repo#2')).toBeNull();
    expect(await getCachedReport('acme/repo#1')).not.toBeNull();
    expect(await getCachedReport('acme/repo#101')).not.toBeNull();
  });

  it('evaluates cache freshness accurately', () => {
    const entry = makeCacheEntry('acme/repo#42', 1000, {
      issueUpdatedAt: '2026-01-01T00:00:00Z',
      commentCount: 5,
      playbookHash: 'hashA',
    });

    expect(
      evaluateCacheFreshness(entry, {
        updatedAt: '2026-01-01T00:00:00Z',
        commentCount: 5,
        playbookHash: 'hashA',
      }),
    ).toEqual({ isStale: false });

    expect(
      evaluateCacheFreshness(entry, {
        updatedAt: '2026-01-02T00:00:00Z',
        commentCount: 5,
        playbookHash: 'hashA',
      }),
    ).toEqual({ isStale: true, staleReason: 'updated' });

    expect(
      evaluateCacheFreshness(entry, {
        updatedAt: '2026-01-01T00:00:00Z',
        commentCount: 6,
        playbookHash: 'hashA',
      }),
    ).toEqual({ isStale: true, staleReason: 'comments' });

    expect(
      evaluateCacheFreshness(entry, {
        updatedAt: '2026-01-01T00:00:00Z',
        commentCount: 5,
        playbookHash: 'hashB',
      }),
    ).toEqual({ isStale: true, staleReason: 'playbook' });
  });

  it('clears all cached entries', async () => {
    await setCachedReport(makeCacheEntry('acme/repo#1', 1000));
    await setCachedRepoLabels('acme/repo', [
      { name: 'bug', color: 'd73a4a', description: 'Bug' },
    ]);
    expect(await getCacheCount()).toBe(1);

    await clearAllCache();
    expect(await getCacheCount()).toBe(0);
    expect(await getCachedRepoLabels('acme/repo')).toBeNull();
  });

  it('caches repo labels and expires them after REPO_LABELS_TTL_MS', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    const labels: RepoLabel[] = [
      { name: 'bug', color: 'd73a4a', description: 'Something is broken' },
      { name: 'enhancement', color: 'a2eeef', description: 'New feature' },
    ];
    await setCachedRepoLabels('acme/repo', labels);

    expect(await getCachedRepoLabels('acme/repo')).toEqual(labels);

    vi.advanceTimersByTime(REPO_LABELS_TTL_MS - 1000);
    expect(await getCachedRepoLabels('acme/repo')).toEqual(labels);

    vi.advanceTimersByTime(2000);
    expect(await getCachedRepoLabels('acme/repo')).toBeNull();
  });
});
