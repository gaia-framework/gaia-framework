import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import CoreTypes from '../../../../../../core/infrastructure/di/types.js';
import type { UserPreferencesDao } from '../UserPreferencesDao.js';
import type { UserPreferences } from '../../../../domain/models/UserPreferences.js';
import type { UserInstructionPreference } from '../../../../../../shared/application/services/users/UserInstructionService.js';
import { v4 as uuidv4 } from 'uuid';

interface UserPreferencesRow {
  userId: string;
  preferences: string;
  customInstructionsId: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

@injectable()
export class KnexUserPreferencesDao implements UserPreferencesDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async getByUserId(userId: string): Promise<UserPreferences | null> {
    const row = await this.knexClient<UserPreferencesRow>('user_preferences').where({ userId }).first();
    return row ? this.toDomain(row) : null;
  }

  async save(preferences: UserPreferences): Promise<UserPreferences> {
    await this.knexClient('user_preferences').insert({
        userId: preferences.userId,
        preferences: JSON.stringify(preferences.preferences),
        customInstructionsId: preferences.customInstructionsId ?? null,
        createdAt: preferences.createdAt,
        updatedAt: preferences.updatedAt,
      })
      .onConflict('userId')
      .merge({
        preferences: JSON.stringify(preferences.preferences),
        updatedAt: preferences.updatedAt,
      })
      .where('user_preferences.updatedAt', '<=', preferences.updatedAt);

    const authoritative = await this.knexClient<UserPreferencesRow>('user_preferences')
      .where({ userId: preferences.userId })
      .first();
    if (!authoritative) throw new Error('User preferences were not persisted');
    return this.toDomain(authoritative);
  }

  async getCustomInstructions(userId: string): Promise<UserInstructionPreference> {
    const row = await this.knexClient('user_preferences')
      .leftJoin('instructions', 'user_preferences.customInstructionsId', 'instructions.id')
      .where('user_preferences.userId', userId)
      .select('instructions.content', 'instructions.updatedAt')
      .first<{ content: string | null; updatedAt: Date | string | null }>();
    return {
      instructions: row?.content ?? null,
      updatedAt: row?.updatedAt ? new Date(row.updatedAt) : null,
    };
  }

  async replaceCustomInstructions(userId: string, instructions: string | null): Promise<UserInstructionPreference> {
    const normalized = instructions?.trim() || null;
    return this.knexClient.transaction(async (transaction) => {
      const now = new Date();
      await transaction('user_preferences').insert({
        userId,
        preferences: '{}',
        customInstructionsId: null,
        createdAt: now,
        updatedAt: now,
      }).onConflict('userId').ignore();

      const current = await transaction<UserPreferencesRow>('user_preferences')
        .where({ userId })
        .forUpdate()
        .first();
      if (!current) throw new Error('User preferences could not be created');

      if (!normalized) {
        await transaction('user_preferences').where({ userId }).update({ customInstructionsId: null, updatedAt: now });
        if (current.customInstructionsId) {
          await transaction('instructions').where({ id: current.customInstructionsId, userId }).del();
        }
        return { instructions: null, updatedAt: null };
      }

      if (current.customInstructionsId) {
        const updated = await transaction('instructions')
          .where({ id: current.customInstructionsId, userId })
          .update({ content: normalized, updatedAt: now });
        if (updated) {
          await transaction('user_preferences').where({ userId }).update({ updatedAt: now });
          return { instructions: normalized, updatedAt: now };
        }
      }

      const id = uuidv4();
      await transaction('instructions').insert({ id, userId, content: normalized, createdAt: now, updatedAt: now });
      await transaction('user_preferences').where({ userId }).update({ customInstructionsId: id, updatedAt: now });
      if (current.customInstructionsId) {
        await transaction('instructions').where({ id: current.customInstructionsId, userId }).del();
      }
      return { instructions: normalized, updatedAt: now };
    });
  }

  private toDomain(row: UserPreferencesRow): UserPreferences {
    return {
      userId: row.userId,
      preferences: JSON.parse(row.preferences || '{}'),
      customInstructionsId: row.customInstructionsId ?? null,
      createdAt: new Date(row.createdAt),
      updatedAt: new Date(row.updatedAt),
    };
  }
}
