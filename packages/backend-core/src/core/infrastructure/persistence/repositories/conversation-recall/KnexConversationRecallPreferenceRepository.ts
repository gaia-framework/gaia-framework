import { inject, injectable } from "inversify";
import type { Knex } from "knex";
import type { ConversationRecallPreference } from "../../../../domain/models/conversation-recall/ConversationRecall.js";
import type { ConversationRecallPreferenceRepository } from "../../../../domain/ports/repositories/conversations/ConversationRecallPreferenceRepository.js";
import CoreTypes from "../../../di/types.js";
import type { ConversationRecallMutationRecorder } from "./KnexConversationRecallMutationRecorder.js";

@injectable()
export class KnexConversationRecallPreferenceRepository implements ConversationRecallPreferenceRepository {
  constructor(
    @inject(CoreTypes.KnexClient) private readonly knexClient: Knex,
    @inject(CoreTypes.ConversationRecallMutationRecorder)
    private readonly mutationRecorder: ConversationRecallMutationRecorder,
  ) {}

  async get(userId: string): Promise<ConversationRecallPreference | null> {
    const row = await this.knexClient("conversation_recall_preferences").where({ userId }).first();
    return row ? this.mapPreference(row) : null;
  }

  async set(userId: string, enabled: boolean): Promise<ConversationRecallPreference> {
    const now = new Date();
    await this.knexClient.transaction(async tx => {
      await tx("conversation_recall_preferences")
        .insert({ userId, enabled, createdAt: now, updatedAt: now })
        .onConflict("userId")
        .merge({ enabled, updatedAt: now });
      if (!enabled) {
        // Pausing and re-enabling history must not resurrect an earlier leased reflection.
        await tx('adaptive_sources').whereIn('identityId', tx('adaptive_identities').where({ userId }).select('id'))
          .whereNotNull('dueAt').update({ dueAt: null, lease: null, consentRevision: -1 });
      }
    });
    const result = await this.get(userId);
    if (!result) throw new Error("Conversation recall preference was not persisted");
    return result;
  }

  async hasEnabledParticipant(conversationId: string, defaultEnabled: boolean): Promise<boolean> {
    const row = await this.knexClient("conversation_participants as cp")
      .leftJoin("conversation_recall_preferences as p", "p.userId", "cp.userId")
      .where("cp.conversationId", conversationId)
      .where("cp.participantType", "user")
      .whereRaw('COALESCE(p."enabled", ?) = ?', [defaultEnabled, true])
      .first("cp.userId");
    return !!row;
  }

  async markAccessibleConversationsDirty(userId: string, limit: number): Promise<number> {
    return this.knexClient.transaction(async transaction => {
      const rows = await transaction("conversation_participants")
        .select("conversationId")
        .where({ userId, participantType: "user" })
        .orderBy("conversationId", "asc")
        .limit(limit);
      for (const row of rows) {
        await this.mutationRecorder.markDirty(transaction, {
          conversationId: row.conversationId,
          dirtyFromSequence: 1,
          fullRebuildRequired: true,
        });
      }
      return rows.length;
    });
  }

  private mapPreference(row: Record<string, unknown>): ConversationRecallPreference {
    return {
      userId: String(row.userId),
      enabled: row.enabled === true || row.enabled === 1,
      createdAt: new Date(row.createdAt as string | Date),
      updatedAt: new Date(row.updatedAt as string | Date),
    };
  }
}
