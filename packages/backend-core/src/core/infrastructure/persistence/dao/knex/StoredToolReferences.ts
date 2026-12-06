import type { ToolReference } from "../../../../domain/models/tools/ToolReference.js";

/** SQLite returns JSON text and PostgreSQL returns decoded json/jsonb values. */
export function decodeStoredToolReferences(value: unknown, owner: "Conversation" | "Assistant"): ToolReference[] | null {
  const decoded: unknown = typeof value === "string" ? JSON.parse(value) : value;
  if (decoded == null) return null;

  if (!Array.isArray(decoded) || decoded.some(tool => !tool || typeof tool !== "object"
      || typeof tool.name !== "string" || !tool.name.trim())) {
    throw new Error(`Invalid stored ${owner} tool configuration`);
  }

  return decoded.map(tool => ({ name: tool.name }));
}
