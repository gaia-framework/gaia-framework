import { parseSseEvent, recordBenchmarkEvent, buildBenchmarkResult } from './support/streamBenchmark.ts';
import { type AcceptanceCheck, type JsonRequestOptions, jsonObject, requestAcceptanceJson } from './support/acceptanceTypes.ts';
import process from "node:process";
import { acceptanceFetch, normalizeHttpBaseUrl, pathSegment, } from "./support/acceptanceHttp.ts";
import { obtainAcceptanceAccessToken } from "./support/acceptanceAuth.ts";
import { verifyWatcherDelivery } from "./support/watchersAcceptance.ts";

const baseUrl = normalizeHttpBaseUrl(required("GAIA_ACCEPTANCE_BASE_URL"), "GAIA_ACCEPTANCE_BASE_URL");
const secondaryBaseUrl = normalizeHttpBaseUrl(process.env.GAIA_ACCEPTANCE_SECONDARY_BASE_URL ?? baseUrl, "GAIA_ACCEPTANCE_SECONDARY_BASE_URL");
const email = required("GAIA_ACCEPTANCE_OWNER_EMAIL");
const password = required("GAIA_ACCEPTANCE_OWNER_PASSWORD");
const model = process.env.GAIA_ACCEPTANCE_MODEL ?? "lmstudio/gaia-acceptance";
const timeoutMs = Number(process.env.GAIA_ACCEPTANCE_TIMEOUT_MS ?? 120000);
const MAX_STREAM_BENCHMARK_DELTAS = 5000;
const streamBenchmarkDeltas = Number(process.env.GAIA_ACCEPTANCE_STREAM_BENCHMARK_DELTAS ?? 0);
const startedAt = Date.now();
const report: {
    schemaVersion: number;
    baseUrl: string;
    model: string;
    checks: AcceptanceCheck[];
    durationMs: number;
    streamBenchmark?: ReturnType<typeof buildBenchmarkResult>;
    error?: string;
} = {
    schemaVersion: 1,
    baseUrl,
    model,
    checks: [],
    durationMs: 0,
};

try {
    if (!Number.isSafeInteger(streamBenchmarkDeltas)
        || streamBenchmarkDeltas < 0
        || streamBenchmarkDeltas > MAX_STREAM_BENCHMARK_DELTAS) {
        throw new Error(`GAIA_ACCEPTANCE_STREAM_BENCHMARK_DELTAS must be an integer between 0 and ${MAX_STREAM_BENCHMARK_DELTAS}`);
    }
    await check("health-live", async () => expectStatus("/health/live", 200, false));
    await check("health-ready", async () => expectStatus("/health/ready", 200, false));
    const login = await check("owner-login", async () => {
        return obtainAcceptanceAccessToken({
            baseUrl,
            email,
            password,
            timeoutMs,
        });
    });
    await check("watcher-baseline-and-delivery", () => verifyWatcherDelivery(baseUrl, login, timeoutMs));
    await check("model-catalog", async () => {
        const models = await jsonRequest("/api/v1/models", {}, login);
        const serialized = JSON.stringify(models);
        if (!serialized.includes(model))
            throw new Error(`model ${model} was not discoverable`);
    });
    const conversation = await check("conversation-create", async () => {
        return jsonRequest("/api/v1/conversations", {
            method: "POST",
            body: { title: "Kubernetes acceptance", model },
        }, login);
    });
    pathSegment(conversation.id, "conversation id");
    await check("unavailable-model-rejection", async () => {
        const rejection = await jsonRequest("/api/v1/runs", {
            method: "POST",
            body: {
                conversationId: conversation.id,
                model: "lmstudio/not-installed",
                content: [{ type: "text", text: "This request must be rejected before persistence." }],
            },
        }, login, 422);
        if (rejection.code !== "run_model_unavailable") {
            throw new Error("unavailable model rejection did not return the expected error code");
        }
    });
    const run = await check("run-create", async () => {
        return jsonRequest("/api/v1/runs", {
            method: "POST",
            body: {
                conversationId: conversation.id,
                model,
                tools: [],
                content: [{ type: "text", text: "Return the deterministic acceptance response." }],
                providerStreamingEnabled: true,
            },
        }, login, 202);
    });
    const runId = pathSegment(run.runId, "run id");
    await Promise.all([
        check("run-sse", async () => waitForSseTerminal(runId, login)),
        check("run-completion", async () => waitForRun(runId, login, "completed")),
    ]);
    if (Number.isInteger(streamBenchmarkDeltas) && streamBenchmarkDeltas > 0) {
        report.streamBenchmark = await check("run-stream-benchmark", async () => {
            const benchmarkStartedAt = performance.now();
            const benchmarkRun = await jsonRequest("/api/v1/runs", {
                method: "POST",
                body: {
                    conversationId: conversation.id,
                    model,
                    tools: [],
                    content: [{
                            type: "text",
                            text: `[gaia-stream-benchmark:${streamBenchmarkDeltas}]`,
                        }],
                    providerStreamingEnabled: true,
                },
            }, login, 202);
            const benchmarkRunId = pathSegment(benchmarkRun.runId, "benchmark run id");
            const result = await measureSseRun(benchmarkRunId, login, streamBenchmarkDeltas, benchmarkStartedAt);
            await waitForRun(benchmarkRunId, login, "completed");
            return result;
        });
    }
    const delayed = await check("cancellable-run-create", async () => {
        return jsonRequest("/api/v1/runs", {
            method: "POST",
            body: {
                conversationId: conversation.id,
                model,
                tools: [],
                content: [{ type: "text", text: "[gaia-delay] Wait until cancellation." }],
                providerStreamingEnabled: true,
            },
        }, login, 202);
    });
    await check("cross-request-cancellation", async () => {
        await jsonRequest(`/api/v1/runs/${pathSegment(delayed.runId, "delayed run id")}/cancel`, { method: "POST" }, login, 200, secondaryBaseUrl);
        await waitForRun(pathSegment(delayed.runId, "delayed run id"), login, "cancelled", "cancelling");
    });
    report.durationMs = Date.now() - startedAt;
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
catch (error) {
    report.durationMs = Date.now() - startedAt;
    report.error = sanitize(error);
    process.stderr.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = 1;
}

async function waitForRun(runId: string, token: string, ...acceptedStatuses: string[]) {
    const deadline = Date.now() + timeoutMs;
    let lastStatus = "unknown";
    while (Date.now() < deadline) {
        const run = await jsonRequest(`/api/v1/runs/${runId}`, {}, token);
        lastStatus = typeof run.status === "string" ? run.status : "unknown";
        if (acceptedStatuses.includes(lastStatus))
            return run;
        if (["failed", "cancelled", "completed"].includes(lastStatus)) {
            throw new Error(`run reached unexpected terminal status ${lastStatus}`);
        }
        await sleep(500);
    }
    throw new Error(`run did not reach ${acceptedStatuses.join("/")} (last=${lastStatus})`);
}

async function waitForSseTerminal(runId: string, token: string) {
    const response = await fetchWithTimeout(secondaryBaseUrl, `/api/v1/runs/${runId}/events?after=0`, {
        headers: {
            accept: "text/event-stream",
            authorization: `Bearer ${token}`,
        },
    });
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`run event stream returned HTTP ${response.status}`);
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done)
                throw new Error("run event stream ended without a terminal event");
            buffer += value;
            const events = buffer.split("\n\n");
            buffer = events.pop() ?? "";
            for (const event of events) {
                if (/event:\s*(run\.completed|run\.failed|run\.cancelled)/.test(event)
                    || /"type"\s*:\s*"run\.(completed|failed|cancelled)"/.test(event)) {
                    return;
                }
            }
        }
    }
    finally {
        try {
            await reader.cancel();
        }
        catch {
            // Preserve the stream result.
        }
        reader.releaseLock();
    }
}

async function measureSseRun(runId: string, token: string, expectedDeltas: number, benchmarkStartedAt: number) {
    const response = await fetchWithTimeout(secondaryBaseUrl, `/api/v1/runs/${runId}/events?after=0`, {
        headers: {
            accept: "text/event-stream",
            authorization: `Bearer ${token}`,
        },
    });
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(`benchmark event stream returned HTTP ${response.status}`);
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    const benchmark = { deltaArrivalTimes: [] as number[], lastSequence: 0 };
    let buffer = "";
    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done)
                throw new Error("benchmark event stream ended without a terminal event");
            buffer += value;
            const events = buffer.split("\n\n");
            buffer = events.pop() ?? "";
            for (const event of events) {
                const terminalType = recordBenchmarkEvent(parseSseEvent(event), benchmark);
                if (terminalType) {
                    return buildBenchmarkResult(terminalType, benchmark, expectedDeltas, benchmarkStartedAt);
                }
            }
        }
    }
    finally {
        try {
            await reader.cancel();
        }
        catch {
            // Preserve the benchmark result.
        }
        reader.releaseLock();
    }
}

async function expectStatus(path: string, expected: number, authenticated: boolean) {
    const response = await fetchWithTimeout(baseUrl, path, {
        headers: authenticated ? undefined : {},
    });
    if (response.status !== expected)
        throw new Error(`${path} returned HTTP ${response.status}`);
    await response.body?.cancel();
}

async function jsonRequest(path: string, options: JsonRequestOptions, token: string, expectedStatus = 200, requestBaseUrl = baseUrl) {
    return requestAcceptanceJson(requestBaseUrl, path, token, options, timeoutMs, jsonObject, expectedStatus);
}

function fetchWithTimeout(requestBaseUrl: string, path: string, options: RequestInit) {
    return acceptanceFetch(requestBaseUrl, path, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs),
    });
}

async function check<T>(name: string, action: () => Promise<T>): Promise<T> {
    const checkStartedAt = Date.now();
    try {
        const result = await action();
        report.checks.push({ name, status: "passed", durationMs: Date.now() - checkStartedAt });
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

function sleep(milliseconds: number) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
