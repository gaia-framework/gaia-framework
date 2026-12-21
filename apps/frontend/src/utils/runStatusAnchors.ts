import type { RunDto } from '@gaia-framework/browser-sdk';
import type { ChatMessage } from '../types';

/** Prefer the first visible assistant segment. Keep unanswered failures and cancellations by their request. */
export function runStatusAnchors(messages: ChatMessage[], runs: RunDto[], visible: (message: ChatMessage) => boolean) {
  const byRun = new Map(runs.map(run => [run.id, run]));
  const byResult = new Map(runs.filter(run => run.resultMessageId).map(run => [run.resultMessageId, run]));
  const anchored = new Set<string>();
  const voiceRuns = new Set(messages.filter(message => message.voice).flatMap(message => {
    const run = message.runId ? byRun.get(message.runId) : message.id ? byResult.get(message.id) : undefined;
    return run ? [run.id] : [];
  }));
  const rows = new Map<number, RunDto>();
  const requests = new Map<string, number>();
  const requestsByRun = new Map<string, number>();
  messages.forEach((message, index) => {
    if (message.role === 'user' && !message.voice && visible(message)) {
      if (message.id) requests.set(message.id, index);
      if (message.runId) requestsByRun.set(message.runId, index);
    }
    if (message.role !== 'assistant' || message.voice || !visible(message)) return;
    const run = message.runId ? byRun.get(message.runId) : message.id ? byResult.get(message.id) : undefined;
    if (!run || anchored.has(run.id)) return;
    anchored.add(run.id);
    rows.set(index, run);
  });
  const unanswered = new Map<number, RunDto[]>();
  const unanchored: RunDto[] = [];
  for (const run of byRun.values()) {
    if (anchored.has(run.id) || voiceRuns.has(run.id)) continue;
    if (run.status === 'running' || run.status === 'queued') unanchored.push(run);
    if (run.status !== 'failed' && run.status !== 'cancelled') continue;
    const request = requests.get(run.triggerMessageId ?? '') ?? requestsByRun.get(run.id);
    if (request !== undefined) unanswered.set(request, [...(unanswered.get(request) ?? []), run]);
  }
  return { rows, unanchored, unanswered };
}
