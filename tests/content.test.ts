import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearInlineBatchBadges,
  detectGitHubTheme,
  extractIssueContextFromDom,
  extractIssueListItemsFromDom,
  focusNativeLabelsPicker,
  hasCommentBoxDraft,
  injectInlineBatchBadges,
  insertReplyIntoCommentBox,
  observeGitHubNavigation,
  parseGitHubIssuesListUrl,
  parseGitHubIssueUrl,
} from '../src/content/github-dom';
import { mountIssuePilot } from '../src/content/index';
import { MAX_ISSUE_BODY_CHARS } from '../src/shared/constants';

describe('parseGitHubIssueUrl', () => {
  it('parses valid GitHub issue URLs', () => {
    expect(parseGitHubIssueUrl('https://github.com/facebook/react/issues/12345')).toEqual({
      owner: 'facebook',
      repo: 'react',
      issueNumber: 12345,
    });
    expect(
      parseGitHubIssueUrl('https://github.com/vercel/next.js/issues/42/?foo=bar#issuecomment-1'),
    ).toEqual({
      owner: 'vercel',
      repo: 'next.js',
      issueNumber: 42,
    });
  });

  it('rejects PRs, issue lists, new issue, discussions, and non-https URLs', () => {
    expect(parseGitHubIssueUrl('https://github.com/facebook/react/pull/123')).toBeNull();
    expect(parseGitHubIssueUrl('https://github.com/facebook/react/issues')).toBeNull();
    expect(parseGitHubIssueUrl('https://github.com/facebook/react/issues/new')).toBeNull();
    expect(parseGitHubIssueUrl('https://github.com/facebook/react/discussions/99')).toBeNull();
    expect(parseGitHubIssueUrl('http://github.com/facebook/react/issues/123')).toBeNull();
    expect(parseGitHubIssueUrl('https://gitlab.com/facebook/react/issues/123')).toBeNull();
    expect(parseGitHubIssueUrl('not-a-url')).toBeNull();
  });
});

describe('parseGitHubIssuesListUrl and extractIssueListItemsFromDom', () => {
  it('matches only GitHub /issues list URLs and extracts rows with inline badges', () => {
    expect(parseGitHubIssuesListUrl('https://github.com/acme/app/issues?q=is%3Aopen')).toEqual({
      owner: 'acme',
      repo: 'app',
    });
    expect(parseGitHubIssuesListUrl('https://github.com/acme/app/issues/42')).toBeNull();
    expect(parseGitHubIssuesListUrl('https://github.com/acme/app/pulls')).toBeNull();

    const doc = document.implementation.createHTMLDocument('Issues List');
    doc.body.innerHTML = `
      <main>
        <ul>
          <li data-listview-item-id="row-8">
            <a data-testid="issue-pr-title-link" href="/acme/app/issues/8">Crash on large upload</a>
          </li>
          <li data-listview-item-id="row-7">
            <a data-testid="issue-pr-title-link" href="/acme/app/issues/7">Large file upload error</a>
            <a href="/acme/app/labels/bug">bug</a>
          </li>
        </ul>
      </main>
    `;

    const rows = extractIssueListItemsFromDom(doc, 'acme', 'app');
    expect(rows).toHaveLength(2);
    expect(rows[0].item).toMatchObject({ number: 8, title: 'Crash on large upload', labels: [] });
    expect(rows[1].item).toMatchObject({ number: 7, labels: ['bug'] });

    injectInlineBatchBadges(
      doc,
      rows,
      [
        {
          number: 8,
          priority: 'P1',
          category: 'bug',
          flags: ['high_priority', 'possible_duplicate', 'missing_repro'],
          duplicateOf: 7,
          oneLineReason: 'Likely duplicate of #7',
        },
      ],
      'zh-CN',
    );

    const badges = doc.querySelectorAll('[data-issuepilot-batch-badge="true"]');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toContain('P1 高优');
    expect(badges[0].textContent).toContain('疑似重复 #7');
    expect(badges[0].textContent).toContain('缺复现信息');

    clearInlineBatchBadges(doc);
    expect(doc.querySelectorAll('[data-issuepilot-batch-badge="true"]')).toHaveLength(0);
  });
});

describe('detectGitHubTheme', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-color-mode');
    document.documentElement.removeAttribute('data-dark-theme');
    document.documentElement.removeAttribute('data-light-theme');
  });

  it('detects explicit dark and light color modes', () => {
    document.documentElement.setAttribute('data-color-mode', 'dark');
    expect(detectGitHubTheme(document)).toBe('dark');

    document.documentElement.setAttribute('data-color-mode', 'light');
    expect(detectGitHubTheme(document)).toBe('light');
  });

  it('resolves auto mode via matchMedia', () => {
    document.documentElement.setAttribute('data-color-mode', 'auto');
    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: true }));
    expect(detectGitHubTheme(document)).toBe('dark');

    vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: false }));
    expect(detectGitHubTheme(document)).toBe('light');
    vi.unstubAllGlobals();
  });
});

describe('extractIssueContextFromDom', () => {
  it('extracts issue context from classic GitHub DOM', () => {
    const doc = document.implementation.createHTMLDocument('Issue');
    doc.body.innerHTML = `
      <div id="show_issue">
        <h1 class="gh-header-title"><bdi class="js-issue-title">Crash on build</bdi></h1>
        <div class="gh-header-meta">
          <span class="State State--closed">Closed</span>
          <a class="author">alice</a>
          <relative-time datetime="2026-01-01T00:00:00Z"></relative-time>
        </div>
        <div class="timeline-comment">
          <span class="Label">Contributor</span>
          <div class="js-issue-body"><div class="comment-body">Steps to reproduce...</div></div>
        </div>
        <div id="issuecomment-101">
          <a class="author">bob</a>
          <span class="timeline-comment-label">Member</span>
          <relative-time datetime="2026-01-02T00:00:00Z"></relative-time>
          <div class="comment-body">We can confirm this.</div>
        </div>
      </div>
      <div class="js-issue-labels">
        <a class="IssueLabel">bug</a>
        <a class="IssueLabel">p1</a>
      </div>
    `;

    const ctx = extractIssueContextFromDom(doc, 'https://github.com/acme/app/issues/7');
    expect(ctx).not.toBeNull();
    expect(ctx?.title).toBe('Crash on build');
    expect(ctx?.state).toBe('closed');
    expect(ctx?.author).toBe('alice');
    expect(ctx?.authorAssociation).toBe('Contributor');
    expect(ctx?.existingLabels).toEqual(['bug', 'p1']);
    expect(ctx?.comments).toHaveLength(1);
    expect(ctx?.comments[0]).toMatchObject({
      id: 'issuecomment-101',
      author: 'bob',
      authorAssociation: 'Member',
      body: 'We can confirm this.',
    });
  });

  it('extracts from React/Primer DOM and truncates >15 comments to first 5 + latest 10', () => {
    const doc = document.implementation.createHTMLDocument('React Issue');
    const commentsHtml = Array.from({ length: 18 }, (_, i) => `
      <div data-testid="issue-comment" data-comment-id="c-${i + 1}">
        <a data-testid="avatar-link">user${i + 1}</a>
        <relative-time datetime="2026-02-01T00:00:00Z"></relative-time>
        <div data-testid="markdown-body">Comment ${i + 1}</div>
      </div>
    `).join('');

    doc.body.innerHTML = `
      <div data-testid="issue-header">
        <h1 data-testid="issue-title">React UI Issue</h1>
        <span data-testid="header-state">Open</span>
        <a class="author">charlie</a>
        <relative-time datetime="2026-01-10T00:00:00Z"></relative-time>
      </div>
      <div data-testid="issue-body">
        <div class="markdown-body">${'x'.repeat(MAX_ISSUE_BODY_CHARS + 100)}</div>
      </div>
      <div data-testid="issue-labels"><a>enhancement</a></div>
      ${commentsHtml}
    `;

    const ctx = extractIssueContextFromDom(doc, 'https://github.com/acme/ui/issues/99');
    expect(ctx).not.toBeNull();
    expect(ctx?.title).toBe('React UI Issue');
    expect(ctx?.state).toBe('open');
    expect(ctx?.existingLabels).toEqual(['enhancement']);
    expect(ctx?.totalCommentCount).toBe(18);
    expect(ctx?.commentsTruncated).toBe(true);
    expect(ctx?.comments).toHaveLength(15);
    expect(ctx?.comments[0].id).toBe('c-1');
    expect(ctx?.comments[4].id).toBe('c-5');
    expect(ctx?.comments[5].id).toBe('c-9');
    expect(ctx?.comments[14].id).toBe('c-18');
    expect(ctx?.body.endsWith('... [truncated]')).toBe(true);
  });

  it('extracts comments from 2025+ GitHub React DOM where #issuecomment-* is on the header', () => {
    const doc = document.implementation.createHTMLDocument('Live React Issue');
    doc.body.innerHTML = `
      <div data-testid="issue-header">
        <div data-component="PageHeader">
          <div data-component="TitleArea">
            <h1 data-component="PH_Title">
              <bdi data-testid="issue-title">Crash uploading large files</bdi>
            </h1>
          </div>
          <div data-component="PH_Actions"></div>
        </div>
        <span data-testid="header-state">Open</span>
      </div>
      <div data-testid="issue-body">
        <div id="issue-body-viewer" data-testid="issue-body-viewer">
          <div data-testid="markdown-body" class="markdown-body">Upload crashes over 500MB</div>
        </div>
      </div>
      <div data-testid="issue-viewer-comments-container">
        <ol id="issue-timeline" data-testid="issue-timeline-container">
          <li data-wrapper-timeline-id="item-1">
            <div class="react-issue-comment">
              <div data-testid="comment-viewer-outer-box-999">
                <div id="issuecomment-999" data-testid="comment-header">
                  <a data-hovercard-type="user" href="/rainnn-w">rainnn-w</a>
                  <relative-time datetime="2026-12-08T10:00:00Z"></relative-time>
                </div>
                <div class="Body__scgEjp">
                  <div data-testid="markdown-body" class="markdown-body">Confirmed on macOS Chrome.</div>
                </div>
              </div>
            </div>
          </li>
        </ol>
      </div>
    `;

    const ctx = extractIssueContextFromDom(
      doc,
      'https://github.com/rainnn-w/repopilot-m15-e2e/issues/7',
    );
    expect(ctx).not.toBeNull();
    expect(ctx?.title).toBe('Crash uploading large files');
    expect(ctx?.body).toBe('Upload crashes over 500MB');
    expect(ctx?.comments).toHaveLength(1);
    expect(ctx?.comments[0]).toMatchObject({
      id: 'issuecomment-999',
      author: 'rainnn-w',
      createdAt: '2026-12-08T10:00:00Z',
      body: 'Confirmed on macOS Chrome.',
    });
  });
});

describe('insertReplyIntoCommentBox', () => {
  it('preserves existing draft in append mode and dispatches input/change events', () => {
    const doc = document.implementation.createHTMLDocument('Comment');
    doc.body.innerHTML = `<textarea id="new_comment_field"></textarea>`;
    const textarea = doc.getElementById('new_comment_field') as HTMLTextAreaElement;
    textarea.value = 'Existing draft';

    const onInput = vi.fn();
    const onChange = vi.fn();
    textarea.addEventListener('input', onInput);
    textarea.addEventListener('change', onChange);

    const res = insertReplyIntoCommentBox(doc, 'Appended AI reply', 'append');
    expect(res).toEqual({ ok: true, hadExistingText: true });
    expect(textarea.value).toBe('Existing draft\n\nAppended AI reply');
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('returns error when comment box is missing', () => {
    const doc = document.implementation.createHTMLDocument('Empty');
    const res = insertReplyIntoCommentBox(doc, 'Hello', 'replace');
    expect(res.ok).toBe(false);
    expect(res.error).toBeTruthy();
  });
});

describe('focusNativeLabelsPicker', () => {
  it('clicks and focuses native labels trigger when present', () => {
    const doc = document.implementation.createHTMLDocument('Labels');
    doc.body.innerHTML = `<details id="labels-select-menu"><summary>Labels</summary></details>`;
    const summary = doc.querySelector('#labels-select-menu summary') as HTMLElement;
    const clickSpy = vi.spyOn(summary, 'click');

    expect(focusNativeLabelsPicker(doc)).toBe(true);
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });
});

describe('hasCommentBoxDraft', () => {
  it('returns false when missing or whitespace-only, and true when draft exists', () => {
    const doc = document.implementation.createHTMLDocument('Draft');
    expect(hasCommentBoxDraft(doc)).toBe(false);

    doc.body.innerHTML = `<textarea id="new_comment_field">   \n  </textarea>`;
    expect(hasCommentBoxDraft(doc)).toBe(false);

    const textarea = doc.getElementById('new_comment_field') as HTMLTextAreaElement;
    textarea.value = 'Work in progress';
    expect(hasCommentBoxDraft(doc)).toBe(true);
  });
});

describe('observeGitHubNavigation', () => {
  it('notifies on pushState navigation and cleans up history wrapper', () => {
    const originalPushState = window.history.pushState;
    const onRouteChange = vi.fn();
    const cleanup = observeGitHubNavigation(onRouteChange);

    window.history.pushState({}, '', '/acme/app/issues/55');
    expect(onRouteChange).toHaveBeenCalledWith(
      expect.stringContaining('/acme/app/issues/55'),
      'pushState',
    );

    // turbo:load on the same URL after pushState should still fire
    document.dispatchEvent(new Event('turbo:load'));
    expect(onRouteChange).toHaveBeenCalledWith(
      expect.stringContaining('/acme/app/issues/55'),
      'turbo:load',
    );

    cleanup();
    expect(window.history.pushState).toBe(originalPushState);
  });

  it('detects URL changes via MutationObserver when Main World bypasses history wrappers', async () => {
    const originalPushState = window.history.pushState;
    const onRouteChange = vi.fn();
    const cleanup = observeGitHubNavigation(onRouteChange);

    // Simulate a Main World pushState call that bypasses Isolated World history wrappers
    originalPushState.call(window.history, {}, '', '/acme/app/issues/88');
    const marker = document.createElement('div');
    document.body.appendChild(marker);

    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(onRouteChange).toHaveBeenCalledWith(
      expect.stringContaining('/acme/app/issues/88'),
      'mutation',
    );

    marker.remove();
    cleanup();
  });
});

describe('mountIssuePilot', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    window.history.replaceState({}, '', '/');
  });

  it('does not tear down or remount the drawer on hash-only navigation on the same issue', () => {
    const originalUrl = window.location.href;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('https://github.com/acme/widget/issues/42'),
    });
    window.history.replaceState({}, '', '/acme/widget/issues/42');
    document.body.innerHTML = `
      <div id="show_issue">
        <h1 class="gh-header-title"><bdi class="js-issue-title">Hash nav issue</bdi></h1>
      </div>
    `;

    const cleanup = mountIssuePilot();
    const initialHost = document.getElementById('issuepilot-shadow-root');
    expect(initialHost).not.toBeNull();

    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('https://github.com/acme/widget/issues/42#issuecomment-123'),
    });
    window.history.pushState({}, '', '/acme/widget/issues/42#issuecomment-123');

    const hostAfterHashNav = document.getElementById('issuepilot-shadow-root');
    expect(hostAfterHashNav).toBe(initialHost);

    cleanup();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL(originalUrl),
    });
  });

  it('injects trigger into GitHub React PageHeader PH_Actions container and self-heals on detach', async () => {
    const originalUrl = window.location.href;
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL('https://github.com/rainnn-w/repopilot-m15-e2e/issues/8'),
    });
    window.history.replaceState({}, '', '/rainnn-w/repopilot-m15-e2e/issues/8');
    document.body.innerHTML = `
      <div data-testid="issue-header">
        <div data-component="PageHeader">
          <h1 data-component="PH_Title"><bdi data-testid="issue-title">Large upload crash</bdi></h1>
          <div data-component="PH_Actions"></div>
        </div>
      </div>
    `;

    const cleanup = mountIssuePilot();
    const actionsEl = document.querySelector('[data-component="PH_Actions"]');
    const triggerHost = document.getElementById('issuepilot-trigger-host');
    expect(triggerHost).not.toBeNull();
    expect(actionsEl?.contains(triggerHost)).toBe(true);

    // Simulate GitHub React hydration removing foreign child nodes from PH_Actions
    triggerHost?.remove();
    const rerenderMarker = document.createElement('span');
    actionsEl?.appendChild(rerenderMarker);
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 10));

    const reattachedHost = document.getElementById('issuepilot-trigger-host');
    expect(reattachedHost).not.toBeNull();
    expect(actionsEl?.contains(reattachedHost)).toBe(true);

    cleanup();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: new URL(originalUrl),
    });
  });
});
