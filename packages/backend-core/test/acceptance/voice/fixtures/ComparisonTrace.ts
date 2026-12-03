import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const marks = async (dir: string, file: string) => {
  try {
    return (await readFile(join(dir, file), 'utf8')).trim().split('\n').filter(Boolean).map(row => JSON.parse(row));
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
};
export async function until<T>(fn: () => T | undefined | Promise<T | undefined>, description: string, ms = 25_000) {
  const end = Date.now() + ms;
  do {
    const value = await fn();
    if (value !== undefined) return value;
    await delay(100);
  } while (Date.now() < end);
  throw new Error('Timed out waiting for ' + description);
}

/** Capture persisted work without including tool payloads or transcripts. */
export function calculatorRunHistory(directory: string, conversationId: string) {
  const db = new DatabaseSync(join(directory, 'candidate.sqlite'), { readOnly: true });
  try {
    const runs = db.prepare('SELECT id, status, statusDetail FROM runs WHERE conversationId = ? ORDER BY createdAt').all(conversationId);
    const approvals = db.prepare('SELECT id, status FROM run_approval_requests WHERE runId = ? ORDER BY createdAt');
    const events = db.prepare('SELECT sequence, type FROM run_events WHERE runId = ? ORDER BY sequence');

    return runs.map(run => ({ ...run, approvals: approvals.all(run.id), events: events.all(run.id) }));
  } finally {
    db.close();
  }
}
