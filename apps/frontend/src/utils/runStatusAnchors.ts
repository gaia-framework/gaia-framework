import type { RunDto } from '@gaia-framework/browser-sdk';
import type { ChatMessage } from '../types';

/** Attach one row to the first visible assistant segment, without combining or removing messages. */
export function runStatusAnchors(messages: ChatMessage[], runs: RunDto[], visible: (message: ChatMessage) => boolean) {
  const byRun = new Map(runs.map(run => [run.id, run]));
  const byResult = new Map(runs.filter(run => run.resultMessageId).map(run => [run.resultMessageId, run]));
  const anchored = new Set<string>();
  const voiceRuns = new Set(messages.filter(message => message.voice).flatMap(message => {
    const run = message.runId ? byRun.get(message.runId) : message.id ? byResult.get(message.id) : undefined;
    return run ? [run.id] : [];
  }));
  const rows = new Map<number, RunDto>();
  messages.forEach((message, index) => {
    if (message.role !== 'assistant' || message.voice || !visible(message)) return;
    const run = message.runId ? byRun.get(message.runId) : message.id ? byResult.get(message.id) : undefined;
    if (!run || anchored.has(run.id)) return;
    anchored.add(run.id);
    rows.set(index, run);
  });
  return { rows, unanchored: [...byRun.values()].filter(run => !anchored.has(run.id) && !voiceRuns.has(run.id)
    && (run.status === 'running' || run.status === 'queued')) };
}
