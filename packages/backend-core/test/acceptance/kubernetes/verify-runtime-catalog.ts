import { type AcceptanceCheck, type JsonRequestOptions, jsonObject, objectArray, requestAcceptanceJson } from './support/acceptanceTypes.ts';
import process from "node:process";
import { normalizeHttpBaseUrl } from "./support/acceptanceHttp.ts";
import { obtainAcceptanceAccessToken } from "./support/acceptanceAuth.ts";

const baseUrl = normalizeHttpBaseUrl(required("GAIA_ACCEPTANCE_BASE_URL"), "GAIA_ACCEPTANCE_BASE_URL");
const email = required("GAIA_ACCEPTANCE_OWNER_EMAIL");
const password = required("GAIA_ACCEPTANCE_OWNER_PASSWORD");
const expectedDefaultModel = required("GAIA_ACCEPTANCE_EXPECTED_DEFAULT_MODEL");
const expectedModelIds = csv("GAIA_ACCEPTANCE_EXPECTED_MODEL_IDS");
const forbiddenModelIds = csv("GAIA_ACCEPTANCE_FORBIDDEN_MODEL_IDS");
const expectedIntegrations = csv("GAIA_ACCEPTANCE_EXPECTED_INTEGRATIONS");
const timeoutMs = Number(process.env.GAIA_ACCEPTANCE_TIMEOUT_MS ?? 120000);
const startedAt = Date.now();
const report: {
    schemaVersion: number;
    status: 'failed' | 'passed';
    checks: AcceptanceCheck[];
    durationMs: number;
    catalog?: {
        modelCount: number;
        providerCount: number;
    };
    integrations?: {
        availableCount: number;
        connectedCount: number;
    };
    error?: string;
} = {
    schemaVersion: 1,
    status: "failed",
    checks: [],
    durationMs: 0,
};

try {
    const login = await check("owner-login", async () => {
        return obtainAcceptanceAccessToken({
            baseUrl,
            email,
            password,
            timeoutMs,
        });
    });
    const catalog = await check("model-catalog", async () => {
        const response = await jsonRequest("/api/v1/models", {}, login);
        const modelIds = new Set(objectArray(response.models).map(model => model.id));
        if (response.defaultModel !== expectedDefaultModel) {
            throw new Error("model catalog returned an unexpected default");
        }
        assertContainsAll(modelIds, expectedModelIds, "expected model");
        for (const forbidden of forbiddenModelIds) {
            if (modelIds.has(forbidden)) {
                throw new Error("model catalog retained a forbidden acceptance model");
            }
        }
        return {
            modelCount: modelIds.size,
            providerCount: new Set(objectArray(response.models).map(model => model.provider).filter(Boolean)).size,
        };
    });
    const integrations = await check("integration-catalog", async () => {
        const available = await jsonRequest("/api/v1/integrations", {}, login);
        const providers = new Set(objectArray(available.integrations).map(integration => integration.provider));
        assertContainsAll(providers, expectedIntegrations, "expected integration");
        return { availableCount: providers.size };
    });
    const connected = await check("connected-integrations", async () => {
        const response = await jsonRequest("/api/v1/integrations/connected", {}, login);
        return {
            connectedCount: Array.isArray(response.integrations)
                ? response.integrations.length
                : 0,
        };
    });
    report.status = "passed";
    report.durationMs = Date.now() - startedAt;
    report.catalog = catalog;
    report.integrations = { ...integrations, ...connected };
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
catch (error) {
    report.durationMs = Date.now() - startedAt;
    report.error = sanitize(error);
    process.stderr.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = 1;
}

async function jsonRequest(path: string, options: JsonRequestOptions, token: string) {
    return requestAcceptanceJson(baseUrl, path, token, options, timeoutMs, jsonObject);
}

async function check<T>(name: string, action: () => Promise<T>): Promise<T> {
    const checkStartedAt = Date.now();
    try {
        const result = await action();
        report.checks.push({
            name,
            status: "passed",
            durationMs: Date.now() - checkStartedAt,
        });
        return result;
    }
    catch (error) {
        report.checks.push({
            name,
            status: "failed",
            durationMs: Date.now() - checkStartedAt,
            error: sanitize(error),
        });
        throw error;
    }
}

function assertContainsAll(actual: ReadonlySet<unknown>, expected: string[], label: string) {
    for (const value of expected) {
        if (!actual.has(value))
            throw new Error(`${label} is missing`);
    }
}

function csv(name: string) {
    return (process.env[name] ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter(Boolean);
}

function required(name: string) {
    const value = process.env[name];
    if (!value)
        throw new Error(`${name} is required`);
    return value;
}

function sanitize(error: unknown) {
    if (!(error instanceof Error))
        return "acceptance_failed";
    return error.message
        .replaceAll(email, "[owner-email]")
        .replaceAll(password, "[owner-password]")
        .slice(0, 500);
}
