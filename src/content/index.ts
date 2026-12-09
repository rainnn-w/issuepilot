/// <reference types="vite/client" />
import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import { detectDefaultLocale } from '../shared/i18n';
import type { IssueContext, UILocale } from '../shared/types';
import {
  clearInlineBatchBadges,
  detectGitHubTheme,
  extractIssueContextFromDom,
  extractIssueListItemsFromDom,
  observeGitHubNavigation,
  parseGitHubIssuesListUrl,
  parseGitHubIssueUrl,
  type NavigationEventSource,
} from './github-dom';
import drawerCss from './styles/drawer.css?inline';
import { BatchTriageBar } from './ui/BatchTriageBar';
import { DrawerApp } from './ui/DrawerApp';
import { HeaderTrigger, type TriggerStatus } from './ui/HeaderTrigger';

const SHADOW_HOST_ID = 'issuepilot-shadow-root';
const TRIGGER_HOST_ID = 'issuepilot-trigger-host';
const BATCH_HOST_ID = 'issuepilot-batch-root';

interface ContentRootProps {
  issue: IssueContext;
  triggerPortalTarget: HTMLElement | null;
}

const ContentRoot: React.FC<ContentRootProps> = ({ issue, triggerPortalTarget }) => {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<TriggerStatus>('idle');
  const [locale, setLocale] = useState<UILocale>(detectDefaultLocale());

  const triggerNode = React.createElement(HeaderTrigger, {
    locale,
    status,
    floating: !triggerPortalTarget,
    onClick: () => setOpen((prev) => !prev),
  });

  return React.createElement(
    React.Fragment,
    null,
    triggerPortalTarget ? createPortal(triggerNode, triggerPortalTarget) : triggerNode,
    React.createElement(DrawerApp, {
      issue,
      open,
      onOpenChange: setOpen,
      onStatusChange: setStatus,
      onLocaleChange: setLocale,
    }),
  );
};

function findHeaderActionsContainer(doc: Document): HTMLElement | null {
  const selectors = [
    '[data-testid="issue-header"] [data-component="PH_Actions"]',
    '[data-component="PH_Actions"]',
    '[data-component="PageHeader.ContextAreaActions"]',
    '.gh-header-actions',
    '[data-testid="issue-header-actions"]',
    '[data-testid="header-actions"]',
  ];
  for (const selector of selectors) {
    const el = doc.querySelector(selector);
    if (el instanceof HTMLElement) {
      return el;
    }
  }
  return null;
}

function createShadowContainer(host: HTMLElement, theme: 'light' | 'dark'): HTMLElement {
  host.setAttribute('data-theme', theme);
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.innerHTML = '';

  const styleEl = document.createElement('style');
  styleEl.textContent = drawerCss;
  shadow.appendChild(styleEl);

  const mountNode = document.createElement('div');
  shadow.appendChild(mountNode);
  return mountNode;
}

export function mountIssuePilot(): () => void {
  let activeRoot: Root | null = null;
  let activeRouteKey: string | null = null;
  let activeIssueTitle: string | null = null;
  let drawerHostRef: HTMLElement | null = null;
  let triggerHostRef: HTMLElement | null = null;
  let themeObserver: MutationObserver | null = null;
  let triggerObserver: MutationObserver | null = null;
  let mediaQuery: MediaQueryList | null = null;
  let handleMediaChange: (() => void) | null = null;
  let retryTimer: number | null = null;

  const cleanupMount = () => {
    if (retryTimer !== null) {
      window.clearTimeout(retryTimer);
      retryTimer = null;
    }
    themeObserver?.disconnect();
    themeObserver = null;
    triggerObserver?.disconnect();
    triggerObserver = null;
    if (mediaQuery && handleMediaChange) {
      mediaQuery.removeEventListener?.('change', handleMediaChange);
    }
    mediaQuery = null;
    handleMediaChange = null;
    activeRoot?.unmount();
    activeRoot = null;
    activeRouteKey = null;
    activeIssueTitle = null;
    drawerHostRef = null;
    triggerHostRef = null;
    document.getElementById(SHADOW_HOST_ID)?.remove();
    document.getElementById(TRIGGER_HOST_ID)?.remove();
    document.getElementById(BATCH_HOST_ID)?.remove();
    clearInlineBatchBadges(document);
  };

  const tryMount = (attempt = 0) => {
    cleanupMount();

    const url = window.location.href;
    const parsedIssue = parseGitHubIssueUrl(url);
    if (parsedIssue) {
      const issue = extractIssueContextFromDom(document, url);
      if (!issue) {
        // GitHub Turbo/React navigation may still be hydrating the DOM
        if (attempt < 10) {
          retryTimer = window.setTimeout(() => tryMount(attempt + 1), 250);
        }
        return;
      }

      const theme = detectGitHubTheme(document);

      const drawerHost = document.createElement('div');
      drawerHost.id = SHADOW_HOST_ID;
      document.body.appendChild(drawerHost);
      drawerHostRef = drawerHost;
      const drawerMount = createShadowContainer(drawerHost, theme);

      let triggerMount: HTMLElement | null = null;
      let triggerHost: HTMLElement | null = null;
      const headerActions = findHeaderActionsContainer(document);
      if (headerActions) {
        triggerHost = document.createElement('span');
        triggerHost.id = TRIGGER_HOST_ID;
        triggerHost.style.display = 'inline-flex';
        triggerHost.style.alignItems = 'center';
        headerActions.prepend(triggerHost);
        triggerHostRef = triggerHost;
        triggerMount = createShadowContainer(triggerHost, theme);
      }

      const updateTheme = () => {
        const nextTheme = detectGitHubTheme(document);
        drawerHost.setAttribute('data-theme', nextTheme);
        triggerHost?.setAttribute('data-theme', nextTheme);
      };

      themeObserver = new MutationObserver(updateTheme);
      themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-color-mode', 'data-dark-theme', 'data-light-theme'],
      });

      if (typeof window.matchMedia === 'function') {
        mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
        handleMediaChange = updateTheme;
        mediaQuery.addEventListener?.('change', handleMediaChange);
      }

      const renderContent = (portalTarget: HTMLElement | null) => {
        activeRoot?.render(
          React.createElement(ContentRoot, { issue, triggerPortalTarget: portalTarget }),
        );
      };

      const syncTriggerAttachment = () => {
        const currentHeaderActions = findHeaderActionsContainer(document);
        if (triggerHost && !triggerHost.isConnected) {
          if (currentHeaderActions) {
            currentHeaderActions.prepend(triggerHost);
          } else {
            triggerHost = null;
            triggerHostRef = null;
            triggerMount = null;
            renderContent(null);
          }
        } else if (!triggerHost && currentHeaderActions) {
          triggerHost = document.createElement('span');
          triggerHost.id = TRIGGER_HOST_ID;
          triggerHost.style.display = 'inline-flex';
          triggerHost.style.alignItems = 'center';
          currentHeaderActions.prepend(triggerHost);
          triggerHostRef = triggerHost;
          triggerMount = createShadowContainer(triggerHost, detectGitHubTheme(document));
          renderContent(triggerMount);
        }
      };

      activeRouteKey = `issue:${parsedIssue.owner}/${parsedIssue.repo}#${parsedIssue.issueNumber}`;
      activeIssueTitle = issue.title;
      activeRoot = createRoot(drawerMount);
      renderContent(triggerMount);

      // Self-heal if GitHub React hydration re-renders PH_Actions and detaches our trigger host
      if (typeof MutationObserver !== 'undefined' && document.body) {
        triggerObserver = new MutationObserver(() => {
          syncTriggerAttachment();
        });
        triggerObserver.observe(document.body, { childList: true, subtree: true });
      }
      return;
    }

    const parsedList = parseGitHubIssuesListUrl(url);
    if (!parsedList) {
      return;
    }

    const rows = extractIssueListItemsFromDom(document, parsedList.owner, parsedList.repo);

    const theme = detectGitHubTheme(document);
    const batchHost = document.createElement('div');
    batchHost.id = BATCH_HOST_ID;
    document.body.appendChild(batchHost);
    drawerHostRef = batchHost;
    const batchMount = createShadowContainer(batchHost, theme);

    const updateTheme = () => {
      batchHost.setAttribute('data-theme', detectGitHubTheme(document));
    };

    themeObserver = new MutationObserver(updateTheme);
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-color-mode', 'data-dark-theme', 'data-light-theme'],
    });

    if (typeof window.matchMedia === 'function') {
      mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      handleMediaChange = updateTheme;
      mediaQuery.addEventListener?.('change', handleMediaChange);
    }

    activeRouteKey = `list:${parsedList.owner}/${parsedList.repo}`;
    activeIssueTitle = null;
    activeRoot = createRoot(batchMount);
    activeRoot.render(
      React.createElement(BatchTriageBar, {
        owner: parsedList.owner,
        repo: parsedList.repo,
        rows,
      }),
    );
  };

  tryMount(0);
  const stopNav = observeGitHubNavigation((url: string, source: NavigationEventSource) => {
    const parsedIssue = parseGitHubIssueUrl(url);
    const parsedList = parsedIssue ? null : parseGitHubIssuesListUrl(url);
    const nextRouteKey = parsedIssue
      ? `issue:${parsedIssue.owner}/${parsedIssue.repo}#${parsedIssue.issueNumber}`
      : parsedList
        ? `list:${parsedList.owner}/${parsedList.repo}`
        : null;

    if (nextRouteKey && nextRouteKey === activeRouteKey && activeRoot !== null) {
      if (source !== 'turbo:load') {
        return;
      }
      const drawerStillMounted = Boolean(drawerHostRef?.isConnected);
      if (parsedIssue) {
        const headerActions = findHeaderActionsContainer(document);
        const triggerStillMounted = !headerActions || Boolean(triggerHostRef?.isConnected);
        const currentIssue = extractIssueContextFromDom(document, url);
        if (
          drawerStillMounted &&
          triggerStillMounted &&
          currentIssue &&
          currentIssue.title === activeIssueTitle
        ) {
          return;
        }
      } else if (drawerStillMounted) {
        return;
      }
    }

    tryMount(0);
  });

  return () => {
    stopNav();
    cleanupMount();
  };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined' && !import.meta.env?.VITEST) {
  mountIssuePilot();
}
