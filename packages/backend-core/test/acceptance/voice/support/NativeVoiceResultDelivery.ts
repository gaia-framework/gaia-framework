import assert from 'node:assert/strict';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

export interface NativeVoiceResultDeliveryScope {
  databasePath: string;
  userId: string;
  conversationId: string;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function validateResultDeliveryScope(scope: NativeVoiceResultDeliveryScope): void {
  assert(isAbsolute(scope.databasePath) && basename(scope.databasePath) === 'candidate.sqlite');
  assert(basename(dirname(scope.databasePath)).startsWith('gaia-subagent-integration-'));
  assert.equal(resolve(dirname(dirname(scope.databasePath))), resolve(tmpdir()), 'Use only an explicitly owned disposable candidate');
  assert(uuid.test(scope.userId) && uuid.test(scope.conversationId));
}

function resultDeliveryState(row: Record<string, unknown>, epoch: string): string {
  if (row.runStatus !== 'completed') return 'pending';
  assert(typeof row.delegation === 'string' && typeof row.id === 'string');
  const record = JSON.parse(row.delegation) as {
    resultDelivered?: boolean;
    delivery?: { state?: string; epoch?: number; commandId?: string };
  };
  const delivery = record.delivery;

  if (delivery?.epoch !== Number(epoch) || delivery.commandId !== `result:${row.id}:${epoch}`)
    return 'pending';
  if (delivery.state === 'accepted') return record.resultDelivered === true ? 'accepted' : 'pending';

  return delivery.state === 'sent' || delivery.state === 'uncertain' ? delivery.state : 'pending';
}

/** Provider command acceptance only. Captions and native playback must be qualified separately. */
export function readNativeVoiceResultDelivery(scope: NativeVoiceResultDeliveryScope, url: URL) {
  const { sessionId, runId, epoch, generation } = Object.fromEntries(url.searchParams);
  assert(uuid.test(sessionId ?? '') && uuid.test(runId ?? ''));
  assert(/^[1-9]\d{0,8}$/.test(epoch ?? '') && /^[1-9]\d{0,8}$/.test(generation ?? ''));
  assert.deepEqual([...url.searchParams.keys()].sort((left, right) => left.localeCompare(right)), ['epoch', 'generation', 'runId', 'sessionId']);

  const database = new DatabaseSync(scope.databasePath, { readOnly: true });

  try {
    const rows = database.prepare(`
      SELECT s.epoch, s.generation, s.status, d.id, d.delegation, r.status AS runStatus
      FROM voice_sessions s
      JOIN voice_delegations d ON d.sessionId = s.sessionId
      JOIN runs r ON r.id = d.runId AND r.userId = s.userId AND r.conversationId = s.conversationId
      WHERE s.userId = ? AND s.conversationId = ? AND s.sessionId = ? AND d.runId = ?
    `).all(scope.userId, scope.conversationId, sessionId, runId);

    if (!rows.length) return { status: 404, body: {} };
    if (rows.some(row => row.epoch !== Number(epoch) || row.generation !== Number(generation) || row.status !== 'active'))
      return { status: 409, body: {} };

    const states = new Set(rows.map(row => resultDeliveryState(row, epoch)));
    const state = ['accepted', 'uncertain', 'sent'].find(value => states.has(value)) ?? 'pending';

    return { status: 200, body: { state, epoch: Number(epoch) } };
  } finally {
    database.close();
  }
}
