import { AppError } from "../types/errorTypes.js";

export const personalOAuthProvider = "mcp";
export const userEndpointProvider = "mcp-user-server";

export function isPersonalMcpProvider(provider: string): boolean {
  const normalized = provider.trim().toLowerCase();
  return normalized === personalOAuthProvider || normalized === userEndpointProvider;
}

export function requireGenericProvider(provider: string): void {
  if (typeof provider !== "string" || !provider.trim()) throw new AppError(400, "Choose an integration provider.");
  if (isPersonalMcpProvider(provider)) throw new AppError(403, "Use the personal MCP connection settings.");
}
