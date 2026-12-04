import type { ConfigService } from "@gaia-framework/config";

export interface ApprovedGitHubActionsWorkflow {
  readonly ref: string;
  readonly sha: string;
}

const WORKFLOW_REF_PATTERN = /^[\w.-]+\/[\w.-]+\/\.github\/workflows\/[\w.-]+\.ya?ml@([a-f0-9]{40})$/i;

export function resolveApprovedGitHubActionsWorkflows(
  config: ConfigService,
): readonly ApprovedGitHubActionsWorkflow[] {
  const configured = config.getOptional<unknown>("codeReview.oidc.approvedWorkflows");
  if (configured === undefined) return Object.freeze([]);
  if (!Array.isArray(configured)) {
    throw new Error("Code review approved workflows must be an array");
  }
  const unique = new Map<string, ApprovedGitHubActionsWorkflow>();
  const entries: readonly unknown[] = configured;
  for (const [index, value] of entries.entries()) {
    if (typeof value !== "object" || value === null || !("ref" in value) ||
        typeof value.ref !== "string" || Object.keys(value).some(key => key !== "ref")) {
      throw new Error(`Code review approved workflow ${index + 1} must contain only a string ref`);
    }
    const configuredRef = value.ref.trim();
    if (!configuredRef) continue;
    const ref = normalizeApprovedGitHubActionsWorkflowRef(configuredRef);
    const [workflowIdentity, sha] = ref.split("@");
    const existing = unique.get(workflowIdentity);
    if (existing) {
      if (existing.sha !== sha) {
        throw new Error(`Code review workflow ${workflowIdentity} is configured with multiple SHAs`);
      }
      continue;
    }
    unique.set(workflowIdentity, Object.freeze({ ref, sha }));
  }
  return Object.freeze([...unique.values()]);
}

export function normalizeApprovedGitHubActionsWorkflowRef(ref: string): string {
  const match = WORKFLOW_REF_PATTERN.exec(ref);
  if (!match) throw new Error("GitHub Actions workflow ref must pin a reusable workflow to a 40-character commit SHA");
  const withoutSha = ref.slice(0, ref.lastIndexOf("@"));
  const [owner, repository, ...workflowPath] = withoutSha.split("/");
  return `${owner.toLocaleLowerCase("en-US")}/${repository.toLocaleLowerCase("en-US")}`
    + `/${workflowPath.join("/")}@${match[1].toLowerCase()}`;
}
