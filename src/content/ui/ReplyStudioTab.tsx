import React, { useEffect, useRef, useState } from 'react';
import { t, type I18nKey } from '../../shared/i18n';
import type { ReplyIntent, UILocale } from '../../shared/types';
import { hasCommentBoxDraft, insertReplyIntoCommentBox } from '../github-dom';

const REPLY_INTENTS: ReplyIntent[] = [
  'ask_repro',
  'mark_duplicate',
  'confirm_bug',
  'redirect_discussion',
  'decline_politely',
  'investigate_hint',
];

export interface ReplyStudioTabProps {
  locale: UILocale;
  replyDraft: string;
  replyIntent: ReplyIntent;
  isRewriting: boolean;
  rewriteError: string | null;
  onRewrite: (intent: ReplyIntent, customInstruction?: string) => void;
}

export const ReplyStudioTab: React.FC<ReplyStudioTabProps> = ({
  locale,
  replyDraft,
  replyIntent,
  isRewriting,
  rewriteError,
  onRewrite,
}) => {
  const [draft, setDraft] = useState(replyDraft);
  const [activeIntent, setActiveIntent] = useState<ReplyIntent>(replyIntent);
  const [customInstruction, setCustomInstruction] = useState('');
  const [copied, setCopied] = useState(false);
  const [inserted, setInserted] = useState(false);
  const [insertError, setInsertError] = useState<string | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setDraft(replyDraft);
  }, [replyDraft]);

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    if (el.scrollHeight > 0) {
      el.style.height = `${Math.min(Math.max(el.scrollHeight + 4, 280), 600)}px`;
    }
  }, [draft]);

  useEffect(() => {
    setActiveIntent(replyIntent);
  }, [replyIntent]);

  const handleIntentClick = (intent: ReplyIntent) => {
    setActiveIntent(intent);
    onRewrite(intent, customInstruction.trim() || undefined);
  };

  const handleRewriteSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onRewrite(activeIntent, customInstruction.trim() || undefined);
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(draft);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard failures in restricted environments
    }
  };

  const handleInsert = () => {
    setInsertError(null);
    const hasText = hasCommentBoxDraft(document);
    let mode: 'append' | 'replace' = 'replace';

    if (hasText) {
      const confirmed = window.confirm(t(locale, 'reply.confirmAppend'));
      if (!confirmed) {
        return;
      }
      mode = 'append';
    }

    const result = insertReplyIntoCommentBox(document, draft, mode);
    if (result.ok) {
      setInserted(true);
      setTimeout(() => setInserted(false), 1800);
    } else {
      setInsertError(result.error ?? 'Failed to insert into comment box.');
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      <div className="ip-card">
        <div className="ip-card-title">{t(locale, 'reply.quickIntents')}</div>
        <div className="ip-intent-chips">
          {REPLY_INTENTS.map((intent) => (
            <button
              key={intent}
              type="button"
              disabled={isRewriting}
              className={`ip-intent-chip${
                activeIntent === intent ? ' ip-intent-chip--active' : ''
              }`}
              onClick={() => handleIntentClick(intent)}
            >
              {t(locale, `reply.intent.${intent}` as I18nKey)}
            </button>
          ))}
        </div>
      </div>

      <div className="ip-card">
        <label className="ip-card-title" htmlFor="ip-reply-draft">
          {t(locale, 'reply.draftLabel')}
        </label>
        <textarea
          ref={textareaRef}
          id="ip-reply-draft"
          className="ip-textarea ip-textarea--reply"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />

        <form className="ip-row" onSubmit={handleRewriteSubmit}>
          <input
            type="text"
            className="ip-input"
            value={customInstruction}
            onChange={(e) => setCustomInstruction(e.target.value)}
            placeholder={t(locale, 'reply.customPlaceholder')}
            disabled={isRewriting}
          />
          <button
            type="submit"
            className="ip-btn"
            disabled={isRewriting}
            style={{ flexShrink: 0 }}
          >
            {isRewriting ? t(locale, 'reply.rewriting') : t(locale, 'reply.rewrite')}
          </button>
        </form>

        {rewriteError && <div className="ip-error-box">{rewriteError}</div>}
        {insertError && <div className="ip-error-box">{insertError}</div>}

        <div className="ip-row" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="ip-btn" onClick={handleCopy}>
            {copied ? t(locale, 'reply.copied') : t(locale, 'reply.copy')}
          </button>
          <button type="button" className="ip-btn ip-btn--primary" onClick={handleInsert}>
            {inserted ? t(locale, 'reply.inserted') : t(locale, 'reply.insert')}
          </button>
        </div>
      </div>
    </div>
  );
};
