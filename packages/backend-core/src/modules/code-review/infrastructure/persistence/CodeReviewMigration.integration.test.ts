import { expect } from "chai";
import knexFactory, { type Knex } from "knex";
import { up as createCodeReviewTables } from "./db/knex/migrations/code_reviews/20260720000200_create_code_review_tables.js";

describe("code-review migrations", () => {
  let knex: Knex;

  beforeEach(async () => {
    knex = knexFactory({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
    await knex.raw("PRAGMA foreign_keys = ON");
    await createCodeReviewTables(knex);
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("creates all code-review-owned tables without another bounded context's schema", async () => {
    const names = [
      "code_review_repository_settings",
      "code_review_trigger_deliveries",
      "code_review_webhook_deliveries",
      "code_reviews",
      "code_review_files",
      "code_review_work_units",
      "code_review_findings",
      "code_review_publications",
    ];
    for (const name of names) expect(await knex.schema.hasTable(name), name).to.equal(true);
    const publicationColumns = await knex("code_review_publications").columnInfo();
    expect(publicationColumns).to.have.keys([
      "id",
      "reviewId",
      "kind",
      "idempotencyKey",
      "status",
      "remoteId",
      "remoteUrl",
      "errorCode",
      "leaseToken",
      "leaseExpiresAt",
      "attemptCount",
      "nextAttemptAt",
      "createdAt",
      "updatedAt",
    ]);
    expect(await knex("code_reviews").columnInfo()).to.include.keys([
      "reportOverview",
      "reportChangesJson",
      "reportVersion",
      "reportGeneratedAt",
    ]);
    expect(await knex("code_review_files").columnInfo()).to.include.keys([
      "reviewedAt",
      "reviewSummary",
      "instructionPathsJson",
      "instructionBundleHash",
    ]);
    expect(await knex("code_review_work_units").columnInfo()).to.include.keys(["overview", "changesJson"]);
    expect(await knex("code_review_findings").columnInfo()).to.include.keys(["suggestionJson"]);
  });

  it("stores authority references as application-validated identities", async () => {
    await knex("code_review_repository_settings").insert({
      repositoryId: "789",
      provider: "github",
      owner: "gaia-framework",
      name: "example",
      appProfile: "codeReview",
      providerInstallationId: "123",
      enabled: true,
      mode: "advisory",
      model: "openai/gpt-5.6-terra",
      policyVersion: 1,
      policyJson: "{}",
      policyHash: "a".repeat(64),
      executionServiceUserId: "service-1",
    });
    expect(await knex("code_review_repository_settings").count({ count: "*" }).first())
      .to.deep.include({ count: 1 });
    await knex("code_review_repository_settings").insert({
      repositoryId: "790",
      provider: "github",
      owner: "gaia-framework",
      name: "invalid",
      appProfile: "codeReview",
      providerInstallationId: "999",
      enabled: true,
      mode: "advisory",
      model: "openai/gpt-5.6-terra",
      policyVersion: 1,
      policyJson: "{}",
      policyHash: "b".repeat(64),
      executionServiceUserId: "service-2",
    });
    expect(await knex("code_review_repository_settings").count({ count: "*" }).first())
      .to.deep.include({ count: 2 });
  });

  it("binds every finding to a work unit from the same review", async () => {
    const foreignKeys = await knex.raw("PRAGMA foreign_key_list(code_review_findings)") as Array<{
      id: number;
      table: string;
      from: string;
      to: string;
    }>;
    const workUnitRelation = foreignKeys.filter(key => key.table === "code_review_work_units");

    expect(workUnitRelation.map(key => [key.from, key.to])).to.have.deep.members([
      ["reviewId", "reviewId"],
      ["workUnitId", "id"],
    ]);
    expect(new Set(workUnitRelation.map(key => key.id)).size).to.equal(1);
  });
});
