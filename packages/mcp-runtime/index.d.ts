import type { Client } from "@modelcontextprotocol/client";
export interface RemoteEndpoint { type: "http"; url: string; headers?: Record<string, string> }
export interface McpOperations {
  listTools(params?: { cursor?: string }): ReturnType<Client["listTools"]>;
  callTool(params: { name: string; arguments?: Record<string, unknown> }): ReturnType<Client["callTool"]>;
}
export type Operation = { method: "list"; cursor?: string } | { method: "call"; name: string; arguments: Record<string, unknown> };
export function isMcpUnauthorized(error: unknown): boolean;
export function connectRemote(id: string, endpoint: RemoteEndpoint, privateOrigins?: string[]): Promise<McpOperations & { close(): Promise<void>; closePersonalSession(): Promise<void> }>;
export type EndpointPolicy = { mode: "approved-origins" | "any-public-https"; origins: string[] };
export function publicEndpointAllowed(url: string, policy: EndpointPolicy): boolean;
export function verifyPublicHost(url: string): Promise<void>;
export function validateEndpoint(url: string, privateOrigins?: string[]): URL;
export function scopedFetch(url: string, privateOrigins?: string[]): typeof fetch;
export type GatewayRequest = { owner: string; connection: string; operation: Operation } & (
  | { custom: false; endpoint: RemoteEndpoint; enabledTools?: string[] }
  | { custom: true; endpoint: Omit<RemoteEndpoint, "headers"> & { headers?: { Authorization?: string } }; enabledTools: string[] }
);
export const gatewayRequest: import("zod").ZodType<GatewayRequest>;
export function gatewaySchemas(): Record<"request" | "list" | "call", Record<string, unknown>>;
export function executeRemote(request: GatewayRequest, privateOrigins?: string[]): ReturnType<McpOperations["listTools"]> | ReturnType<McpOperations["callTool"]>;
export const maxBytes: number;
