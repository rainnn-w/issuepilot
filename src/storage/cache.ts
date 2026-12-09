import { MAX_CACHE_ENTRIES, REPO_LABELS_TTL_MS } from '../shared/constants';
import type {
  CachedTriageEntry,
  RecentMergedPrSummary,
  RepoLabel,
  RepoReleaseSummary,
} from '../shared/types';

const TRIAGE_CACHE_KEY = 'issuepilot_triage_cache_v1';
const REPO_LABELS_CACHE_KEY = 'issuepilot_repo_labels_v1';
const REPO_ACTIVITY_CACHE_KEY = 'issuepilot_repo_activity_v1';

interface CachedRepoLabelsRecord {
  labels: RepoLabel[];
  cachedAt: number;
}

export interface CachedRepoActivity {
  releases: RepoReleaseSummary[];
  mergedPrs: RecentMergedPrSummary[];
}

interface CachedRepoActivityRecord extends CachedRepoActivity {
  cachedAt: number;
}

type TriageCacheMap = Record<string, CachedTriageEntry>;
type RepoLabelsCacheMap = Record<string, CachedRepoLabelsRecord>;
type RepoActivityCacheMap = Record<string, CachedRepoActivityRecord>;

async function loadTriageCacheMap(): Promise<TriageCacheMap> {
  const result = await chrome.storage.local.get(TRIAGE_CACHE_KEY);
  const raw = result[TRIAGE_CACHE_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  return { ...(raw as TriageCacheMap) };
}

async function saveTriageCacheMap(map: TriageCacheMap): Promise<void> {
  await chrome.storage.local.set({ [TRIAGE_CACHE_KEY]: map });
}

export async function getCachedReport(
  issueKey: string,
): Promise<CachedTriageEntry | null> {
  const map = await loadTriageCacheMap();
  const entry = map[issueKey];
  if (!entry) {
    return null;
  }

  const updatedEntry: CachedTriageEntry = {
    ...entry,
    lastAccessedAt: Date.now(),
  };
  map[issueKey] = updatedEntry;
  await saveTriageCacheMap(map);
  return updatedEntry;
}

export async function setCachedReport(entry: CachedTriageEntry): Promise<void> {
  const map = await loadTriageCacheMap();
  map[entry.issueKey] = {
    ...entry,
    lastAccessedAt: entry.lastAccessedAt || Date.now(),
  };

  const keys = Object.keys(map);
  if (keys.length > MAX_CACHE_ENTRIES) {
    const sortedByOldest = keys.sort(
      (a, b) => (map[a].lastAccessedAt ?? 0) - (map[b].lastAccessedAt ?? 0),
    );
    const excessCount = keys.length - MAX_CACHE_ENTRIES;
    for (let i = 0; i < excessCount; i++) {
      delete map[sortedByOldest[i]];
    }
  }

  await saveTriageCacheMap(map);
}

export function evaluateCacheFreshness(
  entry: CachedTriageEntry,
  current: { updatedAt: string; commentCount: number; playbookHash: string },
): { isStale: boolean; staleReason?: 'updated' | 'comments' | 'playbook' } {
  if (current.updatedAt && entry.issueUpdatedAt !== current.updatedAt) {
    return { isStale: true, staleReason: 'updated' };
  }
  if (entry.commentCount !== current.commentCount) {
    return { isStale: true, staleReason: 'comments' };
  }
  if (entry.playbookHash !== current.playbookHash) {
    return { isStale: true, staleReason: 'playbook' };
  }
  return { isStale: false };
}

export async function getCacheCount(): Promise<number> {
  const map = await loadTriageCacheMap();
  return Object.keys(map).length;
}

export async function clearAllCache(): Promise<void> {
  await chrome.storage.local.remove([
    TRIAGE_CACHE_KEY,
    REPO_LABELS_CACHE_KEY,
    REPO_ACTIVITY_CACHE_KEY,
  ]);
}

async function loadRepoLabelsCacheMap(): Promise<RepoLabelsCacheMap> {
  const result = await chrome.storage.local.get(REPO_LABELS_CACHE_KEY);
  const raw = result[REPO_LABELS_CACHE_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  return { ...(raw as RepoLabelsCacheMap) };
}

export async function getCachedRepoLabels(
  repoFullName: string,
): Promise<RepoLabel[] | null> {
  const map = await loadRepoLabelsCacheMap();
  const record = map[repoFullName];
  if (!record) {
    return null;
  }

  if (Date.now() - record.cachedAt > REPO_LABELS_TTL_MS) {
    delete map[repoFullName];
    await chrome.storage.local.set({ [REPO_LABELS_CACHE_KEY]: map });
    return null;
  }

  return record.labels;
}

export async function setCachedRepoLabels(
  repoFullName: string,
  labels: RepoLabel[],
): Promise<void> {
  const map = await loadRepoLabelsCacheMap();
  map[repoFullName] = {
    labels,
    cachedAt: Date.now(),
  };
  await chrome.storage.local.set({ [REPO_LABELS_CACHE_KEY]: map });
}

async function loadRepoActivityCacheMap(): Promise<RepoActivityCacheMap> {
  const result = await chrome.storage.local.get(REPO_ACTIVITY_CACHE_KEY);
  const raw = result[REPO_ACTIVITY_CACHE_KEY];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  return { ...(raw as RepoActivityCacheMap) };
}

export async function getCachedRepoActivity(
  repoFullName: string,
): Promise<CachedRepoActivity | null> {
  const map = await loadRepoActivityCacheMap();
  const record = map[repoFullName];
  if (!record) {
    return null;
  }

  if (Date.now() - record.cachedAt > REPO_LABELS_TTL_MS) {
    delete map[repoFullName];
    await chrome.storage.local.set({ [REPO_ACTIVITY_CACHE_KEY]: map });
    return null;
  }

  return {
    releases: record.releases ?? [],
    mergedPrs: record.mergedPrs ?? [],
  };
}

export async function setCachedRepoActivity(
  repoFullName: string,
  activity: CachedRepoActivity,
): Promise<void> {
  const map = await loadRepoActivityCacheMap();
  map[repoFullName] = {
    releases: activity.releases,
    mergedPrs: activity.mergedPrs,
    cachedAt: Date.now(),
  };
  await chrome.storage.local.set({ [REPO_ACTIVITY_CACHE_KEY]: map });
}
