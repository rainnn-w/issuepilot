import React from 'react';
import { t, type I18nKey } from '../../shared/i18n';
import type { AgentTraceStep, TokenUsage, UILocale } from '../../shared/types';

export interface TraceTabProps {
  locale: UILocale;
  trace: AgentTraceStep[];
  tokenUsage?: TokenUsage;
}

function getStatusBadgeClass(status: AgentTraceStep['status']): string {
  switch (status) {
    case 'success':
      return 'ip-badge ip-badge--success';
    case 'degraded':
      return 'ip-badge ip-badge--attention';
    case 'error':
      return 'ip-badge ip-badge--danger';
    default:
      return 'ip-badge ip-badge--accent';
  }
}

export const TraceTab: React.FC<TraceTabProps> = ({ locale, trace, tokenUsage }) => {
  if (trace.length === 0) {
    return <div className="ip-empty-state">{t(locale, 'trace.empty')}</div>;
  }

  return (
    <div className="ip-trace-list">
      {trace.map((step) => (
        <div key={step.id} className="ip-trace-step">
          <div className="ip-trace-header">
            <span>
              {t(locale, 'trace.round', { round: step.round })} · {step.toolName}
            </span>
            <div className="ip-row">
              <span className={getStatusBadgeClass(step.status)}>
                {t(locale, `trace.status.${step.status}` as I18nKey)}
              </span>
              <span className="ip-muted">{step.durationMs}ms</span>
            </div>
          </div>
          {step.argsSummary && <div className="ip-code-path">{step.argsSummary}</div>}
          {step.resultSummary && <div className="ip-muted">{step.resultSummary}</div>}
        </div>
      ))}

      {tokenUsage && (
        <div className="ip-trace-footer">
          <span>
            Prompt: {tokenUsage.promptTokens} · Completion: {tokenUsage.completionTokens}
          </span>
          <strong>{t(locale, 'drawer.tokens', { count: tokenUsage.totalTokens })}</strong>
        </div>
      )}
    </div>
  );
};
