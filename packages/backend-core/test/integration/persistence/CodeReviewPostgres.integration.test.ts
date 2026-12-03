import { randomUUID } from "node:crypto";
import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import type { CodeReviewPolicy } from "../../../src/modules/code-review/domain/models/CodeReviewPolicy.js";
import type { CodeReviewRepositorySettings } from "../../../src/modules/code-review/domain/ports/CodeReviewRepository.js";
import { up as createCodeReviewTables } from "../../../src/modules/code-review/infrastructure/persistence/db/knex/migrations/code_reviews/20260720000200_create_code_review_tables.js";
import { KnexCodeReviewRepository } from "../../../src/modules/code-review/infrastructure/persistence/repositories/KnexCodeReviewRepository.js";

const runPostgresTests = process.env.GAIA_RUN_POSTGRES_CODE_REVIEW_TESTS === "true";
const describePostgres = runPostgresTests ? describe : describe.skip;

describePostgres("code review PostgreSQL concurrency", function () {
  this.timeout(30_000);
  let admin: Knex;
  let firstConnection: Knex;
  let secondConnection: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `code_review_test_${randomUUID().replaceAll("-", "")}`;
    admin = createPostgresClient();
    await admin.raw("CREATE SCHEMA ??", [schemaName]);
    firstConnection = createPostgresClient(schemaName);
    secondConnection = createPostgresClient(schemaName);
    await createCodeReviewTables(firstConnection);
  });

  afterEach(async () => {
    await firstConnection?.destroy();
    await secondConnection?.destroy();
    if (admin && schemaName) await admin.raw("DROP SCHEMA IF EXISTS ?? CASCADE", [schemaName]);
    await admin?.destroy();
  });

  it("serializes competing revisions across independent database connections", async () => {
    const settings = repositorySettings();
    const firstRepository = new KnexCodeReviewRepository(firstConnection);
    const secondRepository = new KnexCodeReviewRepository(secondConnection);
    await firstRepository.saveRepositorySettings(settings, "service-1");
    const common = {
      repository: settings,
      pullRequestNumber: 2593,
      baseRevision: "a".repeat(40),
      mergeBaseRevision: "c".repeat(40),
      policyHash: "d".repeat(64),
      rerun: false,
    };

    await Promise.all([
      firstRepository.createOrRecover({ ...common, headRevision: "b".repeat(40) }),
      secondRepository.createOrRecover({ ...common, headRevision: "e".repeat(40) }),
    ]);

    const rows = await firstConnection("code_reviews")
      .where({ repositoryId: settings.repositoryId, pullRequestNumber: 2593 })
      .select("status");
    expect(rows).to.have.length(2);
    expect(rows.filter(row => row.status === "queued")).to.have.length(1);
    expect(rows.filter(row => row.status === "superseded")).to.have.length(1);
  });
});

function createPostgresClient(searchPath?: string): Knex {
  const databaseHostOrUrl = process.env.POSTGRES_DATABASE_URL;
  const databaseUrl = databaseHostOrUrl && /^postgres(?:ql)?:\/\//i.test(databaseHostOrUrl)
    ? databaseHostOrUrl
    : undefined;
  const ssl = process.env.POSTGRES_DATABASE_SSL_ENABLED === "true"
    ? { rejectUnauthorized: process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== "false" }
    : undefined;
  return createKnex({
    client: "pg",
    connection: databaseUrl
      ? { connectionString: databaseUrl, ssl }
      : {
        host: databaseHostOrUrl ?? "localhost",
        port: Number(process.env.POSTGRES_PORT ?? 5432),
        database: process.env.POSTGRES_DATABASE_NAME ?? "gaia",
        user: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
        ssl,
      },
    ...(searchPath ? { searchPath: [searchPath] } : {}),
    pool: { min: 0, max: 2 },
  });
}

function repositorySettings(): CodeReviewRepositorySettings {
  const policy: CodeReviewPolicy = Object.freeze({
    version: 2,
    mode: "advisory",
    model: "azure/gpt-5.6-sol",
    evidenceMode: "refetch",
    verifier: "required-for-blocking",
    limits: Object.freeze({
      maximumChangedFiles: 500,
      maximumFileBytes: 1_048_576,
      maximumFetchedSourceBytes: 52_428_800,
      maximumChangedLines: 100_000,
      maximumEvidenceTokensPerWorkUnit: 32_000,
      maximumFilesPerWorkUnit: 20,
      maximumAgentAttempts: 2,
      maximumAgentOutputTokens: 8_192,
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
    }),
    generatedPathPatterns: Object.freeze([]),
  });
  return Object.freeze({
    repositoryId: "repository-1",
    owner: "example-owner",
    name: "gaia-framework",
    installationId: "installation-1",
    appProfile: "codeReview",
    enabled: true,
    executionServiceUserId: "service-1",
    policy,
  });
}
