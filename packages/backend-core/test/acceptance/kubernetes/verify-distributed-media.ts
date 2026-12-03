import { type AcceptanceCheck, type JsonRequestOptions, jsonObject, objectArray, requestAcceptanceJson } from './support/acceptanceTypes.ts';
import http from "node:http";
import https from "node:https";
import process from "node:process";
import { normalizeHttpBaseUrl, pathSegment, } from "./support/acceptanceHttp.ts";
import { obtainAcceptanceAccessToken } from "./support/acceptanceAuth.ts";

const baseUrl = normalizeHttpBaseUrl(required("GAIA_ACCEPTANCE_BASE_URL"), "GAIA_ACCEPTANCE_BASE_URL");
const storageBaseUrl = normalizeHttpBaseUrl(required("GAIA_ACCEPTANCE_STORAGE_BASE_URL"), "GAIA_ACCEPTANCE_STORAGE_BASE_URL");
const ownerEmail = required("GAIA_ACCEPTANCE_OWNER_EMAIL");
const ownerPassword = required("GAIA_ACCEPTANCE_OWNER_PASSWORD");
const model = process.env.GAIA_ACCEPTANCE_MODEL ?? "lmstudio/gaia-acceptance";
const timeoutMs = Number(process.env.GAIA_ACCEPTANCE_TIMEOUT_MS ?? 180000);
const imageDataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const startedAt = Date.now();
const checks: AcceptanceCheck[] = [];

try {
    const token = await check("owner-login", () => obtainAcceptanceAccessToken({
        baseUrl,
        email: ownerEmail,
        password: ownerPassword,
        timeoutMs,
    }));
    const conversation = await check("conversation-create", () => jsonRequest("/api/v1/conversations", { method: "POST", body: { title: "Distributed media acceptance", model } }, token));
    const conversationId = pathSegment(conversation.id, "conversation id");
    const run = await check("media-run-create", () => jsonRequest("/api/v1/runs", {
        method: "POST",
        body: {
            conversationId: conversation.id,
            model,
            content: [
                { type: "text", text: "Describe the supplied acceptance image in one sentence." },
                { type: "image", url: imageDataUrl },
            ],
            tools: [],
            providerStreamingEnabled: true,
        },
    }, token, 202));
    const runId = pathSegment(run.runId, "run id");
    await check("media-run-completion", async () => {
        const terminal = await waitForRun(runId, token);
        if (terminal.status !== "completed")
            throw new Error(`media Run reached ${terminal.status}`);
    });
    const messages = await check("message-delivery-contract", async () => {
        const value = await messageRequest(`/api/v1/conversations/${conversationId}/messages`, {}, token);
        const media = findMediaContent(value);
        assertDeliveryMedia(media);
        assertNoForbiddenResponseValues(value);
        return { value, media };
    });
    const library = await check("library-registration", async () => {
        const value = await jsonRequest("/api/v1/media?type=image&origin=conversation_attachment&sort=newest&limit=20", {}, token);
        const item = objectArray(value.items).find(candidate => candidate.id === messages.media.mediaId);
        if (!item)
            throw new Error("Conversation attachment was not listed in the Media Library");
        assertMediaDto(item);
        return item;
    });
    const refreshed = await check("fresh-signed-url", async () => {
        const value = await jsonRequest(`/api/v1/media/${pathSegment(library.id, "media id")}`, {}, token);
        assertMediaDto(value);
        return value;
    });
    await check("signed-byte-delivery", async () => {
        const get = await storageRequest(refreshed.signedUrl, "GET");
        if (get.status !== 200
            || get.bytes <= 0
            || Number(get.headers["content-length"] ?? get.bytes) !== get.bytes) {
            throw new Error("Signed GET delivery did not return stored media bytes");
        }
    });
    await check("referenced-delete-conflict", async () => {
        const conflict = await jsonRequest(`/api/v1/media/${pathSegment(library.id, "media id")}`, { method: "DELETE" }, token, 409);
        if (conflict.code !== "media_in_use") {
            throw new Error("Referenced media deletion did not return media_in_use");
        }
    });
    await check("run-recovery-contract", async () => {
        const recovery = await jsonRequest(`/api/v1/runs/${runId}/recovery`, {}, token);
        if (recovery.runId !== runId || recovery.status !== "completed") {
            throw new Error("Run recovery did not retain the completed Run identity");
        }
        assertNoForbiddenResponseValues(recovery);
    });
    process.stdout.write(`${JSON.stringify({
        schemaVersion: 1,
        status: "passed",
        checks,
        durationMs: Date.now() - startedAt,
    })}\n`);
}
catch (error) {
    process.stderr.write(`${JSON.stringify({
        schemaVersion: 1,
        status: "failed",
        checks,
        durationMs: Date.now() - startedAt,
        error: sanitize(error),
    })}\n`);
    process.exitCode = 1;
}

async function check<T>(name: string, operation: () => Promise<T>): Promise<T> {
    const checkStartedAt = Date.now();
    const result = await operation();
    checks.push({ name, status: "passed", durationMs: Date.now() - checkStartedAt });
    return result;
}

async function waitForRun(runId: string, token: string) {
    const deadline = Date.now() + timeoutMs;
    let lastStatus = "unknown";
    while (Date.now() < deadline) {
        const run = await jsonRequest(`/api/v1/runs/${runId}`, {}, token);
        lastStatus = typeof run.status === "string" ? run.status : "unknown";
        if (["completed", "failed", "cancelled"].includes(lastStatus))
            return run;
        await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(`media Run did not become terminal (last=${lastStatus})`);
}

async function jsonRequest(path: string, options: JsonRequestOptions, token: string, expectedStatus = 200) {
    return requestAcceptanceJson(baseUrl, path, token, options, 20000, jsonObject, expectedStatus);
}

function findMediaContent(messages: unknown): Record<string, unknown> {
    if (!Array.isArray(messages))
        throw new Error("Conversation messages response was not an array");
    for (const message of objectArray(messages)) {
        for (const item of objectArray(message.content)) {
            if (item.type === "image")
                return item;
        }
    }
    throw new Error("Conversation messages did not contain delivered image media");
}

function assertDeliveryMedia(media: Record<string, unknown>): asserts media is Record<string, unknown> & {
    mediaId: string;
    url: string;
    urlExpiresAt: string;
} {
    if (typeof media.mediaId !== "string" || !media.mediaId) {
        throw new Error("Delivered media did not contain mediaId");
    }
    if (typeof media.url !== "string" || !media.url.startsWith("http")) {
        throw new Error("Delivered media did not contain a temporary URL");
    }
    if (typeof media.urlExpiresAt !== 'string' || !Number.isFinite(Date.parse(media.urlExpiresAt))) {
        throw new Error("Delivered media did not contain a valid URL expiry");
    }
}

function assertMediaDto(media: Record<string, unknown>): asserts media is Record<string, unknown> & {
    id: string;
    type: string;
    signedUrl: string;
    signedUrlExpiresAt: string;
} {
    if (typeof media.id !== "string" || media.type !== "image") {
        throw new Error("Media API returned an invalid item");
    }
    if (typeof media.signedUrl !== "string" || !media.signedUrl.startsWith("http")) {
        throw new Error("Media API did not return a signed URL");
    }
    if (typeof media.signedUrlExpiresAt !== 'string' || !Number.isFinite(Date.parse(media.signedUrlExpiresAt))) {
        throw new Error("Media API did not return a valid signed URL expiry");
    }
}

function assertNoForbiddenResponseValues(value: unknown) {
    const serialized = JSON.stringify(value);
    for (const forbidden of ["data:image", "blob_image", "blob_audio", "blob_video", '"bucket"', '"key"']) {
        if (serialized.includes(forbidden)) {
            throw new Error("Response contained a forbidden durable media representation");
        }
    }
}

function storageRequest(signedUrlValue: string, method: string): Promise<{
    status: number | undefined;
    headers: http.IncomingHttpHeaders;
    bytes: number;
}> {
    const signedUrl = new URL(signedUrlValue);
    const forwarded = new URL(storageBaseUrl);
    const transport = forwarded.protocol === "https:" ? https : http;
    return new Promise((resolve, reject) => {
        const request = transport.request({
            protocol: forwarded.protocol,
            hostname: forwarded.hostname,
            port: forwarded.port,
            method,
            path: `${signedUrl.pathname}${signedUrl.search}`,
            headers: { host: signedUrl.host },
            timeout: 20000,
        }, response => {
            let bytes = 0;
            response.on("data", chunk => {
                bytes += chunk.length;
            });
            response.on("end", () => resolve({
                status: response.statusCode,
                headers: response.headers,
                bytes,
            }));
        });
        request.on("timeout", () => request.destroy(new Error("Signed media request timed out")));
        request.on("error", reject);
        request.end();
    });
}

function required(name: string) {
    const value = process.env[name];
    if (!value)
        throw new Error(`${name} is required`);
    return value;
}

function sanitize(error: unknown) {
    if (!(error instanceof Error))
        return "distributed_media_acceptance_failed";
    return error.message
        .replaceAll(ownerEmail, "[owner-email]")
        .replaceAll(ownerPassword, "[owner-password]")
        .slice(0, 500);
}

async function messageRequest(path: string, options: JsonRequestOptions, token: string) {
    return requestAcceptanceJson(baseUrl, path, token, options, 20000, objectArray);
}
