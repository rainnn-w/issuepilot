import { MAX_COMMENT_BODY_CHARS, MAX_ISSUE_BODY_CHARS } from '../shared/constants';
import { t } from '../shared/i18n';
import type {
  BatchTriageItemResult,
  IssueComment,
  IssueContext,
  IssueListItem,
  UILocale,
} from '../shared/types';

export interface ParsedIssueUrl {
  owner: string;
  repo: string;
  issueNumber: number;
}

export interface ParsedIssuesListUrl {
  owner: string;
  repo: string;
}

const ISSUE_URL_REGEX = /^\/([^/]+)\/([^/]+)\/issues\/(\d+)\/?$/;
const ISSUES_LIST_URL_REGEX = /^\/([^/]+)\/([^/]+)\/issues\/?$/;

export function parseGitHubIssuesListUrl(url: string): ParsedIssuesListUrl | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
      return null;
    }
    const match = ISSUES_LIST_URL_REGEX.exec(parsed.pathname);
    if (!match) {
      return null;
    }
    const [, owner, repo] = match;
    if (!owner || !repo) {
      return null;
    }
    return { owner, repo };
  } catch {
    return null;
  }
}

export function parseGitHubIssueUrl(url: string): ParsedIssueUrl | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') {
      return null;
    }
    const match = ISSUE_URL_REGEX.exec(parsed.pathname);
    if (!match) {
      return null;
    }
    const [, owner, repo, numStr] = match;
    const issueNumber = Number.parseInt(numStr, 10);
    if (!owner || !repo || !Number.isFinite(issueNumber) || issueNumber <= 0) {
      return null;
    }
    return { owner, repo, issueNumber };
  } catch {
    return null;
  }
}

export function detectGitHubTheme(doc: Document = document): 'light' | 'dark' {
  const root = doc.documentElement;
  const colorMode = root?.getAttribute('data-color-mode');
  if (colorMode === 'dark') {
    return 'dark';
  }
  if (colorMode === 'light') {
    return 'light';
  }
  const prefersDark =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;

  if (colorMode === 'auto') {
    return prefersDark ? 'dark' : 'light';
  }

  const darkTheme = root?.getAttribute('data-dark-theme');
  const lightTheme = root?.getAttribute('data-light-theme');
  if (darkTheme && !lightTheme) {
    return 'dark';
  }
  return prefersDark ? 'dark' : 'light';
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  return `${trimmed.slice(0, maxChars)}\n... [truncated]`;
}

function queryFirstText(root: ParentNode, selectors: string[]): string {
  for (const selector of selectors) {
    const el = root.querySelector(selector);
    const text = el?.textContent?.trim();
    if (text) {
      return text;
    }
  }
  return '';
}

function queryFirstElement(root: ParentNode, selectors: string[]): Element | null {
  for (const selector of selectors) {
    const el = root.querySelector(selector);
    if (el) {
      return el;
    }
  }
  return null;
}

function extractCommentsFromDom(doc: Document): IssueComment[] {
  const comments: IssueComment[] = [];
  const seenIds = new Set<string>();

  // Classic GitHub DOM: comment containers with id="issuecomment-..."
  const classicNodes = Array.from(doc.querySelectorAll('[id^="issuecomment-"]'));
  for (const node of classicNodes) {
    const id = node.getAttribute('id') || `classic-${comments.length}`;
    if (seenIds.has(id)) continue;

    const bodyEl = queryFirstElement(node, ['.comment-body', '.markdown-body']);
    if (!bodyEl) continue;

    seenIds.add(id);
    const author = queryFirstText(node, ['.author', 'a[data-hovercard-type="user"]']) || 'unknown';
    const authorAssociation = queryFirstText(node, ['.timeline-comment-label', '.Label']) || '';
    const timeEl = node.querySelector('relative-time[datetime], time[datetime]');
    const createdAt = timeEl?.getAttribute('datetime') ?? '';
    const body = truncateText(bodyEl.textContent ?? '', MAX_COMMENT_BODY_CHARS);

    comments.push({ id, author, authorAssociation, createdAt, body });
  }

  if (comments.length > 0) {
    return comments;
  }

  // React / Primer Issue UI (2025+ GitHub Issues):
  // Note: `#issuecomment-<id>` is now on the comment HEADER, not the outer container,
  // so we match the outer comment wrappers first (`comment-viewer-outer-box-*`).
  let reactNodes = Array.from(doc.querySelectorAll('[data-testid^="comment-viewer-outer-box-"]'));
  if (reactNodes.length === 0) {
    reactNodes = Array.from(
      doc.querySelectorAll(
        '.react-issue-comment, [data-testid="issue-comment"], [data-testid^="issue-timeline-comment"]',
      ),
    );
  }
  for (const node of reactNodes) {
    const headerEl = node.querySelector('[id^="issuecomment-"], [data-testid="comment-header"]');
    const id =
      headerEl?.getAttribute('id') ||
      node.getAttribute('data-comment-id') ||
      node.getAttribute('data-testid') ||
      node.getAttribute('id') ||
      `react-${comments.length}`;
    if (seenIds.has(id)) continue;

    const bodyEl = queryFirstElement(node, [
      '[data-testid="markdown-body"]',
      '.markdown-body',
      '[data-testid="comment-body"]',
    ]);
    if (!bodyEl) continue;

    seenIds.add(id);
    const author =
      queryFirstText(node, [
        '[data-testid="avatar-link"]',
        '[data-testid="comment-header"] a[data-hovercard-type="user"]',
        '[data-testid="comment-header"] a[href^="/"]',
        'a[data-hovercard-type="user"]',
        '.author',
      ]) || 'unknown';
    const authorAssociation =
      queryFirstText(node, [
        '[data-testid="author-association"]',
        '[data-testid="comment-header"] [class*="Label"]',
        '.prc-Label-Label',
      ]) || '';
    const timeEl = node.querySelector('relative-time[datetime], time[datetime]');
    const createdAt = timeEl?.getAttribute('datetime') ?? '';
    const body = truncateText(bodyEl.textContent ?? '', MAX_COMMENT_BODY_CHARS);

    comments.push({ id, author, authorAssociation, createdAt, body });
  }

  return comments;
}

export function extractIssueContextFromDom(doc: Document, url: string): IssueContext | null {
  const parsed = parseGitHubIssueUrl(url);
  if (!parsed) {
    return null;
  }

  const title = queryFirstText(doc, [
    '.gh-header-title .js-issue-title',
    'bdi.js-issue-title',
    '[data-testid="issue-title"]',
    'h1[data-component="PH_Title"]',
    '#show_issue h1',
  ]);

  if (!title) {
    return null;
  }

  const bodyEl = queryFirstElement(doc, [
    '[data-testid="issue-body"] .markdown-body',
    '[data-testid="issue-body"]',
    '.js-issue-body .comment-body',
    '#show_issue .comment-body',
    '.timeline-comment .comment-body',
  ]);
  const body = truncateText(bodyEl?.textContent ?? '', MAX_ISSUE_BODY_CHARS);

  const stateEl = queryFirstElement(doc, [
    '[data-testid="header-state"]',
    '.gh-header-meta .State',
    '#show_issue .State',
  ]);
  const stateText = stateEl?.textContent?.toLowerCase() ?? '';
  const isClosed =
    stateEl?.classList.contains('State--closed') ||
    stateText.includes('closed') ||
    Boolean(doc.querySelector('[title="Status: Closed"]'));
  const state: 'open' | 'closed' = isClosed ? 'closed' : 'open';

  const author =
    queryFirstText(doc, [
      '.gh-header-meta .author',
      '[data-testid="issue-body-header-author"]',
      '[data-testid="issue-header"] a.author',
      '[data-testid="issue-header"] a[data-hovercard-type="user"]',
      '[data-testid="issue-body"] [data-testid="avatar-link"]',
      '#show_issue .timeline-comment .author',
    ]) || 'unknown';

  const authorAssociation =
    queryFirstText(doc, [
      '#show_issue .timeline-comment .timeline-comment-label',
      '#show_issue .timeline-comment .Label',
      '[data-testid="issue-body"] [data-testid="author-association"]',
    ]) || '';

  const timeElements = Array.from(doc.querySelectorAll('relative-time[datetime], time[datetime]'));
  const headerTimeEl = queryFirstElement(doc, [
    '.gh-header-meta relative-time[datetime]',
    '[data-testid="issue-header"] relative-time[datetime]',
    '#show_issue relative-time[datetime]',
  ]);
  const createdAt =
    headerTimeEl?.getAttribute('datetime') ??
    timeElements[0]?.getAttribute('datetime') ??
    '';
  const lastTimeEl = timeElements[timeElements.length - 1];
  const updatedAt = lastTimeEl?.getAttribute('datetime') ?? createdAt;

  const labelEls = Array.from(
    doc.querySelectorAll(
      '.js-issue-labels .IssueLabel, #partial-discussion-sidebar .IssueLabel, [data-testid="issue-labels"] a, [data-testid="sidebar-labels-section"] [data-testid="issue-label"]',
    ),
  );
  const existingLabels = Array.from(
    new Set(
      labelEls
        .map((el) => el.textContent?.trim() ?? '')
        .filter((name) => name.length > 0),
    ),
  );

  const allComments = extractCommentsFromDom(doc);
  const totalCommentCount = allComments.length;
  let comments = allComments;
  let commentsTruncated = false;

  if (allComments.length > 15) {
    comments = [...allComments.slice(0, 5), ...allComments.slice(-10)];
    commentsTruncated = true;
  }

  return {
    owner: parsed.owner,
    repo: parsed.repo,
    issueNumber: parsed.issueNumber,
    url: `https://github.com/${parsed.owner}/${parsed.repo}/issues/${parsed.issueNumber}`,
    title,
    body,
    state,
    author,
    authorAssociation,
    createdAt,
    updatedAt,
    existingLabels,
    repoLabels: [],
    comments,
    totalCommentCount,
    commentsTruncated,
  };
}

const COMMENT_BOX_SELECTORS = [
  '#new_comment_field',
  'textarea[name="comment[body]"]',
  '[data-testid="comment-composer"] textarea',
  '[data-testid="markdown-editor"] textarea',
  'textarea[placeholder*="Markdown" i]',
  'textarea[placeholder*="comment" i]',
  'textarea[aria-label*="comment" i]',
];

export function hasCommentBoxDraft(doc: Document): boolean {
  const textarea = queryFirstElement(doc, COMMENT_BOX_SELECTORS) as HTMLTextAreaElement | null;
  if (!textarea || textarea.tagName !== 'TEXTAREA') {
    return false;
  }
  return (textarea.value ?? '').trim().length > 0;
}

export function insertReplyIntoCommentBox(
  doc: Document,
  markdown: string,
  mode: 'append' | 'replace',
): { ok: boolean; hadExistingText: boolean; error?: string } {
  const textarea = queryFirstElement(doc, COMMENT_BOX_SELECTORS) as HTMLTextAreaElement | null;

  if (!textarea || textarea.tagName !== 'TEXTAREA') {
    return {
      ok: false,
      hadExistingText: false,
      error: 'Comment textarea not found on page.',
    };
  }

  const existing = textarea.value ?? '';
  const hadExistingText = existing.trim().length > 0;
  const nextValue =
    mode === 'append' && hadExistingText
      ? `${existing.replace(/\s+$/, '')}\n\n${markdown}`
      : markdown;

  const nativeSetter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    'value',
  )?.set;

  if (nativeSetter) {
    nativeSetter.call(textarea, nextValue);
  } else {
    textarea.value = nextValue;
  }

  textarea.dispatchEvent(new Event('input', { bubbles: true }));
  textarea.dispatchEvent(new Event('change', { bubbles: true }));
  textarea.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  textarea.focus();

  return { ok: true, hadExistingText };
}

export function focusNativeLabelsPicker(doc: Document): boolean {
  const trigger = queryFirstElement(doc, [
    '#labels-select-menu summary',
    '#labels-select-menu button',
    '[data-testid="sidebar-labels-section"] button',
    '[data-testid="labels-select-menu"] button',
    '[aria-label*="Edit Labels" i]',
    '[aria-label*="Labels" i][role="button"]',
  ]) as HTMLElement | null;

  if (!trigger) {
    return false;
  }

  trigger.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  trigger.focus();
  trigger.click();
  return true;
}

export interface ExtractedIssueListRow {
  item: IssueListItem;
  row: HTMLElement;
  titleLink: HTMLAnchorElement;
}

export function extractIssueListItemsFromDom(
  doc: Document,
  owner: string,
  repo: string,
): ExtractedIssueListRow[] {
  const results: ExtractedIssueListRow[] = [];
  const seenNumbers = new Set<number>();
  const prefix = `/${owner.toLowerCase()}/${repo.toLowerCase()}/issues/`;

  const candidateLinks = Array.from(
    doc.querySelectorAll<HTMLAnchorElement>(
      'a[data-testid="issue-pr-title-link"], a[data-testid="issue-row-title-link"], a.js-navigation-open[href*="/issues/"], li[data-listview-item-id] a[href*="/issues/"], .js-issue-row a[href*="/issues/"], main a[href*="/issues/"]',
    ),
  );

  for (const link of candidateLinks) {
    const rawHref = link.getAttribute('href') ?? '';
    if (!rawHref) continue;

    let pathname: string;
    try {
      pathname = new URL(rawHref, 'https://github.com').pathname;
    } catch {
      continue;
    }

    const lowerPath = pathname.toLowerCase();
    if (!lowerPath.startsWith(prefix)) continue;

    const rest = pathname.slice(prefix.length).replace(/\/$/, '');
    if (!/^\d+$/.test(rest)) continue;

    const issueNumber = Number.parseInt(rest, 10);
    if (!Number.isFinite(issueNumber) || issueNumber <= 0 || seenNumbers.has(issueNumber)) {
      continue;
    }

    const title = link.textContent?.trim() ?? '';
    if (!title || /^#?\d+$/.test(title)) continue;

    const row =
      (link.closest(
        'li[data-listview-item-id], .js-issue-row, [id^="issue_"], [role="listitem"], li',
      ) as HTMLElement | null) ?? link.parentElement;
    if (!row) continue;

    seenNumbers.add(issueNumber);

    const labelEls = Array.from(
      row.querySelectorAll('.IssueLabel, [data-testid="issue-label"], a[href*="/labels/"]'),
    );
    const labels = Array.from(
      new Set(
        labelEls
          .map((el) => el.textContent?.trim() ?? '')
          .filter((name) => name.length > 0),
      ),
    );

    const author =
      queryFirstText(row, [
        'a[data-hovercard-type="user"]',
        '[data-testid="list-row-author"]',
        '.opened-by a',
      ]) || '';

    const commentText = queryFirstText(row, [
      'a[aria-label*="comment" i]',
      '[data-testid="list-row-comments"]',
    ]);
    const commentMatch = commentText.match(/\d+/);
    const commentCount = commentMatch ? Number.parseInt(commentMatch[0], 10) : 0;

    results.push({
      item: {
        number: issueNumber,
        title,
        url: `https://github.com/${owner}/${repo}/issues/${issueNumber}`,
        labels,
        commentCount,
        author,
      },
      row,
      titleLink: link,
    });
  }

  return results;
}

const INLINE_BATCH_BADGE_ATTR = 'data-issuepilot-batch-badge';

export function clearInlineBatchBadges(doc: Document): void {
  const existing = doc.querySelectorAll(`[${INLINE_BATCH_BADGE_ATTR}="true"]`);
  for (const el of Array.from(existing)) {
    el.remove();
  }
}

export function injectInlineBatchBadges(
  doc: Document,
  rows: ExtractedIssueListRow[],
  results: BatchTriageItemResult[],
  locale: UILocale,
): void {
  clearInlineBatchBadges(doc);

  const resultMap = new Map<number, BatchTriageItemResult>();
  for (const r of results) {
    resultMap.set(r.number, r);
  }

  for (const { item, titleLink } of rows) {
    const res = resultMap.get(item.number);
    if (!res) continue;

    const container = doc.createElement('span');
    container.setAttribute(INLINE_BATCH_BADGE_ATTR, 'true');
    container.style.cssText =
      'display:inline-flex;align-items:center;gap:4px;margin-left:8px;vertical-align:middle;flex-wrap:wrap;';
    container.title = res.oneLineReason;

    const addPill = (text: string, bg: string, fg: string, border: string) => {
      const pill = doc.createElement('span');
      pill.textContent = text;
      pill.style.cssText = `display:inline-flex;align-items:center;padding:0 6px;border-radius:999px;font-size:11px;font-weight:600;line-height:18px;background:${bg};color:${fg};border:1px solid ${border};white-space:nowrap;`;
      container.appendChild(pill);
    };

    if (res.priority === 'P0' || res.priority === 'P1') {
      addPill(
        `${res.priority} ${t(locale, 'batch.flag.high_priority')}`,
        '#ffebe9',
        '#cf222e',
        'rgba(207,34,46,0.35)',
      );
    } else {
      addPill(res.priority, '#ddf4ff', '#0969da', 'rgba(9,105,218,0.3)');
    }

    if (res.flags.includes('possible_duplicate')) {
      const dupText = res.duplicateOf
        ? t(locale, 'batch.duplicateOf', { number: res.duplicateOf })
        : t(locale, 'batch.flag.possible_duplicate');
      addPill(dupText, '#fbefff', '#8250df', 'rgba(130,80,223,0.35)');
    }

    if (res.flags.includes('missing_repro')) {
      addPill(
        t(locale, 'batch.flag.missing_repro'),
        '#fff8c5',
        '#9a6700',
        'rgba(154,103,0,0.35)',
      );
    }

    titleLink.insertAdjacentElement('afterend', container);
  }
}

export type NavigationEventSource =
  | 'turbo:load'
  | 'popstate'
  | 'pushState'
  | 'replaceState'
  | 'navigation'
  | 'mutation';

interface NavigationLikeEventTarget {
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

export function observeGitHubNavigation(
  onRouteChange: (url: string, source: NavigationEventSource) => void,
): () => void {
  let lastUrl = window.location.href;

  const notifyIfChanged = (source: NavigationEventSource) => {
    const currentUrl = window.location.href;
    if (currentUrl !== lastUrl) {
      lastUrl = currentUrl;
      onRouteChange(currentUrl, source);
    }
  };

  const handleTurboLoad = () => {
    const currentUrl = window.location.href;
    lastUrl = currentUrl;
    onRouteChange(currentUrl, 'turbo:load');
  };

  const handlePopState = () => {
    notifyIfChanged('popstate');
  };

  const handleNavigationSuccess = () => {
    notifyIfChanged('navigation');
  };

  const originalPushState = window.history.pushState;
  const originalReplaceState = window.history.replaceState;

  window.history.pushState = function pushStateWrapper(
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ) {
    originalPushState.call(window.history, data, unused, url);
    notifyIfChanged('pushState');
  };

  window.history.replaceState = function replaceStateWrapper(
    data: unknown,
    unused: string,
    url?: string | URL | null,
  ) {
    originalReplaceState.call(window.history, data, unused, url);
    notifyIfChanged('replaceState');
  };

  document.addEventListener('turbo:load', handleTurboLoad);
  window.addEventListener('popstate', handlePopState);

  // Navigation API fires across Chrome Content Script Isolated World boundaries
  const navApi = (window as unknown as { navigation?: NavigationLikeEventTarget }).navigation;
  navApi?.addEventListener?.('navigatesuccess', handleNavigationSuccess);

  // Fallback for Main World React Router pushState calls that bypass Isolated World wrappers
  let urlObserver: MutationObserver | null = null;
  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    urlObserver = new MutationObserver(() => {
      notifyIfChanged('mutation');
    });
    urlObserver.observe(document.documentElement, {
      childList: true,
      subtree: true,
    });
  }

  return () => {
    document.removeEventListener('turbo:load', handleTurboLoad);
    window.removeEventListener('popstate', handlePopState);
    navApi?.removeEventListener?.('navigatesuccess', handleNavigationSuccess);
    urlObserver?.disconnect();
    window.history.pushState = originalPushState;
    window.history.replaceState = originalReplaceState;
  };
}
