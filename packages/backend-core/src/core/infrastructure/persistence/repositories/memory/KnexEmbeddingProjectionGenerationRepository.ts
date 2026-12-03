import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import { v4 as uuidv4 } from "uuid";
import type { EmbeddingSpaceDefinition } from "../../../../domain/models/embeddings/EmbeddingProfile.js";
import type {
  EmbeddingProjectionFeature,
  EmbeddingProjectionGeneration,
  EmbeddingProjectionTarget,
  EnsureEmbeddingProjectionTargetInput,
} from "../../../../domain/models/embeddings/EmbeddingProjectionGeneration.js";
import type { EmbeddingProjectionGenerationRepository } from "../../../../domain/ports/repositories/knowledge/EmbeddingProjectionGenerationRepository.js";
import CoreTypes from "../../../di/types.js";
import { readDatabaseTimestamp, type DatabaseTimestamp } from "../../dao/knex/DatabaseTimestamp.js";

interface TargetRow {
  feature: EmbeddingProjectionFeature;
  scopeKey: string;
  desiredProfileId: string;
  activeGenerationId: string | null;
  buildingGenerationId: string | null;
  previousGenerationId: string | null;
}

@injectable()
export class KnexEmbeddingProjectionGenerationRepository implements EmbeddingProjectionGenerationRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly knex: Knex) {}

  async ensureTarget(input: EnsureEmbeddingProjectionTargetInput): Promise<EmbeddingProjectionTarget> {
    try {
      return await this.knex.transaction<EmbeddingProjectionTarget>(async trx => {
      await this.registerSpace(trx, input.space);
      let target = await trx<TargetRow>("embedding_projection_targets")
        .where({ feature: input.feature, scopeKey: input.scopeKey })
        .forUpdate()
        .first();

      if (!target) {
        const generationId = await this.insertGeneration(trx, input, "building");
        await trx("embedding_projection_targets").insert({
          feature: input.feature,
          scopeKey: input.scopeKey,
          desiredProfileId: input.space.id,
          activeGenerationId: null,
          buildingGenerationId: generationId,
          previousGenerationId: null,
          updatedAt: new Date(),
        });
        target = await trx<TargetRow>("embedding_projection_targets")
          .where({ feature: input.feature, scopeKey: input.scopeKey })
          .first() as TargetRow;
        return this.hydrateTarget(trx, target);
      }

      const active = target.activeGenerationId
        ? await trx("embedding_projection_generations").where({ id: target.activeGenerationId }).first()
        : null;
      const building = target.buildingGenerationId
        ? await trx("embedding_projection_generations").where({ id: target.buildingGenerationId }).first()
        : null;
      const matches = (row: Record<string, unknown> | null) => row
        && row.embeddingSpaceKey === input.space.key
        && row.sourceSchemaVersion === input.sourceSchemaVersion
        && row.chunkerVersion === input.chunkerVersion
        && row.projectionVersion === input.projectionVersion;

      if (matches(active)) {
        if (building && !matches(building)) await this.retireSupersededBuilding(trx, building.id as string);
        await trx("embedding_projection_targets")
          .where({ feature: input.feature, scopeKey: input.scopeKey })
          .update({
            desiredProfileId: input.space.id,
            buildingGenerationId: building && !matches(building) ? null : target.buildingGenerationId,
            updatedAt: new Date(),
          });
      } else if (!matches(building)) {
        if (building) await this.retireSupersededBuilding(trx, building.id as string);
        const generationId = await this.insertGeneration(trx, input, "building");
        await trx("embedding_projection_targets")
          .where({ feature: input.feature, scopeKey: input.scopeKey })
          .update({ desiredProfileId: input.space.id, buildingGenerationId: generationId, updatedAt: new Date() });
      } else if (target.desiredProfileId !== input.space.id) {
        await trx("embedding_projection_targets")
          .where({ feature: input.feature, scopeKey: input.scopeKey })
          .update({ desiredProfileId: input.space.id, updatedAt: new Date() });
      }

      const refreshed = await trx<TargetRow>("embedding_projection_targets")
        .where({ feature: input.feature, scopeKey: input.scopeKey })
        .first() as TargetRow;
      return this.hydrateTarget(trx, refreshed);
      });
    } catch (error) {
      if (!this.isUniqueConstraintError(error)) throw error;
      const winner = await this.getTarget(input.feature, input.scopeKey);
      if (!winner) throw error;
      return this.ensureTarget(input);
    }
  }

  async getTarget(feature: EmbeddingProjectionFeature, scopeKey: string): Promise<EmbeddingProjectionTarget | null> {
    const row = await this.knex<TargetRow>("embedding_projection_targets").where({ feature, scopeKey }).first();
    return row ? this.hydrateTarget(this.knex, row) : null;
  }

  async listTargets(feature?: EmbeddingProjectionFeature): Promise<readonly EmbeddingProjectionTarget[]> {
    const query = this.knex<TargetRow>("embedding_projection_targets");
    if (feature) query.where({ feature });
    const rows = await query.orderBy(["feature", "scopeKey"]);
    return Promise.all(rows.map(row => this.hydrateTarget(this.knex, row)));
  }

  async getSpace(key: string): Promise<EmbeddingSpaceDefinition | null> {
    const row = await this.knex("embedding_spaces").where({ key }).first();
    if (!row) return null;
    return {
      id: String(row.profileId),
      model: `${String(row.provider)}/${String(row.providerModel)}`,
      provider: String(row.provider),
      providerModel: String(row.providerModel),
      dimension: Number(row.dimension),
      modality: row.modality as EmbeddingSpaceDefinition["modality"],
      metric: row.metric as EmbeddingSpaceDefinition["metric"],
      normalization: row.normalization as EmbeddingSpaceDefinition["normalization"],
      documentProfile: String(row.documentProfile),
      queryProfile: String(row.queryProfile),
      profileVersion: Number(row.profileVersion),
      key: String(row.key),
      definitionHash: String(row.definitionHash),
    };
  }

  async validateAndActivate(input: {
    feature: EmbeddingProjectionFeature;
    scopeKey: string;
    generationId: string;
    requiredCount: number;
    readyCount: number;
    failedCount: number;
    selfRetrievalValidated: boolean;
    activationSoakMs?: number;
  }): Promise<boolean> {
    return this.knex.transaction(async trx => {
      const target = await trx<TargetRow>("embedding_projection_targets")
        .where({ feature: input.feature, scopeKey: input.scopeKey })
        .forUpdate()
        .first();
      if (!target || target.buildingGenerationId !== input.generationId) return false;

      const buildingGeneration = await trx("embedding_projection_generations")
        .where({ id: input.generationId, status: "building" })
        .first();
      if (!buildingGeneration) return false;

      await trx("embedding_projection_generations").where({ id: input.generationId }).update({
        requiredCount: input.requiredCount,
        readyCount: input.readyCount,
        failedCount: input.failedCount,
      });
      if (input.failedCount !== 0 || input.readyCount !== input.requiredCount || !input.selfRetrievalValidated) return false;
      const soakMs = Math.max(0, input.activationSoakMs ?? 0);
      if (Date.now() - readDatabaseTimestamp(buildingGeneration.startedAt as DatabaseTimestamp).getTime() < soakMs) return false;

      const now = new Date();
      if (target.activeGenerationId) {
        await trx("embedding_projection_generations").where({ id: target.activeGenerationId }).update({ status: "retired", retiredAt: now });
      }
      await trx("embedding_projection_generations").where({ id: input.generationId, status: "building" }).update({
        status: "active",
        validatedAt: now,
        activatedAt: now,
      });
      await trx("embedding_projection_targets")
        .where({ feature: input.feature, scopeKey: input.scopeKey })
        .update({
          previousGenerationId: target.activeGenerationId,
          activeGenerationId: input.generationId,
          buildingGenerationId: null,
          updatedAt: now,
        });
      await trx("embedding_projection_events").insert({
        id: uuidv4(),
        feature: input.feature,
        scopeKey: input.scopeKey,
        generationId: input.generationId,
        eventType: "activated",
        createdAt: now,
      });
      return true;
    });
  }

  async rollback(feature: EmbeddingProjectionFeature, scopeKey: string): Promise<boolean> {
    return this.knex.transaction(async trx => {
      const target = await trx<TargetRow>("embedding_projection_targets").where({ feature, scopeKey }).forUpdate().first();
      if (!target?.previousGenerationId || !target.activeGenerationId) return false;
      const now = new Date();
      await trx("embedding_projection_generations").where({ id: target.activeGenerationId }).update({ status: "retired", retiredAt: now });
      await trx("embedding_projection_generations").where({ id: target.previousGenerationId }).update({ status: "active", retiredAt: null, activatedAt: now });
      await trx("embedding_projection_targets").where({ feature, scopeKey }).update({
        activeGenerationId: target.previousGenerationId,
        previousGenerationId: target.activeGenerationId,
        updatedAt: now,
      });
      await trx("embedding_projection_events").insert({
        id: uuidv4(),
        feature,
        scopeKey,
        generationId: target.previousGenerationId,
        eventType: "rolled_back",
        createdAt: now,
      });
      return true;
    });
  }

  async retireExpired(retentionDays: number, now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - retentionDays * 86_400_000);
    return this.knex.transaction<number>(async trx => {
      const expiredPrevious = await trx("embedding_projection_targets as t")
        .join("embedding_projection_generations as g", "g.id", "t.previousGenerationId")
        .where("g.status", "retired")
        .where("g.retiredAt", "<", cutoff)
        .select("t.feature", "t.scopeKey");
      for (const target of expiredPrevious) {
        await trx("embedding_projection_targets")
          .where({ feature: target.feature, scopeKey: target.scopeKey })
          .update({ previousGenerationId: null, updatedAt: now });
      }
      const referenced = trx("embedding_projection_targets")
        .select("activeGenerationId").whereNotNull("activeGenerationId")
        .union(trx("embedding_projection_targets").select("buildingGenerationId").whereNotNull("buildingGenerationId"));
      const candidates = await trx("embedding_projection_generations")
        .where({ status: "retired" }).where("retiredAt", "<", cutoff).whereNotIn("id", referenced).select("id");
      const ids = candidates.map(row => row.id as string);
      if (ids.length === 0) return 0;
      return Number(await trx("embedding_projection_generations").whereIn("id", ids).delete());
    });
  }

  private async registerSpace(trx: Knex.Transaction, space: EmbeddingSpaceDefinition): Promise<void> {
    await trx("embedding_spaces").insert({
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
      createdAt: new Date(),
    }).onConflict("key").ignore();
    const stored = await trx("embedding_spaces").where({ key: space.key }).first();
    if (!stored || stored.definitionHash !== space.definitionHash) throw new Error("Embedding space key conflicts with a different definition.");
  }

  private async insertGeneration(
    trx: Knex.Transaction,
    input: EnsureEmbeddingProjectionTargetInput,
    status: "building",
  ): Promise<string> {
    const id = uuidv4();
    const now = new Date();
    await trx("embedding_projection_generations").insert({
      id,
      feature: input.feature,
      scopeKey: input.scopeKey,
      profileId: input.space.id,
      embeddingSpaceKey: input.space.key,
      sourceSchemaVersion: input.sourceSchemaVersion,
      chunkerVersion: input.chunkerVersion,
      projectionVersion: input.projectionVersion,
      status,
      requiredCount: 0,
      readyCount: 0,
      failedCount: 0,
      startedAt: now,
      validatedAt: null,
      activatedAt: null,
    });
    return id;
  }

  private async retireSupersededBuilding(trx: Knex.Transaction, generationId: string): Promise<void> {
    await trx("embedding_projection_generations")
      .where({ id: generationId, status: "building" })
      .update({ status: "retired", retiredAt: new Date(), failureCode: "superseded" });
  }

  private isUniqueConstraintError(error: unknown): boolean {
    const candidate = error as { code?: unknown; message?: unknown } | null;
    const code = typeof candidate?.code === "string" ? candidate.code : "";
    const message = typeof candidate?.message === "string" ? candidate.message.toLocaleLowerCase() : "";
    return code === "23505" || code.startsWith("SQLITE_CONSTRAINT") || message.includes("unique constraint");
  }

  private async hydrateTarget(db: Knex | Knex.Transaction, row: TargetRow): Promise<EmbeddingProjectionTarget> {
    const ids = [row.activeGenerationId, row.buildingGenerationId, row.previousGenerationId].filter((id): id is string => Boolean(id));
    const generations = ids.length === 0 ? [] : await db("embedding_projection_generations").whereIn("id", ids);
    const byId = new Map(generations.map(generation => [generation.id as string, this.mapGeneration(generation)]));
    return {
      feature: row.feature,
      scopeKey: row.scopeKey,
      desiredProfileId: row.desiredProfileId,
      activeGeneration: row.activeGenerationId ? byId.get(row.activeGenerationId) : null,
      buildingGeneration: row.buildingGenerationId ? byId.get(row.buildingGenerationId) : null,
      previousGeneration: row.previousGenerationId ? byId.get(row.previousGenerationId) : null,
    };
  }

  private mapGeneration(row: Record<string, unknown>): EmbeddingProjectionGeneration {
    return {
      id: String(row.id),
      feature: row.feature as EmbeddingProjectionFeature,
      scopeKey: String(row.scopeKey),
      profileId: String(row.profileId),
      embeddingSpaceKey: String(row.embeddingSpaceKey),
      sourceSchemaVersion: Number(row.sourceSchemaVersion),
      chunkerVersion: Number(row.chunkerVersion),
      projectionVersion: Number(row.projectionVersion),
      status: row.status as EmbeddingProjectionGeneration["status"],
      requiredCount: Number(row.requiredCount),
      readyCount: Number(row.readyCount),
      failedCount: Number(row.failedCount),
      startedAt: readDatabaseTimestamp(row.startedAt as DatabaseTimestamp),
      validatedAt: row.validatedAt == null ? null : readDatabaseTimestamp(row.validatedAt as DatabaseTimestamp),
      activatedAt: row.activatedAt == null ? null : readDatabaseTimestamp(row.activatedAt as DatabaseTimestamp),
      retiredAt: row.retiredAt == null ? null : readDatabaseTimestamp(row.retiredAt as DatabaseTimestamp),
      failureCode: row.failureCode ? String(row.failureCode) : null,
    };
  }
}
