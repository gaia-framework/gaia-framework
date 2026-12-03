import { trimTrailingSlashes } from "../../../../shared/utils/trimSlashes.js";
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from "jose";
import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { SharedTypes } from "../../../../shared/di/types.js";
import type {
  GitHubActionsOidcVerifier,
  VerifiedGitHubActionsIdentity,
} from "../../application/ports/GitHubActionsOidcVerifier.js";
import {
  normalizeApprovedGitHubActionsWorkflowRef,
  resolveApprovedGitHubActionsWorkflows,
  type ApprovedGitHubActionsWorkflow,
} from "./GitHubActionsWorkflowApprovalConfig.js";

const issuerJwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

export type GitHubActionsOidcFailureCategory =
  | "configuration_missing"
  | "event_mismatch"
  | "owner_mismatch"
  | "subject_mismatch"
  | "token_validation_failed"
  | "workflow_ref_mismatch"
  | "workflow_sha_mismatch";

export class GitHubActionsOidcVerificationError extends Error {
  constructor(
    readonly category: GitHubActionsOidcFailureCategory,
    readonly safeMetadata: Readonly<Record<string, string>> = Object.freeze({}),
  ) {
    super("GitHub Actions OIDC verification failed");
    this.name = "GitHubActionsOidcVerificationError";
  }
}

@injectable()
export class GitHubActionsOidcVerifierImpl implements GitHubActionsOidcVerifier {
  constructor(@inject(SharedTypes.ConfigService) private readonly config: ConfigService) {}

  async verify(token: string): Promise<VerifiedGitHubActionsIdentity> {
    const issuer = this.config.getOptionalString("codeReview.oidc.issuer")
      ?? "https://token.actions.githubusercontent.com";
    const audience = this.config.getOptionalString("codeReview.oidc.audience")
      ?? "gaia-code-review";
    const clockTolerance = this.config.getOptionalNumber("codeReview.oidc.clockToleranceSeconds") ?? 30;
    try {
      const { payload, protectedHeader } = await jwtVerify(token, resolveIssuerJwks(issuer), {
        issuer,
        audience,
        algorithms: ["RS256"],
        clockTolerance,
        requiredClaims: ["iat", "nbf", "exp", "jti", "sub"],
      });
      if (protectedHeader.alg !== "RS256") {
        throw new GitHubActionsOidcVerificationError("token_validation_failed", {
          providerCode: "unsupported_algorithm",
        });
      }
      const identity = parseGitHubActionsClaims(payload);
      validateApprovedGitHubActionsIdentity(identity, resolveApprovedGitHubActionsWorkflows(this.config));
      return Object.freeze(identity);
    } catch (error) {
      if (error instanceof GitHubActionsOidcVerificationError) throw error;
      throw new GitHubActionsOidcVerificationError("token_validation_failed", {
        providerCode: oidcProviderErrorCode(error),
      });
    }
  }
}

function resolveIssuerJwks(issuer: string): ReturnType<typeof createRemoteJWKSet> {
  const normalizedIssuer = trimTrailingSlashes(issuer);
  const cached = issuerJwks.get(normalizedIssuer);
  if (cached) return cached;
  const jwks = createRemoteJWKSet(resolveGitHubActionsJwksUrl(normalizedIssuer));
  issuerJwks.set(normalizedIssuer, jwks);
  return jwks;
}

export function resolveGitHubActionsJwksUrl(issuer: string): URL {
  const normalizedIssuer = trimTrailingSlashes(issuer);
  const issuerUrl = new URL(normalizedIssuer);
  if (issuerUrl.protocol !== "https:"
    || issuerUrl.username
    || issuerUrl.password
    || issuerUrl.search
    || issuerUrl.hash) {
    throw new Error("GitHub Actions OIDC issuer must be a credential-free HTTPS URL");
  }
  issuerUrl.pathname = `${trimTrailingSlashes(issuerUrl.pathname)}/.well-known/jwks`;
  return issuerUrl;
}

export function parseGitHubActionsClaims(payload: JWTPayload): VerifiedGitHubActionsIdentity {
  const expiration = requiredNumber(payload.exp, "exp");
  return {
    jti: requiredString(payload.jti, "jti"),
    subject: requiredString(payload.sub, "sub"),
    repositoryId: numericString(payload.repository_id, "repository_id"),
    repositoryOwnerId: numericString(payload.repository_owner_id, "repository_owner_id"),
    repository: repositoryName(payload.repository),
    repositoryOwner: requiredString(payload.repository_owner, "repository_owner"),
    eventName: requiredString(payload.event_name, "event_name"),
    workflowRunId: numericString(payload.run_id, "run_id"),
    workflowRunAttempt: positiveInteger(payload.run_attempt, "run_attempt"),
    jobWorkflowRef: requiredString(payload.job_workflow_ref, "job_workflow_ref"),
    jobWorkflowSha: sha(payload.job_workflow_sha, "job_workflow_sha"),
    expiresAt: new Date(expiration * 1_000),
  };
}

export function validateApprovedGitHubActionsIdentity(
  identity: VerifiedGitHubActionsIdentity,
  approvedWorkflows: readonly ApprovedGitHubActionsWorkflow[],
): void {
  if (approvedWorkflows.length === 0) {
    throw new GitHubActionsOidcVerificationError("configuration_missing");
  }
  let normalizedWorkflowRef: string;
  try {
    normalizedWorkflowRef = normalizeApprovedGitHubActionsWorkflowRef(identity.jobWorkflowRef);
  } catch {
    throw new GitHubActionsOidcVerificationError("workflow_ref_mismatch");
  }
  const approved = approvedWorkflows.find(workflow => workflow.ref === normalizedWorkflowRef);
  if (!approved) {
    throw new GitHubActionsOidcVerificationError("workflow_ref_mismatch", {
      actualWorkflowRef: identity.jobWorkflowRef,
      expectedWorkflowRefs: approvedWorkflows.map(workflow => workflow.ref).join(","),
    });
  }
  if (identity.jobWorkflowSha !== approved.sha) {
    throw new GitHubActionsOidcVerificationError("workflow_sha_mismatch", {
      actualWorkflowSha: identity.jobWorkflowSha,
      expectedWorkflowSha: approved.sha,
    });
  }
  if (identity.eventName !== "pull_request_target" && identity.eventName !== "workflow_dispatch") {
    throw new GitHubActionsOidcVerificationError("event_mismatch", {
      actualEvent: identity.eventName,
      expectedEvent: "pull_request_target,workflow_dispatch",
    });
  }
  const expectedSubjectPrefixes = githubRepositorySubjectPrefixes(identity);
  if (!expectedSubjectPrefixes.some((prefix) => identity.subject.startsWith(prefix))) {
    throw new GitHubActionsOidcVerificationError("subject_mismatch");
  }
  const [repositoryOwner] = identity.repository.split("/", 1);
  if (repositoryOwner.toLowerCase() !== identity.repositoryOwner.toLowerCase()) {
    throw new GitHubActionsOidcVerificationError("owner_mismatch");
  }
}

function githubRepositorySubjectPrefixes(identity: VerifiedGitHubActionsIdentity): readonly string[] {
  const [owner, repository] = identity.repository.split("/");
  return Object.freeze([
    `repo:${owner}/${repository}:`,
    `repo:${owner}@${identity.repositoryOwnerId}/${repository}@${identity.repositoryId}:`,
  ]);
}

function oidcProviderErrorCode(error: unknown): string {
  if (typeof error !== "object" || error === null || !("code" in error)) return "unknown";
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" && /^[A-Z0-9_]{1,64}$/.test(code) ? code : "unknown";
}

function requiredString(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim() || value.length > 512) {
    throw new Error(`GitHub OIDC claim ${name} is invalid`);
  }
  return value;
}

function numericString(value: unknown, name: string): string {
  const result = requiredString(value, name);
  if (!/^\d+$/.test(result)) throw new Error(`GitHub OIDC claim ${name} is invalid`);
  return result;
}

function requiredNumber(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`GitHub OIDC claim ${name} is invalid`);
  }
  return value;
}

function positiveInteger(value: unknown, name: string): number {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  return requiredNumber(value, name);
}

function repositoryName(value: unknown): string {
  const repository = requiredString(value, "repository");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) {
    throw new Error("GitHub OIDC repository claim is invalid");
  }
  return repository;
}

function sha(value: unknown, name: string): string {
  const result = requiredString(value, name);
  if (!/^[a-f0-9]{40}$/i.test(result)) throw new Error(`GitHub OIDC claim ${name} is invalid`);
  return result.toLowerCase();
}
