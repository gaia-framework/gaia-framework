import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import type { GithubAppInstallation } from "../../../domain/models/GithubAppInstallation.js";
import { KnexGithubAppInstallationRepository } from "./KnexGithubAppInstallationRepository.js";

describe("KnexGithubAppInstallationRepository", () => {
  let knex: Knex;
  let repository: KnexGithubAppInstallationRepository;

  beforeEach(async () => {
    knex = createKnex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });

    await knex.schema.createTable("github_app_installations", table => {
      table.string("appProfile").notNullable();
      table.string("providerInstallationId").notNullable();
      table.string("providerAccountId").notNullable();
      table.string("providerAccountLogin").notNullable();
      table.string("providerAccountType").notNullable();
      table.string("repositorySelection").notNullable();
      table.text("permissionsJson").notNullable();
      table.string("status").notNullable();
      table.timestamp("statusChangedAt").notNullable();
      table.timestamp("installedAt").notNullable();
      table.timestamp("suspendedAt").nullable();
      table.timestamp("deletedAt").nullable();
      table.timestamp("lastVerifiedAt").nullable();
      table.timestamp("createdAt").notNullable();
      table.timestamp("updatedAt").notNullable();
      table.primary(["appProfile", "providerInstallationId"]);
    });

    repository = new KnexGithubAppInstallationRepository(knex);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("rejects stale metadata while advancing verification time monotonically", async () => {
    await repository.upsert(installation("active", "2026-07-20T12:00:00.000Z", "owner-old"));
    await repository.updateStatus(
      "codeReview",
      "42",
      "suspended",
      new Date("2026-07-20T14:00:00.000Z"),
    );
    await repository.upsert(installation(
      "active",
      "2026-07-20T13:00:00.000Z",
      "owner-stale",
      "2026-07-20T15:00:00.000Z",
    ));

    const persisted = await repository.get("codeReview", "42");

    expect(persisted?.providerAccountLogin).to.equal("owner-old");
    expect(persisted?.status).to.equal("suspended");
    expect(persisted?.statusChangedAt.toISOString()).to.equal("2026-07-20T14:00:00.000Z");
    expect(persisted?.lastVerifiedAt?.toISOString()).to.equal("2026-07-20T15:00:00.000Z");
  });

  it("applies a lifecycle transition whose occurrence is newer than persisted state", async () => {
    await repository.upsert(installation("suspended", "2026-07-20T14:00:00.000Z", "owner"));
    await repository.updateStatus(
      "codeReview",
      "42",
      "active",
      new Date("2026-07-20T15:00:00.000Z"),
    );

    const persisted = await repository.get("codeReview", "42");

    expect(persisted?.status).to.equal("active");
    expect(persisted?.suspendedAt).to.be.null;
    expect(persisted?.statusChangedAt.toISOString()).to.equal("2026-07-20T15:00:00.000Z");
  });

  it("uses terminal-state precedence for lifecycle transitions with equal timestamps", async () => {
    const occurredAt = new Date("2026-07-20T14:00:00.000Z");

    await repository.upsert(installation("active", occurredAt.toISOString(), "owner"));
    await repository.updateStatus("codeReview", "42", "suspended", occurredAt);
    await repository.updateStatus("codeReview", "42", "active", occurredAt);
    await repository.updateStatus("codeReview", "42", "deleted", occurredAt);
    await repository.updateStatus("codeReview", "42", "suspended", occurredAt);

    const persisted = await repository.get("codeReview", "42");

    expect(persisted?.status).to.equal("deleted");
    expect(persisted?.statusChangedAt.toISOString()).to.equal(occurredAt.toISOString());
  });

  it("does not apply provider metadata from a lower-precedence equal-timestamp event", async () => {
    const occurredAt = "2026-07-20T14:00:00.000Z";

    await repository.upsert(installation("deleted", occurredAt, "owner-terminal"));
    await repository.upsert(installation("active", occurredAt, "owner-losing"));

    const persisted = await repository.get("codeReview", "42");

    expect(persisted).to.include({
      status: "deleted",
      providerAccountLogin: "owner-terminal",
    });
  });

  it("allows provider metadata refresh for the same status and timestamp", async () => {
    const occurredAt = "2026-07-20T14:00:00.000Z";

    await repository.upsert(installation("active", occurredAt, "owner-original"));
    await repository.upsert(installation("active", occurredAt, "owner-refreshed"));

    const persisted = await repository.get("codeReview", "42");

    expect(persisted).to.include({
      status: "active",
      providerAccountLogin: "owner-refreshed",
    });
  });

  it("does not infer deletion over installation state recorded after a snapshot began", async () => {
    await repository.upsert(installation("active", "2026-07-20T12:00:00.000Z", "owner"));
    await repository.upsert(installation("suspended", "2026-07-20T15:00:00.000Z", "owner-new"));

    const result = await repository.reconcileSnapshot({
      appProfile: "codeReview",
      installations: [],
      snapshotStartedAt: new Date("2026-07-20T14:00:00.000Z"),
      verifiedAt: new Date("2026-07-20T16:00:00.000Z"),
    });

    expect(result).to.deep.equal({ activeCount: 0, unavailableCount: 0 });

    expect(await repository.get("codeReview", "42")).to.include({
      status: "suspended",
      providerAccountLogin: "owner-new",
    });
  });

  it("recovers an inferred deletion from a later authoritative provider snapshot", async () => {
    await repository.upsert(installation("active", "2026-07-20T12:00:00.000Z", "owner"));

    expect(await repository.reconcileSnapshot({
      appProfile: "codeReview",
      installations: [],
      snapshotStartedAt: new Date("2026-07-20T14:00:00.000Z"),
      verifiedAt: new Date("2026-07-20T15:00:00.000Z"),
    })).to.deep.equal({ activeCount: 0, unavailableCount: 1 });
    expect((await repository.get("codeReview", "42"))?.status).to.equal("deleted");

    expect(await repository.reconcileSnapshot({
      appProfile: "codeReview",
      installations: [installation("active", "2026-07-20T12:00:00.000Z", "owner-recovered")],
      snapshotStartedAt: new Date("2026-07-20T16:00:00.000Z"),
      verifiedAt: new Date("2026-07-20T17:00:00.000Z"),
    })).to.deep.equal({ activeCount: 1, unavailableCount: 0 });

    const recovered = await repository.get("codeReview", "42");

    expect(recovered).to.include({
      status: "active",
      providerAccountLogin: "owner-recovered",
    });
    expect(recovered?.statusChangedAt.toISOString()).to.equal("2026-07-20T12:00:00.000Z");
    expect(recovered?.lastVerifiedAt?.toISOString()).to.equal("2026-07-20T17:00:00.000Z");
  });

  it("does not let a stale provider snapshot replace newer lifecycle metadata", async () => {
    await repository.upsert(installation("suspended", "2026-07-20T15:00:00.000Z", "owner-new"));

    await repository.reconcileSnapshot({
      appProfile: "codeReview",
      installations: [installation("active", "2026-07-20T12:00:00.000Z", "owner-stale")],
      snapshotStartedAt: new Date("2026-07-20T14:00:00.000Z"),
      verifiedAt: new Date("2026-07-20T16:00:00.000Z"),
    });

    const persisted = await repository.get("codeReview", "42");

    expect(persisted).to.include({
      status: "suspended",
      providerAccountLogin: "owner-new",
    });
    expect(persisted?.lastVerifiedAt?.toISOString()).to.equal("2026-07-20T16:00:00.000Z");
  });

  it("preserves a lifecycle event persisted at the provider snapshot boundary", async () => {
    const boundary = new Date("2026-07-20T14:00:00.000Z");

    await repository.upsert(installation("suspended", boundary.toISOString(), "owner-event"));

    await repository.reconcileSnapshot({
      appProfile: "codeReview",
      installations: [installation("active", "2026-07-20T12:00:00.000Z", "owner-snapshot")],
      snapshotStartedAt: boundary,
      verifiedAt: new Date("2026-07-20T15:00:00.000Z"),
    });

    const persisted = await repository.get("codeReview", "42");

    expect(persisted).to.include({
      status: "suspended",
      providerAccountLogin: "owner-event",
    });
    expect(persisted?.statusChangedAt.toISOString()).to.equal(boundary.toISOString());
    expect(persisted?.lastVerifiedAt?.toISOString()).to.equal("2026-07-20T15:00:00.000Z");
  });

  it("preserves the provider suspension timestamp across later snapshots", async () => {
    const suspendedAt = new Date("2026-07-20T12:00:00.000Z");

    await repository.reconcileSnapshot({
      appProfile: "codeReview",
      installations: [Object.freeze({
        ...installation("suspended", suspendedAt.toISOString(), "owner"),
        suspendedAt,
      })],
      snapshotStartedAt: new Date("2026-07-20T14:00:00.000Z"),
      verifiedAt: new Date("2026-07-20T15:00:00.000Z"),
    });
    await repository.reconcileSnapshot({
      appProfile: "codeReview",
      installations: [Object.freeze({
        ...installation("suspended", suspendedAt.toISOString(), "owner"),
        suspendedAt,
      })],
      snapshotStartedAt: new Date("2026-07-20T16:00:00.000Z"),
      verifiedAt: new Date("2026-07-20T17:00:00.000Z"),
    });

    const persisted = await repository.get("codeReview", "42");

    expect(persisted?.status).to.equal("suspended");
    expect(persisted?.statusChangedAt.toISOString()).to.equal(suspendedAt.toISOString());
    expect(persisted?.suspendedAt?.toISOString()).to.equal(suspendedAt.toISOString());
  });

  it("reconciles a large installation snapshot without one unbounded exclusion predicate", async () => {
    const snapshotStartedAt = new Date("2026-07-20T14:00:00.000Z");
    const installations = Array.from({ length: 1_205 }, (_, index) => installation(
      "active",
      "2026-07-20T12:00:00.000Z",
      `owner-${index}`,
      "2026-07-20T12:00:00.000Z",
      String(index),
    ));

    for (const item of installations) await repository.upsert(item);

    await repository.upsert(installation(
      "active",
      "2026-07-20T12:00:00.000Z",
      "missing-owner",
      "2026-07-20T12:00:00.000Z",
      "missing",
    ));

    let queryCount = 0;
    const countQuery = () => { queryCount += 1; };
    knex.on("query", countQuery);

    try {
      expect(await repository.reconcileSnapshot({
        appProfile: "codeReview",
        installations,
        snapshotStartedAt,
        verifiedAt: new Date("2026-07-20T15:00:00.000Z"),
      })).to.deep.equal({ activeCount: 1_205, unavailableCount: 1 });
    } finally {
      knex.removeListener("query", countQuery);
    }

    expect((await repository.get("codeReview", "0"))?.status).to.equal("active");
    expect((await repository.get("codeReview", "missing"))?.status).to.equal("deleted");

    expect(queryCount).to.be.lessThan(100);
  }).timeout(10_000);
});

function installation(
  status: GithubAppInstallation["status"],
  statusChangedAt: string,
  login: string,
  lastVerifiedAt = statusChangedAt,
  providerInstallationId = "42",
): GithubAppInstallation {
  const changedAt = new Date(statusChangedAt);
  return Object.freeze({
    appProfile: "codeReview",
    providerInstallationId,
    providerAccountId: `account-${providerInstallationId}`,
    providerAccountLogin: login,
    providerAccountType: "Organization",
    repositorySelection: "selected",
    permissions: Object.freeze({ contents: "read" }),
    status,
    statusChangedAt: changedAt,
    installedAt: new Date("2026-07-20T10:00:00.000Z"),
    suspendedAt: status === "suspended" ? changedAt : null,
    deletedAt: status === "deleted" ? changedAt : null,
    lastVerifiedAt: new Date(lastVerifiedAt),
  });
}
