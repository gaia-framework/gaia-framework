import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { SharedTypes } from "../../../../../shared/di/types.js";
import type { GithubAppInstallation } from "../../../domain/models/GithubAppInstallation.js";
import type {
  GithubAppInstallationRepository,
  GithubAppInstallationSnapshotResult,
} from "../../../domain/ports/repositories/GithubAppInstallationRepository.js";

type DatabaseTimestamp = Date | string;

interface GithubAppInstallationRow {
  appProfile: string;
  providerInstallationId: string;
  providerAccountId: string;
  providerAccountLogin: string;
  providerAccountType: string;
  repositorySelection: "all" | "selected";
  permissionsJson: string;
  status: GithubAppInstallation["status"];
  statusChangedAt: DatabaseTimestamp;
  installedAt: DatabaseTimestamp;
  suspendedAt?: DatabaseTimestamp | null;
  deletedAt?: DatabaseTimestamp | null;
  lastVerifiedAt?: DatabaseTimestamp | null;
}

@injectable()
export class KnexGithubAppInstallationRepository implements GithubAppInstallationRepository {
  constructor(@inject(SharedTypes.KnexClient) private readonly knex: Knex) {}

  async upsert(installation: GithubAppInstallation): Promise<void> {
    const providerMetadata = toProviderMetadata(installation);
    await this.knex.transaction(async trx => {
      await trx("github_app_installations")
        .insert({
          ...providerMetadata,
          status: installation.status,
          statusChangedAt: installation.statusChangedAt,
          suspendedAt: installation.suspendedAt ?? null,
          deletedAt: installation.deletedAt ?? null,
          lastVerifiedAt: installation.lastVerifiedAt ?? null,
          createdAt: trx.fn.now(),
          updatedAt: trx.fn.now(),
        })
        .onConflict(["appProfile", "providerInstallationId"])
        .ignore();
      await trx("github_app_installations")
        .where({
          appProfile: installation.appProfile,
          providerInstallationId: installation.providerInstallationId,
        })
        .where(builder => {
          builder.where("statusChangedAt", "<", installation.statusChangedAt);
          addEqualTimestampPrecedence(
            builder,
            installation.status,
            installation.statusChangedAt,
            true,
          );
        })
        .update({ ...providerMetadata, updatedAt: trx.fn.now() });
      if (installation.lastVerifiedAt) {
        await trx("github_app_installations")
          .where({
            appProfile: installation.appProfile,
            providerInstallationId: installation.providerInstallationId,
          })
          .where(builder => builder
            .whereNull("lastVerifiedAt")
            .orWhere("lastVerifiedAt", "<", installation.lastVerifiedAt!))
          .update({
            lastVerifiedAt: installation.lastVerifiedAt,
            updatedAt: trx.fn.now(),
          });
      }
      await applyStatusTransition(
        trx,
        installation.appProfile,
        installation.providerInstallationId,
        installation.status,
        installation.statusChangedAt,
      );
    });
  }

  async reconcileSnapshot(input: {
    readonly appProfile: string;
    readonly installations: readonly GithubAppInstallation[];
    readonly snapshotStartedAt: Date;
    readonly verifiedAt: Date;
  }): Promise<GithubAppInstallationSnapshotResult> {
    return this.knex.transaction(async trx => {
      const seenIds = await reconcileSeenInstallations(trx, input);

      const missingCandidates = await trx("github_app_installations")
        .where({ appProfile: input.appProfile })
        .whereNot({ status: "deleted" })
        .where("statusChangedAt", "<=", input.snapshotStartedAt)
        .where(builder => builder
          .whereNull("lastVerifiedAt")
          .orWhere("lastVerifiedAt", "<=", input.snapshotStartedAt))
        .select("providerInstallationId");
      const seen = new Set(seenIds);
      const missingIds = missingCandidates
        .map(row => String(row.providerInstallationId))
        .filter(installationId => !seen.has(installationId));
      let unavailableCount = 0;
      for (const installationIds of chunk(missingIds, 500)) {
        unavailableCount += await trx("github_app_installations")
          .where({ appProfile: input.appProfile })
          .whereIn("providerInstallationId", installationIds)
          .whereNot({ status: "deleted" })
          .where("statusChangedAt", "<=", input.snapshotStartedAt)
          .where(builder => builder
            .whereNull("lastVerifiedAt")
            .orWhere("lastVerifiedAt", "<=", input.snapshotStartedAt))
          .update({
            status: "deleted",
            statusChangedAt: input.snapshotStartedAt,
            deletedAt: input.snapshotStartedAt,
            updatedAt: trx.fn.now(),
          });
      }
      const active = await trx("github_app_installations")
        .where({ appProfile: input.appProfile, status: "active" })
        .count<{ count: string | number }>("providerInstallationId as count")
        .first();
      return Object.freeze({
        activeCount: Number(active?.count ?? 0),
        unavailableCount,
      });
    });
  }

  async get(appProfile: string, installationId: string): Promise<GithubAppInstallation | undefined> {
    const row = await this.knex<GithubAppInstallationRow>("github_app_installations")
      .where({ appProfile, providerInstallationId: installationId })
      .first();
    return row ? mapRow(row) : undefined;
  }

  async list(appProfile: string): Promise<readonly GithubAppInstallation[]> {
    const rows = await this.knex<GithubAppInstallationRow>("github_app_installations")
      .where({ appProfile })
      .orderBy("installedAt", "desc")
      .orderBy("providerInstallationId", "asc");
    return rows.map(mapRow);
  }

  async updateStatus(
    appProfile: string,
    installationId: string,
    status: GithubAppInstallation["status"],
    occurredAt: Date,
  ): Promise<void> {
    await applyStatusTransition(this.knex, appProfile, installationId, status, occurredAt);
  }
}

const INSTALLATION_WRITE_CHUNK_SIZE = 50;
const INSTALLATION_READ_CHUNK_SIZE = 500;
const SNAPSHOT_MERGE_COLUMNS = Object.freeze([
  "providerAccountId",
  "providerAccountLogin",
  "providerAccountType",
  "repositorySelection",
  "permissionsJson",
  "status",
  "statusChangedAt",
  "installedAt",
  "suspendedAt",
  "deletedAt",
  "lastVerifiedAt",
  "updatedAt",
]);

async function reconcileSeenInstallations(
  trx: Knex.Transaction,
  input: {
    readonly appProfile: string;
    readonly installations: readonly GithubAppInstallation[];
    readonly snapshotStartedAt: Date;
    readonly verifiedAt: Date;
  },
): Promise<readonly string[]> {
  const incomingRows = input.installations.map(installation =>
    toSnapshotRow(trx, input.appProfile, installation, input.verifiedAt));
  for (const rows of chunk(incomingRows, INSTALLATION_WRITE_CHUNK_SIZE)) {
    await trx("github_app_installations")
      .insert([...rows])
      .onConflict(["appProfile", "providerInstallationId"])
      .ignore();
  }

  const seenIds = incomingRows.map(row => row.providerInstallationId);
  const persistedRows: GithubAppInstallationRow[] = [];
  for (const installationIds of chunk(seenIds, INSTALLATION_READ_CHUNK_SIZE)) {
    persistedRows.push(...await trx<GithubAppInstallationRow>("github_app_installations")
      .where({ appProfile: input.appProfile })
      .whereIn("providerInstallationId", installationIds)
      .forUpdate());
  }
  const persistedById = new Map(persistedRows.map(row => [row.providerInstallationId, row]));
  const mergedRows = incomingRows.map(row => mergeSnapshotRow(
    trx,
    row,
    persistedById.get(row.providerInstallationId),
    input.snapshotStartedAt,
    input.verifiedAt,
  ));
  for (const rows of chunk(mergedRows, INSTALLATION_WRITE_CHUNK_SIZE)) {
    await trx("github_app_installations")
      .insert([...rows])
      .onConflict(["appProfile", "providerInstallationId"])
      .merge([...SNAPSHOT_MERGE_COLUMNS]);
  }
  return seenIds;
}

function toSnapshotRow(
  knex: Knex | Knex.Transaction,
  appProfile: string,
  installation: GithubAppInstallation,
  verifiedAt: Date,
) {
  return {
    ...toProviderMetadata(installation),
    appProfile,
    status: installation.status,
    statusChangedAt: installation.statusChangedAt,
    suspendedAt: installation.status === "suspended"
      ? installation.suspendedAt ?? installation.statusChangedAt
      : null,
    deletedAt: installation.status === "deleted"
      ? installation.deletedAt ?? installation.statusChangedAt
      : null,
    lastVerifiedAt: verifiedAt,
    createdAt: knex.fn.now(),
    updatedAt: knex.fn.now(),
  };
}

function mergeSnapshotRow(
  knex: Knex | Knex.Transaction,
  incoming: ReturnType<typeof toSnapshotRow>,
  persisted: GithubAppInstallationRow | undefined,
  snapshotStartedAt: Date,
  verifiedAt: Date,
) {
  if (!persisted) return incoming;
  const canReplaceProviderSnapshot = new Date(persisted.statusChangedAt).getTime()
      < snapshotStartedAt.getTime()
    && (!persisted.lastVerifiedAt
      || new Date(persisted.lastVerifiedAt).getTime() < snapshotStartedAt.getTime());
  const providerSnapshot = canReplaceProviderSnapshot ? incoming : persisted;
  const lastVerifiedAt = persisted.lastVerifiedAt
    && new Date(persisted.lastVerifiedAt).getTime() > verifiedAt.getTime()
    ? persisted.lastVerifiedAt
    : verifiedAt;
  return {
    appProfile: incoming.appProfile,
    providerInstallationId: incoming.providerInstallationId,
    providerAccountId: providerSnapshot.providerAccountId,
    providerAccountLogin: providerSnapshot.providerAccountLogin,
    providerAccountType: providerSnapshot.providerAccountType,
    repositorySelection: providerSnapshot.repositorySelection,
    permissionsJson: providerSnapshot.permissionsJson,
    status: providerSnapshot.status,
    statusChangedAt: providerSnapshot.statusChangedAt,
    installedAt: providerSnapshot.installedAt,
    suspendedAt: providerSnapshot.suspendedAt ?? null,
    deletedAt: providerSnapshot.deletedAt ?? null,
    lastVerifiedAt,
    createdAt: knex.fn.now(),
    updatedAt: knex.fn.now(),
  };
}

function chunk<T>(values: readonly T[], size: number): readonly (readonly T[])[] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function toProviderMetadata(installation: GithubAppInstallation) {
  return {
    appProfile: installation.appProfile,
    providerInstallationId: installation.providerInstallationId,
    providerAccountId: installation.providerAccountId,
    providerAccountLogin: installation.providerAccountLogin,
    providerAccountType: installation.providerAccountType,
    repositorySelection: installation.repositorySelection,
    permissionsJson: JSON.stringify(installation.permissions),
    installedAt: installation.installedAt,
  };
}

function resolveStatusTimestamps(status: GithubAppInstallation["status"], occurredAt: Date) {
  if (status === "suspended") return { suspendedAt: occurredAt, deletedAt: null };
  if (status === "deleted") return { deletedAt: occurredAt };
  return { suspendedAt: null, deletedAt: null };
}

async function applyStatusTransition(
  knex: Knex | Knex.Transaction,
  appProfile: string,
  installationId: string,
  status: GithubAppInstallation["status"],
  occurredAt: Date,
): Promise<void> {
  const query = knex("github_app_installations")
    .where({ appProfile, providerInstallationId: installationId })
    .where(builder => {
      builder
        .whereNull("statusChangedAt")
        .orWhere("statusChangedAt", "<", occurredAt);
      addEqualTimestampPrecedence(builder, status, occurredAt);
    });
  await query
    .update({
      status,
      statusChangedAt: occurredAt,
      ...resolveStatusTimestamps(status, occurredAt),
      updatedAt: knex.fn.now(),
    });
}

function addEqualTimestampPrecedence(
  builder: Knex.QueryBuilder,
  incomingStatus: GithubAppInstallation["status"],
  occurredAt: Date,
  includeSameStatus = false,
): void {
  const replaceableStatuses = [
    ...(includeSameStatus ? [incomingStatus] : []),
    ...resolveLowerPrecedenceStatuses(incomingStatus),
  ];
  if (replaceableStatuses.length === 0) return;
  builder.orWhere(equalTimestamp => {
    equalTimestamp
      .where("statusChangedAt", "=", occurredAt)
      .whereIn("status", replaceableStatuses);
  });
}

function resolveLowerPrecedenceStatuses(
  incomingStatus: GithubAppInstallation["status"],
): readonly GithubAppInstallation["status"][] {
  if (incomingStatus === "deleted") return ["active", "suspended"];
  if (incomingStatus === "suspended") return ["active"];
  return [];
}

function mapRow(row: GithubAppInstallationRow): GithubAppInstallation {
  return Object.freeze({
    appProfile: row.appProfile,
    providerInstallationId: row.providerInstallationId,
    providerAccountId: row.providerAccountId,
    providerAccountLogin: row.providerAccountLogin,
    providerAccountType: row.providerAccountType,
    repositorySelection: row.repositorySelection,
    permissions: Object.freeze(JSON.parse(row.permissionsJson || "{}") as Record<string, string>),
    status: row.status,
    statusChangedAt: new Date(row.statusChangedAt),
    installedAt: new Date(row.installedAt),
    suspendedAt: row.suspendedAt ? new Date(row.suspendedAt) : null,
    deletedAt: row.deletedAt ? new Date(row.deletedAt) : null,
    lastVerifiedAt: row.lastVerifiedAt ? new Date(row.lastVerifiedAt) : null,
  });
}
