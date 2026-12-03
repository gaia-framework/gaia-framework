import type { GithubAppInstallation } from "../../models/GithubAppInstallation.js";

export interface GithubAppInstallationSnapshotResult {
  readonly activeCount: number;
  readonly unavailableCount: number;
}

export interface GithubAppInstallationRepository {
  upsert(installation: GithubAppInstallation): Promise<void>;
  reconcileSnapshot(input: {
    readonly appProfile: string;
    readonly installations: readonly GithubAppInstallation[];
    readonly snapshotStartedAt: Date;
    readonly verifiedAt: Date;
  }): Promise<GithubAppInstallationSnapshotResult>;
  get(appProfile: string, installationId: string): Promise<GithubAppInstallation | undefined>;
  list(appProfile: string): Promise<readonly GithubAppInstallation[]>;
  updateStatus(
    appProfile: string,
    installationId: string,
    status: GithubAppInstallation["status"],
    occurredAt: Date,
  ): Promise<void>;
}
