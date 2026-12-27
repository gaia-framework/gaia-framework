import type { ConfigService } from '@gaia-framework/config';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ConversationAppService } from '../../../core/application/services/conversations/ConversationAppService.js';
import type { VoiceContextService } from '../../../core/application/services/voice/session/VoiceContextService.js';
import type { VoiceModelCatalogService } from '../../../core/application/services/voice/session/VoiceModelCatalogService.js';
import type { VoiceModel, VoiceSessionRecord } from '../../../core/domain/models/voice/VoiceSession.js';
import type { VoiceSessionRepository } from '../../../core/domain/ports/repositories/voice/VoiceSessionRepository.js';
import type { LoggerService } from '../../../core/domain/ports/services/LoggerService.js';
import Types from '../../../core/infrastructure/di/types.js';
import { requireCode } from '../../../modules/code/domain/Session.js';
import type { UserAppService } from '../../../modules/user/application/services/UserAppService.js';
import { getActiveContainer } from '../../runtime/runtimeContext.js';

const leaseMs = 30_000;

type Admission = {
  /** Replacing the provider connection must never extend the original server policy. */
  startedAt?: number;
  owner: string;
  journal: DatabaseSync;
  model: VoiceModel;
  voice: string;
  signal: AbortSignal;
  verify: () => Promise<void>;
  current: () => boolean;
  fail: () => void;
};

export type ManagedCall = {
  session: VoiceSessionRecord;
  ready(providerSessionId: string): Promise<void>;
  close(): Promise<void>;
};

type Registration = Pick<VoiceSessionRecord, 'userId' | 'conversationId' | 'ownerId' | 'sessionId'>;

function matches(record: VoiceSessionRecord | undefined, id: Registration): record is VoiceSessionRecord {
  return (
    !!record &&
    record.sessionId === id.sessionId &&
    record.userId === id.userId &&
    record.ownerId === id.ownerId &&
    record.conversationId === id.conversationId &&
    record.assistantRecordingScope === 'off' &&
    record.generation === 1 &&
    record.epoch === 1 &&
    record.mediaGeneration === 1
  );
}

/** Keep only the identifiers needed to recover calls left behind by a process exit. */
function recoveryLedger(
  db: DatabaseSync,
  owner: string,
  users: UserAppService,
  sessions: VoiceSessionRepository,
  logger: LoggerService,
) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS code_voice_workers (
      sessionId TEXT PRIMARY KEY,
      owner TEXT NOT NULL,
      userId TEXT NOT NULL,
      conversationId TEXT NOT NULL,
      ownerId TEXT NOT NULL,
      checkAt INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS code_voice_worker_due ON code_voice_workers(owner, checkAt);
  `);

  function register(record: Registration) {
    db.prepare(
      'INSERT INTO code_voice_workers (sessionId,owner,userId,conversationId,ownerId,checkAt) VALUES (?,?,?,?,?,?)',
    ).run(
      record.sessionId,
      owner,
      record.userId,
      record.conversationId,
      record.ownerId,
      Date.now() + leaseMs * 2,
    );
  }

  async function retire(id: Registration, expiredOnly = false) {
    try {
      const record = await sessions.find(id.sessionId, id.userId);
      if (!matches(record, id)) return;
      if (expiredOnly && record.leaseExpiresAt > Date.now()) return;

      const actor = await users.findByUserId(id.userId);
      if (
        !actor ||
        actor.id !== id.userId ||
        actor.id === owner ||
        actor.type !== 'service' ||
        actor.role !== 'user' ||
        actor.createdBy !== owner ||
        actor.email ||
        actor.status !== 'active'
      )
        return;

      // An epoch/generation change between the read and the write fences the
      // old owner out. Once closed, the repository disallows replacement.
      const retired = await sessions.update({
        ...record,
        status: 'closed',
        leaseExpiresAt: 0,
        updatedAt: Date.now(),
      });
      if (!retired) return;
      // This app operation removes only the temporary actor and its owned
      // conversation, realtime session, epochs and worker bindings atomically.
      await users.deleteUser(id.userId);
      db.prepare('DELETE FROM code_voice_workers WHERE sessionId=? AND owner=?').run(id.sessionId, owner);
    } catch {
      logger.warn('Could not remove isolated Code voice session', { sessionId: id.sessionId });
    }
  }

  async function recover() {
    // Claim a small batch only from the verified owner's Code journal. No
    // enumeration of personal conversations or guesses based on account names.
    const now = Date.now();
    const rows = db
      .prepare(
        `
      UPDATE code_voice_workers SET checkAt=?
        WHERE sessionId IN (SELECT sessionId FROM code_voice_workers
          WHERE owner=? AND checkAt<=? ORDER BY checkAt LIMIT 4)
        RETURNING sessionId,userId,ownerId,conversationId
    `,
      )
      .all(now + leaseMs * 2, owner, now) as Registration[];
    for (const row of rows) await retire(row, true);
  }

  return { register, recover, retire };
}

/**
 * A Code call can start before a task exists. Give the worker a private, empty
 * Core conversation, never the caller's Assistant thread or a task's Run actor.
 * Only Code's own archive receives captions and assistant replies.
 */
export async function managedCall(input: Admission, container = getActiveContainer()): Promise<ManagedCall> {
  const { owner, signal, current, verify, voice } = input;
  const catalog = container.get<VoiceModelCatalogService>(Types.VoiceModelCatalogService);
  const { model } = catalog.resolveLive(input.model.id, voice);
  const transport = model.appTransports;
  requireCode(
    model.provider === input.model.provider &&
      model.providerModel === input.model.providerModel &&
      model.audio.encoding === 'pcm16le' &&
      model.audio.sampleRate === 24_000 &&
      model.audio.channels === 1 &&
      transport?.supported.includes('websocket') &&
      (transport.preferred === 'websocket' || transport.websocketFallbackEnabled) &&
      (model.capabilities.delegationModes?.includes('client') ?? true),
    'This voice model requires a different connection.',
    409,
  );

  const users = container.get<UserAppService>(Types.UserAppService);
  const conversations = container.get<ConversationAppService>(Types.ConversationAppService);
  const context = container.get<VoiceContextService>(Types.VoiceContextService);
  const sessions = container.get<VoiceSessionRepository>(Types.VoiceSessionRepository);
  const logger = container.get<LoggerService>(Types.LoggerService);
  const config = container.get<ConfigService>(Types.ConfigService);
  const duration = config.getOptionalNumber('ai.speech.live.sessionMs') ?? 1_800_000;

  function check() {
    signal.throwIfAborted();
    requireCode(current(), 'Call ended.', 410);
    if (input.startedAt !== undefined) {
      requireCode(Date.now() < input.startedAt + duration, 'Call expired.', 410);
    }
  }

  check();
  await verify();
  check();
  const ledger = recoveryLedger(input.journal, owner, users, sessions, logger);
  await ledger.recover();
  check();
  const sessionId = randomUUID();
  const actor = await users.createUser({
    name: 'Code voice ' + sessionId,
    provider: 'service',
    role: 'user',
    type: 'service',
    createdBy: owner,
  });
  requireCode(
    actor.type === 'service' && actor.role === 'user' && actor.id !== owner && actor.createdBy === owner,
    'Could not create an isolated voice identity.',
    403,
  );

  const registration = { sessionId, userId: actor.id, ownerId: randomUUID(), conversationId: randomUUID() };
  let session: VoiceSessionRecord;
  let admitted = false;

  try {
    check();
    await conversations.createConversation(
      {
        userId: actor.id,
        title: 'Code voice',
        model: model.id,
        fresh: true,
        delegation: { enabled: false },
      },
      undefined,
      { conversationId: registration.conversationId },
    );
    await context.authorize(actor.id, registration.conversationId);
    await verify();
    check();
    const now = Date.now();
    session = {
      ...registration,
      epoch: 1,
      generation: 1,
      mediaGeneration: 1,
      clientTransport: 'websocket',
      modelId: model.id,
      voice,
      status: 'connecting',
      delegationMode: 'client',
      tools: [],
      assistantRecordingScope: 'off',
      fullCallRecordingEnabled: false,
      recordingStatus: 'off',
      usageComplete: false,
      contextRevision: 0,
      startedAt: input.startedAt ?? now,
      updatedAt: now,
      leaseExpiresAt: Math.min(now + leaseMs, (input.startedAt ?? now) + duration),
    };
    await sessions.create(session);
    admitted = true;
    ledger.register(session);
    check();
    requireCode(Date.now() < session.leaseExpiresAt, 'Call expired during startup.', 410);
  } catch (error) {
    if (admitted) await ledger.retire(registration);
    else await users.deleteUser(actor.id);
    throw error;
  }

  let pending = Promise.resolve();
  let closing: Promise<void> | undefined;
  let expires: NodeJS.Timeout;
  const deadline = session.startedAt + duration;
  const heartbeat = setInterval(() => {
    void renew().catch(stop);
  }, leaseMs / 3).unref();

  function stop() {
    if (closing) return;
    void close();
    input.fail();
  }

  function scheduleExpiry() {
    clearTimeout(expires);
    expires = setTimeout(stop, Math.min(deadline, session.leaseExpiresAt) - Date.now()).unref();
  }

  function assertLive() {
    check();
    requireCode(!closing && Date.now() < Math.min(deadline, session.leaseExpiresAt), 'Call ended.', 410);
  }

  // Serialize the provider's ready event with lease refresh and retirement.
  function renew(providerSessionId?: string) {
    const work = pending.then(async () => {
      assertLive();
      await verify();
      const saved = await sessions.find(sessionId, actor.id);
      requireCode(
        matches(saved, registration) &&
          saved.status === session.status &&
          saved.modelId === model.id &&
          saved.voice === voice &&
          saved.leaseExpiresAt > Date.now(),
        'Voice ownership changed.',
        410,
      );
      assertLive();
      if (providerSessionId !== undefined) {
        requireCode(session.status === 'connecting' && !!providerSessionId.trim(), 'Invalid voice epoch.');
        await sessions.saveEpoch(session, providerSessionId);
        assertLive();
      }
      const now = Date.now();
      const next: VoiceSessionRecord = {
        ...session,
        status: providerSessionId ? 'active' : session.status,
        updatedAt: now,
        leaseExpiresAt: Math.min(deadline, now + leaseMs),
      };
      requireCode(await sessions.update(next), 'Voice ownership changed.', 410);
      assertLive();
      Object.assign(session, next);
      scheduleExpiry();
    });
    pending = work.catch(() => undefined);
    return work;
  }

  function close() {
    if (!closing) {
      clearInterval(heartbeat);
      clearTimeout(expires);
      signal.removeEventListener('abort', stop);
      closing = pending.then(() => ledger.retire(registration));
    }
    return closing;
  }

  signal.addEventListener('abort', stop, { once: true });
  scheduleExpiry();
  return {
    session: { ...session },
    async ready(providerSessionId) {
      try {
        await renew(providerSessionId);
      } catch (error) {
        stop();
        throw error;
      }
    },
    close,
  };
}
