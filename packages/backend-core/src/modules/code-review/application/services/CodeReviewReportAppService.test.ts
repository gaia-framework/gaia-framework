import { expect } from "chai";
import type { CodeReviewRepository } from "../../domain/ports/CodeReviewRepository.js";
import type { CodeReviewReportGenerator } from "../ports/CodeReviewReportGenerator.js";
import { CodeReviewReportAppService } from "./CodeReviewReportAppService.js";

describe("CodeReviewReportAppService", () => {
  it("reuses a persisted report without another model call", async () => {
    let calls = 0;
    const report = {
      overview: "Persisted overview.",
      changes: Object.freeze(["One.", "Two.", "Three."]),
      version: 1,
      generatedAt: new Date(),
    };
    const repository = { async getReport() { return report; } } as unknown as CodeReviewRepository;
    const generator = {
      estimateInputTokens() { return 1; },
      async generate() { calls += 1; return report; },
    } as CodeReviewReportGenerator;
    const result = await new CodeReviewReportAppService(repository, generator).resolve({
      reviewId: "review",
      reviewLeaseToken: "lease",
      serviceUserId: "service",
      model: "openai/test",
      maximumAttempts: 2,
      maximumOutputTokens: 4_000,
      maximumInputTokens: 24_000,
    });
    expect(result).to.equal(report);
    expect(calls).to.equal(0);
  });

  it("accepts same-count report compression when it makes token progress", async () => {
    const sources = [
      { overview: "A".repeat(60), changes: ["First change"], version: 1 },
      { overview: "B".repeat(60), changes: ["Second change"], version: 1 },
    ];
    let calls = 0;
    const repository = {
      async getReport() { return undefined; },
      async listWorkUnits() {
        return sources.map((summary, index) => ({ id: `unit-${index}`, summary }));
      },
      async saveReportIfAbsent(_reviewId: string, _leaseToken: string, value: unknown) { return value; },
    } as unknown as CodeReviewRepository;
    const generator = {
      estimateInputTokens(input: readonly { overview: string }[]) {
        return input.reduce((total, source) => total + source.overview.length, 0);
      },
      async generate(input: { sources: readonly { overview: string }[] }) {
        calls += 1;
        if (input.sources.length === 1) {
          return { overview: input.sources[0].overview.slice(0, 20), changes: ["Compressed"], version: 1 };
        }
        return { overview: "Combined report", changes: ["Combined"], version: 1 };
      },
    } as CodeReviewReportGenerator;

    const result = await new CodeReviewReportAppService(repository, generator).resolve({
      reviewId: "review",
      reviewLeaseToken: "lease",
      serviceUserId: "service",
      model: "openai/test",
      maximumAttempts: 2,
      maximumOutputTokens: 4_000,
      maximumInputTokens: 100,
    });

    expect(result.overview).to.equal("Combined report");
    expect(calls).to.equal(3);
  });

  it("fails closed when progressive compression exceeds the model-call budget", async () => {
    const sources = Array.from({ length: 10 }, (_value, index) => ({
      overview: String(index).repeat(20),
      changes: [`Change ${index}`],
      version: 1,
    }));
    let calls = 0;
    const repository = {
      async getReport() { return undefined; },
      async listWorkUnits() {
        return sources.map((summary, index) => ({ id: `unit-${index}`, summary }));
      },
      async saveReportIfAbsent(_reviewId: string, _leaseToken: string, value: unknown) { return value; },
    } as unknown as CodeReviewRepository;
    const generator = {
      estimateInputTokens(input: readonly { overview: string }[]) {
        return input.reduce((total, source) => total + source.overview.length, 0);
      },
      async generate(input: { sources: readonly { overview: string }[] }) {
        calls += 1;
        if (input.sources.length > 1) {
          return { overview: "Combined report", changes: ["Combined"], version: 1 };
        }
        return {
          overview: input.sources[0].overview.slice(0, -1),
          changes: ["Compressed"],
          version: 1,
        };
      },
    } as CodeReviewReportGenerator;

    let failure: unknown;
    try {
      await new CodeReviewReportAppService(repository, generator).resolve({
        reviewId: "review",
        reviewLeaseToken: "lease",
        serviceUserId: "service",
        model: "openai/test",
        maximumAttempts: 2,
        maximumOutputTokens: 4_000,
        maximumInputTokens: 20,
      });
    } catch (error) {
      failure = error;
    }

    expect((failure as Error).message).to.equal(
      "Code-review report exceeded its synthesis-call budget",
    );
    expect(calls).to.be.greaterThan(0);
    expect(calls).to.be.lessThan(64);
  });

  it("rejects an impossible first reduction round before making model calls", async () => {
    const sources = Array.from({ length: 65 }, (_value, index) => ({
      overview: `Source ${index}`,
      changes: [`Change ${index}`],
      version: 1,
    }));
    let calls = 0;
    const repository = {
      async getReport() { return undefined; },
      async listWorkUnits() {
        return sources.map((summary, index) => ({ id: `unit-${index}`, summary }));
      },
    } as unknown as CodeReviewRepository;
    const generator = {
      estimateInputTokens(input: readonly unknown[]) { return input.length; },
      async generate() {
        calls += 1;
        return { overview: "Unexpected", changes: ["Unexpected"], version: 1 };
      },
    } as CodeReviewReportGenerator;

    await expectRejected(
      new CodeReviewReportAppService(repository, generator).resolve({
        reviewId: "review",
        reviewLeaseToken: "lease",
        serviceUserId: "service",
        model: "openai/test",
        maximumAttempts: 2,
        maximumOutputTokens: 4_000,
        maximumInputTokens: 1,
      }),
      "synthesis-call budget",
    );
    expect(calls).to.equal(0);
  });
});

async function expectRejected(promise: Promise<unknown>, message: string): Promise<void> {
  let failure: unknown;
  try {
    await promise;
  } catch (error) {
    failure = error;
  }
  expect((failure as Error).message).to.include(message);
}
