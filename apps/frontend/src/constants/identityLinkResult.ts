export const IDENTITY_LINK_RESULT_STORAGE_KEY = 'gaia.identity_link.result';

export type IdentityLinkStatus = 'success' | 'error';

export interface IdentityLinkResult {
  provider: string | null;
  status: IdentityLinkStatus;
  message: string;
  errorCode?: string | null;
}

const PROVIDER_LABELS: Record<string, string> = {
  apple: 'Apple',
  discord: 'Discord',
  google: 'Google',
  msentra: 'Microsoft',
  slack: 'Slack',
  telegram: 'Telegram',
};

export const getIdentityLinkProviderLabel = (provider?: string | null) => {
  if (!provider) {
    return 'Identity';
  }

  return PROVIDER_LABELS[provider] ?? provider;
};

export const getIdentityLinkResultMessage = (
  status: IdentityLinkStatus,
  provider?: string | null,
  error?: string | null,
  errorCode?: string | null,
) => {
  const providerLabel = getIdentityLinkProviderLabel(provider);

  if (status === 'success') {
    return `${providerLabel} linked successfully.`;
  }

  if (errorCode === 'identity_link_conflict'
    || errorCode === 'identity_already_linked'
    || error?.toLowerCase().includes('identity is already linked to another user')) {
    return `This ${providerLabel} account is already linked to another GAIA account. Sign in with that account or unlink it there before linking it here.`;
  }

  return error ?? `Failed to link ${providerLabel}.`;
};

export const storeIdentityLinkResult = (result: IdentityLinkResult) => {
  sessionStorage.setItem(IDENTITY_LINK_RESULT_STORAGE_KEY, JSON.stringify(result));
};

export const consumeIdentityLinkResult = (): IdentityLinkResult | null => {
  const rawResult = sessionStorage.getItem(IDENTITY_LINK_RESULT_STORAGE_KEY);
  if (!rawResult) {
    return null;
  }

  sessionStorage.removeItem(IDENTITY_LINK_RESULT_STORAGE_KEY);

  try {
    const parsed = JSON.parse(rawResult) as Partial<IdentityLinkResult>;
    if (parsed.status !== 'success' && parsed.status !== 'error') {
      return null;
    }

    return {
      provider: typeof parsed.provider === 'string' ? parsed.provider : null,
      status: parsed.status,
      message: typeof parsed.message === 'string' ? parsed.message : getIdentityLinkResultMessage(parsed.status, parsed.provider),
      errorCode: typeof parsed.errorCode === 'string' ? parsed.errorCode : null,
    };
  } catch {
    return null;
  }
};
