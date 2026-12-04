const credentialNames = {
    openai: 'OPENAI_API_KEY',
    meta: 'META_API_KEY',
    google: 'GOOGLE_AI_API_KEY',
    bfl: 'BLACKFORESTLABS_API_KEY',
} as const;

export type AcceptanceProvider = keyof typeof credentialNames;
type ProviderCredentials = Partial<Record<(typeof credentialNames)[AcceptanceProvider], string>>;

const defaultImageProviders = ['openai', 'meta', 'google'] as const;

export function selectImageAcceptanceProviders(selection?: string): readonly AcceptanceProvider[] {
    if (selection === undefined) return defaultImageProviders;
    const supported = [...defaultImageProviders, 'bfl'] as const;
    const provider = supported.find(name => name === selection);
    if (!provider) throw new Error('GAIA_IMAGE_ACCEPTANCE_PROVIDER must be openai, meta, google or bfl');
    return [provider];
}

export function providerCredential(provider: AcceptanceProvider, credentials: ProviderCredentials): string {
    const value = credentials[credentialNames[provider]];
    if (!value?.trim())
        throw new Error(`Opt-in ${provider} acceptance requires explicit provider credentials`);
    return value.trim();
}
/** Keep streaming body consumption inside the same bounded provider request. */
export function providerRequestSignal(timeoutMs = 30000): AbortSignal {
    return AbortSignal.timeout(timeoutMs);
}
