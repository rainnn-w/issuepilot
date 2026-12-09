import React, { useEffect, useState } from 'react';
import { parseGitHubIssuesListUrl, parseGitHubIssueUrl } from '../content/github-dom';
import { DEFAULT_SETTINGS } from '../shared/constants';
import { t } from '../shared/i18n';
import type { RuntimeResponse } from '../shared/messages';
import type { ExtensionSettings } from '../shared/types';

export const PopupApp: React.FC = () => {
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [cacheCount, setCacheCount] = useState<number>(0);
  const [currentIssue, setCurrentIssue] = useState<string | null>(null);
  const [currentListRepo, setCurrentListRepo] = useState<string | null>(null);

  useEffect(() => {
    async function load() {
      try {
        const settingsRes = (await chrome.runtime.sendMessage({
          type: 'GET_SETTINGS',
        })) as RuntimeResponse | undefined;
        if (settingsRes && settingsRes.ok && 'settings' in settingsRes) {
          setSettings(settingsRes.settings);
        }

        const cacheRes = (await chrome.runtime.sendMessage({
          type: 'GET_CACHE_STATUS',
        })) as RuntimeResponse | undefined;
        if (cacheRes && cacheRes.ok && 'cacheCount' in cacheRes) {
          setCacheCount(cacheRes.cacheCount);
        }

        if (chrome.tabs?.query) {
          const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
          const url = tabs[0]?.url;
          if (url) {
            const parsed = parseGitHubIssueUrl(url);
            if (parsed) {
              setCurrentIssue(`${parsed.owner}/${parsed.repo}#${parsed.issueNumber}`);
            } else {
              const parsedList = parseGitHubIssuesListUrl(url);
              if (parsedList) {
                setCurrentListRepo(`${parsedList.owner}/${parsedList.repo}`);
              }
            }
          }
        }
      } catch {
        // Ignore popup load errors
      }
    }
    load();
  }, []);

  const locale = settings.uiLocale;
  const hasApiKey = settings.provider.apiKey.trim().length > 0;
  const isLocalKeyless = (() => {
    if (hasApiKey) return false;
    try {
      const { hostname } = new URL(settings.provider.baseUrl);
      return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';
    } catch {
      return false;
    }
  })();
  const hasPat = settings.githubPat.trim().length > 0;

  return (
    <div className="pop-container">
      <header className="pop-header">
        <div className="pop-title">{t(locale, 'app.name')}</div>
        <div className="pop-subtitle">{t(locale, 'app.subtitle')}</div>
      </header>

      <section className="pop-card">
        <div className="pop-row">
          <span className="pop-label">{t(locale, 'popup.provider')}</span>
          <span className="pop-value">
            {settings.provider.kind} · {settings.provider.model}
          </span>
        </div>
        <div className="pop-row">
          <span className="pop-label">{t(locale, 'popup.apiKey')}</span>
          <span className={`pop-value ${hasApiKey || isLocalKeyless ? 'pop-ok' : 'pop-warn'}`}>
            {hasApiKey
              ? t(locale, 'popup.configured')
              : isLocalKeyless
                ? t(locale, 'popup.localKeyless')
                : t(locale, 'popup.notConfigured')}
          </span>
        </div>
        <div className="pop-row">
          <span className="pop-label">{t(locale, 'popup.githubPat')}</span>
          <span className={`pop-value ${hasPat ? 'pop-ok' : 'pop-label'}`}>
            {hasPat ? t(locale, 'popup.configured') : t(locale, 'popup.patOptionalNotSet')}
          </span>
        </div>
        <div className="pop-row">
          <span className="pop-label">{t(locale, 'popup.cachedIssues')}</span>
          <span className="pop-value">{cacheCount}</span>
        </div>
        <div className="pop-row">
          <span className="pop-label">{t(locale, 'popup.currentTab')}</span>
          <span className="pop-value">
            {currentIssue
              ? currentIssue
              : currentListRepo
                ? t(locale, 'popup.issuesList', { repo: currentListRepo })
                : t(locale, 'popup.notIssuePage')}
          </span>
        </div>
      </section>

      <button
        type="button"
        className="pop-btn"
        onClick={() => chrome.runtime.openOptionsPage()}
      >
        {t(locale, 'popup.openSettings')}
      </button>
    </div>
  );
};
