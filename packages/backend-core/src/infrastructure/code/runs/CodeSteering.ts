import type { RunSteeringRequest } from '../../../core/domain/services/runs/RunSteering.js';
import { field, requireCode, type SteeringNote, type Task } from '../../../modules/code/domain/Session.js';
import type { Journal } from '../../../modules/code/infrastructure/persistence/Journal.js';

const allowedFields = new Set(['attempt', 'requestId', 'prompt', 'version']);

// The journal owns the messages. Only the durable run's checkpoint can
// acknowledge them. A pending message remains readable across worker retries.
export function addGuidance(
  row: Task,
  body: Record<string, unknown>,
  receipt: { id: string; hash: string },
  journal: Journal,
) {
  requireCode(
    Object.keys(body).every((key) => allowedFields.has(key)),
    'Steering accepts text only.',
  );
  const turn = row.history.at(-1);
  requireCode(
    row.steerable &&
      !row.routine &&
      row.state === 'running' &&
      row.attempt &&
      row.attempt === body.attempt &&
      turn?.activity?.id === row.attempt &&
      !row.approval,
    'The turn changed or is no longer accepting guidance. Your draft was not sent.',
    409,
  );
  const prompt = field(body.prompt).trim();
  const note: SteeringNote = { id: receipt.id, prompt, status: 'pending', at: new Date().toISOString() };
  const previous = turn.steering;
  turn.steering = [...(previous ?? []), note];
  try {
    journal.save(row, [receipt.id], false, undefined, receipt);
  } catch (error) {
    turn.steering = previous;
    throw error;
  }
}

export function readGuidance(row: Task, request: RunSteeringRequest, journal: Journal) {
  const turn = row.history.at(-1);
  const notes = turn?.steering;
  if (!turn || !notes?.length || turn.activity?.id !== row.attempt) return [];
  const { after, acknowledgeOnly } = request;
  requireCode(
    Number.isSafeInteger(after) && after >= 0 && after <= notes.length,
    'Invalid guidance sequence',
    409,
  );
  const changed = notes.slice(0, after).filter((note) => note.status === 'pending');
  if (changed.length) {
    for (const item of changed) item.status = 'applied';
    try {
      journal.save(row);
    } catch (error) {
      for (const item of changed) item.status = 'pending';
      throw error;
    }
  }
  if (acknowledgeOnly || row.approval) return [];
  // Bound the input per model call, leaving later messages in the journal.
  return notes.slice(after, after + 4).map((item, index) => ({
    sequence: after + index + 1,
    text: item.prompt,
  }));
}
