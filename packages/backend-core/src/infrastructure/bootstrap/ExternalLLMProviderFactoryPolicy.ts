import type { LLMProviderFactoryRegistration } from "../../core/domain/ports/ai/llm/LLMProviderFactory.js";

export function assertExternalProviderContinuationKey(value: string): void {
  if (!/^[a-fA-F0-9]{64}$/.test(value)) {
    throw new Error(
      "Approval-aware external LLM providers require a 64-character hexadecimal continuation encryption key.",
    );
  }
}

export function validateExternalProviderFactoryRegistration(
  registration: LLMProviderFactoryRegistration,
  existingIdentifiers: ReadonlySet<string>,
): void {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(registration.id)) {
    throw new Error(`Invalid external LLM provider id "${registration.id}".`);
  }
  if (existingIdentifiers.has(registration.id)) {
    throw new Error(`LLMProvider conflict: A provider with id "${registration.id}" is already registered.`);
  }
  if (!Number.isSafeInteger(registration.toolApprovals.continuationCodec.version)
    || registration.toolApprovals.continuationCodec.version < 1) {
    throw new Error(`LLM provider factory "${registration.id}" has an invalid continuation codec version.`);
  }
}
