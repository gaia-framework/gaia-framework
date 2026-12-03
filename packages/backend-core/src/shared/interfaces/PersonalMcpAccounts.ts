import type { CustomMcpInput, CustomMcpSummary } from "./CustomMcpServer.js";
export type AppleMcpProviderReturn = { state: string; issuer: string; code?: string; error?: string };

export interface PersonalMcpAccounts {
  custom?: {
    policy(): { mode: "approved-origins" | "any-public-https"; origins: string[] };
    list(userId: string): Promise<CustomMcpSummary[]>;
    save(userId: string, input: CustomMcpInput): Promise<{ id: string }>;
    remove(userId: string, id: string): Promise<void>;
  };
  list(userId: string): Promise<{ id: string; connected: boolean }[]>;
  start(userId: string, id: string, gaiaClientId?: string, sessionId?: string): Promise<{ authorizationUrl: string; state: string }>;
  finish(userId: string, id: string, state: string, code: string, issuer: string): Promise<void>;
  appleReturn(input: AppleMcpProviderReturn): Promise<string>;
  redeemApple(userId: string, id: string, sessionId: string, state: string, receipt: string): Promise<"connected" | "denied">;
  disconnect(userId: string, id: string): Promise<void>;
}
