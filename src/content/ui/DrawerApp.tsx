import React, { useCallback, useEffect, useRef, useState } from 'react';
import { hashString, makeIssueKey } from '../../shared/hash';
import { detectDefaultLocale, t } from '../../shared/i18n';
import {
  TRIAGE_PORT_NAME,
  type ClientPortMessage,
  type RuntimeResponse,
  type ServerPortMessage,
} from '../../shared/messages';
import type {
  AgentTraceStep,
  IssueContext,
  ReplyIntent,
  RepoPlaybook,
  TriageReport,
  UILocale,
} from '../../shared/types';
import type { TriggerStatus } from './HeaderTrigger';
import { PlaybookModal } from './PlaybookModal';
import { PromptStudioTab } from './PromptStudioTab';
import { ReplyStudioTab } from './ReplyStudioTab';
import { TraceTab } from './TraceTab';
import { TriageReportTab } from './TriageReportTab';
import { useDrawerResize } from './useDrawerResize';

export type DrawerTab = 'report' | 'reply' | 'prompt' | 'trace';

export interface DrawerAppProps {
  issue: IssueContext;
  initialOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onStatusChange?: (status: TriggerStatus) => void;
  onLocaleChange?: (locale: UILocale) => void;
}

function makeRequestId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export const DrawerApp: React.FC<DrawerAppProps> = ({
  issue,
  initialOpen = false,
  open: controlledOpen,
  onOpenChange,
  onStatusChange,
  onLocaleChange,
}) => {
  const [internalOpen, setInternalOpen] = useState(initialOpen);
  const isOpen = controlledOpen !== undefined ? controlledOpen : internalOpen;

  const setOpen = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const resolved = typeof next === 'function' ? next(isOpen) : next;
      if (controlledOpen === undefined) {
        setInternalOpen(resolved);
      }
      onOpenChange?.(resolved);
    },
    [controlledOpen, isOpen, onOpenChange],
  );

  const [locale, setLocale] = useState<UILocale>(detectDefaultLocale());
  const [activeTab, setActiveTab] = useState<DrawerTab>('report');
  const [playbook, setPlaybook] = useState<RepoPlaybook | undefined>(undefined);
  const [showPlaybookModal, setShowPlaybookModal] = useState(false);

  const [report, setReport] = useState<TriageReport | null>(null);
  const [traceSteps, setTraceSteps] = useState<AgentTraceStep[]>([]);
  const [isCached, setIsCached] = useState(false);
  const [isStale, setIsStale] = useState(false);

  const [isRunning, setIsRunning] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [isRewriting, setIsRewriting] = useState(false);
  const [rewriteError, setRewriteError] = useState<string | null>(null);
  const [isTranslating, setIsTranslating] = useState(false);
  const { width: drawerWidth, isResizing, handleResizeMouseDown, handleResizeDoubleClick } =
    useDrawerResize();

  const portRef = useRef<chrome.runtime.Port | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);
  const rewriteRequestIdRef = useRef<string | null>(null);
  const translateRequestIdRef = useRef<string | null>(null);
  const reportByLocaleRef = useRef<Partial<Record<UILocale, TriageReport>>>({});
  const localeRef = useRef<UILocale>(locale);
  const onLocaleChangeRef = useRef(onLocaleChange);

  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  useEffect(() => {
    onLocaleChangeRef.current = onLocaleChange;
  }, [onLocaleChange]);

  const repoFullName = `${issue.owner}/${issue.repo}`;
  const issueKey = makeIssueKey(issue.owner, issue.repo, issue.issueNumber);

  // Sync trigger status
  useEffect(() => {
    let status: TriggerStatus = 'idle';
    if (isRunning) {
      status = 'running';
    } else if (isStale) {
      status = 'stale';
    } else if (report || isCached) {
      status = 'cached';
    }
    onStatusChange?.(status);
  }, [isRunning, isStale, report, isCached, onStatusChange]);

  // Keyboard shortcut: Alt+Shift+T
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [setOpen]);

  const ensurePort = useCallback((): chrome.runtime.Port | null => {
    if (portRef.current) {
      return portRef.current;
    }
    if (typeof chrome === 'undefined' || !chrome.runtime?.connect) {
      return null;
    }
    const port = chrome.runtime.connect({ name: TRIAGE_PORT_NAME });
    port.onMessage.addListener((rawMsg: unknown) => {
      const msg = rawMsg as ServerPortMessage;
      if (!msg || typeof msg !== 'object') return;

      switch (msg.type) {
        case 'TRIAGE_CACHE_HIT': {
          reportByLocaleRef.current = {};
          setReport(msg.entry.report);
          setTraceSteps(msg.entry.report.trace ?? []);
          setIsCached(true);
          setIsStale(msg.isStale);
          setIsRunning(false);
          setErrorCode(null);
          setErrorMessage(null);
          break;
        }
        case 'TRIAGE_STATUS': {
          if (activeRequestIdRef.current && msg.requestId !== activeRequestIdRef.current) return;
          setIsRunning(true);
          if (msg.phase === 'preparing') {
            setStatusMessage(t(localeRef.current, 'status.preparing'));
          } else if (msg.phase === 'exploring') {
            setStatusMessage(
              t(localeRef.current, 'status.exploring', { round: msg.round, maxRounds: msg.maxRounds }),
            );
          } else {
            setStatusMessage(t(localeRef.current, 'status.synthesizing'));
          }
          break;
        }
        case 'TRIAGE_TRACE_STEP': {
          if (activeRequestIdRef.current && msg.requestId !== activeRequestIdRef.current) return;
          setTraceSteps((prev) => {
            const idx = prev.findIndex((s) => s.id === msg.step.id);
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = msg.step;
              return next;
            }
            return [...prev, msg.step];
          });
          break;
        }
        case 'TRIAGE_COMPLETE': {
          if (activeRequestIdRef.current && msg.requestId !== activeRequestIdRef.current) return;
          reportByLocaleRef.current = { [localeRef.current]: msg.report };
          setReport(msg.report);
          setTraceSteps(msg.report.trace ?? []);
          setIsRunning(false);
          setIsCached(false);
          setIsStale(false);
          setStatusMessage('');
          setErrorCode(null);
          setErrorMessage(null);
          break;
        }
        case 'TRIAGE_ERROR': {
          if (activeRequestIdRef.current && msg.requestId !== activeRequestIdRef.current) return;
          setIsRunning(false);
          setStatusMessage('');
          if (msg.code !== 'ABORTED') {
            setErrorCode(msg.code);
            setErrorMessage(msg.message);
          }
          break;
        }
        case 'REPLY_REWRITE_COMPLETE': {
          if (rewriteRequestIdRef.current && msg.requestId !== rewriteRequestIdRef.current) return;
          setIsRewriting(false);
          setRewriteError(null);
          setReport((prev) =>
            prev
              ? {
                  ...prev,
                  replyDraft: msg.replyDraft,
                  replyIntent: msg.intent,
                }
              : prev,
          );
          break;
        }
        case 'REPLY_REWRITE_ERROR': {
          if (rewriteRequestIdRef.current && msg.requestId !== rewriteRequestIdRef.current) return;
          setIsRewriting(false);
          setRewriteError(msg.message);
          break;
        }
        case 'REPORT_TRANSLATE_COMPLETE': {
          if (translateRequestIdRef.current && msg.requestId !== translateRequestIdRef.current) return;
          setIsTranslating(false);
          reportByLocaleRef.current[msg.locale] = msg.report;
          setReport(msg.report);
          setErrorCode(null);
          setErrorMessage(null);
          break;
        }
        case 'REPORT_TRANSLATE_ERROR': {
          if (translateRequestIdRef.current && msg.requestId !== translateRequestIdRef.current) return;
          setIsTranslating(false);
          setErrorMessage(msg.message);
          break;
        }
      }
    });

    port.onDisconnect.addListener(() => {
      portRef.current = null;
    });

    portRef.current = port;
    return port;
  }, []);

  useEffect(() => {
    return () => {
      portRef.current?.disconnect();
      portRef.current = null;
    };
  }, []);

  const startTriage = useCallback(
    (forceRefresh = false) => {
      const port = ensurePort();
      if (!port) return;
      const requestId = makeRequestId();
      activeRequestIdRef.current = requestId;
      setIsRunning(true);
      setErrorCode(null);
      setErrorMessage(null);
      setStatusMessage(t(localeRef.current, 'status.preparing'));
      if (forceRefresh) {
        setTraceSteps([]);
      }
      const message: ClientPortMessage = {
        type: 'START_TRIAGE',
        requestId,
        issue,
        forceRefresh,
        outputLocale: localeRef.current,
      };
      port.postMessage(message);
    },
    [ensurePort, issue],
  );

  const startTriageRef = useRef(startTriage);
  useEffect(() => {
    startTriageRef.current = startTriage;
  }, [startTriage]);

  const cancelTriage = useCallback(() => {
    const port = portRef.current;
    const requestId = activeRequestIdRef.current;
    if (port && requestId) {
      const message: ClientPortMessage = {
        type: 'CANCEL_TRIAGE',
        requestId,
      };
      port.postMessage(message);
    }
    setIsRunning(false);
    setStatusMessage('');
  }, []);

  const handleRewriteReply = useCallback(
    (intent: ReplyIntent, customInstruction?: string) => {
      if (!report) return;
      const port = ensurePort();
      if (!port) return;
      const requestId = makeRequestId();
      rewriteRequestIdRef.current = requestId;
      setIsRewriting(true);
      setRewriteError(null);
      const message: ClientPortMessage = {
        type: 'REWRITE_REPLY',
        requestId,
        issue,
        report,
        intent,
        customInstruction,
        outputLocale: localeRef.current,
      };
      port.postMessage(message);
    },
    [ensurePort, issue, report],
  );

  // Load settings and cache status on mount / issue change
  useEffect(() => {
    let cancelled = false;

    async function init() {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;

      try {
        const configRes = (await chrome.runtime.sendMessage({
          type: 'GET_CONTENT_CONFIG',
        })) as RuntimeResponse | undefined;

        if (cancelled) return;

        let currentPlaybook: RepoPlaybook | undefined;
        if (configRes && configRes.ok && 'uiLocale' in configRes && 'playbooks' in configRes) {
          setLocale(configRes.uiLocale);
          onLocaleChangeRef.current?.(configRes.uiLocale);
          currentPlaybook = configRes.playbooks[repoFullName];
          setPlaybook(currentPlaybook);
        }

        const playbookHash = hashString(currentPlaybook?.rules ?? '');
        const cacheRes = (await chrome.runtime.sendMessage({
          type: 'GET_CACHE_STATUS',
          issueKey,
          issueUpdatedAt: issue.updatedAt,
          commentCount: issue.totalCommentCount,
          playbookHash,
        })) as RuntimeResponse | undefined;

        if (cancelled) return;

        let hasFreshCache = false;
        if (cacheRes && cacheRes.ok && 'cachedEntry' in cacheRes && cacheRes.cachedEntry) {
          setReport(cacheRes.cachedEntry.report);
          setTraceSteps(cacheRes.cachedEntry.report.trace ?? []);
          setIsCached(true);
          const stale = Boolean(cacheRes.isStale);
          setIsStale(stale);
          hasFreshCache = !stale;
        }

        if (currentPlaybook?.autoAnalyze && !hasFreshCache) {
          startTriageRef.current(false);
        }
      } catch {
        // Ignore initialization errors when background is unavailable
      }
    }

    init();

    return () => {
      cancelled = true;
    };
  }, [issueKey, issue.updatedAt, issue.totalCommentCount, repoFullName]);

  const handleToggleLocale = useCallback(() => {
    if (isRunning || isTranslating) return;
    const prevLocale = localeRef.current;
    const nextLocale: UILocale = prevLocale === 'zh-CN' ? 'en-US' : 'zh-CN';

    localeRef.current = nextLocale;
    setLocale(nextLocale);
    onLocaleChangeRef.current?.(nextLocale);

    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      void chrome.runtime.sendMessage({ type: 'SET_LOCALE', locale: nextLocale }).catch(() => {
        // Ignore persistence errors when background is unavailable
      });
    }

    if (!report) {
      return;
    }

    const existingTranslation = reportByLocaleRef.current[nextLocale];
    if (existingTranslation) {
      setReport(existingTranslation);
      return;
    }

    const port = ensurePort();
    if (!port) return;
    const requestId = makeRequestId();
    translateRequestIdRef.current = requestId;
    setIsTranslating(true);
    setErrorCode(null);
    setErrorMessage(null);
    const message: ClientPortMessage = {
      type: 'TRANSLATE_REPORT',
      requestId,
      issue,
      report,
      targetLocale: nextLocale,
    };
    port.postMessage(message);
  }, [ensurePort, isRunning, isTranslating, issue, report]);

  const handleOpenOptions = () => {
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      // Content scripts cannot call chrome.runtime.openOptionsPage() directly and
      // window.open(chrome.runtime.getURL('options.html')) is blocked with ERR_BLOCKED_BY_CLIENT.
      // Delegate opening the options page to the background Service Worker instead.
      void chrome.runtime.sendMessage({ type: 'OPEN_OPTIONS' }).catch(() => {
        // Ignore if background service worker is temporarily unavailable
      });
      return;
    }
    if (typeof chrome !== 'undefined' && chrome.runtime?.openOptionsPage) {
      chrome.runtime.openOptionsPage();
    }
  };

  return (
    <aside
      className={`ip-drawer${isOpen ? ' ip-drawer--open' : ''}${isResizing ? ' ip-drawer--resizing' : ''}`}
      style={{ width: `${drawerWidth}px` }}
      aria-label={t(locale, 'app.name')}
      data-testid="issuepilot-drawer"
    >
      <div
        className="ip-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize drawer"
        title={locale === 'zh-CN' ? '拖拽调整宽度（双击恢复默认）' : 'Drag to resize (double-click to reset)'}
        data-testid="drawer-resize-handle"
        onMouseDown={handleResizeMouseDown}
        onDoubleClick={handleResizeDoubleClick}
      />
      {/* Header */}
      <header className="ip-header">
        <div className="ip-header-title">
          <span className="ip-brand">{t(locale, 'app.name')}</span>
          <span className="ip-issue-ref">
            {repoFullName}#{issue.issueNumber}
          </span>
        </div>
        <div className="ip-header-actions">
          <button
            type="button"
            className="ip-btn ip-btn--sm ip-lang-toggle"
            onClick={handleToggleLocale}
            disabled={isRunning || isTranslating}
            title={t(locale, 'drawer.switchLanguage')}
            aria-label={t(locale, 'drawer.switchLanguage')}
            data-testid="locale-toggle"
          >
            <span className={locale === 'zh-CN' ? 'ip-lang-active' : 'ip-lang-dim'}>中</span>
            <span className="ip-lang-sep">/</span>
            <span className={locale === 'en-US' ? 'ip-lang-active' : 'ip-lang-dim'}>EN</span>
          </button>
          <button
            type="button"
            className="ip-btn ip-btn--sm"
            onClick={() => setShowPlaybookModal(true)}
          >
            {t(locale, 'drawer.playbook')}
          </button>
          <button
            type="button"
            className="ip-btn ip-btn--sm"
            onClick={handleOpenOptions}
          >
            {t(locale, 'drawer.settings')}
          </button>
          <button
            type="button"
            className="ip-btn ip-btn--sm"
            onClick={() => setOpen(false)}
            aria-label={t(locale, 'drawer.close')}
          >
            ✕
          </button>
        </div>
      </header>

      {/* Action Bar */}
      <div className="ip-action-bar">
        <span className="ip-status-text">
          {isRunning
            ? statusMessage
            : isTranslating
              ? t(locale, 'status.translating')
              : isCached && report
                ? `${t(locale, 'drawer.cacheBadge')} · ${t(locale, 'drawer.tokens', {
                    count: report.tokenUsage.totalTokens,
                  })}`
                : report
                  ? `${report.model} · ${t(locale, 'drawer.tokens', {
                      count: report.tokenUsage.totalTokens,
                    })}`
                  : t(locale, 'status.idle')}
        </span>

        {isRunning ? (
          <button
            type="button"
            className="ip-btn ip-btn--sm ip-btn--danger"
            onClick={cancelTriage}
          >
            {t(locale, 'drawer.cancel')}
          </button>
        ) : (
          <button
            type="button"
            className="ip-btn ip-btn--sm ip-btn--primary"
            onClick={() => startTriage(Boolean(report))}
          >
            {report ? t(locale, 'drawer.reanalyze') : t(locale, 'drawer.analyze')}
          </button>
        )}
      </div>

      {/* Stale Banner */}
      {isStale && report && !isRunning && (
        <div className="ip-stale-banner" data-testid="stale-banner">
          <span>{t(locale, 'drawer.staleBanner')}</span>
          <button
            type="button"
            className="ip-btn ip-btn--sm"
            onClick={() => startTriage(true)}
          >
            {t(locale, 'drawer.reanalyze')}
          </button>
        </div>
      )}

      {/* Tabs */}
      <nav className="ip-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'report'}
          className={`ip-tab${activeTab === 'report' ? ' ip-tab--active' : ''}`}
          onClick={() => setActiveTab('report')}
        >
          {t(locale, 'tab.report')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'reply'}
          className={`ip-tab${activeTab === 'reply' ? ' ip-tab--active' : ''}`}
          onClick={() => setActiveTab('reply')}
        >
          {t(locale, 'tab.reply')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'prompt'}
          className={`ip-tab${activeTab === 'prompt' ? ' ip-tab--active' : ''}`}
          onClick={() => setActiveTab('prompt')}
        >
          {t(locale, 'tab.prompt')}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'trace'}
          className={`ip-tab${activeTab === 'trace' ? ' ip-tab--active' : ''}`}
          onClick={() => setActiveTab('trace')}
        >
          {t(locale, 'tab.trace')}
        </button>
      </nav>

      {/* Body */}
      <div className="ip-body">
        {errorMessage && (
          <div className="ip-error-box" role="alert">
            <div>
              {errorCode === 'NO_API_KEY' ? t(locale, 'status.noApiKey') : errorMessage}
            </div>
            {errorCode === 'NO_API_KEY' && (
              <div>
                <button
                  type="button"
                  className="ip-btn ip-btn--sm ip-btn--primary"
                  onClick={handleOpenOptions}
                >
                  {t(locale, 'status.openOptions')}
                </button>
              </div>
            )}
          </div>
        )}

        {activeTab === 'report' && (
          <>
            {report ? (
              <TriageReportTab
                locale={locale}
                owner={issue.owner}
                repo={issue.repo}
                issueNumber={issue.issueNumber}
                issue={issue}
                playbook={playbook}
                report={report}
                onOpenPromptTab={() => setActiveTab('prompt')}
              />
            ) : (
              <div className="ip-empty-state">
                <div>{isRunning ? statusMessage : t(locale, 'status.idle')}</div>
                {!isRunning && (
                  <button
                    type="button"
                    className="ip-btn ip-btn--primary"
                    onClick={() => startTriage(false)}
                  >
                    {t(locale, 'drawer.analyze')}
                  </button>
                )}
              </div>
            )}
          </>
        )}

        {activeTab === 'reply' && (
          <>
            {report ? (
              <ReplyStudioTab
                locale={locale}
                replyDraft={report.replyDraft}
                replyIntent={report.replyIntent}
                isRewriting={isRewriting}
                rewriteError={rewriteError}
                onRewrite={handleRewriteReply}
              />
            ) : (
              <div className="ip-empty-state">{t(locale, 'status.idle')}</div>
            )}
          </>
        )}

        {activeTab === 'prompt' && (
          <>
            {report ? (
              <PromptStudioTab
                locale={locale}
                issue={issue}
                report={report}
                playbook={playbook}
              />
            ) : (
              <div className="ip-empty-state">{t(locale, 'status.idle')}</div>
            )}
          </>
        )}

        {activeTab === 'trace' && (
          <TraceTab
            locale={locale}
            trace={traceSteps}
            tokenUsage={report?.tokenUsage}
          />
        )}
      </div>

      {showPlaybookModal && (
        <PlaybookModal
          locale={locale}
          repoFullName={repoFullName}
          initialPlaybook={playbook}
          onSaved={(saved) => setPlaybook(saved)}
          onClose={() => setShowPlaybookModal(false)}
        />
      )}
    </aside>
  );
};
