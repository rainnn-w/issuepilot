import {
  bootstrapRepoPlaybook,
  rewriteReply,
  runBatchPreTriage,
  runTriageAgent,
  translateTriageReport,
} from '../agent';
import {
  applyIssueLabels,
  fetchIssueSupplement,
  fetchOpenIssuesPreviews,
  fetchRepoPlaybookSources,
  GitHubClient,
  testGitHubConnection,
} from '../github';
import { createLLMProvider, testLLMConnection } from '../llm';
import { MAX_AGENT_TOOL_ROUNDS } from '../shared/constants';
import { hashString, makeIssueKey } from '../shared/hash';
import {
  TRIAGE_PORT_NAME,
  type ClientPortMessage,
  type RuntimeRequest,
  type RuntimeResponse,
  type ServerPortMessage,
} from '../shared/messages';
import type { IssueContext } from '../shared/types';
import {
  clearAllCache,
  deleteRepoPlaybook,
  evaluateCacheFreshness,
  getCacheCount,
  getCachedReport,
  getSettings,
  saveLocalePreference,
  saveRepoPlaybook,
  saveSettings,
  setCachedReport,
} from '../storage';

function isLocalEndpoint(baseUrl: string): boolean {
  try {
    const { hostname } = new URL(baseUrl);
    return (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '[::1]' ||
      hostname === '::1'
    );
  } catch {
    return false;
  }
}

function isPrivilegedExtensionSender(sender: chrome.runtime.MessageSender): boolean {
  // Content scripts always have sender.tab populated and an https://github.com URL.
  // Extension pages (options.html, popup.html) have no sender.tab or run on chrome-extension://<id>/.
  const extensionOrigin =
    typeof chrome !== 'undefined' && chrome.runtime?.getURL ? chrome.runtime.getURL('') : '';
  if (sender.url && extensionOrigin) {
    return sender.url.startsWith(extensionOrigin);
  }
  return !sender.tab;
}

function safePost(port: chrome.runtime.Port, message: ServerPortMessage): void {
  try {
    port.postMessage(message);
  } catch {
    // Port may have already disconnected
  }
}

async function handleStartTriage(
  port: chrome.runtime.Port,
  msg: Extract<ClientPortMessage, { type: 'START_TRIAGE' }>,
  activeRequests: Map<string, AbortController>,
): Promise<void> {
  const { requestId, issue, forceRefresh } = msg;
  const controller = new AbortController();
  activeRequests.set(requestId, controller);

  try {
    const settings = await getSettings();
    if (controller.signal.aborted) return;

    const hasApiKey = Boolean(settings.provider.apiKey.trim());
    if (!hasApiKey && !isLocalEndpoint(settings.provider.baseUrl)) {
      safePost(port, {
        type: 'TRIAGE_ERROR',
        requestId,
        code: 'NO_API_KEY',
        message: 'No LLM API key configured. Please configure it in Settings.',
      });
      return;
    }

    const repoFullName = `${issue.owner}/${issue.repo}`;
    const playbook = settings.playbooks[repoFullName] ?? null;
    const playbookHash = hashString(playbook?.rules ?? '');
    const issueKey = makeIssueKey(issue.owner, issue.repo, issue.issueNumber);

    if (!forceRefresh) {
      const cached = await getCachedReport(issueKey);
      if (controller.signal.aborted) return;
      if (cached) {
        const freshness = evaluateCacheFreshness(cached, {
          updatedAt: issue.updatedAt,
          commentCount: issue.totalCommentCount,
          playbookHash,
        });
        safePost(port, {
          type: 'TRIAGE_CACHE_HIT',
          requestId,
          entry: cached,
          isStale: freshness.isStale,
          staleReason: freshness.staleReason,
        });
        return;
      }
    }

    safePost(port, {
      type: 'TRIAGE_STATUS',
      requestId,
      phase: 'preparing',
      round: 0,
      maxRounds: MAX_AGENT_TOOL_ROUNDS,
      message: 'Preparing issue context and repository labels...',
    });

    const hasPat = Boolean(settings.githubPat.trim());
    const githubClient = new GitHubClient(settings.githubPat);

    let enrichedIssue: IssueContext = issue;
    let rateLimit = undefined;

    try {
      const supplement = await fetchIssueSupplement(
        githubClient,
        issue.owner,
        issue.repo,
        issue.issueNumber,
      );
      enrichedIssue = {
        ...issue,
        updatedAt: supplement.updatedAt ?? issue.updatedAt,
        totalCommentCount: supplement.totalCommentCount ?? issue.totalCommentCount,
        repoLabels:
          supplement.repoLabels && supplement.repoLabels.length > 0
            ? supplement.repoLabels
            : issue.repoLabels,
        existingLabels:
          supplement.existingLabels && supplement.existingLabels.length > 0
            ? supplement.existingLabels
            : issue.existingLabels,
        recentReleases: supplement.recentReleases ?? issue.recentReleases,
        recentMergedPrs: supplement.recentMergedPrs ?? issue.recentMergedPrs,
      };
      rateLimit = supplement.rateLimit;
    } catch {
      // Graceful degradation: continue with DOM-extracted issue context
    }

    if (controller.signal.aborted) {
      throw Object.assign(new Error('Triage aborted'), { name: 'AbortError' });
    }

    const effectiveLanguage = msg.outputLocale ?? settings.replyLanguage;
    const provider = createLLMProvider(settings.provider);
    const report = await runTriageAgent({
      issue: enrichedIssue,
      provider,
      modelName: settings.provider.model,
      githubClient,
      hasPat,
      playbook,
      replyLanguage: effectiveLanguage,
      signal: controller.signal,
      onStatus: (status) => {
        safePost(port, {
          type: 'TRIAGE_STATUS',
          requestId,
          phase: status.phase,
          round: status.round,
          maxRounds: status.maxRounds,
          message: status.message,
        });
      },
      onTraceStep: (step) => {
        safePost(port, {
          type: 'TRIAGE_TRACE_STEP',
          requestId,
          step,
        });
      },
    });

    // Store DOM-aligned freshness metadata (falling back to API values when DOM omitted them)
    // so subsequent GET_CACHE_STATUS checks from the content script compare like-for-like.
    await setCachedReport({
      issueKey,
      issueUpdatedAt: issue.updatedAt || enrichedIssue.updatedAt,
      commentCount: issue.totalCommentCount,
      playbookHash,
      report,
      lastAccessedAt: Date.now(),
    });

    safePost(port, {
      type: 'TRIAGE_COMPLETE',
      requestId,
      report,
      rateLimit,
    });
  } catch (err) {
    const isAbort =
      controller.signal.aborted || (err instanceof Error && err.name === 'AbortError');
    const message = err instanceof Error ? err.message : String(err);

    if (isAbort) {
      safePost(port, {
        type: 'TRIAGE_ERROR',
        requestId,
        code: 'ABORTED',
        message: 'Analysis was cancelled.',
      });
    } else if (message.toLowerCase().includes('rate limit') || message.includes('429')) {
      safePost(port, {
        type: 'TRIAGE_ERROR',
        requestId,
        code: 'RATE_LIMITED',
        message,
      });
    } else {
      safePost(port, {
        type: 'TRIAGE_ERROR',
        requestId,
        code: 'LLM_ERROR',
        message,
      });
    }
  } finally {
    activeRequests.delete(requestId);
  }
}

async function handleRewriteReply(
  port: chrome.runtime.Port,
  msg: Extract<ClientPortMessage, { type: 'REWRITE_REPLY' }>,
  activeRequests: Map<string, AbortController>,
): Promise<void> {
  const { requestId, issue, report, intent, customInstruction } = msg;
  const controller = new AbortController();
  activeRequests.set(requestId, controller);

  try {
    const settings = await getSettings();
    const repoFullName = `${issue.owner}/${issue.repo}`;
    const playbook = settings.playbooks[repoFullName] ?? null;
    const provider = createLLMProvider(settings.provider);

    const replyDraft = await rewriteReply({
      issue,
      report,
      intent,
      customInstruction,
      playbook,
      replyLanguage: msg.outputLocale ?? settings.replyLanguage,
      provider,
      signal: controller.signal,
    });

    safePost(port, {
      type: 'REPLY_REWRITE_COMPLETE',
      requestId,
      replyDraft,
      intent,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    safePost(port, {
      type: 'REPLY_REWRITE_ERROR',
      requestId,
      message,
    });
  } finally {
    activeRequests.delete(requestId);
  }
}

async function handleTranslateReport(
  port: chrome.runtime.Port,
  msg: Extract<ClientPortMessage, { type: 'TRANSLATE_REPORT' }>,
  activeRequests: Map<string, AbortController>,
): Promise<void> {
  const { requestId, issue, report, targetLocale } = msg;
  const controller = new AbortController();
  activeRequests.set(requestId, controller);

  try {
    const settings = await getSettings();
    if (controller.signal.aborted) return;

    const hasApiKey = Boolean(settings.provider.apiKey.trim());
    if (!hasApiKey && !isLocalEndpoint(settings.provider.baseUrl)) {
      safePost(port, {
        type: 'REPORT_TRANSLATE_ERROR',
        requestId,
        locale: targetLocale,
        message: 'No LLM API key configured.',
      });
      return;
    }

    const provider = createLLMProvider(settings.provider);
    const translated = await translateTriageReport({
      report,
      targetLocale,
      provider,
      signal: controller.signal,
    });

    if (controller.signal.aborted) return;

    const issueKey = makeIssueKey(issue.owner, issue.repo, issue.issueNumber);
    const existingCache = await getCachedReport(issueKey);
    if (existingCache) {
      await setCachedReport({
        ...existingCache,
        report: translated,
        lastAccessedAt: Date.now(),
      });
    }

    safePost(port, {
      type: 'REPORT_TRANSLATE_COMPLETE',
      requestId,
      report: translated,
      locale: targetLocale,
    });
  } catch (err) {
    if (controller.signal.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    safePost(port, {
      type: 'REPORT_TRANSLATE_ERROR',
      requestId,
      locale: targetLocale,
      message,
    });
  } finally {
    activeRequests.delete(requestId);
  }
}

async function handleRuntimeMessage(
  req: RuntimeRequest,
  sender: chrome.runtime.MessageSender,
): Promise<RuntimeResponse> {
  switch (req.type) {
    case 'GET_SETTINGS': {
      if (!isPrivilegedExtensionSender(sender)) {
        return { ok: false, error: 'Forbidden: settings are only accessible from extension pages.' };
      }
      const settings = await getSettings();
      return { ok: true, settings };
    }
    case 'GET_CONTENT_CONFIG': {
      const settings = await getSettings();
      return { ok: true, uiLocale: settings.uiLocale, playbooks: settings.playbooks };
    }
    case 'SAVE_SETTINGS': {
      if (!isPrivilegedExtensionSender(sender)) {
        return { ok: false, error: 'Forbidden: settings can only be modified from extension pages.' };
      }
      await saveSettings(req.settings);
      return { ok: true, settings: req.settings };
    }
    case 'SAVE_PLAYBOOK': {
      const settings = await saveRepoPlaybook(req.playbook);
      // Never return full settings (which contain API keys / PAT) back to content scripts
      return { ok: true, playbooks: settings.playbooks };
    }
    case 'DELETE_PLAYBOOK': {
      const settings = await deleteRepoPlaybook(req.repoFullName);
      return { ok: true, playbooks: settings.playbooks };
    }
    case 'GET_CACHE_STATUS': {
      const cacheCount = await getCacheCount();
      if (req.issueKey) {
        const cachedEntry = await getCachedReport(req.issueKey);
        if (
          cachedEntry &&
          req.issueUpdatedAt !== undefined &&
          req.commentCount !== undefined &&
          req.playbookHash !== undefined
        ) {
          const freshness = evaluateCacheFreshness(cachedEntry, {
            updatedAt: req.issueUpdatedAt,
            commentCount: req.commentCount,
            playbookHash: req.playbookHash,
          });
          return {
            ok: true,
            cacheCount,
            cachedEntry,
            isStale: freshness.isStale,
          };
        }
        return { ok: true, cacheCount, cachedEntry, isStale: false };
      }
      return { ok: true, cacheCount };
    }
    case 'CLEAR_CACHE': {
      await clearAllCache();
      return { ok: true, cacheCount: 0 };
    }
    case 'APPLY_LABELS': {
      const settings = await getSettings();
      const hasPat = Boolean(settings.githubPat.trim());
      const client = new GitHubClient(settings.githubPat);
      const applyResult = await applyIssueLabels(
        client,
        req.owner,
        req.repo,
        req.issueNumber,
        req.labels,
        hasPat,
      );
      return { ok: true, applyResult };
    }
    case 'TEST_LLM_CONNECTION': {
      if (!isPrivilegedExtensionSender(sender)) {
        return { ok: false, error: 'Forbidden: connection tests are restricted to extension pages.' };
      }
      const result = await testLLMConnection(req.provider);
      return result.ok
        ? { ok: true, message: result.message }
        : { ok: false, error: result.message };
    }
    case 'TEST_GITHUB_CONNECTION': {
      if (!isPrivilegedExtensionSender(sender)) {
        return { ok: false, error: 'Forbidden: connection tests are restricted to extension pages.' };
      }
      const result = await testGitHubConnection(req.githubPat);
      return result.ok
        ? { ok: true, message: result.message, rateLimit: result.rateLimit }
        : { ok: false, error: result.message };
    }
    case 'FETCH_ISSUE_SUPPLEMENT': {
      const settings = await getSettings();
      const client = new GitHubClient(settings.githubPat);
      const supplement = await fetchIssueSupplement(
        client,
        req.owner,
        req.repo,
        req.issueNumber,
      );
      return { ok: true, supplement };
    }
    case 'OPEN_OPTIONS': {
      await chrome.runtime.openOptionsPage();
      return { ok: true, message: 'Options page opened.' };
    }
    case 'SET_LOCALE': {
      if (req.locale !== 'zh-CN' && req.locale !== 'en-US') {
        return { ok: false, error: 'Unsupported locale.' };
      }
      const updated = await saveLocalePreference(req.locale);
      return { ok: true, uiLocale: updated.uiLocale };
    }
    case 'BOOTSTRAP_PLAYBOOK': {
      const settings = await getSettings();
      const hasApiKey = Boolean(settings.provider.apiKey.trim());
      if (!hasApiKey && !isLocalEndpoint(settings.provider.baseUrl)) {
        return {
          ok: false,
          error: 'No LLM API key configured. Please configure it in Settings.',
        };
      }
      const githubClient = new GitHubClient(settings.githubPat);
      const sources = await fetchRepoPlaybookSources(githubClient, req.owner, req.repo);
      const provider = createLLMProvider(settings.provider);
      const result = await bootstrapRepoPlaybook({
        owner: req.owner,
        repo: req.repo,
        sources,
        provider,
        locale: req.locale,
      });
      return { ok: true, rules: result.rules, sourceFiles: result.sourceFiles };
    }
    case 'BATCH_PRE_TRIAGE': {
      const settings = await getSettings();
      const hasApiKey = Boolean(settings.provider.apiKey.trim());
      if (!hasApiKey && !isLocalEndpoint(settings.provider.baseUrl)) {
        return {
          ok: false,
          error: 'No LLM API key configured. Please configure it in Settings.',
        };
      }
      const githubClient = new GitHubClient(settings.githubPat);
      const previews = await fetchOpenIssuesPreviews(githubClient, req.owner, req.repo);
      const enrichedItems = req.items.map((item) => ({
        ...item,
        bodyPreview: item.bodyPreview || previews.get(item.number),
      }));
      const repoFullName = `${req.owner}/${req.repo}`;
      const playbook = settings.playbooks[repoFullName] ?? null;
      const provider = createLLMProvider(settings.provider);
      const { results, tokenUsage } = await runBatchPreTriage({
        owner: req.owner,
        repo: req.repo,
        items: enrichedItems,
        playbook,
        provider,
        locale: req.locale,
      });
      return { ok: true, results, tokenUsage };
    }
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== TRIAGE_PORT_NAME) {
    return;
  }

  const activeRequests = new Map<string, AbortController>();

  port.onMessage.addListener((msg: ClientPortMessage) => {
    if (msg.type === 'START_TRIAGE') {
      void handleStartTriage(port, msg, activeRequests);
    } else if (msg.type === 'CANCEL_TRIAGE') {
      const controller = activeRequests.get(msg.requestId);
      if (controller) {
        controller.abort();
        activeRequests.delete(msg.requestId);
      }
    } else if (msg.type === 'REWRITE_REPLY') {
      void handleRewriteReply(port, msg, activeRequests);
    } else if (msg.type === 'TRANSLATE_REPORT') {
      void handleTranslateReport(port, msg, activeRequests);
    }
  });

  port.onDisconnect.addListener(() => {
    for (const controller of activeRequests.values()) {
      controller.abort();
    }
    activeRequests.clear();
  });
});

chrome.runtime.onMessage.addListener(
  (
    req: RuntimeRequest,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: RuntimeResponse) => void,
  ) => {
    handleRuntimeMessage(req, sender)
      .then((res) => sendResponse(res))
      .catch((err) => {
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return true;
  },
);
