import React, { useState } from 'react';
import { t } from '../../shared/i18n';
import type { RuntimeResponse } from '../../shared/messages';
import type { RepoPlaybook, UILocale } from '../../shared/types';

export interface PlaybookModalProps {
  locale: UILocale;
  repoFullName: string;
  initialPlaybook?: RepoPlaybook;
  onSaved: (playbook: RepoPlaybook) => void;
  onClose: () => void;
}

export const PlaybookModal: React.FC<PlaybookModalProps> = ({
  locale,
  repoFullName,
  initialPlaybook,
  onSaved,
  onClose,
}) => {
  const [rules, setRules] = useState(initialPlaybook?.rules ?? '');
  const [autoAnalyze, setAutoAnalyze] = useState(initialPlaybook?.autoAnalyze ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    const playbook: RepoPlaybook = {
      repoFullName,
      rules: rules.trim(),
      autoAnalyze,
      updatedAt: new Date().toISOString(),
    };
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'SAVE_PLAYBOOK',
        playbook,
      })) as RuntimeResponse | undefined;
      if (res && res.ok) {
        onSaved(playbook);
        onClose();
      } else {
        setError(res && !res.ok ? res.error : 'Failed to save playbook.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save playbook.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ip-modal-backdrop" role="dialog" aria-modal="true" aria-label={t(locale, 'playbook.title')}>
      <form className="ip-modal" onSubmit={handleSave}>
        <h3>
          {t(locale, 'playbook.title')} · {repoFullName}
        </h3>

        <label className="ip-muted" htmlFor="ip-playbook-rules">
          {t(locale, 'playbook.rulesLabel')}
        </label>
        <textarea
          id="ip-playbook-rules"
          className="ip-textarea"
          style={{ minHeight: '120px' }}
          value={rules}
          onChange={(e) => setRules(e.target.value)}
          placeholder={t(locale, 'playbook.rulesPlaceholder')}
        />

        <label className="ip-row" style={{ cursor: 'pointer' }}>
          <input
            type="checkbox"
            checked={autoAnalyze}
            onChange={(e) => setAutoAnalyze(e.target.checked)}
          />
          <span>{t(locale, 'playbook.autoAnalyze')}</span>
        </label>

        {error && <div className="ip-error-box">{error}</div>}

        <div className="ip-row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="ip-btn" onClick={onClose} disabled={saving}>
            {t(locale, 'playbook.cancel')}
          </button>
          <button type="submit" className="ip-btn ip-btn--primary" disabled={saving}>
            {t(locale, 'playbook.save')}
          </button>
        </div>
      </form>
    </div>
  );
};
