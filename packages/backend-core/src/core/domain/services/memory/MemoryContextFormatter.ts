import { Memory } from "../../models/memories/Memory.js";
import {
  MAX_MEMORY_CONTEXT_CHARACTERS,
  MAX_MEMORY_RECORDS,
  normalizeMemoryContent,
} from "./MemoryPolicy.js";

const CONTEXT_OPEN = "<memory_context>";
const CONTEXT_CLOSE = "</memory_context>";

export interface FormattedMemoryContext {
  readonly text?: string;
  readonly includedCount: number;
  readonly omittedCount: number;
}

export function formatMemoryContext(memories: readonly Memory[]): FormattedMemoryContext {
  const serializedMemories: string[] = [];
  let contextLength = CONTEXT_OPEN.length + CONTEXT_CLOSE.length + 1;
  let omittedCount = 0;

  for (const memory of [...memories].sort(compareMemoriesNewestFirst)) {
    if (serializedMemories.length >= MAX_MEMORY_RECORDS) {
      omittedCount += 1;
      continue;
    }

    const content = normalizeExistingMemory(memory);
    if (content === undefined) {
      omittedCount += 1;
      continue;
    }

    const serialized = `  <memory>${escapeXml(content)}</memory>`;
    if (contextLength + 1 + serialized.length > MAX_MEMORY_CONTEXT_CHARACTERS) {
      omittedCount += 1;
      continue;
    }

    serializedMemories.push(serialized);
    contextLength += 1 + serialized.length;
  }

  if (serializedMemories.length === 0) {
    return {
      includedCount: 0,
      omittedCount,
    };
  }

  return {
    text: `${CONTEXT_OPEN}\n${serializedMemories.join("\n")}\n${CONTEXT_CLOSE}`,
    includedCount: serializedMemories.length,
    omittedCount,
  };
}

function normalizeExistingMemory(memory: Memory): string | undefined {
  if (!memory.userId) {
    return undefined;
  }

  try {
    return normalizeMemoryContent(memory.content);
  } catch {
    return undefined;
  }
}

function escapeXml(content: string): string {
  return content
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function compareMemoriesNewestFirst(left: Memory, right: Memory): number {
  const updatedDifference = getTimestamp(right.updatedAt) - getTimestamp(left.updatedAt);
  if (updatedDifference !== 0) {
    return updatedDifference;
  }

  const createdDifference = getTimestamp(right.createdAt) - getTimestamp(left.createdAt);
  if (createdDifference !== 0) {
    return createdDifference;
  }

  return left.id.localeCompare(right.id);
}

function getTimestamp(value: unknown): number {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.getTime() : 0;
  }

  if (typeof value === "string" || typeof value === "number") {
    const timestamp = new Date(value).getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
  }

  return 0;
}
