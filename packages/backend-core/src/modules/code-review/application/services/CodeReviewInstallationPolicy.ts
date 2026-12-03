export interface CodeReviewInstallationPermissionSet {
  readonly permissions: Readonly<Record<string, string>>;
}

const REQUIRED_PERMISSIONS = Object.freeze({
  metadata: "read",
  contents: "read",
  pull_requests: "write",
  checks: "write",
} as const);

export function assertCodeReviewInstallationPermissions(
  installation: CodeReviewInstallationPermissionSet,
): void {
  for (const [permission, requiredLevel] of Object.entries(REQUIRED_PERMISSIONS)) {
    const actualLevel = installation.permissions[permission];
    if (!satisfiesPermission(actualLevel, requiredLevel)) {
      throw new CodeReviewValidationError(
        `GitHub App installation lacks required ${permission}:${requiredLevel} permission`,
      );
    }
  }
}

function satisfiesPermission(actual: string | undefined, required: "read" | "write"): boolean {
  if (required === "read") return actual === "read" || actual === "write";
  return actual === "write";
}
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";
