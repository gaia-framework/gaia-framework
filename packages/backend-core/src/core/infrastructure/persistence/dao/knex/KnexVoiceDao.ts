import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import { VoiceDao } from '../VoiceDao.js';
import { UserVoice } from '../../../../domain/models/voices/UserVoice.js';
import { v4 as uuidv4 } from 'uuid';
import CoreTypes from '../../../di/types.js';
import { readDatabaseTimestamp } from './DatabaseTimestamp.js';

const postgresVoiceId = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

@injectable()
export class KnexVoiceDao implements VoiceDao {
  private readonly knexClient: Knex;

  constructor(@inject(CoreTypes.KnexClient) knexClient: Knex) {
    this.knexClient = knexClient;
  }

  async saveVoice(voice: UserVoice): Promise<UserVoice> {
    const id = voice.id ?? uuidv4();

    return this.knexClient.transaction(async (transaction) => {
      await transaction('voices').insert({
        ...voice,
        id,
        metadata: voice.metadata ? JSON.stringify(voice.metadata) : null,
      });

      const saved = await transaction('voices').where({ id }).first();
      if (!saved) throw new Error('Saved voice could not be read back.');

      return this.toVoice(saved);
    });
  }

  async reserveVoiceName(userId: string, name: string, reservationId: string): Promise<boolean> {
    const inserted = await this.knexClient('voice_name_reservations')
      .insert({ userId, name, id: reservationId })
      .onConflict(['userId', 'name'])
      .ignore()
      .returning('id');

    return inserted.length > 0;
  }

  async releaseVoiceName(reservationId: string): Promise<void> {
    await this.knexClient('voice_name_reservations').where({ id: reservationId }).del();
  }

  async getVoiceById(id: string): Promise<UserVoice | null> {
    // PostgreSQL stores UUIDs; SQLite/custom historic IDs remain valid in SQLite.
    if (this.knexClient.client.config.client === 'pg' && !postgresVoiceId.test(id)) return null;

    const voice = await this.knexClient('voices').where({ id }).first();
    return voice ? this.toVoice(voice) : null;
  }

  async getVoicesByUser(userId: string): Promise<UserVoice[]> {
    const rows = await this.knexClient('voices').where({ userId });
    return rows.map((row) => this.toVoice(row));
  }

  async getVoicesByProvider(provider: string): Promise<UserVoice[]> {
    const rows = await this.knexClient('voices').where({ provider });
    return rows.map((row) => this.toVoice(row));
  }

  async getVoiceByExternalId(provider: string, externalVoiceId: string): Promise<UserVoice | null> {
    const voice = await this.knexClient('voices').where({ provider, externalVoiceId }).first();
    return voice ? this.toVoice(voice) : null;
  }

  async getVoiceByNameAndUserId(name: string, userId: string): Promise<UserVoice | null> {
    const voice = await this.knexClient('voices').where({ name, userId }).first();
    return voice ? this.toVoice(voice) : null;
  }

  async updateVoice(id: string, updates: Partial<UserVoice>): Promise<UserVoice | null> {
    await this.knexClient('voices')
      .where({ id })
      .update({
        ...updates,
        ...(updates.metadata === undefined ? {} : { metadata: JSON.stringify(updates.metadata) }),
      });
    const updated = await this.knexClient('voices').where({ id }).first();
    return updated ? this.toVoice(updated) : null;
  }

  private toVoice(row: UserVoice): UserVoice {
    const metadata: unknown = row.metadata;

    return {
      ...row,
      createdAt: readDatabaseTimestamp(row.createdAt),
      updatedAt: row.updatedAt == null ? undefined : readDatabaseTimestamp(row.updatedAt),
      metadata: typeof metadata === 'string' ? JSON.parse(metadata) : row.metadata,
    };
  }

  async deleteVoice(id: string): Promise<void> {
    await this.knexClient('voices').where({ id }).del();
  }
}
