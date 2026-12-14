export const SETTINGS_TABS = [
  { key: 'profile', label: 'Profile', keywords: ['name', 'avatar', 'photo'] },
  { key: 'general', label: 'General', keywords: ['appearance', 'theme', 'streaming', 'reasoning', 'status'] },
  { key: 'notifications', label: 'Notifications', keywords: ['alerts', 'email', 'push'] },
  { key: 'personalization', label: 'Personalization', keywords: ['preferences', 'customize', 'model', 'instructions'] },
  { key: 'companion', label: 'AI Companion', keywords: ['animation', 'reactions', 'motion', 'voice', 'chat', 'tasks', 'mascot'] },
  { key: 'memory', label: 'Memory', keywords: ['remember', 'context', 'history'] },
  { key: 'identity', label: 'GAIA Identity', keywords: ['journal', 'reflection', 'personality', 'experience'] },
  { key: 'speech', label: 'Speech', keywords: ['voice', 'audio'] },
  { key: 'tools', label: 'Tools', keywords: ['functions', 'capabilities'] },
  { key: 'connected-devices', label: 'Connected Devices', keywords: ['fleet', 'enroll', 'devices'] },
  { key: 'linked-accounts', label: 'Account Access', keywords: ['linked', 'login', 'identity', 'sessions', 'browsers', 'passkeys'] },
  { key: 'integrations', label: 'Integrations', keywords: ['connections', 'apps', 'services', 'Google', 'Gmail', 'Drive', 'Calendar', 'Microsoft', 'Outlook', 'OneDrive', 'GitHub', 'Spotify', 'X', 'Twitter'] },
  { key: 'api-keys', label: 'API Keys', keywords: ['developer', 'tokens', 'authentication'] },
  { key: 'account', label: 'Account', keywords: ['security', 'email', 'password', 'delete'] },
] as const;

export type SettingsTabKey = (typeof SETTINGS_TABS)[number]['key'];

export const SETTINGS_TAB_KEYS = SETTINGS_TABS.map(({ key }) => key);

export const SETTINGS_TAB_LABELS = Object.fromEntries(
  SETTINGS_TABS.map(({ key, label }) => [key, label]),
) as Record<SettingsTabKey, string>;

const DEFAULT_SETTINGS_TAB: SettingsTabKey = 'profile';

const normalizeTabKey = (value: string): string => value.trim().toLowerCase();

export const settingsTabMatchesQuery = (
  tab: (typeof SETTINGS_TABS)[number],
  query: string,
): boolean => {
  const normalizedQuery = normalizeTabKey(query);

  if (!normalizedQuery) {
    return true;
  }

  return [tab.label, ...tab.keywords]
    .some(searchableValue => searchableValue.toLowerCase().includes(normalizedQuery));
};

export const isSettingsTabKey = (value: string): value is SettingsTabKey => {
  return SETTINGS_TAB_KEYS.includes(value as SettingsTabKey);
};

export const getSettingsTabFromHash = (hash: string): SettingsTabKey | null => {
  const normalizedHash = hash.trim().replace(/^#/, '');

  if (!normalizedHash) {
    return null;
  }

  const [section, rawTabKey] = normalizedHash.split('/');

  if (normalizeTabKey(section) !== 'settings') {
    return null;
  }

  if (!rawTabKey) {
    return DEFAULT_SETTINGS_TAB;
  }

  const normalizedTabKey = normalizeTabKey(rawTabKey);
  return isSettingsTabKey(normalizedTabKey) ? normalizedTabKey : DEFAULT_SETTINGS_TAB;
};

export const buildSettingsHash = (tabKey: SettingsTabKey = DEFAULT_SETTINGS_TAB): string => {
  return `#settings/${tabKey}`;
};
