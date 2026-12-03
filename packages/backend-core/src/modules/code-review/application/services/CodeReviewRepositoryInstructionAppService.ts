import { inject, injectable } from "inversify";
import type {
  CodeReviewEvidenceFile,
} from "../ports/CodeReviewAgent.js";
import type {
  GitHubCodeReviewGateway,
  GitHubPullRequestSnapshot,
} from "../ports/GitHubCodeReviewGateway.js";
import type {
  CodeReviewRepositorySettings,
  PersistedCodeReviewFile,
} from "../../domain/ports/CodeReviewRepository.js";
import type { CodeReviewRepositoryInstruction } from "../../domain/models/CodeReviewResult.js";
import { computeInstructionBundleHash } from "../../domain/models/CodeReviewResult.js";
import { CodeReviewValidationError } from "../../domain/models/CodeReviewErrors.js";
import {
  createRepositoryInstruction,
  resolveRepositoryInstructionPaths,
} from "../../domain/services/CodeReviewRepositoryInstructionPolicy.js";
import { CodeReviewApplicationTypes } from "../di/types.js";

@injectable()
export class CodeReviewRepositoryInstructionAppService {
  constructor(
    @inject(CodeReviewApplicationTypes.GitHubCodeReviewGateway)
    private readonly github: GitHubCodeReviewGateway,
  ) {}

  async attach(input: {
    settings: CodeReviewRepositorySettings;
    snapshot: GitHubPullRequestSnapshot;
    files: readonly CodeReviewEvidenceFile[];
    manifest: readonly PersistedCodeReviewFile[];
  }): Promise<{ evidenceFiles: readonly CodeReviewEvidenceFile[]; manifest: readonly PersistedCodeReviewFile[] }> {
    const maximumDepth = input.settings.policy.limits.maximumRepositoryInstructionDepth;
    let pathsByFile: ReadonlyMap<string, readonly string[]>;
    try {
      pathsByFile = new Map(input.files.map(file => [
        file.path,
        resolveRepositoryInstructionPaths(file.path, maximumDepth),
      ]));
    } catch (error) {
      throw new CodeReviewValidationError("Repository instruction lookup depth exceeds the configured limit", {
        cause: error,
      });
    }
    const candidatePaths = [...new Set([...pathsByFile.values()].flat())];
    if (candidatePaths.length > input.settings.policy.limits.maximumRepositoryInstructionCandidates) {
      throw new CodeReviewValidationError("Repository instruction lookup count exceeds the configured limit");
    }
    const loaded = await this.loadInstructions(input.settings, input.snapshot, candidatePaths);
    const evidenceFiles = input.files.map(file => Object.freeze({
      ...file,
      repositoryInstructions: Object.freeze((pathsByFile.get(file.path) ?? [])
        .map(path => loaded.get(path))
        .filter((instruction): instruction is CodeReviewRepositoryInstruction => Boolean(instruction))),
    }));
    const evidenceByPath = new Map(evidenceFiles.map(file => [file.path, file]));
    const manifest = input.manifest.map(file => {
      const instructions = evidenceByPath.get(file.path)?.repositoryInstructions ?? [];
      return Object.freeze({
        ...file,
        instructionPaths: Object.freeze(instructions.map(item => item.path)),
        instructionBundleHash: computeInstructionBundleHash(instructions),
      });
    });
    return Object.freeze({
      evidenceFiles: Object.freeze(evidenceFiles),
      manifest: Object.freeze(manifest),
    });
  }

  private async loadInstructions(
    settings: CodeReviewRepositorySettings,
    snapshot: GitHubPullRequestSnapshot,
    paths: readonly string[],
  ): Promise<ReadonlyMap<string, CodeReviewRepositoryInstruction>> {
    const loaded = new Map<string, CodeReviewRepositoryInstruction>();
    let totalBytes = 0;
    for (const path of paths) {
      const source = await this.github.readBaseRevisionInstruction(
        settings,
        snapshot,
        path,
        settings.policy.limits.maximumRepositoryInstructionBytes,
      );
      if (!source) continue;
      if (source.binary || source.content === undefined) {
        throw new CodeReviewValidationError("Repository instruction file is not valid text");
      }
      totalBytes += source.sizeBytes;
      if (totalBytes > settings.policy.limits.maximumRepositoryInstructionTotalBytes) {
        throw new CodeReviewValidationError("Repository instructions exceed the configured total limit");
      }
      try {
        loaded.set(source.path, createRepositoryInstruction(
          source.path,
          source.content,
          source.sizeBytes,
          settings.policy.limits.maximumRepositoryInstructionBytes,
        ));
      } catch (error) {
        throw new CodeReviewValidationError("Repository instruction file is invalid", { cause: error });
      }
    }
    return loaded;
  }
}
