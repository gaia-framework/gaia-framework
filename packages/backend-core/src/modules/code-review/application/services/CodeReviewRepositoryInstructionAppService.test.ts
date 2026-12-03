import { expect } from "chai";
import type { GitHubCodeReviewGateway } from "../ports/GitHubCodeReviewGateway.js";
import type { CodeReviewRepositorySettings } from "../../domain/ports/CodeReviewRepository.js";
import { CodeReviewRepositoryInstructionAppService } from "./CodeReviewRepositoryInstructionAppService.js";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";

describe("CodeReviewRepositoryInstructionAppService", () => {
  it("loads root and nested guidance through the base-revision gateway only", async () => {
    const requested: string[] = [];
    const github = {
      async readBaseRevisionInstruction(
        _settings: unknown,
        snapshot: { baseRevision: string },
        path: string,
        maximumBytes: number,
      ) {
        expect(snapshot.baseRevision).to.equal("a".repeat(40));
        expect(maximumBytes).to.equal(65_536);
        requested.push(path);
        if (path === "AGENTS.md") return {
          path,
          content: "Root rules",
          binary: false,
          sizeBytes: 10,
          blobSha: "1".repeat(40),
        };
        if (path === "src/AGENTS.md") return {
          path,
          content: "Source rules",
          binary: false,
          sizeBytes: 12,
          blobSha: "2".repeat(40),
        };
        return undefined;
      },
    } as unknown as GitHubCodeReviewGateway;
    const service = new CodeReviewRepositoryInstructionAppService(github);
    const result = await service.attach({
      settings: settings(),
      snapshot: {
        repositoryId: "1",
        repositoryOwner: "owner",
        repositoryName: "repo",
        headRepositoryId: "1",
        headRepositoryOwner: "owner",
        headRepositoryName: "repo",
        pullRequestNumber: 1,
        authorLogin: "human",
        state: "open",
        draft: false,
        baseRevision: "a".repeat(40),
        headRevision: "b".repeat(40),
        mergeBaseRevision: "c".repeat(40),
        title: "Test",
        body: "",
        changedFileCount: 1,
      },
      files: [{ path: "src/index.ts", status: "modified" }],
      manifest: [{
        path: "src/index.ts",
        status: "modified",
        additions: 1,
        deletions: 0,
        changes: 1,
        eligible: true,
      }],
    });
    expect(requested).to.deep.equal(["AGENTS.md", "src/AGENTS.md"]);
    expect(result.evidenceFiles[0]?.repositoryInstructions?.map(item => item.path))
      .to.deep.equal(["AGENTS.md", "src/AGENTS.md"]);
    expect(result.manifest[0]?.instructionBundleHash).to.match(/^[a-f0-9]{64}$/);
  });

  it("rejects excessive instruction depth before reading GitHub", async () => {
    let requested = false;
    const service = new CodeReviewRepositoryInstructionAppService({
      async readBaseRevisionInstruction() {
        requested = true;
        return undefined;
      },
    } as unknown as GitHubCodeReviewGateway);
    const shallowSettings = settingsWithLimits({ maximumRepositoryInstructionDepth: 2 });
    const input = attachInput(shallowSettings, ["a/b/c/file.ts"]);

    await expectRejected(service.attach(input), "instruction lookup depth");
    expect(requested).to.equal(false);
  });

  it("rejects excessive instruction candidates before reading GitHub", async () => {
    let requested = false;
    const service = new CodeReviewRepositoryInstructionAppService({
      async readBaseRevisionInstruction() {
        requested = true;
        return undefined;
      },
    } as unknown as GitHubCodeReviewGateway);
    const boundedSettings = settingsWithLimits({ maximumRepositoryInstructionCandidates: 2 });

    await expectRejected(service.attach(attachInput(boundedSettings, ["a/file.ts", "b/file.ts"])), "lookup count");
    expect(requested).to.equal(false);
  });

  it("stops loading instruction candidates as soon as the total byte limit is exceeded", async () => {
    const requested: string[] = [];
    const service = new CodeReviewRepositoryInstructionAppService({
      async readBaseRevisionInstruction(_settings: unknown, _snapshot: unknown, path: string) {
        requested.push(path);
        return {
          path,
          content: "oversized rules",
          binary: false,
          sizeBytes: 15,
          blobSha: "1".repeat(40),
        };
      },
    } as unknown as GitHubCodeReviewGateway);
    const boundedSettings = settingsWithLimits({
      maximumRepositoryInstructionBytes: 64,
      maximumRepositoryInstructionTotalBytes: 10,
    });

    await expectRejected(
      service.attach(attachInput(boundedSettings, ["src/index.ts"])),
      "configured total limit",
    );
    expect(requested).to.deep.equal(["AGENTS.md"]);
  });
});

function attachInput(settingsValue: CodeReviewRepositorySettings, paths: readonly string[]) {
  return {
    settings: settingsValue,
    snapshot: {
      repositoryId: "1",
      repositoryOwner: "owner",
      repositoryName: "repo",
      headRepositoryId: "1",
      headRepositoryOwner: "owner",
      headRepositoryName: "repo",
      pullRequestNumber: 1,
      authorLogin: "human",
      state: "open" as const,
      draft: false,
      baseRevision: "a".repeat(40),
      headRevision: "b".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      title: "Test",
      body: "",
      changedFileCount: 1,
    },
    files: paths.map(path => ({ path, status: "modified" as const })),
    manifest: paths.map(path => ({
      path,
      status: "modified" as const,
      additions: 1,
      deletions: 0,
      changes: 1,
      eligible: true,
    })),
  };
}

async function expectRejected(promise: Promise<unknown>, message: string): Promise<void> {
  try {
    await promise;
    expect.fail("Expected instruction loading to reject");
  } catch (error) {
    expect(error).to.be.instanceOf(CodeReviewValidationError);
    expect((error as Error).message).to.include(message);
  }
}

function settings(): CodeReviewRepositorySettings {
  return {
    repositoryId: "1",
    owner: "owner",
    name: "repo",
    installationId: "2",
    appProfile: "codeReview",
    enabled: true,
    executionServiceUserId: "service",
    policy: {
      version: 2,
      mode: "advisory",
      model: "openai/test",
      evidenceMode: "refetch",
      verifier: "required-for-blocking",
      limits: {
        maximumChangedFiles: 500,
        maximumFileBytes: 1_048_576,
        maximumFetchedSourceBytes: 52_428_800,
        maximumChangedLines: 100_000,
        maximumEvidenceTokensPerWorkUnit: 32_000,
        maximumFilesPerWorkUnit: 20,
        maximumAgentAttempts: 2,
        maximumAgentOutputTokens: 4_000,
        maximumFindings: 100,
        maximumInlineComments: 50,
        maximumRepositoryInstructionBytes: 65_536,
        maximumRepositoryInstructionTotalBytes: 262_144,
        maximumRepositoryInstructionDepth: 32,
        maximumRepositoryInstructionCandidates: 512,
        maximumReportInputTokens: 24_000,
        maximumReviewBodyCharacters: 60_000,
        maximumSuggestionLines: 20,
        maximumSuggestionBytes: 8_192,
      },
      generatedPathPatterns: [],
    },
  };
}

function settingsWithLimits(
  limits: Partial<CodeReviewRepositorySettings["policy"]["limits"]>,
): CodeReviewRepositorySettings {
  const base = settings();
  return {
    ...base,
    policy: {
      ...base.policy,
      limits: { ...base.policy.limits, ...limits },
    },
  };
}
