export type IntegrationDetailProvider = string;

export function integrationDetailProvider(hash: string, search = ''): IntegrationDetailProvider | null {
  const match = /^#settings\/integrations\/([a-z0-9][a-z0-9_-]*)$/u.exec(hash);
  if (match) return match[1];

  if (hash !== '#settings/integrations') return null;

  const provider = new URLSearchParams(search).get('integrationProvider');

  return provider === 'google' || provider === 'microsoft' ? provider : null;
}

export function integrationPath(provider: string | null = null): string {
  return provider ? `/integrations/${encodeURIComponent(provider)}` : '/integrations';
}

export function integrationSettingsHash(provider: IntegrationDetailProvider | null): string {
  return provider ? `#settings/integrations/${provider}` : '#settings/integrations';
}
