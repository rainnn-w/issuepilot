import React from 'react';
import { t } from '../../shared/i18n';
import type { UILocale } from '../../shared/types';

export type TriggerStatus = 'idle' | 'cached' | 'stale' | 'running';

export interface HeaderTriggerProps {
  locale: UILocale;
  status: TriggerStatus;
  floating?: boolean;
  onClick: () => void;
}

export const HeaderTrigger: React.FC<HeaderTriggerProps> = ({
  locale,
  status,
  floating = false,
  onClick,
}) => {
  const dotClass =
    status === 'running'
      ? 'ip-status-dot ip-status-dot--running'
      : status === 'stale'
        ? 'ip-status-dot ip-status-dot--stale'
        : status === 'cached'
          ? 'ip-status-dot ip-status-dot--cached'
          : null;

  const statusTitle =
    status === 'cached'
      ? t(locale, 'trigger.cached')
      : status === 'stale'
        ? t(locale, 'trigger.stale')
        : undefined;

  return (
    <button
      type="button"
      className={`ip-trigger-btn${floating ? ' ip-trigger-btn--floating' : ''}`}
      onClick={onClick}
      title={statusTitle}
      aria-label={t(locale, 'trigger.button')}
      data-testid="issuepilot-trigger"
    >
      {dotClass && <span className={dotClass} aria-hidden="true" />}
      <span>{t(locale, 'trigger.button')}</span>
    </button>
  );
};
