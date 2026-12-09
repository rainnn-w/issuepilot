import type {
  AgentTraceStep,
  ApplyLabelsResult,
  BatchTriageItemResult,
  CachedTriageEntry,
  ExtensionSettings,
  GitHubRateLimitInfo,
  IssueContext,
  IssueListItem,
  ProviderConfig,
  ReplyIntent,
  RepoPlaybook,
  TokenUsage,
  TriageReport,
  UILocale,
} from './types';

export const TRIAGE_PORT_NAME = 'issuepilot-triage-port';

export type ClientPortMessage =
  | {
      type: 'START_TRIAGE';
      requestId: string;
      issue: IssueContext;
      forceRefresh?: boolean;
      outputLocale?: UILocale;
    }
  | {
      type: 'CANCEL_TRIAGE';
      requestId: string;
    }
  | {
      type: 'REWRITE_REPLY';
      requestId: string;
      issue: IssueContext;
      report: TriageReport;
      intent: ReplyIntent;
      customInstruction?: string;
      outputLocale?: UILocale;
    }
  | {
      type: 'TRANSLATE_REPORT';
      requestId: string;
      issue: IssueContext;
      report: TriageReport;
      targetLocale: UILocale;
    };

export type ServerPortMessage =
  | {
      type: 'TRIAGE_CACHE_HIT';
      requestId: string;
      entry: CachedTriageEntry;
      isStale: boolean;
      staleReason?: 'updated' | 'comments' | 'playbook';
    }
  | {
      type: 'TRIAGE_STATUS';
      requestId: string;
      phase: 'preparing' | 'exploring' | 'synthesizing';
      round: number;
      maxRounds: number;
      message: string;
    }
  | {
      type: 'TRIAGE_TRACE_STEP';
      requestId: string;
      step: AgentTraceStep;
    }
  | {
      type: 'TRIAGE_COMPLETE';
      requestId: string;
      report: TriageReport;
      rateLimit?: GitHubRateLimitInfo;
    }
  | {
      type: 'TRIAGE_ERROR';
      requestId: string;
      code: 'NO_API_KEY' | 'ABORTED' | 'LLM_ERROR' | 'RATE_LIMITED' | 'UNKNOWN';
      message: string;
    }
  | {
      type: 'REPLY_REWRITE_COMPLETE';
      requestId: string;
      replyDraft: string;
      intent: ReplyIntent;
    }
  | {
      type: 'REPLY_REWRITE_ERROR';
      requestId: string;
      message: string;
    }
  | {
      type: 'REPORT_TRANSLATE_COMPLETE';
      requestId: string;
      report: TriageReport;
      locale: UILocale;
    }
  | {
      type: 'REPORT_TRANSLATE_ERROR';
      requestId: string;
      locale: UILocale;
      message: string;
    };

export type RuntimeRequest =
  | { type: 'GET_SETTINGS' }
  | { type: 'GET_CONTENT_CONFIG' }
  | { type: 'SAVE_SETTINGS'; settings: ExtensionSettings }
  | { type: 'SAVE_PLAYBOOK'; playbook: RepoPlaybook }
  | { type: 'DELETE_PLAYBOOK'; repoFullName: string }
  | { type: 'GET_CACHE_STATUS'; issueKey?: string; issueUpdatedAt?: string; commentCount?: number; playbookHash?: string }
  | { type: 'CLEAR_CACHE' }
  | {
      type: 'APPLY_LABELS';
      owner: string;
      repo: string;
      issueNumber: number;
      labels: string[];
    }
  | {
      type: 'TEST_LLM_CONNECTION';
      provider: ProviderConfig;
    }
  | {
      type: 'TEST_GITHUB_CONNECTION';
      githubPat: string;
    }
  | {
      type: 'FETCH_ISSUE_SUPPLEMENT';
      owner: string;
      repo: string;
      issueNumber: number;
    }
  | { type: 'OPEN_OPTIONS' }
  | { type: 'SET_LOCALE'; locale: UILocale }
  | {
      type: 'BOOTSTRAP_PLAYBOOK';
      owner: string;
      repo: string;
      locale: UILocale;
    }
  | {
      type: 'BATCH_PRE_TRIAGE';
      owner: string;
      repo: string;
      items: IssueListItem[];
      locale: UILocale;
    };

export type RuntimeResponse =
  | { ok: true; settings: ExtensionSettings }
  | { ok: true; uiLocale: UILocale; playbooks: Record<string, RepoPlaybook> }
  | { ok: true; uiLocale: UILocale }
  | { ok: true; playbooks: Record<string, RepoPlaybook> }
  | { ok: true; rules: string; sourceFiles: string[] }
  | { ok: true; results: BatchTriageItemResult[]; tokenUsage: TokenUsage }
  | { ok: true; cacheCount: number; cachedEntry?: CachedTriageEntry | null; isStale?: boolean }
  | { ok: true; applyResult: ApplyLabelsResult }
  | { ok: true; message: string; rateLimit?: GitHubRateLimitInfo }
  | {
      ok: true;
      supplement: {
        updatedAt?: string;
        totalCommentCount?: number;
        repoLabels?: Array<{ name: string; color: string; description: string }>;
        existingLabels?: string[];
        rateLimit?: GitHubRateLimitInfo;
      };
    }
  | { ok: false; error: string };
