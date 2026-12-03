export function normalizeHttpBaseUrl(value: unknown, name: string): string {
    let parsed;
    try {
        if (typeof value !== 'string')
            throw new TypeError();
        parsed = new URL(value);
    }
    catch {
        throw new TypeError(`${name} must be an absolute HTTP(S) URL`);
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new TypeError(`${name} must use HTTP or HTTPS`);
    }
    if (parsed.username || parsed.password || parsed.pathname !== "/" || parsed.search || parsed.hash) {
        throw new TypeError(`${name} must be an origin without credentials, path, query, or fragment`);
    }
    return parsed.origin;
}
export function requestUrl(baseUrl: string, path: unknown): URL {
    if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) {
        throw new TypeError("Acceptance request path must be root-relative");
    }
    const base = new URL(baseUrl);
    const resolved = new URL(path, `${base.origin}/`);
    if (resolved.origin !== base.origin) {
        throw new TypeError("Acceptance request path changed the configured origin");
    }
    return resolved;
}
export function acceptanceFetch(baseUrl: string, path: unknown, options?: RequestInit): Promise<Response> {
    // This sink receives only a validated origin and a root-relative same-origin path.
    return fetch(requestUrl(baseUrl, path), options); // NOSONAR
}
export function pathSegment(value: unknown, name: string): string {
    if (typeof value !== "string" || value.length === 0 || value.length > 200) {
        throw new TypeError(`${name} must be a non-empty bounded string`);
    }
    return encodeURIComponent(value);
}
