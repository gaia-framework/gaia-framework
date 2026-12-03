import type { TokenCredential } from "@azure/core-auth";
import { AzureCliCredential, ManagedIdentityCredential } from "@azure/identity";

/**
 * Event Grid identities are explicit: local operators use their Azure CLI
 * session, while hosted deployments name the managed identity they assigned.
 */
export function createAzureEventGridTokenCredential(
  managedIdentityClientId?: string,
): TokenCredential {
  return managedIdentityClientId
    ? new ManagedIdentityCredential(managedIdentityClientId)
    : new AzureCliCredential();
}
