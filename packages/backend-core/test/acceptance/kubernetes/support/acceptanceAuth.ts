import crypto from "node:crypto";
import { acceptanceFetch } from "./acceptanceHttp.ts";

const BROWSER_ORIGIN = "http://localhost";
const CLIENT_ID = "gaia-cli";
const REDIRECT_URI = "http://127.0.0.1:49152/callback";

export async function obtainAcceptanceAccessToken({ baseUrl, email, password, timeoutMs }: {
    baseUrl: string;
    email: string;
    password: string;
    timeoutMs: number;
}): Promise<string> {
    const browserSession = await loginBrowserSession(baseUrl, email, password, timeoutMs);
    const verifier = crypto.randomBytes(48).toString("base64url");
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const state = crypto.randomBytes(24).toString("base64url");
    const authorization = await jsonRequest(baseUrl, "/api/v1/oauth/authorize/complete", {
        method: "POST",
        headers: browserHeaders(browserSession, true),
        body: JSON.stringify({
            client_id: CLIENT_ID,
            response_type: "code",
            redirect_uri: REDIRECT_URI,
            code_challenge: challenge,
            code_challenge_method: "S256",
            scope: "cli",
            state,
        }),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const redirect = new URL(requiredString(authorization.redirectTo, "authorization redirect"));
    if (redirect.origin !== "http://127.0.0.1:49152" || redirect.pathname !== "/callback") {
        throw new Error("authorization returned an unexpected redirect");
    }
    if (redirect.searchParams.get("state") !== state) {
        throw new Error("authorization returned an invalid state");
    }
    const code = requiredString(redirect.searchParams.get("code"), "authorization code");
    const token = await jsonRequest(baseUrl, "/api/v1/oauth/token", {
        method: "POST",
        headers: {
            accept: "application/json",
            "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({
            grant_type: "authorization_code",
            client_id: CLIENT_ID,
            redirect_uri: REDIRECT_URI,
            code,
            code_verifier: verifier,
        }).toString(),
        signal: AbortSignal.timeout(timeoutMs),
    });
    return requiredString(token.access_token, "access token");
}

async function loginBrowserSession(baseUrl: string, email: string, password: string, timeoutMs: number) {
    const response = await acceptanceFetch(baseUrl, "/api/v1/auth/login", {
        method: "POST",
        headers: {
            accept: "application/json",
            "content-type": "application/json",
            origin: BROWSER_ORIGIN,
            "sec-fetch-site": "same-origin",
        },
        body: JSON.stringify({ email, password }),
        signal: AbortSignal.timeout(timeoutMs),
    });
    const body = jsonObject(await response.json().catch(() => ({})));
    if (!response.ok)
        throw new Error(`browser login returned HTTP ${response.status}`);
    const csrfToken = requiredString(body.csrfToken, "browser CSRF token");
    const cookies = response.headers.getSetCookie()
        .map(value => value.split(";", 1)[0])
        .filter(Boolean)
        .join("; ");
    if (!cookies)
        throw new Error("browser login did not set session cookies");
    return { cookies, csrfToken };
}

function browserHeaders(session: {
    cookies: string;
    csrfToken: string;
}, mutating: boolean) {
    const headers: Record<string, string> = {
        accept: "application/json",
        "content-type": "application/json",
        cookie: session.cookies,
        origin: BROWSER_ORIGIN,
        "sec-fetch-site": "same-origin",
    };
    if (mutating)
        headers["x-gaia-csrf"] = session.csrfToken;
    return headers;
}

async function jsonRequest(baseUrl: string, path: string, options: RequestInit) {
    const response = await acceptanceFetch(baseUrl, path, options);
    const body = jsonObject(await response.json().catch(() => ({})));
    if (!response.ok) {
        const rawCode = typeof body.code === "string" ? body.code : body.error;
        const code = typeof rawCode === "string" && /^[a-z0-9_. -]{1,80}$/i.test(rawCode)
            ? ` (${rawCode})`
            : "";
        throw new Error(`${path} returned HTTP ${response.status}${code}`);
    }
    return body;
}

function requiredString(value: unknown, label: string) {
    if (typeof value !== "string" || value.length === 0 || value.length > 4096) {
        throw new Error(`${label} was missing or invalid`);
    }
    return value;
}

function jsonObject(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Expected acceptance JSON object');
    return value as Record<string, unknown>;
}
