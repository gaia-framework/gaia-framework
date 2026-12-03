import { inject, injectable } from "inversify";
import type { GithubAppInstallation } from "../../../domain/models/GithubAppInstallation.js";
import type {
  GithubAppInstallationRepository,
  GithubAppInstallationSnapshotResult,
} from "../../../domain/ports/repositories/GithubAppInstallationRepository.js";
import { IntegrationApplicationTypes } from "../../di/types.js";
import type { GithubAppInstallationSource } from "../../ports/providers/GithubAppInstallationSource.js";

export type GithubAppInstallationReconciliationResult = GithubAppInstallationSnapshotResult;

const MAXIMUM_INSTALLATION_REVERIFICATIONS = 100;
const INSTALLATION_REVERIFICATION_CONCURRENCY = 5;

@injectable()
export class GithubAppInstallationAppService {
  constructor(
    @inject(IntegrationApplicationTypes.GithubAppInstallationRepository)
    private readonly repository: GithubAppInstallationRepository,
    @inject(IntegrationApplicationTypes.GithubAppInstallationSource)
    private readonly source: GithubAppInstallationSource,
  ) {}

  async record(installation: GithubAppInstallation): Promise<void> {
    await this.repository.upsert(installation);
  }

  async requireActive(appProfile: string, installationId: string): Promise<GithubAppInstallation> {
    const installation = await this.repository.get(appProfile, installationId);
    if (installation?.status !== "active") {
      throw new Error("GitHub App installation is unavailable");
    }
    return installation;
  }

  async requireRepositoryAccess(
    appProfile: string,
    owner: string,
    repository: string,
  ): Promise<GithubAppInstallation> {
    const installation = await this.source.getForRepository(appProfile, owner, repository);
    assertMatchingAppProfile(installation, appProfile);
    if (installation.status !== "active") {
      throw new Error("GitHub App installation is unavailable");
    }
    const verified = markInstallationVerified(installation, new Date());
    await this.repository.upsert(verified);
    return this.requireActive(appProfile, verified.providerInstallationId);
  }

  async list(appProfile: string): Promise<readonly GithubAppInstallation[]> {
    return this.repository.list(appProfile);
  }

  async reconcile(appProfile: string): Promise<GithubAppInstallationReconciliationResult> {
    const snapshotStartedAt = new Date();
    const remoteInstallations = await this.source.list(appProfile);
    const persistedInstallations = await this.repository.list(appProfile);
    const verifiedAt = new Date();
    const installationById = new Map<string, GithubAppInstallation>();
    for (const installation of remoteInstallations) {
      assertMatchingAppProfile(installation, appProfile);
      installationById.set(installation.providerInstallationId, installation);
    }
    const omittedInstallations = persistedInstallations.filter(persisted =>
      persisted.status !== "deleted"
      && !installationById.has(persisted.providerInstallationId));
    if (omittedInstallations.length > MAXIMUM_INSTALLATION_REVERIFICATIONS) {
      throw new Error("GitHub App installation reconciliation exceeds the re-verification limit");
    }
    const reverifiedInstallations = await mapWithConcurrency(
      omittedInstallations,
      INSTALLATION_REVERIFICATION_CONCURRENCY,
      persisted => this.source.getById(appProfile, persisted.providerInstallationId),
    );
    for (let index = 0; index < omittedInstallations.length; index += 1) {
      const persisted = omittedInstallations[index]!;
      const reverified = reverifiedInstallations[index];
      if (!reverified) continue;
      assertMatchingAppProfile(reverified, appProfile);
      if (reverified.providerInstallationId !== persisted.providerInstallationId) {
        throw new Error("GitHub App installation source returned a mismatched installation");
      }
      installationById.set(reverified.providerInstallationId, reverified);
    }
    const installations = [...installationById.values()].map(installation =>
      Object.freeze({
        ...installation,
        lastVerifiedAt: verifiedAt,
      }));
    const result = await this.repository.reconcileSnapshot({
      appProfile,
      installations,
      snapshotStartedAt,
      verifiedAt,
    });
    return Object.freeze(result);
  }

  async updateStatus(
    appProfile: string,
    installationId: string,
    status: GithubAppInstallation["status"],
    occurredAt: Date,
  ): Promise<void> {
    await this.repository.updateStatus(appProfile, installationId, status, occurredAt);
  }
}

function assertMatchingAppProfile(
  installation: GithubAppInstallation,
  expectedAppProfile: string,
): void {
  if (installation.appProfile !== expectedAppProfile) {
    throw new Error("GitHub App installation source returned a mismatched App profile");
  }
}

function markInstallationVerified(
  installation: GithubAppInstallation,
  verifiedAt: Date,
): GithubAppInstallation {
  return Object.freeze({
    ...installation,
    lastVerifiedAt: verifiedAt,
  });
}

async function mapWithConcurrency<T, R>(
  values: readonly T[],
  concurrency: number,
  operation: (value: T) => Promise<R>,
): Promise<readonly R[]> {
  const result = new Array<R>(values.length);
  let nextIndex = 0;
  const workers = Array.from(
    { length: Math.min(concurrency, values.length) },
    async () => {
      while (nextIndex < values.length) {
        const index = nextIndex;
        nextIndex += 1;
        result[index] = await operation(values[index]!);
      }
    },
  );
  await Promise.all(workers);
  return Object.freeze(result);
}
