import { createHash } from "node:crypto";
import { InvalidMemoryCursorError } from "../../../domain/errors/MemoryManagementErrors.js";
import { Memory, MemoryManagementCursor } from "../../../domain/models/memories/Memory.js";

interface EncodedMemoryCursor {
  readonly version: 1;
  readonly projectId?: string | null;
  readonly queryHash: string;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly id: string;
}

function queryHash(query: string | undefined): string {
  return createHash("sha256").update(query ?? "", "utf8").digest("hex");
}

export function encodeMemoryCursor(memory: Memory, query: string | undefined, projectId?: string | null): string {
  const payload: EncodedMemoryCursor = {
    version: 1,
    projectId,
    queryHash: queryHash(query),
    updatedAt: new Date(memory.updatedAt ?? memory.createdAt ?? 0).toISOString(),
    createdAt: new Date(memory.createdAt ?? 0).toISOString(),
    id: memory.id,
  };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

export function decodeMemoryCursor(
  cursor: string,
  query: string | undefined,
  projectId?: string | null,
): MemoryManagementCursor {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as Partial<EncodedMemoryCursor>;
    const updatedAt = new Date(parsed.updatedAt ?? "");
    const createdAt = new Date(parsed.createdAt ?? "");
    if (
      parsed.version !== 1
      || parsed.projectId !== projectId
      || parsed.queryHash !== queryHash(query)
      || typeof parsed.id !== "string"
      || parsed.id.length === 0
      || !Number.isFinite(updatedAt.getTime())
      || !Number.isFinite(createdAt.getTime())
    ) {
      throw new InvalidMemoryCursorError();
    }
    return { updatedAt, createdAt, id: parsed.id };
  } catch (error) {
    if (error instanceof InvalidMemoryCursorError) {
      throw error;
    }
    throw new InvalidMemoryCursorError();
  }
}
