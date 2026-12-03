import { z } from "zod";

export const personalMcpId = z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/);
export const personalMcpCallback = z.object({
  state: z.string().regex(/^mcp-[a-f0-9-]{36}$/),
  code: z.string().min(1).max(8192),
  issuer: z.string().check(z.url()),
}).strict();

export const appleMcpReceipt = z.object({
  state: personalMcpCallback.shape.state, receipt: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
}).strict();

export const appleMcpProviderReturn = z.union([
  z.object({ state: personalMcpCallback.shape.state, code: personalMcpCallback.shape.code, iss: personalMcpCallback.shape.issuer,
    error: z.never().optional() }),
  z.object({ state: personalMcpCallback.shape.state, error: z.string().min(1).max(256), iss: personalMcpCallback.shape.issuer,
    code: z.never().optional() }),
]);
