import type {
  AgentTraceStep,
  CodePointer,
  CompletenessAudit,
  IssueCategory,
  IssueContext,
  LabelSuggestion,
  PriorityLevel,
  RegressionAssessment,
  RegressionStatus,
  ReplyIntent,
  SimilarIssueItem,
  ThreadSummary,
  TokenUsage,
  TriageReport,
  TriageVerdict,
} from '../shared/types';

const VALID_CATEGORIES = new Set<IssueCategory>([
  'bug',
  'feature',
  'question',
  'docs',
  'performance',
  'security',
  'invalid_spam',
]);

const VALID_PRIORITIES = new Set<PriorityLevel>(['P0', 'P1', 'P2', 'P3']);

const VALID_CONFIDENCES = new Set<'high' | 'medium' | 'low'>(['high', 'medium', 'low']);

const VALID_WAITING_ON = new Set<'author' | 'maintainer' | 'community' | 'none'>([
  'author',
  'maintainer',
  'community',
  'none',
]);

const VALID_REPLY_INTENTS = new Set<ReplyIntent>([
  'ask_repro',
  'mark_duplicate',
  'confirm_bug',
  'redirect_discussion',
  'decline_politely',
  'investigate_hint',
]);

/**
 * Strips markdown code fences and extracts the first balanced JSON object `{...}`
 * from an LLM response string.
 */
export function extractJsonObject(raw: string): unknown {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new Error('Empty response when expecting JSON object.');
  }

  let text = raw.trim();

  // Fast path: direct parse of raw trimmed input
  if (text.startsWith('{') && text.endsWith('}')) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
      }
    } catch {
      // Fall through to outer fence stripping / balanced-brace scanner
    }
  }

  // Only strip an outer markdown fence anchored to start/end so nested code blocks
  // inside JSON string values (e.g. replyDraft) are not truncated.
  const outerFenceMatch = text.match(/^```(?:json)?\s*\r?\n([\s\S]*?)\r?\n```\s*$/i);
  if (outerFenceMatch && outerFenceMatch[1]) {
    text = outerFenceMatch[1].trim();
    if (text.startsWith('{') && text.endsWith('}')) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed;
        }
      } catch {
        // Fall through to balanced-brace scanner
      }
    }
  }

  // Balanced-brace scanner respecting string literals and escape sequences
  let searchFrom = 0;
  let startIdx: number;
  while ((startIdx = text.indexOf('{', searchFrom)) !== -1) {
    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = startIdx; i < text.length; i++) {
      const ch = text[i];

      if (escaped) {
        escaped = false;
        continue;
      }

      if (ch === '\\' && inString) {
        escaped = true;
        continue;
      }

      if (ch === '"') {
        inString = !inString;
        continue;
      }

      if (!inString) {
        if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
          if (depth === 0) {
            const candidate = text.slice(startIdx, i + 1);
            try {
              const parsed: unknown = JSON.parse(candidate);
              if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed;
              }
            } catch {
              // Skip non-JSON brace groups such as {placeholder} in leading prose
            }
            break;
          }
        }
      }
    }

    searchFrom = startIdx + 1;
  }

  throw new Error('No JSON object found in LLM response.');
}

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asString(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val.trim() : fallback;
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .filter((item): item is string => typeof item === 'string')
    .map((s) => s.trim())
    .filter(Boolean);
}

function normalizeVerdict(rawVerdict: unknown): TriageVerdict {
  const v = asRecord(rawVerdict);
  const categoryRaw = asString(v.category).toLowerCase() as IssueCategory;
  const priorityRaw = asString(v.priority).toUpperCase() as PriorityLevel;
  const confidenceRaw = asString(v.confidence).toLowerCase() as 'high' | 'medium' | 'low';

  return {
    category: VALID_CATEGORIES.has(categoryRaw) ? categoryRaw : 'question',
    priority: VALID_PRIORITIES.has(priorityRaw) ? priorityRaw : 'P2',
    confidence: VALID_CONFIDENCES.has(confidenceRaw) ? confidenceRaw : 'medium',
    recommendedAction: asString(v.recommendedAction, 'Review issue details and respond.'),
    summary: asString(v.summary, 'No summary provided.'),
  };
}

function normalizeThreadSummary(rawSummary: unknown): ThreadSummary | null {
  if (!rawSummary || typeof rawSummary !== 'object' || Array.isArray(rawSummary)) {
    return null;
  }
  const s = asRecord(rawSummary);
  const progress = asString(s.progress);
  const consensus = asString(s.consensus);
  const blockers = asString(s.blockers);
  const waitingOnRaw = asString(s.waitingOn).toLowerCase() as ThreadSummary['waitingOn'];

  if (!progress && !consensus && !blockers) {
    return null;
  }

  return {
    progress,
    consensus,
    blockers,
    waitingOn: VALID_WAITING_ON.has(waitingOnRaw) ? waitingOnRaw : 'none',
  };
}

function normalizeCompleteness(rawComp: unknown): CompletenessAudit {
  const c = asRecord(rawComp);
  return {
    provided: asStringArray(c.provided),
    missing: asStringArray(c.missing),
  };
}

function sanitizeRepoGitHubUrl(rawUrl: unknown, owner: string, repo: string): string {
  const url = asString(rawUrl);
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
      return '';
    }
    const expectedPrefix = `/${owner.toLowerCase()}/${repo.toLowerCase()}/`;
    if (!parsed.pathname.toLowerCase().startsWith(expectedPrefix)) {
      return '';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

function normalizeSimilarIssues(
  rawSimilar: unknown,
  owner: string,
  repo: string,
): SimilarIssueItem[] {
  if (!Array.isArray(rawSimilar)) return [];
  const items: SimilarIssueItem[] = [];
  for (const entry of rawSimilar) {
    const rec = asRecord(entry);
    const num = Number(rec.number);
    if (!Number.isFinite(num) || num <= 0) continue;
    const stateRaw = asString(rec.state).toLowerCase();
    items.push({
      number: Math.trunc(num),
      title: asString(rec.title, `#${Math.trunc(num)}`),
      state: stateRaw === 'closed' ? 'closed' : 'open',
      isPullRequest: Boolean(rec.isPullRequest),
      url: sanitizeRepoGitHubUrl(rec.url, owner, repo),
      reason: asString(rec.reason),
    });
  }
  return items;
}

function normalizeCodePointers(
  rawPointers: unknown,
  owner: string,
  repo: string,
): CodePointer[] {
  if (!Array.isArray(rawPointers)) return [];
  const items: CodePointer[] = [];
  for (const entry of rawPointers) {
    const rec = asRecord(entry);
    const path = asString(rec.path);
    if (!path) continue;
    const lineRange = asString(rec.lineRange);
    items.push({
      path,
      ...(lineRange ? { lineRange } : {}),
      url: sanitizeRepoGitHubUrl(rec.url, owner, repo),
      hypothesis: asString(rec.hypothesis),
    });
  }
  return items;
}

/**
 * Strictly filters suggested labels against `issue.repoLabels` (case-insensitive)
 * and excludes any label already present in `issue.existingLabels`.
 */
function normalizeSuggestedLabels(rawLabels: unknown, issue: IssueContext): LabelSuggestion[] {
  if (!Array.isArray(rawLabels)) return [];

  const repoLabelMap = new Map<string, { name: string; color: string }>();
  for (const label of issue.repoLabels) {
    if (label.name) {
      repoLabelMap.set(label.name.toLowerCase(), {
        name: label.name,
        color: label.color,
      });
    }
  }

  const existingSet = new Set(issue.existingLabels.map((l) => l.toLowerCase()));
  const seen = new Set<string>();
  const result: LabelSuggestion[] = [];

  for (const entry of rawLabels) {
    let rawName = '';
    let reason = '';

    if (typeof entry === 'string') {
      rawName = entry.trim();
    } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
      const rec = entry as Record<string, unknown>;
      rawName = asString(rec.name);
      reason = asString(rec.reason);
    }

    if (!rawName) continue;
    const key = rawName.toLowerCase();
    const matched = repoLabelMap.get(key);
    if (!matched) continue; // Zero hallucinated labels allowed
    if (existingSet.has(key)) continue; // Exclude already applied labels
    if (seen.has(key)) continue;

    seen.add(key);
    result.push({
      name: matched.name,
      color: matched.color,
      reason,
    });
  }

  return result;
}

const VALID_REGRESSION_STATUSES = new Set<RegressionStatus>([
  'likely_fixed',
  'possible_regression',
  'unclear',
]);

function normalizeRegressionCheck(
  rawRegression: unknown,
  owner: string,
  repo: string,
): RegressionAssessment | null {
  if (!rawRegression || typeof rawRegression !== 'object' || Array.isArray(rawRegression)) {
    return null;
  }
  const r = asRecord(rawRegression);
  const statusRaw = asString(r.status).toLowerCase() as RegressionStatus;
  const summary = asString(r.summary);
  if (!summary) {
    return null;
  }
  const relatedRelease = asString(r.relatedRelease);
  const prNum = Number(r.relatedPrNumber);
  const relatedPrNumber = Number.isFinite(prNum) && prNum > 0 ? Math.trunc(prNum) : undefined;
  const relatedPrUrl = sanitizeRepoGitHubUrl(r.relatedPrUrl, owner, repo);

  return {
    status: VALID_REGRESSION_STATUSES.has(statusRaw) ? statusRaw : 'unclear',
    summary,
    ...(relatedRelease ? { relatedRelease } : {}),
    ...(relatedPrNumber ? { relatedPrNumber } : {}),
    ...(relatedPrUrl ? { relatedPrUrl } : {}),
  };
}

export function normalizeTriageReport(
  raw: unknown,
  issue: IssueContext,
  trace: AgentTraceStep[],
  tokenUsage: TokenUsage,
  model: string,
): TriageReport {
  const root = asRecord(raw);
  const intentRaw = asString(root.replyIntent).toLowerCase() as ReplyIntent;

  return {
    verdict: normalizeVerdict(root.verdict),
    threadSummary: normalizeThreadSummary(root.threadSummary),
    completeness: normalizeCompleteness(root.completeness),
    regressionCheck: normalizeRegressionCheck(root.regressionCheck, issue.owner, issue.repo),
    similarIssues: normalizeSimilarIssues(root.similarIssues, issue.owner, issue.repo),
    codePointers: normalizeCodePointers(root.codePointers, issue.owner, issue.repo),
    suggestedLabels: normalizeSuggestedLabels(root.suggestedLabels, issue),
    replyDraft: asString(root.replyDraft),
    replyIntent: VALID_REPLY_INTENTS.has(intentRaw) ? intentRaw : 'investigate_hint',
    trace,
    tokenUsage,
    generatedAt: new Date().toISOString(),
    model,
  };
}
