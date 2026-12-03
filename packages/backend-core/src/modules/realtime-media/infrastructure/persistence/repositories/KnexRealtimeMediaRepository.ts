import { randomUUID } from "node:crypto";
import { inject, injectable, unmanaged } from "inversify";
import type { Knex } from "knex";
import { SharedTypes } from "../../../../../shared/di/types.js";
import type { RealtimeMediaAnalysis, RealtimeMediaRecording, RealtimeMediaSession, RealtimeMediaSnapshotReceipt } from "../../../domain/entities/RealtimeMedia.js";
import type { RealtimeMediaRepository } from "../../../domain/ports/RealtimeMediaRepository.js";

@injectable()
export class KnexRealtimeMediaRepository implements RealtimeMediaRepository {
  constructor(
    @inject(SharedTypes.KnexClient) private readonly database: Knex,
    @unmanaged() private readonly transactionDatabase?: Knex.Transaction,
  ) {}

  knex(): Knex {
    return this.transactionDatabase ?? this.database;
  }

  async transaction<T>(work: (repository: RealtimeMediaRepository) => Promise<T>): Promise<T> {
    if (this.transactionDatabase) return await work(this);
    return await this.database.transaction(async transaction => await work(
      new KnexRealtimeMediaRepository(this.database, transaction),
    ));
  }

  async createSession(session: RealtimeMediaSession): Promise<RealtimeMediaSession> {
    await this.knex()("realtime_media_sessions").insert(this.sessionRow(session));
    return session;
  }

  async findSessionForUser(id: string, userId: string, forUpdate = false): Promise<RealtimeMediaSession | null> {
    let query = this.knex()("realtime_media_sessions").where({ id, userId });
    if (forUpdate && this.transactionDatabase) query = query.forUpdate();
    const row = await query.first();
    return row ? this.toSession(row) : null;
  }

  async findSessionByIdempotency(userId: string, idempotencyKey: string): Promise<RealtimeMediaSession | null> {
    const row = await this.knex()("realtime_media_sessions").where({ userId, idempotencyKey }).first();
    return row ? this.toSession(row) : null;
  }

  async findSessionByProviderIdentity(providerRoomId?: string, providerIngressId?: string): Promise<RealtimeMediaSession | null> {
    if (!providerRoomId && !providerIngressId) return null;
    const row = await this.knex()("realtime_media_sessions")
      .where(builder => {
        if (providerRoomId) builder.orWhere({ providerRoomId });
        if (providerIngressId) builder.orWhere({ providerIngressId });
      })
      .first();
    return row ? this.toSession(row) : null;
  }

  async listSessions(userId: string, limit: number): Promise<RealtimeMediaSession[]> {
    const rows = await this.knex()("realtime_media_sessions").where({ userId }).orderBy("createdAt", "desc").limit(limit);
    return rows.map(row => this.toSession(row));
  }

  async countActiveSessionsForUser(userId: string): Promise<number> {
    const row = await this.knex()("realtime_media_sessions")
      .where({ userId })
      .whereNotIn("state", ["stopped", "failed", "expired"])
      .count<{ count: string | number }>("id as count")
      .first();
    return Number(row?.count ?? 0);
  }

  async updateSession(session: RealtimeMediaSession, expectedRevision: number): Promise<boolean> {
    const updated = await this.knex()("realtime_media_sessions")
      .where({ id: session.id, userId: session.userId, revision: expectedRevision })
      .update(this.sessionRow(session));
    return updated === 1;
  }

  async createRecording(recording: RealtimeMediaRecording): Promise<RealtimeMediaRecording> {
    await this.knex()("realtime_media_recordings").insert(this.recordingRow(recording));
    return recording;
  }

  async findRecordingForUser(id: string, userId: string, forUpdate = false): Promise<RealtimeMediaRecording | null> {
    let query = this.knex()("realtime_media_recordings").where({ id, userId });
    if (forUpdate && this.transactionDatabase) query = query.forUpdate();
    const row = await query.first();
    return row ? this.toRecording(row) : null;
  }

  async findRecordingByIdempotency(userId: string, idempotencyKey: string): Promise<RealtimeMediaRecording | null> {
    const row = await this.knex()("realtime_media_recordings").where({ userId, idempotencyKey }).first();
    return row ? this.toRecording(row) : null;
  }

  async findRecordingByProviderEgressId(providerEgressId: string): Promise<RealtimeMediaRecording | null> {
    const row = await this.knex()("realtime_media_recordings").where({ providerEgressId }).first();
    return row ? this.toRecording(row) : null;
  }

  async findRecordingById(id: string): Promise<RealtimeMediaRecording | null> {
    const row = await this.knex()("realtime_media_recordings").where({ id }).first();
    return row ? this.toRecording(row) : null;
  }

  async listRecordingsForSession(sessionId: string, limit: number): Promise<RealtimeMediaRecording[]> {
    const rows = await this.knex()("realtime_media_recordings")
      .where({ sessionId })
      .orderBy("createdAt", "desc")
      .limit(limit);
    return rows.map(row => this.toRecording(row));
  }

  async listActiveRecordingsForSession(sessionId: string): Promise<RealtimeMediaRecording[]> {
    const rows = await this.knex()("realtime_media_recordings")
      .where({ sessionId })
      .whereIn("state", ["requested", "starting", "recording"])
      .orderBy("createdAt", "asc");
    return rows.map(row => this.toRecording(row));
  }

  async listExpiredRecordings(now: Date, limit: number): Promise<RealtimeMediaRecording[]> {
    const rows = await this.knex()("realtime_media_recordings")
      .whereIn("state", ["requested", "starting", "recording"])
      .andWhere("expiresAt", "<=", now)
      .orderBy("expiresAt", "asc")
      .limit(limit);
    return rows.map(row => this.toRecording(row));
  }

  async listFinalizingRecordings(limit: number): Promise<RealtimeMediaRecording[]> {
    const rows = await this.knex()("realtime_media_recordings")
      .where({ state: "finalizing" })
      .orderBy("updatedAt", "asc")
      .limit(limit);
    return rows.map(row => this.toRecording(row));
  }

  async listRecordingsPendingProviderCleanup(limit: number): Promise<RealtimeMediaRecording[]> {
    const rows = await this.knex()("realtime_media_recordings")
      .where({ providerCleanupPending: true })
      .whereNotNull("providerEgressId")
      .orderBy("updatedAt", "asc")
      .limit(limit);
    return rows.map(row => this.toRecording(row));
  }

  async updateRecording(recording: RealtimeMediaRecording, expectedRevision: number): Promise<boolean> {
    const updated = await this.knex()("realtime_media_recordings")
      .where({ id: recording.id, userId: recording.userId, revision: expectedRevision })
      .update(this.recordingRow(recording));
    return updated === 1;
  }

  async createAnalysis(analysis: RealtimeMediaAnalysis): Promise<RealtimeMediaAnalysis> {
    await this.knex()("realtime_media_analyses").insert(this.analysisRow(analysis));
    return analysis;
  }

  async findAnalysisById(id: string): Promise<RealtimeMediaAnalysis | null> {
    const row = await this.knex()("realtime_media_analyses").where({ id }).first();
    return row ? this.toAnalysis(row) : null;
  }

  async findAnalysisForUser(id: string, userId: string): Promise<RealtimeMediaAnalysis | null> {
    const row = await this.knex()("realtime_media_analyses").where({ id, userId }).first();
    return row ? this.toAnalysis(row) : null;
  }

  async findAnalysisByIdempotency(userId: string, idempotencyKey: string): Promise<RealtimeMediaAnalysis | null> {
    const row = await this.knex()("realtime_media_analyses").where({ userId, idempotencyKey }).first();
    return row ? this.toAnalysis(row) : null;
  }

  async listAnalysesForSession(sessionId: string, limit: number): Promise<RealtimeMediaAnalysis[]> {
    const rows = await this.knex()("realtime_media_analyses")
      .where({ sessionId })
      .orderBy("createdAt", "desc")
      .limit(limit);
    return rows.map(row => this.toAnalysis(row));
  }

  async listRunnableAnalyses(limit: number, staleSamplingBefore: Date): Promise<RealtimeMediaAnalysis[]> {
    const rows = await this.knex()("realtime_media_analyses")
      .where(builder => builder
        .whereIn("state", ["queued", "running"])
        .orWhere(nested => nested.where({ state: "sampling" }).andWhere("updatedAt", "<=", staleSamplingBefore)))
      .orderBy("updatedAt", "asc")
      .limit(limit);
    return rows.map(row => this.toAnalysis(row));
  }

  async updateAnalysis(analysis: RealtimeMediaAnalysis, expectedState: RealtimeMediaAnalysis["state"]): Promise<boolean> {
    const updated = await this.knex()("realtime_media_analyses")
      .where({ id: analysis.id, userId: analysis.userId, state: expectedState })
      .update(this.analysisRow(analysis));
    return updated === 1;
  }

  async createSnapshotReceipt(receipt: RealtimeMediaSnapshotReceipt): Promise<RealtimeMediaSnapshotReceipt> {
    await this.knex()("realtime_media_snapshot_receipts").insert(this.snapshotReceiptRow(receipt));
    return receipt;
  }

  async findSnapshotReceiptByIdempotency(userId: string, idempotencyKey: string): Promise<RealtimeMediaSnapshotReceipt | null> {
    const row = await this.knex()("realtime_media_snapshot_receipts").where({ userId, idempotencyKey }).first();
    return row ? this.toSnapshotReceipt(row) : null;
  }

  async updateSnapshotReceipt(receipt: RealtimeMediaSnapshotReceipt, expectedState: RealtimeMediaSnapshotReceipt["state"]): Promise<boolean> {
    const updated = await this.knex()("realtime_media_snapshot_receipts")
      .where({ id: receipt.id, userId: receipt.userId, state: expectedState })
      .update(this.snapshotReceiptRow(receipt));
    return updated === 1;
  }

  async recordProviderEvent(provider: string, eventId: string, eventType: string, occurredAt: Date): Promise<boolean> {
    try {
      await this.knex()("realtime_media_provider_events").insert({
        id: randomUUID(), provider, providerEventId: eventId, eventType, occurredAt, createdAt: new Date(),
      });
      return true;
    } catch (error) {
      if (isUniqueViolation(error)) return false;
      throw error;
    }
  }

  async recordAccessAudit(input: { id: string; userId: string; sessionId: string; action: string; occurredAt: Date }): Promise<void> {
    await this.knex()("realtime_media_access_audits").insert({ ...input, createdAt: new Date() });
  }

  async deleteAccessAudit(id: string): Promise<void> {
    await this.knex()("realtime_media_access_audits").where({ id }).delete();
  }

  async countRecentAccessAudits(sessionId: string, action: string, since: Date): Promise<number> {
    const row = await this.knex()("realtime_media_access_audits")
      .where({ sessionId, action })
      .andWhere("occurredAt", ">", since)
      .count<{ count: string | number }>("id as count")
      .first();
    return Number(row?.count ?? 0);
  }

  async claimExpiredSessions(now: Date, limit: number): Promise<RealtimeMediaSession[]> {
    const rows = await this.knex()("realtime_media_sessions")
      .whereNotIn("state", ["stopped", "failed", "expired"])
      .andWhere(builder => builder.where("leaseExpiresAt", "<=", now).orWhere("maximumEndsAt", "<=", now))
      .orderBy("leaseExpiresAt", "asc")
      .limit(limit);
    return rows.map(row => this.toSession(row));
  }

  async listMaintainableSessions(after: Date, before: Date, limit: number): Promise<RealtimeMediaSession[]> {
    const rows = await this.knex()("realtime_media_sessions")
      .whereIn("state", ["starting", "live", "reconnecting"])
      .andWhere("leaseExpiresAt", ">", after)
      .andWhere("leaseExpiresAt", "<=", before)
      .andWhere("maximumEndsAt", ">", after)
      .orderBy("leaseExpiresAt", "asc")
      .limit(limit);
    return rows.map(row => this.toSession(row));
  }

  private sessionRow(session: RealtimeMediaSession) {
    return { ...session, createdAt: session.createdAt, updatedAt: session.updatedAt };
  }

  private recordingRow(recording: RealtimeMediaRecording) {
    return { ...recording, createdAt: recording.createdAt, updatedAt: recording.updatedAt };
  }

  private analysisRow(analysis: RealtimeMediaAnalysis) {
    return {
      ...analysis,
      ephemeralMediaIds: JSON.stringify(analysis.ephemeralMediaIds),
      createdAt: analysis.createdAt,
      updatedAt: analysis.updatedAt,
    };
  }

  private snapshotReceiptRow(receipt: RealtimeMediaSnapshotReceipt) {
    return { ...receipt, createdAt: receipt.createdAt, updatedAt: receipt.updatedAt };
  }

  private toSession(row: Record<string, unknown>): RealtimeMediaSession {
    return {
      ...(row as unknown as RealtimeMediaSession),
      leaseExpiresAt: parseDatabaseDate(row.leaseExpiresAt, "leaseExpiresAt"),
      maximumEndsAt: parseDatabaseDate(row.maximumEndsAt, "maximumEndsAt"),
      createdAt: parseDatabaseDate(row.createdAt, "createdAt"),
      updatedAt: parseDatabaseDate(row.updatedAt, "updatedAt"),
    };
  }

  private toRecording(row: Record<string, unknown>): RealtimeMediaRecording {
    return {
      ...(row as unknown as RealtimeMediaRecording),
      interrupted: Boolean(row.interrupted),
      providerCleanupPending: Boolean(row.providerCleanupPending),
      expiresAt: parseDatabaseDate(row.expiresAt, "expiresAt"),
      createdAt: parseDatabaseDate(row.createdAt, "createdAt"),
      updatedAt: parseDatabaseDate(row.updatedAt, "updatedAt"),
    };
  }

  private toAnalysis(row: Record<string, unknown>): RealtimeMediaAnalysis {
    return {
      ...(row as unknown as RealtimeMediaAnalysis),
      retainEvidence: Boolean(row.retainEvidence),
      ephemeralMediaIds: parseStringArray(row.ephemeralMediaIds),
      createdAt: parseDatabaseDate(row.createdAt, "createdAt"),
      updatedAt: parseDatabaseDate(row.updatedAt, "updatedAt"),
    };
  }

  private toSnapshotReceipt(row: Record<string, unknown>): RealtimeMediaSnapshotReceipt {
    return {
      ...(row as unknown as RealtimeMediaSnapshotReceipt),
      fileSize: row.fileSize == null ? null : Number(row.fileSize),
      width: row.width == null ? null : Number(row.width),
      height: row.height == null ? null : Number(row.height),
      createdAt: parseDatabaseDate(row.createdAt, "createdAt"),
      updatedAt: parseDatabaseDate(row.updatedAt, "updatedAt"),
    };
  }
}

function parseStringArray(value: unknown): string[] {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  return Array.isArray(parsed) ? parsed.filter(item => typeof item === "string") : [];
}

function parseDatabaseDate(value: unknown, field: string): Date {
  const parsed = new Date(normalizeDatabaseDateValue(value));
  if (!Number.isFinite(parsed.getTime())) throw new Error(`Realtime media ${field} is invalid`);
  return parsed;
}

function normalizeDatabaseDateValue(value: unknown): string | number {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "number") return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number(value);
  return typeof value === "string" ? value : "invalid";
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code !== "string") return false;
  return code === "23505" || code === "SQLITE_CONSTRAINT_UNIQUE" || code === "SQLITE_CONSTRAINT";
}
