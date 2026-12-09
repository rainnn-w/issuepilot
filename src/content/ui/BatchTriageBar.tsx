import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { detectDefaultLocale, t, type I18nKey } from '../../shared/i18n';
import type { RuntimeResponse } from '../../shared/messages';
import type {
  BatchTriageItemResult,
  TokenUsage,
  UILocale,
} from '../../shared/types';
import {
  clearInlineBatchBadges,
  extractIssueListItemsFromDom,
  injectInlineBatchBadges,
  type ExtractedIssueListRow,
} from '../github-dom';
import { isSafeGitHubUrl } from './TriageReportTab';
import { useDrawerResize } from './useDrawerResize';

export interface BatchTriageBarProps {
  owner: string;
  repo: string;
  rows: ExtractedIssueListRow[];
  initialOpen?: boolean;
}

function getPriorityClass(priority: string): string {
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

export const BatchTriageBar: React.FC<BatchTriageBarProps> = ({
  owner,
  repo,
  rows: initialRows,
  initialOpen = false,
}) => {
  const [open, setOpen] = useState(initialOpen);
  const [locale, setLocale] = useState<UILocale>(detectDefaultLocale());
  const [rows, setRows] = useState<ExtractedIssueListRow[]>(initialRows);
  const [selectedNumbers, setSelectedNumbers] = useState<number[]>(() => {
    const unlabeled = initialRows.filter((r) => r.item.labels.length === 0).map((r) => r.item.number);
    const defaults = unlabeled.length > 0 ? unlabeled : initialRows.map((r) => r.item.number);
    return defaults.slice(0, 10);
  });
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<BatchTriageItemResult[]>([]);
  const [tokenUsage, setTokenUsage] = useState<TokenUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { width: drawerWidth, isResizing, handleResizeMouseDown, handleResizeDoubleClick } =
    useDrawerResize();

  const rescanRows = useCallback(() => {
    const nextRows = extractIssueListItemsFromDom(document, owner, repo);
    setRows((prev) => {
      const prevKey = prev.map((r) => r.item.number).join(',');
      const nextKey = nextRows.map((r) => r.item.number).join(',');
      if (prevKey === nextKey) return prev;
      setSelectedNumbers((currSel) => {
        if (currSel.length > 0) {
          const valid = new Set(nextRows.map((r) => r.item.number));
          const kept = currSel.filter((n) => valid.has(n));
          if (kept.length > 0) return kept;
        }
        const unlabeled = nextRows.filter((r) => r.item.labels.length === 0).map((r) => r.item.number);
        const defaults = unlabeled.length > 0 ? unlabeled : nextRows.map((r) => r.item.number);
        return defaults.slice(0, 10);
      });
      return nextRows;
    });
  }, [owner, repo]);

  useEffect(() => {
    if (initialRows.length === 0) {
      rescanRows();
    }
    let timer: number | null = null;
    const observer = new MutationObserver(() => {
      if (timer !== null) return;
      timer = window.setTimeout(() => {
        timer = null;
        rescanRows();
      }, 300);
    });
    if (document.body) {
      observer.observe(document.body, { childList: true, subtree: true });
    }
    return () => {
      observer.disconnect();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [initialRows.length, rescanRows]);

  useEffect(() => {
    let cancelled = false;
    async function loadLocale() {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
      try {
        const res = (await chrome.runtime.sendMessage({
          type: 'GET_CONTENT_CONFIG',
        })) as RuntimeResponse | undefined;
        if (!cancelled && res && res.ok && 'uiLocale' in res) {
          setLocale(res.uiLocale);
        }
      } catch {
        // Ignore when background unavailable
      }
    }
    loadLocale();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (results.length > 0) {
      injectInlineBatchBadges(document, rows, results, locale);
    }
    return () => {
      clearInlineBatchBadges(document);
    };
  }, [rows, results, locale]);

  const resultMap = useMemo(() => {
    const map = new Map<number, BatchTriageItemResult>();
    for (const r of results) {
      map.set(r.number, r);
    }
    return map;
  }, [results]);

  const toggleNumber = (num: number) => {
    setSelectedNumbers((prev) =>
      prev.includes(num) ? prev.filter((n) => n !== num) : [...prev, num],
    );
  };

  const handleSelectAll = () => {
    setSelectedNumbers(rows.slice(0, 15).map((r) => r.item.number));
  };

  const handleSelectUnlabeled = () => {
    setSelectedNumbers(
      rows
        .filter((r) => r.item.labels.length === 0)
        .slice(0, 15)
        .map((r) => r.item.number),
    );
  };

  const handleClear = () => {
    setSelectedNumbers([]);
  };

  const handleToggleLocale = useCallback(() => {
    const nextLocale: UILocale = locale === 'zh-CN' ? 'en-US' : 'zh-CN';
    setLocale(nextLocale);
    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      void chrome.runtime.sendMessage({ type: 'SET_LOCALE', locale: nextLocale }).catch(() => {});
    }
  }, [locale]);

  const handleRunBatch = async () => {
    if (selectedNumbers.length === 0 || running) return;
    setRunning(true);
    setError(null);
    try {
      const selectedSet = new Set(selectedNumbers);
      const items = rows.filter((r) => selectedSet.has(r.item.number)).map((r) => r.item);
      const res = (await chrome.runtime.sendMessage({
        type: 'BATCH_PRE_TRIAGE',
        owner,
        repo,
        items,
        locale,
      })) as RuntimeResponse | undefined;

      if (res && res.ok && 'results' in res) {
        setResults(res.results);
        setTokenUsage(res.tokenUsage);
      } else {
        setError(res && !res.ok ? res.error : 'Batch pre-triage failed.');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Batch pre-triage failed.');
    } finally {
      setRunning(false);
    }
  };

  const sortedRows = useMemo(() => {
    if (results.length === 0) return rows;
    const rank: Record<string, number> = { P0: 0, P1: 1, P2: 2, P3: 3 };
    return [...rows].sort((a, b) => {
      const ra = resultMap.get(a.item.number);
      const rb = resultMap.get(b.item.number);
      const scoreA = ra ? (rank[ra.priority] ?? 4) : 5;
      const scoreB = rb ? (rank[rb.priority] ?? 4) : 5;
      return scoreA - scoreB || b.item.number - a.item.number;
    });
  }, [rows, results, resultMap]);

  return (
    <>
      <button
        type="button"
        className="ip-trigger-btn ip-trigger-btn--floating"
        onClick={() => setOpen((prev) => !prev)}
        data-testid="batch-triage-trigger"
      >
        <span
          className={`ip-status-dot ${
            running ? 'ip-status-dot--running' : results.length > 0 ? 'ip-status-dot--cached' : ''
          }`}
        />
        <span>
          {t(locale, 'batch.trigger')} ({rows.length})
        </span>
      </button>

      <aside
        className={`ip-drawer${open ? ' ip-drawer--open' : ''}${isResizing ? ' ip-drawer--resizing' : ''}`}
        style={{ width: `${drawerWidth}px` }}
        aria-label={t(locale, 'batch.title')}
        data-testid="batch-triage-drawer"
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
        <header className="ip-header">
          <div className="ip-header-title">
            <span className="ip-brand">{t(locale, 'batch.title')}</span>
            <span className="ip-issue-ref">
              {owner}/{repo}
            </span>
          </div>
          <div className="ip-header-actions">
            <button
              type="button"
              className="ip-btn ip-btn--sm ip-lang-toggle"
              onClick={handleToggleLocale}
              disabled={running}
              title={t(locale, 'drawer.switchLanguage')}
              aria-label={t(locale, 'drawer.switchLanguage')}
            >
              <span className={locale === 'zh-CN' ? 'ip-lang-active' : 'ip-lang-dim'}>中</span>
              <span className="ip-lang-sep">/</span>
              <span className={locale === 'en-US' ? 'ip-lang-active' : 'ip-lang-dim'}>EN</span>
            </button>
            <button
              type="button"
              className="ip-btn ip-btn--sm"
              onClick={() => setOpen(false)}
              aria-label={t(locale, 'batch.close')}
            >
              ✕
            </button>
          </div>
        </header>

        <div className="ip-action-bar">
          <div className="ip-row" style={{ gap: '4px' }}>
            <button type="button" className="ip-btn ip-btn--sm" onClick={handleSelectAll}>
              {t(locale, 'batch.selectAll')}
            </button>
            <button type="button" className="ip-btn ip-btn--sm" onClick={handleSelectUnlabeled}>
              {t(locale, 'batch.selectUnlabeled')}
            </button>
            <button type="button" className="ip-btn ip-btn--sm" onClick={handleClear}>
              {t(locale, 'batch.clearSelection')}
            </button>
          </div>
          <button
            type="button"
            className="ip-btn ip-btn--sm ip-btn--primary"
            disabled={selectedNumbers.length === 0 || running}
            onClick={handleRunBatch}
            data-testid="batch-triage-run"
          >
            {running
              ? t(locale, 'batch.running')
              : t(locale, 'batch.run', { count: selectedNumbers.length })}
          </button>
        </div>

        <div className="ip-body">
          <div className="ip-muted">
            {t(locale, 'batch.subtitle')}
            {tokenUsage
              ? ` · ${t(locale, 'drawer.tokens', { count: tokenUsage.totalTokens })}`
              : ''}
          </div>

          {error && (
            <div className="ip-error-box" role="alert">
              {error}
            </div>
          )}

          {sortedRows.length === 0 ? (
            <div className="ip-empty-state">
              <div>{t(locale, 'batch.empty')}</div>
              <button type="button" className="ip-btn ip-btn--sm" onClick={rescanRows}>
                {t(locale, 'batch.refresh')}
              </button>
            </div>
          ) : (
            sortedRows.map(({ item }) => {
              const checked = selectedNumbers.includes(item.number);
              const res = resultMap.get(item.number);
              return (
                <div key={item.number} className="ip-item-card">
                  <label className="ip-row" style={{ alignItems: 'flex-start', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleNumber(item.number)}
                      style={{ marginTop: '3px' }}
                    />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', flex: 1 }}>
                      {isSafeGitHubUrl(item.url, owner, repo) ? (
                        <a
                          href={item.url}
                          className="ip-link"
                          target="_blank"
                          rel="noopener noreferrer"
                        >
                          #{item.number} {item.title}
                        </a>
                      ) : (
                        <span>
                          #{item.number} {item.title}
                        </span>
                      )}

                      {res && (
                        <>
                          <div className="ip-badges-row">
                            <span className={getPriorityClass(res.priority)}>{res.priority}</span>
                            <span className="ip-badge ip-badge--done">
                              {t(locale, `report.category.${res.category}` as I18nKey)}
                            </span>
                            {res.flags.includes('possible_duplicate') && (
                              <span className="ip-badge ip-badge--done">
                                {res.duplicateOf
                                  ? t(locale, 'batch.duplicateOf', { number: res.duplicateOf })
                                  : t(locale, 'batch.flag.possible_duplicate')}
                              </span>
                            )}
                            {res.flags.includes('missing_repro') && (
                              <span className="ip-badge ip-badge--attention">
                                {t(locale, 'batch.flag.missing_repro')}
                              </span>
                            )}
                          </div>
                          {res.oneLineReason && (
                            <div className="ip-muted">{res.oneLineReason}</div>
                          )}
                        </>
                      )}
                    </div>
                  </label>
                </div>
              );
            })
          )}
        </div>
      </aside>
    </>
  );
};
