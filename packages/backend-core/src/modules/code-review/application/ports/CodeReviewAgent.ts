import type { ProposedCodeReviewFinding } from "../../domain/models/CodeReviewFinding.js";
import type { CodeReviewEvidenceFile } from "../../domain/models/CodeReviewEvidence.js";
import type {
  CodeReviewSemanticValidationCode,
} from "../../domain/errors/CodeReviewSemanticValidationError.js";

export type { CodeReviewEvidenceFile } from "../../domain/models/CodeReviewEvidence.js";

export interface CodeReviewAgentInput {
  readonly pullRequestTitle: string;
  readonly pullRequestBody: string;
  /** Complete changed-path manifest; source evidence remains bounded to files. */
  readonly changedFilePaths: readonly string[];
  readonly files: readonly CodeReviewEvidenceFile[];
}

export interface CodeReviewAgentRequest extends CodeReviewAgentInput {
  readonly serviceUserId: string;
  readonly model: string;
  readonly maximumAttempts: number;
  readonly maximumOutputTokens: number;
  readonly abortSignal?: AbortSignal;
}

export interface CodeReviewWorkUnitResult {
  readonly files: readonly { readonly path: string; readonly summary: string }[];
  readonly findings: readonly ProposedCodeReviewFinding[];
  readonly unitOverview: string;
  readonly unitChanges: readonly string[];
}

export type CodeReviewAgentOutputFailureCategory = "json" | "schema" | "semantic";

export class CodeReviewAgentOutputError extends Error {
  readonly code = "code_review_agent_output_invalid";

  constructor(
    readonly category: CodeReviewAgentOutputFailureCategory,
    cause?: unknown,
    readonly semanticValidationCode: CodeReviewSemanticValidationCode = "unspecified",
  ) {
    super("Code-review agent returned invalid structured output", { cause });
    this.name = "CodeReviewAgentOutputError";
  }
}

export interface CodeReviewAgent {
  estimateReviewInputTokens(input: CodeReviewAgentInput, model: string): number;
  review(request: CodeReviewAgentRequest): Promise<CodeReviewWorkUnitResult>;
  verify(request: CodeReviewAgentRequest, finding: ProposedCodeReviewFinding): Promise<boolean>;
}
