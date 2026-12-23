import { randomUUID } from 'node:crypto';
import { TeamError } from '../../models/subagents/AgentTeam.js';
import type { AgentTeam, TeamCommand, TeamTask } from '../../models/subagents/AgentTeam.js';
import { taskFor } from './AgentTeamPlan.js';

function current(task?: TeamTask) {
  const attempt = task?.attempts.at(-1);
  if (!task?.allowMessages || task.state !== 'assigned' || !attempt)
    throw new TeamError('team_notes_disabled', 'Both assignments must be active and permit messages.');
  return attempt;
}

export function exchangeNotes(board: AgentTeam, command: Extract<TeamCommand, {kind: 'send' | 'inbox' | 'ack'}>, id: string, now: Date) {
  if (!board.limits.messaging) throw new TeamError('team_notes_disabled', 'Messaging is disabled.');

  const sender = board.tasks.find(task => task.attempts.at(-1)?.childRunId === command.runId);
  current(sender);

  if (command.kind === 'ack') {
    const item = board.notes.find(note => note.id === command.noteId && note.recipientRunId === command.runId);
    if (!item?.deliveredAt) throw new TeamError('invalid_recipient', 'Retrieve the note before acknowledging it.');
    item.acknowledgedAt ??= now.toISOString();
    return { acknowledgedAt: item.acknowledgedAt };
  }
  if (command.kind === 'inbox') {
    const pending = board.notes.filter(note => note.recipientRunId === command.runId &&
      (!note.deliveredAt || (command.includeUnacknowledged && !note.acknowledgedAt)));
    // Limit one context update. A later checkpoint collects the remaining unread notes.
    const notes = [];
    let characters = 0;
    for (const note of pending) {
      if (characters + note.text.length > 12_000 || notes.length >= 24) break;
      characters += note.text.length;
      note.deliveredAt ??= now.toISOString();
      const { id, from, text, kind, replyTo } = note;
      notes.push({ id, from, text, kind, replyTo });
    }
    const remaining = pending.length - notes.length;
    return { notes, ...(remaining > 0 && { remaining }) };
  }

  const broadcast = command.noteKind === 'broadcast';
  const targets = broadcast
    ? board.tasks.filter(item => item !== sender && item.allowMessages && item.state === 'assigned')
    : [taskFor(board, command.to)];
  if (!targets.length || (broadcast && command.replyTo))
    throw new TeamError('invalid_recipient', 'Broadcasts need active peers and cannot be replies.');
  const recipient = current(targets[0]);
  if (recipient.childRunId === command.runId || !sender)
    throw new TeamError('invalid_recipient', 'Choose another active teammate.');

  if (command.replyTo && !board.notes.some(item => item.id === command.replyTo && item.deliveredAt &&
      item.senderRunId === recipient.childRunId && item.recipientRunId === command.runId))
    throw new TeamError('invalid_recipient', 'Reply to a retrieved note from this assignment.');

  if (board.notes.length + targets.length > board.limits.maxNotes)
    throw new TeamError('team_note_limit', 'This team has reached its message budget. Continue without retrying.', 429);

  const copies = targets.map((target, index) => ({
    id: index ? randomUUID() : id, kind: command.noteKind ?? 'info', replyTo: command.replyTo,
    from: sender.key, to: target.key, text: command.text, createdAt: now.toISOString(),
    senderRunId: command.runId, recipientRunId: current(target).childRunId,
  }));
  board.notes.push(...copies);
  return { id, status: 'queued' };
}
