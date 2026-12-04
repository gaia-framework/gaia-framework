import type { ConfigService } from "@gaia-framework/config";

export interface ApprovedGitHubActionsWorkflow {
  readonly ref: string;
  readonly sha: string;
}

interface ConfiguredWorkflow {
  readonly ref?: unknown;
  readonly sha?: unknown;
}

const WORKFLOW_REF_PATTERN = /^[\w.-]+\/[\w.-]+\/\.github\/workflows\/[\w.-]+\.ya?ml@([a-f0-9]{40})$/i;

export function resolveApprovedGitHubActionsWorkflows(
  config: ConfigService,
): readonly ApprovedGitHubActionsWorkflow[] {
  const configured = config.getOptional<unknown>("codeReview.oidc.approvedWorkflows");
  if (configured !== undefined && !Array.isArray(configured)) {
    throw new Error("Code review approved workflows must be an array");
  }
  const entries = configured
    ? configured.flatMap((value, index) => {
      const parsed = parseConfiguredWorkflow(value, index);
      return parsed ? [parsed] : [];
    })
    : [];
  const legacy = parseOptionalWorkflow(
    config.getOptionalString("codeReview.oidc.approvedWorkflowRef"),
    config.getOptionalString("codeReview.oidc.approvedWorkflowSha"),
    "legacy approved workflow",
  );
  if (legacy) entries.push(legacy);

  const unique = new Map<string, ApprovedGitHubActionsWorkflow>();
  for (const entry of entries) {
    const workflowIdentity = resolveWorkflowIdentity(entry.ref);
    const existing = unique.get(workflowIdentity);
    if (existing) {
      if (existing.sha !== entry.sha) {
        throw new Error(`Code review workflow ${workflowIdentity} is configured with multiple SHAs`);
      }
      continue;
    }
    unique.set(workflowIdentity, entry);
  }
  return Object.freeze([...unique.values()]);
}

function resolveWorkflowIdentity(ref: string): string {
  const withoutSha = ref.slice(0, ref.lastIndexOf("@"));
  const [owner, repository, ...workflowPath] = withoutSha.split("/");
  return `${owner.toLocaleLowerCase("en-US")}/${repository.toLocaleLowerCase("en-US")}/${workflowPath.join("/")}`;
}

function parseConfiguredWorkflow(value: unknown, index: number): ApprovedGitHubActionsWorkflow | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Code review approved workflow ${index + 1} must be an object`);
  }
  const workflow = value as ConfiguredWorkflow;
  if (typeof workflow.ref !== "string" || (workflow.sha !== undefined && typeof workflow.sha !== "string")) {
    throw new Error(`Code review approved workflow ${index + 1} requires a string ref and an optional string sha`);
  }
  return parseOptionalWorkflow(workflow.ref, workflow.sha, `approved workflow ${index + 1}`);
}

function parseOptionalWorkflow(
  rawRef: unknown,
  rawSha: unknown,
  label: string,
): ApprovedGitHubActionsWorkflow | undefined {
  const ref = typeof rawRef === "string" ? rawRef.trim() : "";
  const explicitSha = typeof rawSha === "string" ? rawSha.trim().toLowerCase() : "";
  if (!ref && !explicitSha) return undefined;
  if (!ref) throw new Error(`Code review ${label} requires a ref when sha is set`);
  const match = WORKFLOW_REF_PATTERN.exec(ref);
  if (!match) throw new Error(`Code review ${label} ref must pin a reusable workflow to a 40-character SHA`);
  const sha = match[1].toLowerCase();
  if (explicitSha && explicitSha !== sha) {
    throw new Error(`Code review ${label} ref and sha must pin the same commit`);
  }
  return Object.freeze({ ref: normalizeApprovedGitHubActionsWorkflowRef(ref), sha });
}

export function normalizeApprovedGitHubActionsWorkflowRef(ref: string): string {
  const match = WORKFLOW_REF_PATTERN.exec(ref);
  if (!match) throw new Error("GitHub Actions workflow ref is invalid");
  const withoutSha = ref.slice(0, ref.lastIndexOf("@"));
  const [owner, repository, ...workflowPath] = withoutSha.split("/");
  return `${owner.toLocaleLowerCase("en-US")}/${repository.toLocaleLowerCase("en-US")}`
    + `/${workflowPath.join("/")}@${match[1].toLowerCase()}`;
}
