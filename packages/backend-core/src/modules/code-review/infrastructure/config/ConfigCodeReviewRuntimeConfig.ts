import { inject, injectable } from "inversify";
import { ConfigService } from "@gaia-framework/config";
import { SharedTypes } from "../../../../shared/di/types.js";
import type {
  CodeReviewRuntimeConfig,
  CodeReviewWorkerConfig,
} from "../../application/ports/CodeReviewRuntimeConfig.js";
import {
  assertValidCodeReviewPolicy,
  type CodeReviewPolicy,
} from "../../domain/models/CodeReviewPolicy.js";
import { DEFAULT_CODE_REVIEW_GENERATED_PATH_PATTERNS } from "../../domain/services/CodeReviewSourcePolicy.js";

@injectable()
export class ConfigCodeReviewRuntimeConfig implements CodeReviewRuntimeConfig {
  constructor(@inject(SharedTypes.ConfigService) private readonly config: ConfigService) {}

  isEnabled(): boolean {
    return this.config.getOptionalBoolean("codeReview.enabled") ?? false;
  }

  appProfile(): string {
    return this.config.getOptionalString("codeReview.appProfile")?.trim() || "codeReview";
  }

  defaultPolicy(): CodeReviewPolicy {
    const policy: CodeReviewPolicy = Object.freeze({
      version: 2,
      mode: this.config.getOptional<CodeReviewPolicy["mode"]>("codeReview.defaults.mode") ?? "advisory",
      model: this.config.getOptionalString("codeReview.defaults.model") ?? "openai/gpt-6-astra",
      evidenceMode: this.config.getOptional<CodeReviewPolicy["evidenceMode"]>("codeReview.defaults.evidenceMode") ?? "refetch",
      verifier: this.config.getOptional<CodeReviewPolicy["verifier"]>("codeReview.defaults.verifier") ?? "required-for-blocking",
      limits: Object.freeze({
        maximumChangedFiles: integer(this.config.getOptionalNumber("codeReview.limits.maximumChangedFiles"), 500),
        maximumFileBytes: integer(this.config.getOptionalNumber("codeReview.limits.maximumFileBytes"), 1_048_576),
        maximumFetchedSourceBytes: integer(this.config.getOptionalNumber("codeReview.limits.maximumFetchedSourceBytes"), 52_428_800),
        maximumChangedLines: integer(this.config.getOptionalNumber("codeReview.limits.maximumChangedLines"), 100_000),
        maximumEvidenceTokensPerWorkUnit: integer(
          this.config.getOptionalNumber("codeReview.limits.maximumEvidenceTokensPerWorkUnit"),
          32_000,
        ),
        maximumFilesPerWorkUnit: integer(this.config.getOptionalNumber("codeReview.limits.maximumFilesPerWorkUnit"), 20),
        maximumAgentAttempts: integer(this.config.getOptionalNumber("codeReview.limits.maximumAgentAttempts"), 2),
        maximumAgentOutputTokens: integer(
          this.config.getOptionalNumber("codeReview.limits.maximumAgentOutputTokens"),
          16_384,
        ),
        maximumFindings: integer(this.config.getOptionalNumber("codeReview.limits.maximumFindings"), 100),
        maximumInlineComments: integer(this.config.getOptionalNumber("codeReview.limits.maximumInlineComments"), 50),
        maximumRepositoryInstructionBytes: integer(
          this.config.getOptionalNumber("codeReview.limits.maximumRepositoryInstructionBytes"),
          65_536,
        ),
        maximumRepositoryInstructionTotalBytes: integer(
          this.config.getOptionalNumber("codeReview.limits.maximumRepositoryInstructionTotalBytes"),
          262_144,
        ),
        maximumRepositoryInstructionDepth: integer(
          this.config.getOptionalNumber("codeReview.limits.maximumRepositoryInstructionDepth"),
          32,
        ),
        maximumRepositoryInstructionCandidates: integer(
          this.config.getOptionalNumber("codeReview.limits.maximumRepositoryInstructionCandidates"),
          512,
        ),
        maximumReportInputTokens: integer(
          this.config.getOptionalNumber("codeReview.limits.maximumReportInputTokens"),
          24_000,
        ),
        maximumReviewBodyCharacters: integer(
          this.config.getOptionalNumber("codeReview.limits.maximumReviewBodyCharacters"),
          60_000,
        ),
        maximumSuggestionLines: integer(
          this.config.getOptionalNumber("codeReview.limits.maximumSuggestionLines"),
          20,
        ),
        maximumSuggestionBytes: integer(
          this.config.getOptionalNumber("codeReview.limits.maximumSuggestionBytes"),
          8_192,
        ),
      }),
      generatedPathPatterns: DEFAULT_CODE_REVIEW_GENERATED_PATH_PATTERNS,
    });
    assertValidCodeReviewPolicy(policy);
    return policy;
  }

  worker(): CodeReviewWorkerConfig {
    return Object.freeze({
      hostMode: this.config.getOptional<CodeReviewWorkerConfig["hostMode"]>("codeReview.worker.hostMode") ?? "inline",
      pollIntervalMs: integer(this.config.getOptionalNumber("codeReview.worker.pollIntervalMs"), 2_000),
      leaseDurationMs: integer(this.config.getOptionalNumber("codeReview.worker.leaseDurationMs"), 120_000),
      maxAttempts: integer(this.config.getOptionalNumber("codeReview.worker.maxAttempts"), 5),
      batchSize: integer(this.config.getOptionalNumber("codeReview.worker.batchSize"), 5),
    });
  }

  isPublicationDryRun(): boolean {
    return this.config.getOptionalBoolean("codeReview.publication.dryRun") ?? false;
  }

  failAfterCheckCreation(): boolean {
    return this.config.getOptionalBoolean("codeReview.testing.failAfterCheckCreation") ?? false;
  }

  failAfterReviewCreation(): boolean {
    return this.config.getOptionalBoolean("codeReview.testing.failAfterReviewCreation") ?? false;
  }

  assertSafeTestingConfiguration(): void {
    const failAfterCheck = this.failAfterCheckCreation();
    const failAfterReview = this.failAfterReviewCreation();
    if ((failAfterCheck || failAfterReview) && this.config.getOptionalString("nodeEnv") !== "test") {
      throw new Error("Code-review recovery failpoints are allowed only in test environments");
    }
  }
}

function integer(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
