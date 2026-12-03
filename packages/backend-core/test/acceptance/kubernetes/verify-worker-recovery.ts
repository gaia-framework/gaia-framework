import { type JsonRequestOptions, jsonObject, requestAcceptanceJson } from './support/acceptanceTypes.ts';
import fs from "node:fs";
import process from "node:process";
import { normalizeHttpBaseUrl, pathSegment, } from "./support/acceptanceHttp.ts";
import { obtainAcceptanceAccessToken } from "./support/acceptanceAuth.ts";

const baseUrl = normalizeHttpBaseUrl(required("GAIA_ACCEPTANCE_BASE_URL"), "GAIA_ACCEPTANCE_BASE_URL");
const ownerEmail = required("GAIA_ACCEPTANCE_OWNER_EMAIL");
const ownerPassword = required("GAIA_ACCEPTANCE_OWNER_PASSWORD");
const readyFile = required("GAIA_ACCEPTANCE_READY_FILE");
const model = process.env.GAIA_ACCEPTANCE_MODEL ?? "lmstudio/gaia-acceptance";
const timeoutMs = Number(process.env.GAIA_ACCEPTANCE_TIMEOUT_MS ?? 180000);
const startedAt = Date.now();

try {
    const token = await obtainAcceptanceAccessToken({
        baseUrl,
        email: ownerEmail,
        password: ownerPassword,
        timeoutMs,
    });
    const conversation = await jsonRequest("/api/v1/conversations", {
        method: "POST",
        body: { title: "Worker recovery acceptance", model },
    }, token);
    const run = await jsonRequest("/api/v1/runs", {
        method: "POST",
        body: {
            conversationId: conversation.id,
            model,
            tools: [],
            content: [{ type: "text", text: "[gaia-delay] Verify worker recovery." }],
            providerStreamingEnabled: true,
        },
    }, token, 202);
    const runId = pathSegment(run.runId, "run id");
    fs.writeFileSync(readyFile, runId, { encoding: "utf8", mode: 0o600 });
    const terminal = await waitForRun(runId, token);
    if (terminal.status !== "completed") {
        throw new Error(`recovered run reached ${terminal.status}`);
    }
    process.stdout.write(`${JSON.stringify({
        schemaVersion: 1,
        status: "passed",
        durationMs: Date.now() - startedAt,
    })}\n`);
}
catch (error) {
    process.stderr.write(`${JSON.stringify({
        schemaVersion: 1,
        status: "failed",
        durationMs: Date.now() - startedAt,
        error: sanitize(error),
    })}\n`);
    process.exitCode = 1;
}

async function waitForRun(runId: string, token: string) {
    const deadline = Date.now() + timeoutMs;
    let lastStatus = "unknown";
    while (Date.now() < deadline) {
        const run = await jsonRequest(`/api/v1/runs/${runId}`, {}, token);
        lastStatus = typeof run.status === "string" ? run.status : "unknown";
        if (["completed", "failed", "cancelled"].includes(lastStatus))
            return run;
        await sleep(500);
    }
    throw new Error(`recovered run did not become terminal (last=${lastStatus})`);
}

async function jsonRequest(path: string, options: JsonRequestOptions, token: string, expectedStatus = 200) {
    return requestAcceptanceJson(baseUrl, path, token, options, 15000, jsonObject, expectedStatus);
}

function required(name: string) {
    const value = process.env[name];
    if (!value)
        throw new Error(`${name} is required`);
    return value;
}

function sanitize(error: unknown) {
    if (!(error instanceof Error))
        return "worker_recovery_failed";
    return error.message
        .replaceAll(ownerEmail, "[owner-email]")
        .replaceAll(ownerPassword, "[owner-password]")
        .slice(0, 500);
}

function sleep(milliseconds: number) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
