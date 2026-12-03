import type { CodeReviewReport } from "../../domain/models/CodeReview.js";

export interface CodeReviewReportSource {
  readonly overview: string;
  readonly changes: readonly string[];
}

export interface CodeReviewReportGenerationRequest {
  readonly serviceUserId: string;
  readonly model: string;
  readonly sources: readonly CodeReviewReportSource[];
  readonly maximumAttempts: number;
  readonly maximumOutputTokens: number;
  readonly abortSignal?: AbortSignal;
}

export interface CodeReviewReportGenerator {
  estimateInputTokens(sources: readonly CodeReviewReportSource[], model: string): number;
  generate(request: CodeReviewReportGenerationRequest): Promise<Omit<CodeReviewReport, "generatedAt">>;
}
