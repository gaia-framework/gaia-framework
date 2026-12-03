import { type AcceptanceCheck, type JsonRequestOptions, jsonObject, objectArray, requestAcceptanceJson } from './support/acceptanceTypes.ts';
import process from "node:process";
import { startLocalAgent } from "../../../../local-agent/dist/index.js";
import { hasCompletedToolGroundedAnswer } from "./support/routingMessageAssertions.ts";
import { normalizeHttpBaseUrl, pathSegment, } from "./support/acceptanceHttp.ts";
import { obtainAcceptanceAccessToken } from "./support/acceptanceAuth.ts";

const primaryUrl = normalizeHttpBaseUrl(required("GAIA_ACCEPTANCE_BASE_URL"), "GAIA_ACCEPTANCE_BASE_URL");
const ownerEmail = required("GAIA_ACCEPTANCE_OWNER_EMAIL");
const ownerPassword = required("GAIA_ACCEPTANCE_OWNER_PASSWORD");
const secondaryUrl = normalizeHttpBaseUrl(required("GAIA_ACCEPTANCE_SECONDARY_BASE_URL"), "GAIA_ACCEPTANCE_SECONDARY_BASE_URL");
const model = process.env.GAIA_ACCEPTANCE_MODEL ?? "lmstudio/gaia-acceptance";
const routingMode = process.env.GAIA_ACCEPTANCE_ROUTING_MODE ?? "distributed";
const agentConnectionCheck = routingMode === "standalone"
    ? "agent-connect-on-combined-pod"
    : "agent-connect-on-secondary-api";
const toolCompletionCheck = routingMode === "standalone"
    ? "inline-tool-completion"
    : "cross-pod-tool-completion";
const timeoutMs = Number(process.env.GAIA_ACCEPTANCE_TIMEOUT_MS ?? 120000);
const startedAt = Date.now();
let runtime: Awaited<ReturnType<typeof startLocalAgent>> | undefined;
const agentEvents = {
    connected: 0,
    registered: 0,
    actionReceived: 0,
    actionFailed: 0,
    protocolError: 0,
};
const report: {
    schemaVersion: number;
    routingMode: string;
    status: 'failed' | 'passed';
    checks: AcceptanceCheck[];
    agentEvents: typeof agentEvents;
    durationMs: number;
    messageStructure?: ReturnType<typeof summarizeMessageStructure>;
    error?: string;
} = {
    schemaVersion: 1,
    routingMode,
    status: "failed",
    checks: [],
    agentEvents,
    durationMs: 0,
};

try {
    const token = await check("owner-login", async () => {
        return obtainAcceptanceAccessToken({
            baseUrl: primaryUrl,
            email: ownerEmail,
            password: ownerPassword,
            timeoutMs,
        });
    });
    const conversation = await check("conversation-create", () => jsonRequest(primaryUrl, "/api/v1/conversations", token, {
        method: "POST",
        body: { title: `${routingMode} routing acceptance`, model },
    }));
    const session = await check("session-create-on-primary", () => jsonRequest(primaryUrl, "/api/v1/sessions/local-agent", token, {
        method: "POST",
        body: {
            label: "Kubernetes routed acceptance",
            conversationId: conversation.id,
        },
    }, 201));
    let registeredDeviceId: string | undefined;
    runtime = await check(agentConnectionCheck, () => startLocalAgent({
        sessionId: requiredString(session.sessionId, "session id"),
        backendApiUrl: `${secondaryUrl}/api/v1`,
        backendWsUrl: `${secondaryUrl.replace(/^http/, "ws")}/local-agent`,
        apiAccessKey: token,
        rootDir: process.cwd(),
        allowedRoots: [process.cwd()],
        permissions: { read: true, write: false, shell: false, gui: false },
        supportedActions: ["local_agent_get_current_working_directory"],
        supportedEvents: ["sensor.acceptance.triggered"],
        eventDescriptors: [{
                event: "sensor.acceptance.triggered",
                capability: "acceptance",
                capabilityLabel: "Acceptance",
                label: "Acceptance trigger",
            }],
        deviceName: "GAIA Kubernetes acceptance agent",
        deviceKind: "acceptance",
        heartbeatIntervalMs: 2000,
        logger: createSanitizedAgentLogger(agentEvents),
        onDeviceRegistered: async (deviceId) => {
            registeredDeviceId = deviceId;
        },
    }));
    await check("device-registration", async () => {
        await waitUntil(() => typeof registeredDeviceId === "string");
    });
    const eventRule = await check("device-event-rule-create", async () => {
        const response = await jsonRequest(primaryUrl, "/api/v1/connected-devices/event-rules", token, {
            method: "POST",
            body: {
                name: "Acceptance event rule",
                deviceId: registeredDeviceId,
                eventType: "sensor.acceptance.triggered",
                cooldownSeconds: 0,
                failureBackoffSeconds: 0,
                hourlyAttemptLimit: 2,
                effects: [{
                        id: "acceptance-notify",
                        type: "notify",
                        required: true,
                        title: "Acceptance",
                        message: "Connected-device evaluation completed",
                    }],
            },
        }, 201);
        if (typeof jsonObject(response.rule).id !== "string") {
            throw new TypeError("event rule response did not contain a rule ID");
        }
        return jsonObject(response.rule);
    });
    await check("device-event-emit", async () => {
        if (!runtime?.emitDeviceEvent({
            event: "sensor.acceptance.triggered",
            payload: { source: "acceptance" },
            severity: "info",
        })) {
            throw new Error("local agent rejected the acceptance device event");
        }
    });
    await check("device-event-evaluation", () => waitForEventRule(primaryUrl, requiredString(eventRule.id, "rule id"), requiredString(registeredDeviceId, "device id"), token));
    const run = await check("worker-tool-run", () => jsonRequest(primaryUrl, "/api/v1/runs", token, {
        method: "POST",
        body: {
            conversationId: conversation.id,
            model,
            content: [{
                    type: "text",
                    text: "[gaia-route-local-agent] Read the connected device working directory.",
                }],
            tools: [{ name: "local_agent_get_current_working_directory" }],
            providerStreamingEnabled: false,
        },
    }, 202));
    await check(toolCompletionCheck, () => waitForRun(primaryUrl, requiredString(run.runId, "run id"), "completed", token));
    await check("local-agent-action-observed", async () => {
        if (agentEvents.actionReceived !== 1) {
            throw new Error("local agent did not observe exactly one routed action");
        }
    });
    await check("tool-grounded-final-message", async () => {
        const messages = await messageRequest(primaryUrl, `/api/v1/conversations/${pathSegment(conversation.id, "conversation id")}/messages`, token, {});
        if (!hasCompletedToolGroundedAnswer(messages)) {
            report.messageStructure = summarizeMessageStructure(messages);
            throw new Error("final assistant message did not retain completed routed tool evidence");
        }
    });
    report.status = "passed";
    report.durationMs = Date.now() - startedAt;
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
catch (error) {
    report.durationMs = Date.now() - startedAt;
    report.error = sanitize(error);
    process.stderr.write(`${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = 1;
}
finally {
    runtime?.stop();
}

async function waitForEventRule(baseUrl: string, ruleId: string, deviceId: string, token: string) {
    const deadline = Date.now() + timeoutMs;
    const query = new URLSearchParams({
        deviceId,
        eventType: "sensor.acceptance.triggered",
    });
    while (Date.now() < deadline) {
        const response = await jsonRequest(baseUrl, `/api/v1/connected-devices/event-rules?${query}`, token, {});
        const rule = Array.isArray(response.rules)
            ? objectArray(response.rules).find(candidate => candidate.id === ruleId)
            : undefined;
        if (rule?.triggerCount === 1
            && typeof rule.lastMatchedEventId === "string"
            && !rule.lastError) {
            return rule;
        }
        await sleep(250);
    }
    throw new Error("connected-device event was not evaluated exactly once");
}

async function waitForRun(baseUrl: string, runId: string, expected: string, token: string) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const run = await jsonRequest(baseUrl, `/api/v1/runs/${pathSegment(runId, "run id")}`, token, {});
        if (run.status === expected)
            return run;
        if (["failed", "cancelled"].includes(String(run.status))) {
            throw new Error(`run reached unexpected terminal status ${run.status}`);
        }
        await sleep(500);
    }
    throw new Error(`run did not reach ${expected}`);
}

function summarizeMessageStructure(messages: unknown) {
    if (!Array.isArray(messages))
        return [];
    return objectArray(messages).map((message) => ({
        role: typeof message?.role === "string" ? message.role : "unknown",
        content: Array.isArray(message?.content)
            ? objectArray(message.content).map((item) => ({
                type: typeof item?.type === "string" ? item.type : "unknown",
                status: typeof item?.status === "string" ? item.status : undefined,
            }))
            : [],
    }));
}

async function waitUntil(predicate: () => boolean) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        if (predicate())
            return;
        await sleep(100);
    }
    throw new Error("local agent registration timed out");
}

async function jsonRequest(baseUrl: string, path: string, token: string, options: JsonRequestOptions = {}, expectedStatus = 200) {
    return requestAcceptanceJson(baseUrl, path, token, options, timeoutMs, jsonObject, expectedStatus);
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
        .replaceAll(ownerEmail, "[owner-email]")
        .replaceAll(ownerPassword, "[owner-password]")
        .slice(0, 500);
}

function sleep(milliseconds: number) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function createSanitizedAgentLogger(events: typeof agentEvents) {
    return {
        info(message: string) {
            if (message.startsWith("Local agent connected"))
                events.connected += 1;
            if (message.startsWith("Local agent registered connected device"))
                events.registered += 1;
            if (message.startsWith("Local agent action received"))
                events.actionReceived += 1;
        },
        warn(message: string) {
            if (message.startsWith("Local agent action failed"))
                events.actionFailed += 1;
            if (message.includes("protocol error") || message.includes("Invalid local agent")) {
                events.protocolError += 1;
            }
        },
        error() {
            events.protocolError += 1;
        },
    };
}

function requiredString(value: unknown, label: string): string {
    if (typeof value !== 'string' || !value)
        throw new TypeError(`${label} is missing`);
    return value;
}

async function messageRequest(baseUrl: string, path: string, token: string, options: JsonRequestOptions) {
    return requestAcceptanceJson(baseUrl, path, token, options, timeoutMs, objectArray);
}
