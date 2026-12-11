import type { Knex } from 'knex';
import type { ConfigService } from '@gaia-framework/config';

/** Resolve the effective reference-history preference in the source-admission transaction. */
export async function mayCaptureIdentity(db: Knex, config: ConfigService | undefined, userId: string) {
  if (
    !config?.getOptionalBoolean('adaptiveIdentity.enabled') ||
    config.getOptionalBoolean('conversationRecall.enabled') === false
  )
    return false;
  const pref = await db('conversation_recall_preferences').where({ userId }).first('enabled');
  return pref ? !!pref.enabled : (config.getOptionalBoolean('conversationRecall.userDefaultEnabled') ?? true);
}
