import type { Knex } from 'knex';
import type { ChannelChanges } from '../../application/Ports.js';
import { NotificationPreferenceAppServiceImpl } from '../../../notifications/application/services/preferences/NotificationPreferenceAppServiceImpl.js';
import { KnexUserPreferencesDao } from '../../../user/infrastructure/persistence/dao/knex/KnexUserPreferencesDao.js';
import { UserPreferencesRepositoryImpl } from '../../../user/infrastructure/persistence/repositories/UserPreferencesRepositoryImpl.js';

// Use the normal notification category and merge rules, but never release the
// Insights revision lock between the two writes. A failure rolls both back.
export async function writeInsightChannels(tx: Knex.Transaction, userId: string, patch: ChannelChanges) {
  if (patch.toast === undefined && patch.push === undefined) return;
  await tx('user_preferences').where({ userId }).forUpdate().first('userId');
  const repository = new UserPreferencesRepositoryImpl(new KnexUserPreferencesDao(tx));
  const preferences = new NotificationPreferenceAppServiceImpl(repository);
  const current = (await preferences.getPreferences(userId)).categories.insights;
  const insights = { toast: patch.toast ?? current.toast, push: patch.push ?? current.push };
  await preferences.updatePreferences(userId, { categories: { insights } });
  const saved = (await preferences.getPreferences(userId)).categories.insights;
  if (saved.toast !== insights.toast || saved.push !== insights.push)
    throw new Error('Unable to persist Insights delivery preferences');
}
