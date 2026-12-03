import process from "node:process";
import { acceptanceLoadParameters } from "./support/loadParameters.ts";

const { baseUrl, durationMs, concurrency } = acceptanceLoadParameters(process.env);
const deadline = Date.now() + durationMs;
let requests = 0;
let failures = 0;

await Promise.all(Array.from({ length: concurrency }, async () => {
    while (Date.now() < deadline) {
        try {
            const response = await fetch(`${baseUrl}/health/live`, {
                signal: AbortSignal.timeout(5000),
            });
            if (!response.ok)
                failures += 1;
            await response.body?.cancel();
        }
        catch {
            failures += 1;
        }
        requests += 1;
    }
}));

process.stdout.write(`${JSON.stringify({ requests, failures, durationMs, concurrency })}\n`);

if (failures > Math.max(10, Math.floor(requests * 0.02)))
    process.exitCode = 1;
