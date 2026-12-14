import type { CompanionPreferences, Settings } from '../types';

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function normalize(value: Record<string, unknown>): CompanionPreferences {
  return {
    // Older accounts did not have a master switch. Keep their individual choices.
    enabled: value.enabled === undefined || value.enabled === true,
    text: value.text === 'activity' || value.text === 'expressive' ? value.text : 'off',
    background: value.background === 'all' || value.background === 'important' ? value.background : 'off',
    style: value.style === 'calm' || value.style === 'lively' ? value.style : 'balanced',
    still: value.still === true,
    auto: value.auto === true,
    personalize: value.personalize === true,
  };
}

export function parseCompanionAccounts(value: unknown): Settings['companionByUser'] {
  if (!isObject(value)) return undefined;
  return Object.fromEntries(Object.entries(value).flatMap(([id, entry]) =>
    id && isObject(entry) ? [[id, normalize(entry)] as const] : []));
}

export function companionPreferences(settings: Settings | undefined, userId: string | undefined): CompanionPreferences {
  const accounts = settings?.companionByUser;
  if (userId && accounts && Object.hasOwn(accounts, userId)) return accounts[userId];
  // Older versions stored motion choices per browser and tied both AI opt-ins to an owner.
  return normalize({
    style: settings?.voiceCompanionStyle,
    still: settings?.voiceCompanionStill,
    auto: !!userId && settings?.voiceCompanionAutoFor === userId,
    personalize: !!userId && settings?.voiceCompanionPersonalizeFor === userId,
  });
}

export function saveCompanionPreferences(settings: Settings, userId: string, changes: Partial<CompanionPreferences>): Settings {
  const account = { ...companionPreferences(settings, userId), ...changes };
  const next = { ...settings, companionByUser: { ...settings.companionByUser, [userId]: account } };
  // Once an account has its own entry, remove its legacy opt-ins, even on withdrawal.
  if (next.voiceCompanionAutoFor === userId) delete next.voiceCompanionAutoFor;
  if (next.voiceCompanionPersonalizeFor === userId) delete next.voiceCompanionPersonalizeFor;
  return next;
}
