export type AcceptanceProvider = 'openai' | 'meta' | 'google';

interface ProviderCredentials {
    OPENAI_API_KEY?: string;
    META_API_KEY?: string;
    GOOGLE_AI_API_KEY?: string;
}

export function providerCredential(provider: AcceptanceProvider, credentials: ProviderCredentials): string {
    const value = provider === 'openai' ? credentials.OPENAI_API_KEY
        : provider === 'meta' ? credentials.META_API_KEY : credentials.GOOGLE_AI_API_KEY;
    if (!value?.trim())
        throw new Error(`Opt-in ${provider} acceptance requires explicit provider credentials`);
    return value.trim();
}
/** Keep streaming body consumption inside the same bounded provider request. */
export function providerRequestSignal(timeoutMs = 30000): AbortSignal {
    return AbortSignal.timeout(timeoutMs);
}
