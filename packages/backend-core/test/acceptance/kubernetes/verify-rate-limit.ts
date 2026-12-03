import process from "node:process";
import { randomUUID } from "node:crypto";
import { acceptanceFetch, normalizeHttpBaseUrl } from "./support/acceptanceHttp.ts";

const urls = [
    normalizeHttpBaseUrl(required("GAIA_ACCEPTANCE_BASE_URL"), "GAIA_ACCEPTANCE_BASE_URL"),
    normalizeHttpBaseUrl(required("GAIA_ACCEPTANCE_SECONDARY_BASE_URL"), "GAIA_ACCEPTANCE_SECONDARY_BASE_URL"),
];
const attempts = [];
const invalidPassword = randomUUID();

for (let index = 0; index < 11; index += 1) {
    const response = await acceptanceFetch(urls[index % urls.length], "/api/v1/auth/login", {
        method: "POST",
        headers: {
            accept: "application/json",
            "content-type": "application/json",
            "x-forwarded-for": "198.51.100.42",
        },
        body: JSON.stringify({
            email: "rate-limit-acceptance@example.invalid",
            password: invalidPassword,
            type: "bearer",
        }),
        signal: AbortSignal.timeout(10000),
    });
    attempts.push(response.status);
    await response.body?.cancel();
}

if (attempts.slice(0, 10).includes(429)
    || attempts[10] !== 429) {
    throw new Error(`aggregate rate limit returned unexpected statuses ${attempts.join(",")}`);
}

process.stdout.write(`${JSON.stringify({
    schemaVersion: 1,
    status: "passed",
    requests: attempts.length,
    limitedRequest: 11,
})}\n`);

function required(name: string) {
    const value = process.env[name];
    if (!value)
        throw new Error(`${name} is required`);
    return value;
}
