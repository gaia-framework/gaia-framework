import { createHash, randomBytes } from "node:crypto";
import type { OAuthTempState } from "../../../../shared/domain/models/OAuthTempState.js";
import type { OAuthTempStateStore } from "../../../../shared/interfaces/OauthTokenStore.js";
import type { AppleMcpProviderReturn } from "../../../../shared/interfaces/PersonalMcpAccounts.js";
import { z } from "zod";
import { encrypt, decrypt } from "../../../../shared/utils/crypto.js";
import { AppError } from "../../../../shared/types/errorTypes.js";

const invalid = () => new AppError(400, "Invalid or expired MCP authorization.");
const receiptLifetimeMs = 120_000;
const receiptKey = (value: string) => "mcp-receipt-" + createHash("sha256").update(value).digest("hex");

const sealed = z.object({ iv: z.string(), content: z.string(), tag: z.string() });

export async function receiveAppleMcpConsent(store: OAuthTempStateStore, input: AppleMcpProviderReturn, key: Buffer) {
  const pending = await store.getTempState(input.state);
  const binding = pending?.continuation;
  if (!binding?.appleSessionId || (!input.issuer || input.issuer !== binding.issuer)) throw invalid();
  const { sealedVerifier, ...context } = binding;
  if (!sealed.safeParse(sealedVerifier).success) throw invalid();
  const exchange = input.code
    ? { sealedVerifier, sealedCode: encrypt(input.code, key) }
    : { denied: input.error === "access_denied" };
  const current = await store.consumeTempState(input.state);
  if (!current) throw invalid();
  const receipt = randomBytes(32).toString("base64url");
  await store.createTempState(current.userId, receiptKey(receipt), {
    expiresAt: Math.min(current.expiresAt, Date.now() + receiptLifetimeMs),
    continuation: { ...context, startState: input.state, ...exchange },
  });
  return receipt;
}

export async function consumeAppleMcpReceipt(store: OAuthTempStateStore, userId: string, accountId: string,
  sessionId: string, state: string, receipt: string, encryptionKey: Buffer): Promise<OAuthTempState> {
  const key = receiptKey(receipt);
  const pending = await store.getTempState(key);
  const binding = pending?.continuation;
  if (!sessionId || pending?.userId !== userId || !binding || binding.accountId !== accountId ||
      binding.appleSessionId !== sessionId || binding.startState !== state) throw invalid();
  const current = await store.consumeTempState(key);
  if (!current?.continuation) throw invalid();
  if (current.continuation.denied === true) return current;
  const { sealedCode, sealedVerifier } = current.continuation;
  try {
    return {
      ...current,
      codeVerifier: decrypt(sealed.parse(sealedVerifier), encryptionKey),
      continuation: { ...current.continuation, code: decrypt(sealed.parse(sealedCode), encryptionKey) },
    };
  } catch { throw invalid(); }
}
