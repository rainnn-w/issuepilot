import { extractJsonObject } from '../llm/json-extract';
import type { LLMProvider } from '../llm/types';
import type { TriageReport, UILocale } from '../shared/types';

export interface TranslateTriageReportParams {
  report: TriageReport;
  targetLocale: UILocale;
  provider: LLMProvider;
  signal?: AbortSignal;
}

interface TranslatablePayload {
  summary: string;
  recommendedAction: string;
  threadSummary: {
    progress: string;
    consensus: string;
    blockers: string;
  } | null;
  regressionSummary: string | null;
  provided: string[];
  missing: string[];
  similarReasons: string[];
  codeHypotheses: string[];
  labelReasons: string[];
  replyDraft: string;
}

function asNonEmptyString(val: unknown, fallback: string): string {
  return typeof val === 'string' && val.trim() ? val.trim() : fallback;
}

function asTranslatedArray(val: unknown, fallback: string[]): string[] {
  if (!Array.isArray(val) || val.length !== fallback.length) {
    return fallback;
  }
  return fallback.map((orig, idx) => asNonEmptyString(val[idx], orig));
}

export async function translateTriageReport(
  params: TranslateTriageReportParams,
): Promise<TriageReport> {
  const { report, targetLocale, provider, signal } = params;

  const payload: TranslatablePayload = {
    summary: report.verdict.summary,
    recommendedAction: report.verdict.recommendedAction,
    threadSummary: report.threadSummary
      ? {
          progress: report.threadSummary.progress,
          consensus: report.threadSummary.consensus,
          blockers: report.threadSummary.blockers,
        }
      : null,
    regressionSummary: report.regressionCheck ? report.regressionCheck.summary : null,
    provided: report.completeness.provided,
    missing: report.completeness.missing,
    similarReasons: report.similarIssues.map((s) => s.reason),
    codeHypotheses: report.codePointers.map((c) => c.hypothesis),
    labelReasons: report.suggestedLabels.map((l) => l.reason),
    replyDraft: report.replyDraft,
  };

  const targetLangDesc =
    targetLocale === 'zh-CN'
      ? 'Simplified Chinese (简体中文)'
      : 'English (en-US)';

  const systemPrompt = `You are a precise technical translator for GitHub issue triage reports.
Translate every string value in the provided JSON object into ${targetLangDesc}.
Rules:
- Keep the exact JSON keys and array lengths unchanged.
- Preserve Markdown formatting, code snippets, file paths, symbol names, CLI flags, version numbers, and #issue references as-is.
- If a field is null or an empty array, keep it null or empty.
- Output ONLY a single valid JSON object with no extra text.`;

  const res = await provider.chat({
    systemPrompt,
    messages: [
      {
        role: 'user',
        content: JSON.stringify(payload, null, 2),
      },
    ],
    tools: undefined,
    signal,
  });

  const parsed = extractJsonObject(res.content) as Record<string, unknown>;
  const rawThread =
    parsed.threadSummary && typeof parsed.threadSummary === 'object' && !Array.isArray(parsed.threadSummary)
      ? (parsed.threadSummary as Record<string, unknown>)
      : null;

  const similarReasons = asTranslatedArray(parsed.similarReasons, payload.similarReasons);
  const codeHypotheses = asTranslatedArray(parsed.codeHypotheses, payload.codeHypotheses);
  const labelReasons = asTranslatedArray(parsed.labelReasons, payload.labelReasons);

  return {
    ...report,
    verdict: {
      ...report.verdict,
      summary: asNonEmptyString(parsed.summary, report.verdict.summary),
      recommendedAction: asNonEmptyString(
        parsed.recommendedAction,
        report.verdict.recommendedAction,
      ),
    },
    threadSummary:
      report.threadSummary && rawThread
        ? {
            ...report.threadSummary,
            progress: asNonEmptyString(rawThread.progress, report.threadSummary.progress),
            consensus: asNonEmptyString(rawThread.consensus, report.threadSummary.consensus),
            blockers: asNonEmptyString(rawThread.blockers, report.threadSummary.blockers),
          }
        : report.threadSummary,
    completeness: {
      provided: asTranslatedArray(parsed.provided, report.completeness.provided),
      missing: asTranslatedArray(parsed.missing, report.completeness.missing),
    },
    regressionCheck: report.regressionCheck
      ? {
          ...report.regressionCheck,
          summary: asNonEmptyString(parsed.regressionSummary, report.regressionCheck.summary),
        }
      : report.regressionCheck,
    similarIssues: report.similarIssues.map((item, idx) => ({
      ...item,
      reason: similarReasons[idx] ?? item.reason,
    })),
    codePointers: report.codePointers.map((cp, idx) => ({
      ...cp,
      hypothesis: codeHypotheses[idx] ?? cp.hypothesis,
    })),
    suggestedLabels: report.suggestedLabels.map((lbl, idx) => ({
      ...lbl,
      reason: labelReasons[idx] ?? lbl.reason,
    })),
    replyDraft: asNonEmptyString(parsed.replyDraft, report.replyDraft),
    tokenUsage: {
      promptTokens: report.tokenUsage.promptTokens + res.usage.promptTokens,
      completionTokens: report.tokenUsage.completionTokens + res.usage.completionTokens,
      totalTokens: report.tokenUsage.totalTokens + res.usage.totalTokens,
    },
  };
}
