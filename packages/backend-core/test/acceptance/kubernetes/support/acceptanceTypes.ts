import { acceptanceFetch } from './acceptanceHttp.ts';

export interface AcceptanceCheck {
    name: string;
    status: 'passed' | 'failed';
    durationMs: number;
    error?: string;
}

export type JsonRequestOptions = Omit<RequestInit, 'body'> & {
    body?: unknown;
};

export function jsonObject(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Expected acceptance JSON object');
    return value as Record<string, unknown>;
}

export function objectArray(value: unknown): Record<string, unknown>[] {
    if (value === undefined)
        return [];
    if (!Array.isArray(value))
        throw new Error('Expected acceptance JSON array');
    return value.map(jsonObject);
}

export async function requestAcceptanceJson<T>(baseUrl: string, path: string, token: string, options: JsonRequestOptions, timeoutMs: number, decode: (value: unknown) => T, expectedStatus = 200): Promise<T> {
    const headers = new Headers(options.headers);
    headers.set('accept', 'application/json');
    if (options.body !== undefined)
        headers.set('content-type', 'application/json');
    if (token)
        headers.set('authorization', `Bearer ${token}`);
    const response = await acceptanceFetch(baseUrl, path, {
        ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status !== expectedStatus) {
        await response.body?.cancel();
        throw new Error(`${path} returned HTTP ${response.status}`);
    }
    return decode(await response.json());
}
