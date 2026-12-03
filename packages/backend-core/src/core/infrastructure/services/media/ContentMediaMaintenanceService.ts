import type { Knex } from "knex";
import type {
  ContentMediaContext,
  ContentMediaService,
} from "../../../domain/ports/services/media/ContentMediaService.js";
import type {
  MediaReferenceOwnerType,
  MediaReferenceRecorder,
} from "../../persistence/repositories/media/KnexMediaReferenceRecorder.js";
import type { MetricsService } from "../../../domain/ports/metrics/MetricsService.js";

export type ContentMediaMaintenanceMode = "audit" | "remediate";

export interface ContentMediaMaintenanceCategoryResult {
  readonly scanned: number;
  readonly noncompliant: number;
  readonly remediated: number;
}

export interface ContentMediaMaintenanceResult {
  readonly mode: ContentMediaMaintenanceMode;
  readonly categories: Record<string, ContentMediaMaintenanceCategoryResult>;
  readonly totals: ContentMediaMaintenanceCategoryResult;
}

interface MediaRecord {
  readonly id: string;
  readonly userId: string;
  readonly conversationId?: string | null;
  readonly runId?: string | null;
  readonly values: Record<string, unknown>;
}

interface MediaRecordCategory {
  readonly name: string;
  readonly ownerType: MediaReferenceOwnerType;
  load(offset: number, limit: number): Promise<MediaRecord[]>;
  update(transaction: Knex.Transaction, id: string, values: Record<string, unknown>): Promise<void>;
  context(record: MediaRecord, field: string): ContentMediaContext;
}

const BATCH_SIZE = 100;

export class ContentMediaMaintenanceService {
  constructor(
    private readonly knex: Knex,
    private readonly contentMediaService: ContentMediaService,
    private readonly mediaReferenceRecorder: MediaReferenceRecorder,
    private readonly metricsService?: MetricsService,
  ) {}

  async run(mode: ContentMediaMaintenanceMode): Promise<ContentMediaMaintenanceResult> {
    const categories: Record<string, ContentMediaMaintenanceCategoryResult> = {};

    for (const category of this.createCategories()) {
      categories[category.name] = await this.processCategory(category, mode);
    }

    return {
      mode,
      categories,
      totals: Object.values(categories).reduce(
        (totals, result) => ({
          scanned: totals.scanned + result.scanned,
          noncompliant: totals.noncompliant + result.noncompliant,
          remediated: totals.remediated + result.remediated,
        }),
        { scanned: 0, noncompliant: 0, remediated: 0 },
      ),
    };
  }

  private async processCategory(
    category: MediaRecordCategory,
    mode: ContentMediaMaintenanceMode,
  ): Promise<ContentMediaMaintenanceCategoryResult> {
    const result = { scanned: 0, noncompliant: 0, remediated: 0 };
    let offset = 0;

    while (true) {
      const records = await category.load(offset, BATCH_SIZE);
      if (records.length === 0) break;

      for (const record of records) {
        result.scanned += 1;
        const invalidFields = Object.entries(record.values)
          .filter(([, value]) => this.containsNonDurableMedia(value))
          .map(([field]) => field);
        if (invalidFields.length === 0) continue;

        result.noncompliant += 1;
        if (mode === "audit") continue;

        const updates = Object.fromEntries(await Promise.all(invalidFields.map(async (field) => [
          field,
          await this.contentMediaService.storeStructuredMedia(
            record.values[field],
            category.context(record, field),
          ),
        ])));
        const canonicalValue = { ...record.values, ...updates };
        await this.knex.transaction(async transaction => {
          await category.update(transaction, record.id, updates);
          await this.mediaReferenceRecorder.replaceReferences(
            transaction,
            category.ownerType,
            record.id,
            canonicalValue,
          );
        });
        this.metricsService?.incrementCounter("media_remediation_total", 1, {
          ownerType: category.ownerType,
        });
        result.remediated += 1;
      }

      offset += records.length;
    }

    return result;
  }

  private containsNonDurableMedia(value: unknown): boolean {
    try {
      this.contentMediaService.assertDurableStructuredMedia(this.parseJson(value));
      return false;
    } catch {
      return true;
    }
  }

  private createCategories(): MediaRecordCategory[] {
    return [
      this.createMessageCategory(),
      this.createRunCategory("run_execution_snapshots", "runId", ["payload"]),
      this.createRunCategory("run_events", "id", ["payload"]),
      this.createRunCategory("run_approval_checkpoints", "id", ["continuationDelta", "toolCalls"]),
      this.createRunCategory("run_approval_requests", "id", ["gatedToolCalls", "metadata"]),
      this.createRunCategory("tool_invocations", "id", ["displayArguments", "displayResult"], false),
    ];
  }

  private createMessageCategory(): MediaRecordCategory {
    return {
      name: "messages",
      ownerType: "message",
      load: async (offset, limit) => {
        const rows = await this.knex("messages as m")
          .join("conversations as c", "c.id", "m.conversationId")
          .select("m.id", "m.content", "m.conversationId", "c.userId")
          .orderBy("m.id")
          .offset(offset)
          .limit(limit);
        return rows.map((row) => ({
          id: row.id,
          userId: row.userId,
          conversationId: row.conversationId,
          values: { content: this.parseJson(row.content) },
        }));
      },
      update: async (transaction, id, values) => {
        await transaction("messages").where({ id }).update(this.serializeValues(values));
      },
      context: (record, field) => ({
        userId: record.userId,
        conversationId: record.conversationId,
        messageId: record.id,
        scope: `maintenance/messages/${record.id}/${field}`,
      }),
    };
  }

  private createRunCategory(
    table: string,
    idColumn: string,
    fields: string[],
    required = true,
  ): MediaRecordCategory {
    return {
      name: table,
      ownerType: this.ownerTypeForTable(table),
      load: async (offset, limit) => {
        const rows = await this.knex(`${table} as record`)
          .join("runs as run", "run.id", "record.runId")
          .select(
            `record.${idColumn} as id`,
            "record.runId",
            "run.userId",
            "run.conversationId",
            ...fields.map((field) => `record.${field}`),
          )
          .orderBy(`record.${idColumn}`)
          .offset(offset)
          .limit(limit);
        return rows.map((row) => ({
          id: row.id,
          runId: row.runId,
          userId: row.userId,
          conversationId: row.conversationId,
          values: Object.fromEntries(fields.map((field) => [field, this.parseJson(row[field])])),
        }));
      },
      update: async (transaction, id, values) => {
        await transaction(table).where({ [idColumn]: id }).update(this.serializeValues(values));
      },
      context: (record, field) => ({
        userId: record.userId,
        conversationId: record.conversationId,
        runId: record.runId,
        scope: `maintenance/${table}/${record.id}/${field}`,
        required,
      }),
    };
  }

  private ownerTypeForTable(table: string): MediaReferenceOwnerType {
    if (table === "run_execution_snapshots") return "run_snapshot";
    if (table === "run_events") return "run_event";
    if (table === "tool_invocations") return "tool_invocation";
    return "run_approval";
  }

  private parseJson(value: unknown): unknown {
    if (typeof value !== "string") return value;
    try {
      return JSON.parse(value);
    } catch {
      return value;
    }
  }

  private serializeValues(values: Record<string, unknown>): Record<string, string> {
    return Object.fromEntries(Object.entries(values).map(([field, value]) => [
      field,
      JSON.stringify(value),
    ]));
  }
}
