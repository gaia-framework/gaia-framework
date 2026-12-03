import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  await createRepositorySettings(knex);
  await createReviews(knex);
  await createTriggerDeliveries(knex);
  await createWebhookDeliveries(knex);
  await createFiles(knex);
  await createWorkUnits(knex);
  await createFindings(knex);
  await createPublications(knex);
}

async function createWebhookDeliveries(knex: Knex): Promise<void> {
  await knex.schema.createTable("code_review_webhook_deliveries", table => {
    table.string("id").primary();
    table.string("deliveryIdHash", 64).notNullable().unique();
    table.string("sourceReviewId").notNullable().unique();
    table.string("targetReviewId").notNullable();
    table.string("eventAction").notNullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("sourceReviewId").references("id").inTable("code_reviews").onDelete("CASCADE");
    table.foreign("targetReviewId").references("id").inTable("code_reviews").onDelete("CASCADE");
  });
}

async function createRepositorySettings(knex: Knex): Promise<void> {
  await knex.schema.createTable("code_review_repository_settings", table => {
    table.string("repositoryId").primary();
    table.string("provider").notNullable().defaultTo("github");
    table.string("owner").notNullable();
    table.string("name").notNullable();
    table.string("appProfile").notNullable();
    table.string("providerInstallationId").notNullable();
    table.boolean("enabled").notNullable().defaultTo(false);
    table.string("mode").notNullable().defaultTo("advisory");
    table.string("model").notNullable();
    table.integer("policyVersion").notNullable();
    table.text("policyJson").notNullable();
    table.string("policyHash").notNullable();
    table.string("executionServiceUserId").notNullable();
    table.string("configuredByUserId").nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.unique(["provider", "owner", "name"], {
      indexName: "code_review_repository_settings_provider_name_uq",
    });
    table.index(["enabled", "updatedAt"], "code_review_repository_settings_enabled_idx");
  });
}

async function createReviews(knex: Knex): Promise<void> {
  await knex.schema.createTable("code_reviews", table => {
    table.string("id").primary();
    table.string("provider").notNullable().defaultTo("github");
    table.string("repositoryId").notNullable();
    table.integer("pullRequestNumber").notNullable();
    table.string("baseRevision", 64).notNullable();
    table.string("headRevision", 64).notNullable();
    table.string("mergeBaseRevision", 64).notNullable();
    table.string("effectivePolicyHash", 64).notNullable();
    table.integer("reviewGeneration").notNullable().defaultTo(1);
    table.string("status").notNullable();
    table.string("coverageStatus").notNullable().defaultTo("partial");
    table.string("mode").notNullable();
    table.string("model").notNullable();
    table.string("checkRunId").nullable();
    table.text("reviewUrl").nullable();
    table.text("reportOverview").nullable();
    table.text("reportChangesJson").nullable();
    table.integer("reportVersion").nullable();
    table.timestamp("reportGeneratedAt").nullable();
    table.string("errorCode").nullable();
    table.string("supersededByReviewId").nullable();
    table.string("leaseToken").nullable();
    table.timestamp("leaseExpiresAt").nullable();
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.timestamp("nextAttemptAt").nullable();
    table.timestamp("startedAt").nullable();
    table.timestamp("completedAt").nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("repositoryId").references("repositoryId").inTable("code_review_repository_settings").onDelete("CASCADE");
    table.foreign("supersededByReviewId").references("id").inTable("code_reviews").onDelete("SET NULL");
    table.unique([
      "provider",
      "repositoryId",
      "pullRequestNumber",
      "baseRevision",
      "headRevision",
      "mergeBaseRevision",
      "effectivePolicyHash",
      "reviewGeneration",
    ], { indexName: "code_reviews_canonical_generation_uq" });
    table.index(["status", "nextAttemptAt", "createdAt"], "code_reviews_queue_idx");
    table.index(["repositoryId", "pullRequestNumber", "createdAt"], "code_reviews_pr_idx");
  });
}

async function createTriggerDeliveries(knex: Knex): Promise<void> {
  await knex.schema.createTable("code_review_trigger_deliveries", table => {
    table.string("id").primary();
    table.string("jtiHash", 64).notNullable().unique();
    table.string("repositoryId").notNullable();
    table.string("workflowRunId").notNullable();
    table.integer("workflowRunAttempt").notNullable();
    table.timestamp("expiresAt").notNullable();
    table.string("reviewId").notNullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("reviewId").references("id").inTable("code_reviews").onDelete("CASCADE");
    table.unique(["repositoryId", "workflowRunId", "workflowRunAttempt"], {
      indexName: "code_review_trigger_deliveries_run_uq",
    });
    table.index(["expiresAt"], "code_review_trigger_deliveries_expiry_idx");
  });
}

async function createFiles(knex: Knex): Promise<void> {
  await knex.schema.createTable("code_review_files", table => {
    table.string("id").primary();
    table.string("reviewId").notNullable();
    table.integer("ordinal").notNullable();
    table.text("path").notNullable();
    table.text("previousPath").nullable();
    table.string("status").notNullable();
    table.integer("additions").notNullable();
    table.integer("deletions").notNullable();
    table.integer("changes").notNullable();
    table.string("baseBlobSha", 64).nullable();
    table.string("headBlobSha", 64).nullable();
    table.text("patch").nullable();
    table.boolean("eligible").notNullable();
    table.string("exclusionReason").nullable();
    table.string("contentHash", 64).nullable();
    table.bigInteger("sizeBytes").nullable();
    table.timestamp("reviewedAt").nullable();
    table.text("reviewSummary").nullable();
    table.text("instructionPathsJson").nullable();
    table.string("instructionBundleHash", 64).nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("reviewId").references("id").inTable("code_reviews").onDelete("CASCADE");
    table.unique(["reviewId", "ordinal"], { indexName: "code_review_files_ordinal_uq" });
    table.unique(["reviewId", "path"], { indexName: "code_review_files_path_uq" });
  });
}

async function createWorkUnits(knex: Knex): Promise<void> {
  await knex.schema.createTable("code_review_work_units", table => {
    table.string("id").primary();
    table.string("reviewId").notNullable();
    table.integer("ordinal").notNullable();
    table.text("filePathsJson").notNullable();
    table.string("status").notNullable().defaultTo("pending");
    table.string("leaseToken").nullable();
    table.timestamp("leaseExpiresAt").nullable();
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.timestamp("nextAttemptAt").nullable();
    table.string("errorCode").nullable();
    table.text("overview").nullable();
    table.text("changesJson").nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("reviewId").references("id").inTable("code_reviews").onDelete("CASCADE");
    table.unique(["reviewId", "id"], { indexName: "code_review_work_units_review_id_uq" });
    table.unique(["reviewId", "ordinal"], { indexName: "code_review_work_units_ordinal_uq" });
    table.index(["status", "nextAttemptAt"], "code_review_work_units_queue_idx");
  });
}

async function createFindings(knex: Knex): Promise<void> {
  await knex.schema.createTable("code_review_findings", table => {
    table.string("id").primary();
    table.string("reviewId").notNullable();
    table.string("workUnitId").notNullable();
    table.string("fingerprint", 64).notNullable();
    table.string("severity").notNullable();
    table.string("origin").notNullable();
    table.string("title", 160).notNullable();
    table.text("explanation").notNullable();
    table.float("confidence").notNullable();
    table.text("locationJson").notNullable();
    table.text("evidenceJson").notNullable();
    table.text("suggestionJson").nullable();
    table.boolean("verified").notNullable().defaultTo(false);
    table.string("validationStatus").notNullable().defaultTo("pending");
    table.string("rejectionCode").nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("reviewId").references("id").inTable("code_reviews").onDelete("CASCADE");
    table.foreign(["reviewId", "workUnitId"])
      .references(["reviewId", "id"])
      .inTable("code_review_work_units")
      .onDelete("CASCADE");
    table.unique(["reviewId", "fingerprint"], { indexName: "code_review_findings_fingerprint_uq" });
    table.index(["reviewId", "validationStatus"], "code_review_findings_validation_idx");
  });
}

async function createPublications(knex: Knex): Promise<void> {
  await knex.schema.createTable("code_review_publications", table => {
    table.string("id").primary();
    table.string("reviewId").notNullable();
    table.string("kind").notNullable();
    table.string("idempotencyKey").notNullable();
    table.string("status").notNullable().defaultTo("pending");
    table.string("remoteId").nullable();
    table.text("remoteUrl").nullable();
    table.string("errorCode").nullable();
    table.string("leaseToken").nullable();
    table.timestamp("leaseExpiresAt").nullable();
    table.integer("attemptCount").notNullable().defaultTo(0);
    table.timestamp("nextAttemptAt").nullable();
    table.timestamp("createdAt").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updatedAt").notNullable().defaultTo(knex.fn.now());
    table.foreign("reviewId").references("id").inTable("code_reviews").onDelete("CASCADE");
    table.unique(["reviewId", "kind", "idempotencyKey"], {
      indexName: "code_review_publications_intent_uq",
    });
    table.index(["status", "nextAttemptAt"], "code_review_publications_queue_idx");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists("code_review_publications");
  await knex.schema.dropTableIfExists("code_review_findings");
  await knex.schema.dropTableIfExists("code_review_work_units");
  await knex.schema.dropTableIfExists("code_review_files");
  await knex.schema.dropTableIfExists("code_review_webhook_deliveries");
  await knex.schema.dropTableIfExists("code_review_trigger_deliveries");
  await knex.schema.dropTableIfExists("code_reviews");
  await knex.schema.dropTableIfExists("code_review_repository_settings");
}
