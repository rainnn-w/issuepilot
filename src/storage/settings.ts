import { DEFAULT_SETTINGS } from '../shared/constants';
import type {
  ExtensionSettings,
  ProviderConfig,
  ProviderKind,
  ReplyLanguage,
  RepoPlaybook,
  UILocale,
} from '../shared/types';

const SETTINGS_STORAGE_KEY = 'issuepilot_settings_v1';

const VALID_PROVIDER_KINDS: readonly ProviderKind[] = [
  'openai_compatible',
  'anthropic',
  'gemini',
];
const VALID_REPLY_LANGUAGES: readonly ReplyLanguage[] = ['auto', 'zh-CN', 'en-US'];
const VALID_UI_LOCALES: readonly UILocale[] = ['zh-CN', 'en-US'];

function sanitizePlaybooks(raw: unknown): Record<string, RepoPlaybook> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {};
  }
  const result: Record<string, RepoPlaybook> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const pb = value as Partial<RepoPlaybook>;
    if (typeof pb.repoFullName !== 'string' || !pb.repoFullName) continue;
    result[key] = {
      repoFullName: pb.repoFullName,
      rules: typeof pb.rules === 'string' ? pb.rules : '',
      autoAnalyze: Boolean(pb.autoAnalyze),
      updatedAt: typeof pb.updatedAt === 'string' ? pb.updatedAt : '',
    };
  }
  return result;
}

export async function getSettings(): Promise<ExtensionSettings> {
  const result = await chrome.storage.local.get(SETTINGS_STORAGE_KEY);
  const raw = result[SETTINGS_STORAGE_KEY] as Partial<ExtensionSettings> | undefined;

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      ...DEFAULT_SETTINGS,
      provider: { ...DEFAULT_SETTINGS.provider },
      playbooks: {},
    };
  }

  const rawProvider: Partial<ProviderConfig> =
    raw.provider && typeof raw.provider === 'object' && !Array.isArray(raw.provider)
      ? raw.provider
      : {};

  return {
    provider: {
      kind: VALID_PROVIDER_KINDS.includes(rawProvider.kind as ProviderKind)
        ? (rawProvider.kind as ProviderKind)
        : DEFAULT_SETTINGS.provider.kind,
      baseUrl:
        typeof rawProvider.baseUrl === 'string'
          ? rawProvider.baseUrl
          : DEFAULT_SETTINGS.provider.baseUrl,
      apiKey:
        typeof rawProvider.apiKey === 'string'
          ? rawProvider.apiKey
          : DEFAULT_SETTINGS.provider.apiKey,
      model:
        typeof rawProvider.model === 'string'
          ? rawProvider.model
          : DEFAULT_SETTINGS.provider.model,
    },
    githubPat:
      typeof raw.githubPat === 'string' ? raw.githubPat : DEFAULT_SETTINGS.githubPat,
    replyLanguage: VALID_REPLY_LANGUAGES.includes(raw.replyLanguage as ReplyLanguage)
      ? (raw.replyLanguage as ReplyLanguage)
      : DEFAULT_SETTINGS.replyLanguage,
    uiLocale: VALID_UI_LOCALES.includes(raw.uiLocale as UILocale)
      ? (raw.uiLocale as UILocale)
      : DEFAULT_SETTINGS.uiLocale,
    playbooks: sanitizePlaybooks(raw.playbooks),
  };
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  const normalized: ExtensionSettings = {
    provider: { ...settings.provider },
    githubPat: settings.githubPat,
    replyLanguage: settings.replyLanguage,
    uiLocale: settings.uiLocale,
    playbooks: { ...settings.playbooks },
  };
  await chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: normalized });
}

export async function getRepoPlaybook(repoFullName: string): Promise<RepoPlaybook | null> {
  const settings = await getSettings();
  return settings.playbooks[repoFullName] ?? null;
}

export async function saveRepoPlaybook(
  playbook: RepoPlaybook,
): Promise<ExtensionSettings> {
  const settings = await getSettings();
  const updated: ExtensionSettings = {
    ...settings,
    playbooks: {
      ...settings.playbooks,
      [playbook.repoFullName]: {
        ...playbook,
        updatedAt: playbook.updatedAt || new Date().toISOString(),
      },
    },
  };
  await saveSettings(updated);
  return updated;
}

export async function deleteRepoPlaybook(
  repoFullName: string,
): Promise<ExtensionSettings> {
  const settings = await getSettings();
  const nextPlaybooks = { ...settings.playbooks };
  delete nextPlaybooks[repoFullName];
  const updated: ExtensionSettings = {
    ...settings,
    playbooks: nextPlaybooks,
  };
  await saveSettings(updated);
  return updated;
}

export async function saveLocalePreference(locale: UILocale): Promise<ExtensionSettings> {
  const settings = await getSettings();
  const updated: ExtensionSettings = {
    ...settings,
    uiLocale: locale,
    replyLanguage: locale,
  };
  await saveSettings(updated);
  return updated;
}
