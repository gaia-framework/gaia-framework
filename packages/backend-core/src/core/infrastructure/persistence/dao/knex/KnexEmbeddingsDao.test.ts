import { addProjectContextSchema } from '../../ProjectContextSchema.test.fixture.js';
import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { createHash } from "node:crypto";
import { createEmbeddingSpace, type EmbeddingMetric } from "../../../../domain/models/embeddings/EmbeddingProfile.js";
import type { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { up as createEmbeddings } from "../../db/knex/migrations/embeddings/20250623011256_create_embeddings_table.js";
import { KnexEmbeddingsDao } from "./KnexEmbeddingsDao.js";

describe("KnexEmbeddingsDao generation validation", () => {
  let knex: Knex;
  let dao: KnexEmbeddingsDao;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await knex.raw("PRAGMA foreign_keys = ON");
    await knex.schema.createTable("users", table => table.string("id").primary());
    await createEmbeddings(knex);
    await addProjectContextSchema(knex);
    await knex("users").insert({ id: "user-1" });
    dao = new KnexEmbeddingsDao({ warn() {} } as unknown as LoggerService, knex);
  });

  afterEach(async () => knex.destroy());

  it("uses the immutable space metric when validating sampled self retrieval", async () => {
    expect(await seedAndValidate("euclidean", [1, 0], [2, 0])).to.equal(true);
    expect(await seedAndValidate("dot_product", [1, 0], [2, 0])).to.equal(false);
  });

  async function seedAndValidate(metric: EmbeddingMetric, sample: readonly number[], competing: readonly number[]): Promise<boolean> {
    const suffix = metric === "euclidean" ? "1" : "2";
    const space = createEmbeddingSpace({
      id: `test-${metric}`,
      model: `test/model-${metric}`,
      dimension: 2,
      modality: "text",
      metric,
      normalization: "provider",
      documentProfile: "document",
      queryProfile: "query",
      profileVersion: 1,
    });
    const generationId = `10000000-0000-4000-8000-00000000000${suffix}`;
    await knex("embedding_spaces").insert({
      key: space.key,
      profileId: space.id,
      provider: space.provider,
      providerModel: space.providerModel,
      dimension: space.dimension,
      modality: space.modality,
      metric: space.metric,
      normalization: space.normalization,
      documentProfile: space.documentProfile,
      queryProfile: space.queryProfile,
      profileVersion: space.profileVersion,
      definitionHash: space.definitionHash,
    });
    await knex("embedding_projection_generations").insert({
      id: generationId,
      feature: "knowledge",
      scopeKey: "user-1",
      profileId: space.id,
      embeddingSpaceKey: space.key,
      sourceSchemaVersion: 1,
      chunkerVersion: 1,
      projectionVersion: 1,
      status: "building",
    });

    const rows = [sample, competing].map((embedding, index) => {
      const id = `20000000-0000-4000-8000-0000000000${suffix}${index}`;
      const text = `sample-${metric}-${index}`;
      const contentHash = createHash("sha256").update(text).digest("hex");
      return { id, text, contentHash, embedding };
    });
    await knex("embeddings").insert(rows.map(row => ({
      id: row.id,
      text: row.text,
      chunkIndex: 0,
      chunkGroupId: `30000000-0000-4000-8000-0000000000${suffix}${rows.indexOf(row)}`,
      contentHash: row.contentHash,
      userId: "user-1",
    })));
    await knex("embedding_projections").insert(rows.map(row => ({
      embeddingId: row.id,
      generationId,
      userId: "user-1",
      embeddingSpaceKey: space.key,
      contentHash: row.contentHash,
      embedding: JSON.stringify(row.embedding),
      dimension: 2,
      status: "ready",
      indexedAt: new Date(),
    })));

    return dao.validateGenerationSelfRetrieval(generationId, "user-1", metric);
  }
});
