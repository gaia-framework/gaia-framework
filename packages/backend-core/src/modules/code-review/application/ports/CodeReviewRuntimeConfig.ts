import type { CodeReviewPolicy } from "../../domain/models/CodeReviewPolicy.js";

export interface CodeReviewWorkerConfig {
  readonly hostMode: "inline" | "dedicated-worker" | "disabled";
  readonly pollIntervalMs: number;
  readonly leaseDurationMs: number;
  readonly maxAttempts: number;
  readonly batchSize: number;
}

export interface CodeReviewRuntimeConfig {
  isEnabled(): boolean;
  appProfile(): string;
  defaultPolicy(): CodeReviewPolicy;
  worker(): CodeReviewWorkerConfig;
  isPublicationDryRun(): boolean;
  failAfterCheckCreation(): boolean;
  failAfterReviewCreation(): boolean;
  assertSafeTestingConfiguration(): void;
}
