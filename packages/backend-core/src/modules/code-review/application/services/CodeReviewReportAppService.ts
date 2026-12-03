import { inject, injectable } from "inversify";
import type { CodeReviewReport } from "../../domain/models/CodeReview.js";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";
import { CODE_REVIEW_REPORT_VERSION } from "../../domain/models/CodeReviewResult.js";
import type { CodeReviewRepository } from "../../domain/ports/CodeReviewRepository.js";
import type {
  CodeReviewReportGenerator,
  CodeReviewReportSource,
} from "../ports/CodeReviewReportGenerator.js";
import { CodeReviewApplicationTypes } from "../di/types.js";

const MAXIMUM_REPORT_REDUCTION_ROUNDS = 64;
const MAXIMUM_REPORT_GENERATOR_CALLS = 64;

@injectable()
export class CodeReviewReportAppService {
  constructor(
    @inject(CodeReviewApplicationTypes.CodeReviewRepository)
    private readonly repository: CodeReviewRepository,
    @inject(CodeReviewApplicationTypes.CodeReviewReportGenerator)
    private readonly generator: CodeReviewReportGenerator,
  ) {}

  async resolve(input: {
    reviewId: string;
    reviewLeaseToken: string;
    serviceUserId: string;
    model: string;
    maximumAttempts: number;
    maximumOutputTokens: number;
    maximumInputTokens: number;
    abortSignal?: AbortSignal;
  }): Promise<CodeReviewReport> {
    const persisted = await this.repository.getReport(input.reviewId);
    if (persisted) return persisted;
    const units = await this.repository.listWorkUnits(input.reviewId);
    let sources: readonly CodeReviewReportSource[] = units.map(unit => {
      if (!unit.summary) throw new CodeReviewValidationError("Completed review unit is missing its summary");
      return unit.summary;
    });
    if (sources.length === 0) return this.saveEmptyReport(input.reviewId, input.reviewLeaseToken);
    let generated: Omit<CodeReviewReport, "generatedAt"> | undefined;
    let generatorCalls = 0;
    const maximumReductionRounds = MAXIMUM_REPORT_REDUCTION_ROUNDS;
    for (let round = 0; round < maximumReductionRounds; round += 1) {
      const batches = batchSources(sources, input.maximumInputTokens, input.model, this.generator);
      if (generatorCalls + batches.length > MAXIMUM_REPORT_GENERATOR_CALLS) {
        throw new CodeReviewValidationError("Code-review report exceeded its synthesis-call budget");
      }
      const reduced: CodeReviewReportSource[] = [];
      for (const batch of batches) {
        throwIfAborted(input.abortSignal);
        generatorCalls += 1;
        reduced.push(await this.generator.generate({
          serviceUserId: input.serviceUserId,
          model: input.model,
          sources: batch,
          maximumAttempts: input.maximumAttempts,
          maximumOutputTokens: input.maximumOutputTokens,
          abortSignal: input.abortSignal,
        }));
      }
      if (reduced.length === 1) {
        generated = reduced[0] as Omit<CodeReviewReport, "generatedAt">;
        break;
      }
      if (reduced.length >= sources.length
        && estimateSourceTokens(reduced, input.model, this.generator)
          >= estimateSourceTokens(sources, input.model, this.generator)) {
        throw new CodeReviewValidationError("Code-review report cannot fit its configured synthesis budget");
      }
      sources = Object.freeze(reduced);
    }
    if (!generated) {
      throw new CodeReviewValidationError("Code-review report cannot fit its configured synthesis budget");
    }
    return this.repository.saveReportIfAbsent(input.reviewId, input.reviewLeaseToken, Object.freeze({
      ...generated,
      generatedAt: new Date(),
    }));
  }

  private saveEmptyReport(reviewId: string, reviewLeaseToken: string): Promise<CodeReviewReport> {
    return this.repository.saveReportIfAbsent(reviewId, reviewLeaseToken, Object.freeze({
      overview: "This pull request contains no eligible text source for GAIA to review.",
      changes: Object.freeze([
        "No eligible changed source files were available.",
        "Policy-excluded files were not sent to the review model.",
        "No actionable source findings were generated.",
      ]),
      version: CODE_REVIEW_REPORT_VERSION,
      generatedAt: new Date(),
    }));
  }
}

function estimateSourceTokens(
  sources: readonly CodeReviewReportSource[],
  model: string,
  generator: CodeReviewReportGenerator,
): number {
  return sources.reduce(
    (total, source) => total + generator.estimateInputTokens([source], model),
    0,
  );
}

function batchSources(
  sources: readonly CodeReviewReportSource[],
  maximumTokens: number,
  model: string,
  generator: CodeReviewReportGenerator,
): readonly (readonly CodeReviewReportSource[])[] {
  const batches: CodeReviewReportSource[][] = [];
  let current: CodeReviewReportSource[] = [];
  for (const source of sources) {
    if (generator.estimateInputTokens([source], model) > maximumTokens) {
      throw new CodeReviewValidationError("A code-review report source exceeds the synthesis budget");
    }
    const candidate = [...current, source];
    if (current.length > 0 && generator.estimateInputTokens(candidate, model) > maximumTokens) {
      batches.push(current);
      current = [];
    }
    current.push(source);
  }
  if (current.length > 0) batches.push(current);
  return Object.freeze(batches.map(batch => Object.freeze(batch)));
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason ?? new Error("Code review was cancelled");
}
