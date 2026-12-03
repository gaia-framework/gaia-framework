import { injectable } from 'inversify';
import {
  RecordUserSessionPresenceInput,
  RecordUserSessionPresenceResult,
  UserSessionPresenceService,
  UserSessionPresenceSnapshot,
} from '../../../../core/domain/ports/services/realtime/UserSessionPresenceService.js';

const SNAPSHOT_TTL_MS = 45_000;

@injectable()
export class InMemoryUserSessionPresenceService implements UserSessionPresenceService {
  private readonly snapshots = new Map<string, UserSessionPresenceSnapshot>();
  private readonly userIndex = new Map<string, Set<string>>();
  private readonly cleanupHandles = new Map<string, NodeJS.Timeout>();

  async recordSnapshot(input: RecordUserSessionPresenceInput): Promise<RecordUserSessionPresenceResult> {
    this.cleanupExpiredSnapshots();

    const key = this.getSnapshotKey(input.userId, input.deviceId, input.sessionId);
    const existing = this.snapshots.get(key);
    if (existing && input.seq < existing.seq) {
      return {
        accepted: false,
        reason: 'stale_sequence',
        snapshot: existing,
      };
    }

    const snapshot: UserSessionPresenceSnapshot = {
      ...input,
      serverSeenAt: new Date(),
    };

    this.snapshots.set(key, snapshot);
    this.indexSnapshot(input.userId, key);
    this.scheduleCleanup(input.userId, key);

    return {
      accepted: true,
      snapshot,
    };
  }

  async listSnapshotsForUser(userId: string): Promise<UserSessionPresenceSnapshot[]> {
    this.cleanupExpiredSnapshots();

    const keys = this.userIndex.get(userId);
    if (!keys || keys.size === 0) {
      return [];
    }

    const snapshots: UserSessionPresenceSnapshot[] = [];
    for (const key of keys) {
      const snapshot = this.snapshots.get(key);
      if (snapshot) {
        snapshots.push(snapshot);
      }
    }

    return snapshots;
  }

  async removeSnapshot(userId: string, deviceId: string, sessionId: string): Promise<void> {
    const key = this.getSnapshotKey(userId, deviceId, sessionId);
    this.deleteSnapshot(userId, key);
  }

  private getSnapshotKey(userId: string, deviceId: string, sessionId: string): string {
    return `presence:${userId}:${deviceId}:${sessionId}`;
  }

  private indexSnapshot(userId: string, key: string): void {
    const keys = this.userIndex.get(userId) ?? new Set<string>();
    keys.add(key);
    this.userIndex.set(userId, keys);
  }

  private scheduleCleanup(userId: string, key: string): void {
    const existingHandle = this.cleanupHandles.get(key);
    if (existingHandle) {
      clearTimeout(existingHandle);
    }

    const handle = setTimeout(() => {
      this.deleteSnapshot(userId, key);
    }, SNAPSHOT_TTL_MS);
    handle.unref?.();
    this.cleanupHandles.set(key, handle);
  }

  private deleteSnapshot(userId: string, key: string): void {
    this.snapshots.delete(key);

    const existingHandle = this.cleanupHandles.get(key);
    if (existingHandle) {
      clearTimeout(existingHandle);
      this.cleanupHandles.delete(key);
    }

    const keys = this.userIndex.get(userId);
    if (!keys) {
      return;
    }

    keys.delete(key);
    if (keys.size === 0) {
      this.userIndex.delete(userId);
    }
  }

  private cleanupExpiredSnapshots(): void {
    const cutoff = Date.now() - SNAPSHOT_TTL_MS;

    for (const [key, snapshot] of this.snapshots.entries()) {
      if (snapshot.serverSeenAt.getTime() >= cutoff) {
        continue;
      }

      this.deleteSnapshot(snapshot.userId, key);
    }
  }
}