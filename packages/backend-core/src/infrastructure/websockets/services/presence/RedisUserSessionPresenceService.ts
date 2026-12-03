import { inject, injectable } from 'inversify';
import type { RedisClientType } from 'redis';
import CoreTypes from '../../../../core/infrastructure/di/types.js';
import type { LoggerService } from '../../../../core/domain/ports/services/LoggerService.js';
import type {
  RecordUserSessionPresenceInput,
  RecordUserSessionPresenceResult,
  UserSessionPresenceService,
  UserSessionPresenceSnapshot,
} from '../../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';
import type { RedisClientManager } from '../../../../shared/cache/redis/RedisClientManager.js';

type SerializedUserSessionPresenceSnapshot = Omit<UserSessionPresenceSnapshot, 'lastInteractionAt' | 'serverSeenAt'> & {
  lastInteractionAt: string | null;
  serverSeenAt: string;
};

const SNAPSHOT_TTL_SECONDS = 45;
const INDEX_TTL_SECONDS = 120;
const RECORD_SNAPSHOT_SCRIPT = `
local existing = redis.call("get", KEYS[1])
if existing then
  local decodedOk, decoded = pcall(cjson.decode, existing)
  if decodedOk and decoded["seq"] and tonumber(ARGV[1]) < tonumber(decoded["seq"]) then
    return { 0, existing }
  end
end

redis.call("set", KEYS[1], ARGV[2], "EX", ARGV[3])
redis.call("sadd", KEYS[2], KEYS[1])
redis.call("expire", KEYS[2], ARGV[4])
return { 1, ARGV[2] }
`;

@injectable()
export class RedisUserSessionPresenceService implements UserSessionPresenceService {
  constructor(
    @inject(CoreTypes.RedisClientManager)
    private readonly redisClientManager: RedisClientManager,
    @inject(CoreTypes.LoggerService)
    private readonly loggerService: LoggerService,
  ) {}

  async recordSnapshot(input: RecordUserSessionPresenceInput): Promise<RecordUserSessionPresenceResult> {
    const snapshot: UserSessionPresenceSnapshot = {
      ...input,
      serverSeenAt: new Date(),
    };

    try {
      const client = this.getRedisClient();
      const key = this.getSnapshotKey(input.userId, input.deviceId, input.sessionId);
      const serialized = this.serializeSnapshot(snapshot);
      const indexKey = this.getUserIndexKey(input.userId);
      const result = await client.eval(RECORD_SNAPSHOT_SCRIPT, {
        keys: [key, indexKey],
        arguments: [
          String(input.seq),
          serialized,
          String(SNAPSHOT_TTL_SECONDS),
          String(INDEX_TTL_SECONDS),
        ],
      });
      const [accepted, storedSnapshot] = this.parseRecordResult(result);
      if (!accepted) {
        const parsedExisting = this.deserializeSnapshot(storedSnapshot);
        if (parsedExisting) {
          return {
            accepted: false,
            reason: 'stale_sequence',
            snapshot: parsedExisting,
          };
        }
      }

      return {
        accepted: true,
        snapshot,
      };
    } catch (error: any) {
      this.loggerService.warn('[RedisUserSessionPresenceService] Failed to record snapshot', {
        userId: input.userId,
        deviceId: input.deviceId,
        sessionId: input.sessionId,
        error: error?.message || String(error),
      });

      return {
        accepted: true,
        snapshot,
      };
    }
  }

  async listSnapshotsForUser(userId: string): Promise<UserSessionPresenceSnapshot[]> {
    try {
      const client = this.getRedisClient();
      const indexKey = this.getUserIndexKey(userId);
      const snapshotKeys = await client.sMembers(indexKey);

      if (snapshotKeys.length === 0) {
        return [];
      }

      const rawSnapshots = await Promise.all(snapshotKeys.map((key) => client.get(key)));
      const missingKeys: string[] = [];
      const snapshots: UserSessionPresenceSnapshot[] = [];

      rawSnapshots.forEach((rawSnapshot, index) => {
        if (!rawSnapshot) {
          missingKeys.push(snapshotKeys[index]);
          return;
        }

        const parsedSnapshot = this.deserializeSnapshot(rawSnapshot);
        if (!parsedSnapshot) {
          missingKeys.push(snapshotKeys[index]);
          return;
        }

        snapshots.push(parsedSnapshot);
      });

      if (missingKeys.length > 0) {
        await client.sRem(indexKey, missingKeys);
      }

      return snapshots;
    } catch (error: any) {
      this.loggerService.warn('[RedisUserSessionPresenceService] Failed to list snapshots for user', {
        userId,
        error: error?.message || String(error),
      });
      return [];
    }
  }

  async removeSnapshot(userId: string, deviceId: string, sessionId: string): Promise<void> {
    try {
      const client = this.getRedisClient();
      const snapshotKey = this.getSnapshotKey(userId, deviceId, sessionId);
      await client.del(snapshotKey);
      await client.sRem(this.getUserIndexKey(userId), snapshotKey);
    } catch (error: any) {
      this.loggerService.warn('[RedisUserSessionPresenceService] Failed to remove snapshot', {
        userId,
        deviceId,
        sessionId,
        error: error?.message || String(error),
      });
    }
  }

  private getRedisClient(): RedisClientType {
    return this.redisClientManager.getClient() as RedisClientType;
  }

  private getSnapshotKey(userId: string, deviceId: string, sessionId: string): string {
    return `${this.getUserKeyPrefix(userId)}:${deviceId}:${sessionId}`;
  }

  private getUserIndexKey(userId: string): string {
    return `${this.getUserKeyPrefix(userId)}:index`;
  }

  private getUserKeyPrefix(userId: string): string {
    // The Lua update must keep the snapshot and index in the same cluster slot.
    // Legacy presence keys expire naturally; authentication keys are separate.
    return `presence:{${encodeURIComponent(userId)}}`;
  }

  private serializeSnapshot(snapshot: UserSessionPresenceSnapshot): string {
    const serializedSnapshot: SerializedUserSessionPresenceSnapshot = {
      ...snapshot,
      lastInteractionAt: snapshot.lastInteractionAt?.toISOString() ?? null,
      serverSeenAt: snapshot.serverSeenAt.toISOString(),
    };

    return JSON.stringify(serializedSnapshot);
  }

  private deserializeSnapshot(rawSnapshot: string): UserSessionPresenceSnapshot | null {
    try {
      const snapshot = JSON.parse(rawSnapshot) as SerializedUserSessionPresenceSnapshot;
      return {
        ...snapshot,
        lastInteractionAt: snapshot.lastInteractionAt ? new Date(snapshot.lastInteractionAt) : null,
        serverSeenAt: new Date(snapshot.serverSeenAt),
      };
    } catch {
      return null;
    }
  }

  private parseRecordResult(result: unknown): [boolean, string] {
    if (!Array.isArray(result) || result.length !== 2) {
      throw new Error('Redis returned an invalid presence update result');
    }

    const accepted = Number(result[0]) === 1;
    const storedSnapshot = Buffer.isBuffer(result[1])
      ? result[1].toString('utf8')
      : String(result[1]);
    return [accepted, storedSnapshot];
  }
}
