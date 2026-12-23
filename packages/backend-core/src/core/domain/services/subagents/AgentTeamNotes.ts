import { TeamError } from '../../models/subagents/AgentTeam.js';
import type { AgentTeam, TeamCommand, TeamTask } from '../../models/subagents/AgentTeam.js';
import { taskFor } from './AgentTeamPlan.js';

function current(task?: TeamTask) {
  const attempt = task?.attempts.at(-1);
  if (!task?.allowMessages || task.state !== 'assigned' || !attempt)
    throw new TeamError('team_notes_disabled', 'Both assignments must be active and permit messages.');
  return attempt;
}

export function exchangeNotes(board: AgentTeam, command: Extract<TeamCommand, {kind: 'send' | 'inbox'}>, id: string, now: Date) {
  if (!board.limits.messaging) throw new TeamError('team_notes_disabled', 'Messaging is disabled.');

  const sender = board.tasks.find(task => task.attempts.at(-1)?.childRunId === command.runId);
  current(sender);

  if (command.kind === 'inbox') {
    const notes = board.notes.filter(note => note.recipientRunId === command.runId && !note.deliveredAt);
    for (const note of notes) note.deliveredAt = now.toISOString();
    return { notes: notes.map(({ from, text }) => ({ from, text })) };
  }

  const recipient = current(taskFor(board, command.to));
  if (recipient.childRunId === command.runId || !sender)
    throw new TeamError('invalid_recipient', 'Choose another active teammate.');

  const previous = board.notes.filter(note => note.senderRunId === command.runId);
  const last = previous.at(-1);
  if (board.notes.length >= board.limits.maxNotes || previous.length >= 8 ||
      (last && now.getTime() - Date.parse(last.createdAt) < 2000))
    throw new TeamError('team_note_limit', 'Note limit reached. Continue working without retrying.', 429);

  board.notes.push({
    id, from: sender.key, to: command.to, text: command.text, createdAt: now.toISOString(),
    senderRunId: command.runId, recipientRunId: recipient.childRunId,
  });
  return { id, status: 'queued' };
}
