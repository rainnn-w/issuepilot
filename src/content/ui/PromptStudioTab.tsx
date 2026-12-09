import React, { useEffect, useMemo, useRef, useState } from 'react';
import { buildAiFixPrompt, type CodingPromptMode } from '../../agent/coding-prompt';
import { t, type I18nKey } from '../../shared/i18n';
import type { IssueContext, RepoPlaybook, TriageReport, UILocale } from '../../shared/types';

const PROMPT_MODES: CodingPromptMode[] = [
  'fix_and_test',
  'investigate_only',
  'repro_test',
];

export interface PromptStudioTabProps {
  locale: UILocale;
  issue: IssueContext;
  report: TriageReport;
  playbook?: RepoPlaybook | null;
}

export const PromptStudioTab: React.FC<PromptStudioTabProps> = ({
  locale,
  issue,
  report,
  playbook,
}) => {
  const [mode, setMode] = useState<CodingPromptMode>('fix_and_test');
  const generatedPrompt = useMemo(
    () => buildAiFixPrompt({ issue, report, playbook, locale, mode }),
    [issue, report, playbook, locale, mode],
  );
  const [promptText, setPromptText] = useState(generatedPrompt);
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setPromptText(generatedPrompt);
  }, [generatedPrompt]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) {
      el.style.height = `${Math.min(Math.max(el.scrollHeight + 4, 300), 620)}px`;
    }
  }, [promptText]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(promptText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Clipboard may be unavailable in restricted contexts
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div className="ip-card">
        <div className="ip-card-title">{t(locale, 'prompt.title')}</div>
        <div className="ip-muted">{t(locale, 'prompt.subtitle')}</div>
        <div className="ip-intent-chips">
          {PROMPT_MODES.map((m) => (
            <button
              key={m}
              type="button"
              className={`ip-intent-chip${mode === m ? ' ip-intent-chip--active' : ''}`}
              onClick={() => setMode(m)}
              data-testid={`prompt-mode-${m}`}
            >
              {t(locale, `prompt.mode.${m}` as I18nKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="ip-card">
        <textarea
          ref={textareaRef}
          className="ip-textarea ip-textarea--reply"
          value={promptText}
          onChange={(e) => setPromptText(e.target.value)}
          aria-label={t(locale, 'prompt.title')}
          data-testid="ai-fix-prompt-textarea"
        />

        <div className="ip-row" style={{ justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="ip-btn"
            onClick={() => setPromptText(generatedPrompt)}
          >
            {t(locale, 'prompt.reset')}
          </button>
          <button
            type="button"
            className="ip-btn ip-btn--primary"
            onClick={handleCopy}
            data-testid="copy-ai-prompt-btn"
          >
            {copied ? t(locale, 'prompt.copied') : t(locale, 'prompt.copy')}
          </button>
        </div>
      </div>
    </div>
  );
};
