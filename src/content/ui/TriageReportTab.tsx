import React, { useEffect, useState } from 'react';
import { buildAiFixPrompt } from '../../agent/coding-prompt';
import { t, type I18nKey } from '../../shared/i18n';
import type { RuntimeResponse } from '../../shared/messages';
import type {
  ApplyLabelsResult,
  IssueContext,
  RepoPlaybook,
  TriageReport,
  UILocale,
} from '../../shared/types';
import { focusNativeLabelsPicker } from '../github-dom';

export interface TriageReportTabProps {
  locale: UILocale;
  owner: string;
  repo: string;
  issueNumber: number;
  issue?: IssueContext;
  playbook?: RepoPlaybook | null;
  report: TriageReport;
  onOpenPromptTab?: () => void;
}

export function isSafeGitHubUrl(url: string, owner?: string, repo?: string): boolean {
  if (typeof url !== 'string' || !url.startsWith('https://github.com/')) {
    return false;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
      return false;
    }
    if (owner && repo) {
      const expectedPrefix = `/${owner.toLowerCase()}/${repo.toLowerCase()}/`;
      return parsed.pathname.toLowerCase().startsWith(expectedPrefix);
    }
    return true;
  } catch {
    return false;
  }
}

function getPriorityBadgeClass(priority: string): string {
  switch (priority) {
    case 'P0':
      return 'ip-badge ip-badge--danger';
    case 'P1':
      return 'ip-badge ip-badge--attention';
    case 'P2':
      return 'ip-badge ip-badge--accent';
    default:
      return 'ip-badge ip-badge--neutral';
  }
}

export const TriageReportTab: React.FC<TriageReportTabProps> = ({
  locale,
  owner,
  repo,
  issueNumber,
  issue,
  playbook,
  report,
  onOpenPromptTab,
}) => {
  const [selectedLabels, setSelectedLabels] = useState<string[]>(() =>
    report.suggestedLabels.map((l) => l.name),
  );
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<ApplyLabelsResult | null>(null);
  const [copiedLabels, setCopiedLabels] = useState(false);
  const [copiedFixPrompt, setCopiedFixPrompt] = useState(false);

  const handleCopyFixPrompt = async () => {
    const fallbackIssue: IssueContext = issue ?? {
      owner,
      repo,
      issueNumber,
      url: `https://github.com/${owner}/${repo}/issues/${issueNumber}`,
      title: `Issue #${issueNumber}`,
      body: '',
      state: 'open',
      author: 'unknown',
      authorAssociation: '',
      createdAt: '',
      updatedAt: '',
      existingLabels: [],
      repoLabels: [],
      comments: [],
      totalCommentCount: 0,
      commentsTruncated: false,
    };
    const prompt = buildAiFixPrompt({
      issue: fallbackIssue,
      report,
      playbook,
      locale,
      mode: 'fix_and_test',
    });
    try {
      await navigator.clipboard?.writeText(prompt);
      setCopiedFixPrompt(true);
      setTimeout(() => setCopiedFixPrompt(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  useEffect(() => {
    setSelectedLabels(report.suggestedLabels.map((l) => l.name));
    setApplyResult(null);
  }, [report]);

  const toggleLabel = (name: string) => {
    setSelectedLabels((prev) =>
      prev.includes(name) ? prev.filter((item) => item !== name) : [...prev, name],
    );
  };

  const handleApplyLabels = async () => {
    if (selectedLabels.length === 0 || applying) return;
    setApplying(true);
    setApplyResult(null);
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'APPLY_LABELS',
        owner,
        repo,
        issueNumber,
        labels: selectedLabels,
      })) as RuntimeResponse | undefined;

      if (response && response.ok && 'applyResult' in response) {
        setApplyResult(response.applyResult);
      } else {
        setApplyResult({
          ok: false,
          appliedLabels: [],
          fallbackMode: 'error',
          message: response && !response.ok ? response.error : 'Failed to apply labels.',
        });
      }
    } catch (err) {
      setApplyResult({
        ok: false,
        appliedLabels: [],
        fallbackMode: 'error',
        message: err instanceof Error ? err.message : 'Failed to apply labels.',
      });
    } finally {
      setApplying(false);
    }
  };

  const handleCopyLabels = async () => {
    if (selectedLabels.length === 0) return;
    try {
      await navigator.clipboard?.writeText(selectedLabels.join(', '));
      setCopiedLabels(true);
      setTimeout(() => setCopiedLabels(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  const handleFocusPicker = () => {
    focusNativeLabelsPicker(document);
  };

  const showPatFallback =
    applyResult &&
    !applyResult.ok &&
    (applyResult.fallbackMode === 'needs_pat' ||
      applyResult.fallbackMode === 'insufficient_scope');

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
      {/* Verdict Card */}
      <section className="ip-card" aria-label={t(locale, 'report.verdict')}>
        <div className="ip-card-title">
          <span>{t(locale, 'report.verdict')}</span>
          <div className="ip-badges-row">
            <span className="ip-badge ip-badge--done">
              {t(locale, `report.category.${report.verdict.category}` as I18nKey)}
            </span>
            <span className={getPriorityBadgeClass(report.verdict.priority)}>
              {report.verdict.priority}
            </span>
            <span className="ip-badge ip-badge--neutral">
              {t(locale, 'report.confidence')}:{' '}
              {t(locale, `report.confidence.${report.verdict.confidence}` as I18nKey)}
            </span>
          </div>
        </div>
        <div>{report.verdict.summary}</div>
        <div className="ip-muted">
          <strong>{t(locale, 'report.action')}:</strong> {report.verdict.recommendedAction}
        </div>
        <div className="ip-row" style={{ marginTop: '2px' }}>
          <button
            type="button"
            className="ip-btn ip-btn--sm"
            onClick={handleCopyFixPrompt}
            data-testid="quick-copy-fix-prompt"
          >
            {copiedFixPrompt ? t(locale, 'report.copiedFixPrompt') : t(locale, 'report.copyFixPrompt')}
          </button>
          {onOpenPromptTab && (
            <button
              type="button"
              className="ip-btn ip-btn--sm"
              onClick={onOpenPromptTab}
            >
              {t(locale, 'tab.prompt')} →
            </button>
          )}
        </div>
      </section>

      {/* Thread TL;DR */}
      {report.threadSummary !== null && (
        <section className="ip-card" aria-label={t(locale, 'report.threadSummary')}>
          <div className="ip-card-title">
            <span>{t(locale, 'report.threadSummary')}</span>
            <span className="ip-badge ip-badge--accent">
              {t(locale, 'report.waitingOn')}:{' '}
              {t(locale, `report.waitingOn.${report.threadSummary.waitingOn}` as I18nKey)}
            </span>
          </div>
          <div>
            <strong>{t(locale, 'report.progress')}:</strong> {report.threadSummary.progress}
          </div>
          <div>
            <strong>{t(locale, 'report.consensus')}:</strong> {report.threadSummary.consensus}
          </div>
          <div>
            <strong>{t(locale, 'report.blockers')}:</strong> {report.threadSummary.blockers}
          </div>
        </section>
      )}

      {/* Completeness Audit */}
      <section className="ip-card" aria-label={t(locale, 'report.completeness')}>
        <div className="ip-card-title">{t(locale, 'report.completeness')}</div>
        <div className="ip-completeness-grid">
          <div className="ip-completeness-col">
            <h4 style={{ color: 'var(--ip-success-fg)' }}>{t(locale, 'report.provided')}</h4>
            <ul className="ip-completeness-list">
              {report.completeness.provided.length > 0 ? (
                report.completeness.provided.map((item, idx) => <li key={idx}>{item}</li>)
              ) : (
                <li className="ip-muted">—</li>
              )}
            </ul>
          </div>
          <div className="ip-completeness-col">
            <h4 style={{ color: 'var(--ip-attention-fg)' }}>{t(locale, 'report.missing')}</h4>
            <ul className="ip-completeness-list">
              {report.completeness.missing.length > 0 ? (
                report.completeness.missing.map((item, idx) => <li key={idx}>{item}</li>)
              ) : (
                <li className="ip-muted">—</li>
              )}
            </ul>
          </div>
        </div>
      </section>

      {/* Release & Regression Check */}
      {report.regressionCheck && (
        <section
          className="ip-card"
          aria-label={t(locale, 'report.regression')}
          data-testid="regression-card"
        >
          <div className="ip-card-title">
            <span>{t(locale, 'report.regression')}</span>
            <span
              className={`ip-badge ${
                report.regressionCheck.status === 'likely_fixed'
                  ? 'ip-badge--success'
                  : report.regressionCheck.status === 'possible_regression'
                    ? 'ip-badge--danger'
                    : 'ip-badge--neutral'
              }`}
            >
              {t(locale, `report.regression.${report.regressionCheck.status}` as I18nKey)}
            </span>
          </div>
          <div>{report.regressionCheck.summary}</div>
          {(report.regressionCheck.relatedRelease || report.regressionCheck.relatedPrNumber) && (
            <div className="ip-badges-row">
              {report.regressionCheck.relatedRelease && (
                <span className="ip-badge ip-badge--accent">
                  {t(locale, 'report.regression.release')}: {report.regressionCheck.relatedRelease}
                </span>
              )}
              {report.regressionCheck.relatedPrNumber &&
                (report.regressionCheck.relatedPrUrl &&
                isSafeGitHubUrl(report.regressionCheck.relatedPrUrl, owner, repo) ? (
                  <a
                    href={report.regressionCheck.relatedPrUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ip-link"
                  >
                    {t(locale, 'report.regression.pr')} #{report.regressionCheck.relatedPrNumber}
                  </a>
                ) : (
                  <span className="ip-badge ip-badge--neutral">
                    {t(locale, 'report.regression.pr')} #{report.regressionCheck.relatedPrNumber}
                  </span>
                ))}
            </div>
          )}
        </section>
      )}

      {/* Similar Issues & PRs */}
      <section className="ip-card" aria-label={t(locale, 'report.similar')}>
        <div className="ip-card-title">{t(locale, 'report.similar')}</div>
        {report.similarIssues.length === 0 ? (
          <div className="ip-muted">{t(locale, 'report.noSimilar')}</div>
        ) : (
          report.similarIssues.map((item) => (
            <div key={`${item.isPullRequest ? 'pr' : 'issue'}-${item.number}`} className="ip-item-card">
              <div className="ip-row" style={{ justifyContent: 'space-between' }}>
                {isSafeGitHubUrl(item.url, owner, repo) ? (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ip-link"
                  >
                    #{item.number} {item.title}
                  </a>
                ) : (
                  <span>
                    #{item.number} {item.title}
                  </span>
                )}
                <span
                  className={`ip-badge ${
                    item.state === 'open' ? 'ip-badge--success' : 'ip-badge--done'
                  }`}
                >
                  {item.isPullRequest ? 'PR' : 'Issue'} ·{' '}
                  {t(locale, `report.state.${item.state}` as I18nKey)}
                </span>
              </div>
              <div className="ip-muted">{item.reason}</div>
            </div>
          ))
        )}
      </section>

      {/* Code Pointers */}
      <section className="ip-card" aria-label={t(locale, 'report.codePointers')}>
        <div className="ip-card-title">{t(locale, 'report.codePointers')}</div>
        {report.codePointers.length === 0 ? (
          <div className="ip-muted">{t(locale, 'report.noCodePointers')}</div>
        ) : (
          report.codePointers.map((cp, idx) => (
            <div key={`${cp.path}-${idx}`} className="ip-item-card">
              {isSafeGitHubUrl(cp.url, owner, repo) ? (
                <a
                  href={cp.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ip-link ip-code-path"
                >
                  {cp.path}
                  {cp.lineRange ? `:${cp.lineRange}` : ''}
                </a>
              ) : (
                <span className="ip-code-path">
                  {cp.path}
                  {cp.lineRange ? `:${cp.lineRange}` : ''}
                </span>
              )}
              <div className="ip-muted">{cp.hypothesis}</div>
            </div>
          ))
        )}
      </section>

      {/* Suggested Labels */}
      <section className="ip-card" aria-label={t(locale, 'report.labels')}>
        <div className="ip-card-title">{t(locale, 'report.labels')}</div>
        {report.suggestedLabels.length === 0 ? (
          <div className="ip-muted">{t(locale, 'report.noLabels')}</div>
        ) : (
          <>
            <div className="ip-label-list">
              {report.suggestedLabels.map((label) => {
                const checked = selectedLabels.includes(label.name);
                return (
                  <label key={label.name} className="ip-label-row">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleLabel(label.name)}
                    />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                      <span
                        className="ip-label-chip"
                        style={
                          label.color
                            ? { borderColor: `#${label.color.replace(/^#/, '')}` }
                            : undefined
                        }
                      >
                        {label.name}
                      </span>
                      <span className="ip-muted">{label.reason}</span>
                    </div>
                  </label>
                );
              })}
            </div>

            <div className="ip-row" style={{ marginTop: '4px' }}>
              <button
                type="button"
                className="ip-btn ip-btn--primary"
                disabled={selectedLabels.length === 0 || applying}
                onClick={handleApplyLabels}
              >
                {applying ? t(locale, 'report.applyingLabels') : t(locale, 'report.applyLabels')}
              </button>
            </div>

            {applyResult && applyResult.ok && (
              <div className="ip-badge ip-badge--success">
                {t(locale, 'report.labelsApplied')}: {applyResult.appliedLabels.join(', ')}
              </div>
            )}

            {showPatFallback && (
              <div className="ip-fallback-box" data-testid="labels-pat-fallback">
                <div>{applyResult.message}</div>
                <div className="ip-muted">{t(locale, 'report.patHint')}</div>
                <div className="ip-row">
                  <button
                    type="button"
                    className="ip-btn ip-btn--sm"
                    onClick={handleCopyLabels}
                  >
                    {copiedLabels ? t(locale, 'reply.copied') : t(locale, 'report.copyLabels')}
                  </button>
                  <button
                    type="button"
                    className="ip-btn ip-btn--sm"
                    onClick={handleFocusPicker}
                  >
                    {t(locale, 'report.focusNativeLabels')}
                  </button>
                </div>
              </div>
            )}

            {applyResult && !applyResult.ok && !showPatFallback && (
              <div className="ip-error-box">{applyResult.message}</div>
            )}
          </>
        )}
      </section>
    </div>
  );
};
