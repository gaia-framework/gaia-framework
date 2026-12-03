import process from "node:process";
import { fileURLToPath } from "node:url";

export function extractImageRevisions(imageMetadata: unknown): string[] {
    const revisions = new Set<string>();
    visit(imageMetadata, revisions);
    return [...revisions].sort((left, right) => left.localeCompare(right));
}

function visit(value: unknown, revisions: Set<string>): void {
    if (Array.isArray(value)) {
        for (const item of value)
            visit(item, revisions);
        return;
    }
    if (!value || typeof value !== "object")
        return;
    const record = value as Record<string, unknown>;
    const config = record.config;
    const labels = config && typeof config === "object" ? (config as Record<string, unknown>).Labels : undefined;
    const revision = labels && typeof labels === "object" ? (labels as Record<string, unknown>)["org.opencontainers.image.revision"] : undefined;
    if (typeof revision === "string" && revision.length > 0)
        revisions.add(revision);
    for (const child of Object.values(value))
        visit(child, revisions);
}

async function readStandardInput() {
    const chunks = [];
    for await (const chunk of process.stdin)
        chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
    const input = await readStandardInput();
    const revisions = extractImageRevisions(JSON.parse(input));
    process.stdout.write(revisions.join("\n"));
}
