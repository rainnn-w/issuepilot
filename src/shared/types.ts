export type ProviderKind = 'openai_compatible' | 'anthropic' | 'gemini';

export type ReplyLanguage = 'auto' | 'zh-CN' | 'en-US';
export type UILocale = 'zh-CN' | 'en-US';

export interface ProviderConfig {
  kind: ProviderKind;
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface RepoPlaybook {
  repoFullName: string; // e.g. "owner/repo"
  rules: string;
  autoAnalyze: boolean;
  updatedAt: string;
}

export interface ExtensionSettings {
  provider: ProviderConfig;
  githubPat: string;
  replyLanguage: ReplyLanguage;
  uiLocale: UILocale;
  playbooks: Record<string, RepoPlaybook>;
}

export interface RepoLabel {
  name: string;
  color: string;
  description: string;
}

export interface IssueComment {
  id: string;
  author: string;
  authorAssociation: string;
  createdAt: string;
  body: string;
}

export interface RepoReleaseSummary {
  tagName: string;
  name: string;
  publishedAt: string;
  url: string;
  bodyPreview: string;
}

export interface RecentMergedPrSummary {
  number: number;
  title: string;
  mergedAt: string;
  url: string;
}

export interface IssueContext {
  owner: string;
  repo: string;
  issueNumber: number;
  url: string;
  title: string;
  body: string;
  state: 'open' | 'closed';
  author: string;
  authorAssociation: string;
  createdAt: string;
  updatedAt: string;
  existingLabels: string[];
  repoLabels: RepoLabel[];
  comments: IssueComment[];
  totalCommentCount: number;
  commentsTruncated: boolean;
  recentReleases?: RepoReleaseSummary[];
  recentMergedPrs?: RecentMergedPrSummary[];
}

export type IssueCategory =
  | 'bug'
  | 'feature'
  | 'question'
  | 'docs'
  | 'performance'
  | 'security'
  | 'invalid_spam';

export type PriorityLevel = 'P0' | 'P1' | 'P2' | 'P3';

export type ReplyIntent =
  | 'ask_repro'
  | 'mark_duplicate'
  | 'confirm_bug'
  | 'redirect_discussion'
  | 'decline_politely'
  | 'investigate_hint';

export interface TriageVerdict {
  category: IssueCategory;
  priority: PriorityLevel;
  confidence: 'high' | 'medium' | 'low';
  recommendedAction: string;
  summary: string;
}

export interface ThreadSummary {
  progress: string;
  consensus: string;
  blockers: string;
  waitingOn: 'author' | 'maintainer' | 'community' | 'none';
}

export interface CompletenessAudit {
  provided: string[];
  missing: string[];
}

export interface SimilarIssueItem {
  number: number;
  title: string;
  state: 'open' | 'closed';
  isPullRequest: boolean;
  url: string;
  reason: string;
}

export interface CodePointer {
  path: string;
  lineRange?: string;
  url: string;
  hypothesis: string;
}

export interface LabelSuggestion {
  name: string;
  color?: string;
  reason: string;
}

export type RegressionStatus = 'likely_fixed' | 'possible_regression' | 'unclear';

export interface RegressionAssessment {
  status: RegressionStatus;
  summary: string;
  relatedRelease?: string;
  relatedPrNumber?: number;
  relatedPrUrl?: string;
}

export interface IssueListItem {
  number: number;
  title: string;
  url: string;
  labels: string[];
  commentCount: number;
  author: string;
  bodyPreview?: string;
}

export type BatchTriageFlag = 'high_priority' | 'possible_duplicate' | 'missing_repro';

export interface BatchTriageItemResult {
  number: number;
  priority: PriorityLevel;
  category: IssueCategory;
  flags: BatchTriageFlag[];
  duplicateOf?: number;
  oneLineReason: string;
}

export interface AgentTraceStep {
  id: string;
  round: number;
  toolName: 'search_issues_and_prs' | 'search_code' | 'read_repo_file' | 'final_synthesis';
  argsSummary: string;
  status: 'running' | 'success' | 'degraded' | 'error';
  resultSummary: string;
  durationMs: number;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface TriageReport {
  verdict: TriageVerdict;
  threadSummary: ThreadSummary | null;
  completeness: CompletenessAudit;
  regressionCheck?: RegressionAssessment | null;
  similarIssues: SimilarIssueItem[];
  codePointers: CodePointer[];
  suggestedLabels: LabelSuggestion[];
  replyDraft: string;
  replyIntent: ReplyIntent;
  trace: AgentTraceStep[];
  tokenUsage: TokenUsage;
  generatedAt: string;
  model: string;
}

export interface CachedTriageEntry {
  issueKey: string; // "owner/repo#number"
  issueUpdatedAt: string;
  commentCount: number;
  playbookHash: string;
  report: TriageReport;
  lastAccessedAt: number;
}

export interface GitHubRateLimitInfo {
  remaining: number | null;
  limit: number | null;
  resetAt: number | null;
}

export interface ApplyLabelsResult {
  ok: boolean;
  appliedLabels: string[];
  fallbackMode?: 'needs_pat' | 'insufficient_scope' | 'rate_limited' | 'error';
  message: string;
}
