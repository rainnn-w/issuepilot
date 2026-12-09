import React, { useEffect, useRef, useState } from 'react';
import { DEFAULT_SETTINGS, PROVIDER_PRESETS } from '../shared/constants';
import { t } from '../shared/i18n';
import type { RuntimeResponse } from '../shared/messages';
import type {
  ExtensionSettings,
  ProviderKind,
  ReplyLanguage,
  RepoPlaybook,
  UILocale,
} from '../shared/types';

interface TestBanner {
  ok: boolean;
  message: string;
}

export async function ensureHostPermission(baseUrl: string): Promise<boolean> {
  const parsed = new URL(baseUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Invalid protocol');
  }
  const originPattern = `${parsed.origin}/*`;
  if (typeof chrome === 'undefined' || !chrome.permissions?.contains || !chrome.permissions?.request) {
    return true;
  }
  const hasPermission = await chrome.permissions.contains({ origins: [originPattern] });
  if (hasPermission) {
    return true;
  }
  return chrome.permissions.request({ origins: [originPattern] });
}

export const OptionsApp: React.FC = () => {
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [selectedPreset, setSelectedPreset] = useState<string>('custom');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<TestBanner | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showSaveToast = (banner: TestBanner) => {
    setSaveMessage(banner);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setSaveMessage(null);
      toastTimerRef.current = null;
    }, 3000);
  };

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const [llmTesting, setLlmTesting] = useState(false);
  const [llmStatus, setLlmStatus] = useState<TestBanner | null>(null);

  const [githubTesting, setGithubTesting] = useState(false);
  const [githubStatus, setGithubStatus] = useState<TestBanner | null>(null);

  const [cacheClearing, setCacheClearing] = useState(false);
  const [cacheCount, setCacheCount] = useState<number | null>(null);
  const [cacheStatus, setCacheStatus] = useState<TestBanner | null>(null);

  const [newRepoName, setNewRepoName] = useState('');
  const [newRepoRules, setNewRepoRules] = useState('');
  const [newRepoAuto, setNewRepoAuto] = useState(false);
  const [bootstrappingRepo, setBootstrappingRepo] = useState(false);

  const locale = settings.uiLocale;

  useEffect(() => {
    async function load() {
      try {
        const res = (await chrome.runtime.sendMessage({
          type: 'GET_SETTINGS',
        })) as RuntimeResponse | undefined;
        if (res && res.ok && 'settings' in res) {
          setSettings(res.settings);
          const matchedPreset = Object.entries(PROVIDER_PRESETS).find(
            ([, preset]) =>
              preset.kind === res.settings.provider.kind &&
              preset.baseUrl === res.settings.provider.baseUrl,
          );
          setSelectedPreset(matchedPreset ? matchedPreset[0] : 'custom');
        }

        const cacheRes = (await chrome.runtime.sendMessage({
          type: 'GET_CACHE_STATUS',
        })) as RuntimeResponse | undefined;
        if (cacheRes && cacheRes.ok && 'cacheCount' in cacheRes) {
          setCacheCount(cacheRes.cacheCount);
        }
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  const handlePresetChange = (presetKey: string) => {
    setSelectedPreset(presetKey);
    const preset = PROVIDER_PRESETS[presetKey];
    if (!preset) return;
    setSettings((prev) => ({
      ...prev,
      provider: {
        ...prev.provider,
        kind: preset.kind,
        baseUrl: preset.baseUrl,
        model: preset.defaultModel,
      },
    }));
  };

  const checkHostPermission = async (): Promise<string | null> => {
    try {
      const granted = await ensureHostPermission(settings.provider.baseUrl);
      return granted ? null : t(locale, 'options.permissionDenied');
    } catch {
      return t(locale, 'options.invalidBaseUrl');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSaveMessage(null);
    try {
      const permError = await checkHostPermission();
      if (permError) {
        showSaveToast({ ok: false, message: permError });
        return;
      }

      const res = (await chrome.runtime.sendMessage({
        type: 'SAVE_SETTINGS',
        settings,
      })) as RuntimeResponse | undefined;
      if (res && res.ok) {
        showSaveToast({ ok: true, message: t(locale, 'options.saved') });
      } else {
        showSaveToast({
          ok: false,
          message: res && !res.ok ? res.error : 'Failed to save settings.',
        });
      }
    } catch (err) {
      showSaveToast({
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleTestLlm = async () => {
    setLlmTesting(true);
    setLlmStatus(null);
    try {
      const permError = await checkHostPermission();
      if (permError) {
        setLlmStatus({ ok: false, message: permError });
        return;
      }

      const res = (await chrome.runtime.sendMessage({
        type: 'TEST_LLM_CONNECTION',
        provider: settings.provider,
      })) as RuntimeResponse | undefined;
      if (res && res.ok && 'message' in res) {
        setLlmStatus({ ok: true, message: res.message });
      } else {
        setLlmStatus({
          ok: false,
          message: res && !res.ok ? res.error : 'LLM connection failed.',
        });
      }
    } catch (err) {
      setLlmStatus({
        ok: false,
        message: err instanceof Error ? err.message : 'LLM connection failed.',
      });
    } finally {
      setLlmTesting(false);
    }
  };

  const handleTestGithub = async () => {
    setGithubTesting(true);
    setGithubStatus(null);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'TEST_GITHUB_CONNECTION',
        githubPat: settings.githubPat,
      })) as RuntimeResponse | undefined;
      if (res && res.ok && 'message' in res) {
        setGithubStatus({ ok: true, message: res.message });
      } else {
        setGithubStatus({
          ok: false,
          message: res && !res.ok ? res.error : 'GitHub PAT check failed.',
        });
      }
    } catch (err) {
      setGithubStatus({
        ok: false,
        message: err instanceof Error ? err.message : 'GitHub PAT check failed.',
      });
    } finally {
      setGithubTesting(false);
    }
  };

  const handleClearCache = async () => {
    setCacheClearing(true);
    setCacheStatus(null);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'CLEAR_CACHE',
      })) as RuntimeResponse | undefined;
      if (res && res.ok) {
        setCacheCount(0);
        setCacheStatus({ ok: true, message: t(locale, 'options.cacheCleared') });
      } else {
        setCacheStatus({
          ok: false,
          message: res && !res.ok ? res.error : t(locale, 'options.clearCacheFailed'),
        });
      }
    } catch {
      setCacheStatus({ ok: false, message: t(locale, 'options.clearCacheFailed') });
    } finally {
      setCacheClearing(false);
    }
  };

  const handleBootstrapNewPlaybook = async () => {
    const parts = newRepoName.trim().split('/').map((s) => s.trim());
    if (parts.length !== 2 || !parts[0] || !parts[1] || bootstrappingRepo) return;
    setBootstrappingRepo(true);
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'BOOTSTRAP_PLAYBOOK',
        owner: parts[0],
        repo: parts[1],
        locale,
      })) as RuntimeResponse | undefined;
      if (res && res.ok && 'rules' in res) {
        setNewRepoRules(res.rules);
        showSaveToast({
          ok: true,
          message:
            res.sourceFiles.length > 0
              ? t(locale, 'playbook.bootstrappedFrom', { files: res.sourceFiles.join(', ') })
              : t(locale, 'playbook.bootstrappedFallback'),
        });
      } else {
        showSaveToast({
          ok: false,
          message: res && !res.ok ? res.error : 'Failed to auto-generate playbook.',
        });
      }
    } catch (err) {
      showSaveToast({
        ok: false,
        message: err instanceof Error ? err.message : 'Failed to auto-generate playbook.',
      });
    } finally {
      setBootstrappingRepo(false);
    }
  };

  const handleAddPlaybook = async () => {
    const repo = newRepoName.trim();
    if (!repo || !repo.includes('/')) return;
    const playbook: RepoPlaybook = {
      repoFullName: repo,
      rules: newRepoRules.trim(),
      autoAnalyze: newRepoAuto,
      updatedAt: new Date().toISOString(),
    };
    setSettings((prev) => ({
      ...prev,
      playbooks: {
        ...prev.playbooks,
        [repo]: playbook,
      },
    }));
    setNewRepoName('');
    setNewRepoRules('');
    setNewRepoAuto(false);
    try {
      await chrome.runtime.sendMessage({
        type: 'SAVE_PLAYBOOK',
        playbook,
      });
    } catch {
      // Ignore if background unavailable
    }
  };

  const handleUpdatePlaybook = (repoFullName: string, patch: Partial<RepoPlaybook>) => {
    setSettings((prev) => {
      const existing = prev.playbooks[repoFullName];
      if (!existing) return prev;
      return {
        ...prev,
        playbooks: {
          ...prev.playbooks,
          [repoFullName]: {
            ...existing,
            ...patch,
            updatedAt: new Date().toISOString(),
          },
        },
      };
    });
  };

  const handleDeletePlaybook = async (repoFullName: string) => {
    setSettings((prev) => {
      const next = { ...prev.playbooks };
      delete next[repoFullName];
      return { ...prev, playbooks: next };
    });
    try {
      await chrome.runtime.sendMessage({
        type: 'DELETE_PLAYBOOK',
        repoFullName,
      });
    } catch {
      // Ignore if background unavailable
    }
  };

  if (loading) {
    return <div className="opt-container">{t(locale, 'options.loading')}</div>;
  }

  const playbookList = Object.values(settings.playbooks);

  return (
    <form className="opt-container" onSubmit={handleSaveSettings}>
      <header className="opt-header">
        <div>
          <h1>{t(locale, 'options.title')}</h1>
          <div className="opt-subtitle">{t(locale, 'app.subtitle')}</div>
        </div>
      </header>

      {saveMessage && (
        <div
          className={`opt-toast ${saveMessage.ok ? 'opt-toast--ok' : 'opt-toast--err'}`}
          role={saveMessage.ok ? 'status' : 'alert'}
          aria-live="polite"
          data-testid="save-toast"
        >
          <span className="opt-toast-icon" aria-hidden="true">
            {saveMessage.ok ? '✓' : '!'}
          </span>
          <span>{saveMessage.message}</span>
          <button
            type="button"
            className="opt-toast-close"
            onClick={() => setSaveMessage(null)}
            aria-label="Close"
          >
            ✕
          </button>
        </div>
      )}

      {/* Provider Section */}
      <section className="opt-card">
        <h2>{t(locale, 'options.providerSection')}</h2>

        <div className="opt-grid-2">
          <div className="opt-field">
            <label htmlFor="opt-preset">{t(locale, 'options.preset')}</label>
            <select
              id="opt-preset"
              className="opt-select"
              value={selectedPreset}
              onChange={(e) => handlePresetChange(e.target.value)}
            >
              {Object.entries(PROVIDER_PRESETS).map(([key, preset]) => (
                <option key={key} value={key}>
                  {preset.label}
                </option>
              ))}
              <option value="custom">{t(locale, 'options.custom')}</option>
            </select>
          </div>

          <div className="opt-field">
            <label htmlFor="opt-kind">{t(locale, 'options.providerKind')}</label>
            <select
              id="opt-kind"
              className="opt-select"
              value={settings.provider.kind}
              onChange={(e) => {
                setSelectedPreset('custom');
                setSettings((prev) => ({
                  ...prev,
                  provider: { ...prev.provider, kind: e.target.value as ProviderKind },
                }));
              }}
            >
              <option value="openai_compatible">OpenAI Compatible</option>
              <option value="anthropic">Anthropic</option>
              <option value="gemini">Google Gemini</option>
            </select>
          </div>
        </div>

        <div className="opt-field">
          <label htmlFor="opt-baseurl">{t(locale, 'options.baseUrl')}</label>
          <input
            id="opt-baseurl"
            type="url"
            className="opt-input"
            value={settings.provider.baseUrl}
            onChange={(e) => {
              setSelectedPreset('custom');
              setSettings((prev) => ({
                ...prev,
                provider: { ...prev.provider, baseUrl: e.target.value },
              }));
            }}
          />
        </div>

        <div className="opt-grid-2">
          <div className="opt-field">
            <label htmlFor="opt-apikey">{t(locale, 'options.apiKey')}</label>
            <input
              id="opt-apikey"
              type="password"
              className="opt-input"
              value={settings.provider.apiKey}
              onChange={(e) =>
                setSettings((prev) => ({
                  ...prev,
                  provider: { ...prev.provider, apiKey: e.target.value },
                }))
              }
            />
          </div>

          <div className="opt-field">
            <label htmlFor="opt-model">{t(locale, 'options.model')}</label>
            <input
              id="opt-model"
              type="text"
              className="opt-input"
              value={settings.provider.model}
              onChange={(e) =>
                setSettings((prev) => ({
                  ...prev,
                  provider: { ...prev.provider, model: e.target.value },
                }))
              }
            />
          </div>
        </div>

        <div className="opt-row">
          <button
            type="button"
            className="opt-btn"
            onClick={handleTestLlm}
            disabled={llmTesting}
          >
            {t(locale, 'options.testLlm')}
          </button>
          {llmStatus && (
            <span className={`opt-status ${llmStatus.ok ? 'opt-status--ok' : 'opt-status--err'}`}>
              {llmStatus.message}
            </span>
          )}
        </div>
      </section>

      {/* GitHub PAT Section */}
      <section className="opt-card">
        <h2>{t(locale, 'options.githubSection')}</h2>
        <div className="opt-subtitle">{t(locale, 'options.githubPatDesc')}</div>

        <div className="opt-field">
          <label htmlFor="opt-pat">{t(locale, 'options.githubPat')}</label>
          <input
            id="opt-pat"
            type="password"
            className="opt-input"
            placeholder="github_pat_..."
            value={settings.githubPat}
            onChange={(e) =>
              setSettings((prev) => ({ ...prev, githubPat: e.target.value }))
            }
          />
        </div>

        <div className="opt-row">
          <button
            type="button"
            className="opt-btn"
            onClick={handleTestGithub}
            disabled={githubTesting}
          >
            {t(locale, 'options.testGithub')}
          </button>
          {githubStatus && (
            <span
              className={`opt-status ${githubStatus.ok ? 'opt-status--ok' : 'opt-status--err'}`}
            >
              {githubStatus.message}
            </span>
          )}
        </div>
      </section>

      {/* Preferences & Cache */}
      <section className="opt-card">
        <h2>{t(locale, 'options.preferencesSection')}</h2>
        <div className="opt-grid-2">
          <div className="opt-field">
            <label htmlFor="opt-ui-locale">{t(locale, 'options.uiLocale')}</label>
            <select
              id="opt-ui-locale"
              className="opt-select"
              value={settings.uiLocale}
              onChange={(e) =>
                setSettings((prev) => ({
                  ...prev,
                  uiLocale: e.target.value as UILocale,
                }))
              }
            >
              <option value="zh-CN">简体中文 (zh-CN)</option>
              <option value="en-US">English (en-US)</option>
            </select>
          </div>

          <div className="opt-field">
            <label htmlFor="opt-reply-lang">{t(locale, 'options.replyLanguage')}</label>
            <select
              id="opt-reply-lang"
              className="opt-select"
              value={settings.replyLanguage}
              onChange={(e) =>
                setSettings((prev) => ({
                  ...prev,
                  replyLanguage: e.target.value as ReplyLanguage,
                }))
              }
            >
              <option value="auto">Auto (Match Issue)</option>
              <option value="zh-CN">简体中文</option>
              <option value="en-US">English</option>
            </select>
          </div>
        </div>

        <div className="opt-row">
          <button
            type="button"
            className="opt-btn opt-btn--danger"
            onClick={handleClearCache}
            disabled={cacheClearing}
          >
            {t(locale, 'options.clearCache')}
            {cacheCount !== null ? ` (${cacheCount})` : ''}
          </button>
          {cacheStatus && (
            <span className={`opt-status ${cacheStatus.ok ? 'opt-status--ok' : 'opt-status--err'}`}>
              {cacheStatus.message}
            </span>
          )}
        </div>
      </section>

      {/* Repo Playbooks */}
      <section className="opt-card">
        <h2>{t(locale, 'options.playbooksSection')}</h2>

        {playbookList.map((pb) => (
          <div key={pb.repoFullName} className="opt-playbook-item">
            <div className="opt-row" style={{ justifyContent: 'space-between' }}>
              <strong>{pb.repoFullName}</strong>
              <button
                type="button"
                className="opt-btn opt-btn--danger"
                onClick={() => handleDeletePlaybook(pb.repoFullName)}
              >
                {t(locale, 'options.delete')}
              </button>
            </div>
            <textarea
              className="opt-textarea"
              value={pb.rules}
              onChange={(e) => handleUpdatePlaybook(pb.repoFullName, { rules: e.target.value })}
            />
            <label className="opt-row" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={pb.autoAnalyze}
                onChange={(e) =>
                  handleUpdatePlaybook(pb.repoFullName, { autoAnalyze: e.target.checked })
                }
              />
              <span>{t(locale, 'playbook.autoAnalyze')}</span>
            </label>
          </div>
        ))}

        <div className="opt-playbook-item">
          <div className="opt-field">
            <label htmlFor="opt-new-repo">{t(locale, 'options.addPlaybookPlaceholder')}</label>
            <input
              id="opt-new-repo"
              type="text"
              className="opt-input"
              placeholder="facebook/react"
              value={newRepoName}
              onChange={(e) => setNewRepoName(e.target.value)}
            />
          </div>
          <textarea
            className="opt-textarea"
            placeholder={t(locale, 'playbook.rulesPlaceholder')}
            value={newRepoRules}
            onChange={(e) => setNewRepoRules(e.target.value)}
          />
          <div className="opt-row" style={{ justifyContent: 'space-between' }}>
            <label className="opt-row" style={{ cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={newRepoAuto}
                onChange={(e) => setNewRepoAuto(e.target.checked)}
              />
              <span>{t(locale, 'playbook.autoAnalyze')}</span>
            </label>
            <div className="opt-row">
              <button
                type="button"
                className="opt-btn"
                onClick={handleBootstrapNewPlaybook}
                disabled={bootstrappingRepo || !newRepoName.trim().includes('/')}
              >
                {bootstrappingRepo
                  ? t(locale, 'playbook.bootstrapping')
                  : t(locale, 'playbook.bootstrap')}
              </button>
              <button type="button" className="opt-btn" onClick={handleAddPlaybook}>
                {t(locale, 'options.addPlaybook')}
              </button>
            </div>
          </div>
        </div>
      </section>

      <div className="opt-footer">
        <button type="submit" className="opt-btn opt-btn--primary" disabled={saving}>
          {t(locale, 'options.save')}
        </button>
      </div>
    </form>
  );
};
