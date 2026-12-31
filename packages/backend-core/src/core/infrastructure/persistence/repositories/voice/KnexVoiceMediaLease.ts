import type { Knex } from 'knex';
import { AZURE_LIVE_ID } from '../../../ai/llm/providers/azure/live/AzureLiveConfig.js';
import { isGoogleLiveModel } from '../../../ai/llm/providers/google/live/GoogleLiveConfig.js';
import { META_LIVE_MODEL } from '../../../ai/llm/providers/meta/live/MetaLiveConfig.js';
import { FAMILIAR_LIVE_MODEL } from '../../../ai/llm/providers/familiar/live/FamiliarLiveConfig.js';
import type { MediaAdmission } from '../../../services/voice/media/VoiceMediaWorkerSession.js';
import type { VoiceSessionRecord } from '../../../../domain/models/voice/VoiceSession.js';

function sessionModelId(model: MediaAdmission['model']) {
  if (model === AZURE_LIVE_ID) return model;
  if (isGoogleLiveModel(model)) return `google:${model}`;
  if (model === META_LIVE_MODEL) return `meta:${model}`;
  return model === FAMILIAR_LIVE_MODEL ? `familiar:${model}` : `openai:${model}`;
}

/** A generation admits one microphone channel even when multiple API instances race. */
export class KnexVoiceMediaLease {
  constructor(private readonly db: Knex, private readonly workerId: string) {}

  async admitOrRenew(input: MediaAdmission, now = Date.now()): Promise<boolean> {
    if (!input.channelId)
      return false;

    return await this.db.transaction(async trx => {
      let query = trx('voice_sessions').where({
        sessionId: input.sessionId,
        userId: input.userId,
        ownerId: input.ownerId,
        generation: input.generation,
        epoch: input.epoch
      }).where('leaseExpiresAt', '>', now).whereIn('status', ['connecting', 'active', 'closing']);

      if (!String(trx.client.config.client).includes('sqlite'))
        query = query.forUpdate();

      const row = await query.first('state');

      if (!row)
        return false;

      const session: VoiceSessionRecord = typeof row.state === 'string' ? JSON.parse(row.state) : row.state;

      if (session.modelId !== sessionModelId(input.model) || session.voice !== input.voice
        || (input.model === META_LIVE_MODEL && (session.delegationMode === 'responses') !== !!input.responsesPlan)
        || (session.clientTransport ?? 'websocket') !== input.transport
        || (session.mediaGeneration ?? session.generation) !== input.mediaGeneration)
        return false;

      const key = { sessionId: input.sessionId, generation: input.generation, mediaGeneration: input.mediaGeneration };
      const existing = await trx('voice_media_bindings').where(key).first();

      if (existing) {
        const binding = typeof existing.binding === 'string' ? JSON.parse(existing.binding) : existing.binding;

        if (existing.workerId !== this.workerId || existing.status !== 'active'
          || Number(existing.leaseExpiresAt) <= now
          || binding.channelId !== input.channelId)
          return false;

        await trx('voice_media_bindings').where(key).update({ leaseExpiresAt: now + 6000 });

        return true;
      }

      await trx('voice_media_bindings').insert({
        ...key,
        workerId: this.workerId,
        transport: input.transport,
        status: 'active',
        leaseExpiresAt: now + 6000,
        binding: JSON.stringify({ channelId: input.channelId })
      });

      return true;
    });
  }

  async retire(input: MediaAdmission): Promise<void> {
    await this.db('voice_media_bindings').where({
      sessionId: input.sessionId,
      generation: input.generation,
      mediaGeneration: input.mediaGeneration,
      workerId: this.workerId
    }).update({ status: 'retired', leaseExpiresAt: 0 });
  }

  async finalizing(input: MediaAdmission): Promise<void> {
    await this.db('voice_media_bindings').where({
      sessionId: input.sessionId,
      generation: input.generation,
      mediaGeneration: input.mediaGeneration,
      workerId: this.workerId,
      status: 'active'
    })
      .update({ status: 'finalizing', leaseExpiresAt: Date.now() + 60000 });
  }
}
