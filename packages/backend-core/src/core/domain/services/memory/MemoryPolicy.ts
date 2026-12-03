import type { ContextScope } from '../../models/projects/ContextScope.js';
import { createHash } from "node:crypto";

export const MAX_MEMORY_CONTENT_CHARACTERS = 4_096;
export const MAX_MEMORY_CONTEXT_CHARACTERS = 32_768;
export const MAX_MEMORY_RECORDS = 100;
export const MAX_MEMORY_SEARCH_QUERY_CHARACTERS = 512;
export const DEFAULT_MEMORY_SEARCH_RESULTS = 8;
export const MAX_MEMORY_SEARCH_RESULTS = 20;

export function requiresPersonalMemoryApproval(args: unknown, scope?: ContextScope): boolean {
  return scope?.mode === 'project-only' && typeof args === 'object' && args !== null
    && 'destination' in args && args.destination === 'personal';
}

export class InvalidMemoryContentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidMemoryContentError";
  }
}

export function containsInvalidMemoryControlCharacters(content: string): boolean {
  for (const character of content) {
    const codePoint = character.codePointAt(0);
    if (
      codePoint !== undefined
      && codePoint <= 0x1f
      && codePoint !== 0x09
      && codePoint !== 0x0a
      && codePoint !== 0x0d
    ) {
      return true;
    }
  }

  return false;
}

export function normalizeMemoryContent(content: string): string {
  const normalized = content
    .normalize("NFC")
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .trim();

  if (normalized.length === 0) {
    throw new InvalidMemoryContentError("Memory content cannot be blank");
  }

  if (normalized.length > MAX_MEMORY_CONTENT_CHARACTERS) {
    throw new InvalidMemoryContentError(
      `Memory content cannot exceed ${MAX_MEMORY_CONTENT_CHARACTERS} characters`,
    );
  }

  if (containsInvalidMemoryControlCharacters(normalized)) {
    throw new InvalidMemoryContentError("Memory content contains unsupported control characters");
  }

  return normalized;
}

export function computeMemoryContentHash(content: string): string {
  return createHash("sha256").update(normalizeMemoryContent(content), "utf8").digest("hex");
}

export function normalizeMemorySearchQuery(
  query: string,
  maxCharacters: number = MAX_MEMORY_SEARCH_QUERY_CHARACTERS,
): string {
  const normalized = query
    .normalize("NFC")
    .replaceAll("\r\n", "\n")
    .replaceAll("\r", "\n")
    .trim();

  if (normalized.length === 0) {
    throw new InvalidMemoryContentError("Memory search query cannot be blank");
  }

  if (normalized.length > maxCharacters) {
    throw new InvalidMemoryContentError(
      `Memory search query cannot exceed ${maxCharacters} characters`,
    );
  }

  if (containsInvalidMemoryControlCharacters(normalized)) {
    throw new InvalidMemoryContentError("Memory search query contains unsupported control characters");
  }

  return normalized;
}
