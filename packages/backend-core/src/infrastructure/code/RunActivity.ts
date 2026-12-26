import type { RunEvent } from '../../core/domain/models/runs/RunEvent.js';
import { addActivity, type TurnActivity } from '../../modules/code/domain/Activity.js';
import type { Task } from '../../modules/code/domain/Session.js';

function fields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

// Some models finish with a normal assistant message instead of calling report.
// Use only the delivered answer from this exact run, never intermediate or internal items.
export function finalCodeAnswer(result: unknown, runId: string, conversationId: string) {
  const run = fields(result);
  const message = fields(run.message);
  if (
    run.runId !== runId ||
    run.status !== 'completed' ||
    message.role !== 'assistant' ||
    message.conversationId !== conversationId ||
    !Array.isArray(message.content)
  )
    return undefined;

  const text = message.content
    .map(fields)
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
    .trim();
  return text || undefined;
}

/** Combine replay and live events. Only completed display items belong in a Code session. */
export class RunActivity {
  private readonly received = new Set<number>();
  private readonly content = new Map<string, string>();
  private lastContext = -1;
  private lastUsage = -1;
  private latestSuccess = -1;
  private contextSkipped = false;
  private previous: Task['compaction'];
  private readonly activity?: TurnActivity;

  constructor(
    private readonly task: Task,
    private readonly runId: string,
  ) {
    this.previous = task.compaction;
    this.activity = task.history.at(-1)?.activity;
  }

  receive(event: RunEvent) {
    const task = this.task;
    if (
      event.runId !== this.runId ||
      task.run !== this.runId ||
      task.state !== 'running' ||
      this.received.has(event.sequence)
    )
      return false;
    if (event.type === 'run.context.usage') {
      if (!this.activity || event.sequence <= this.lastUsage) return false;
      this.lastUsage = event.sequence;
      const usage = fields(fields(event.payload).usage);
      const { inputTokens, windowTokens, usableTokens, reservedOutputTokens, accuracy } = usage;
      const before = this.activity.context;
      this.activity.context = undefined;
      if (
        typeof inputTokens !== 'number' ||
        typeof windowTokens !== 'number' ||
        typeof usableTokens !== 'number' ||
        typeof reservedOutputTokens !== 'number' ||
        ![inputTokens, windowTokens, usableTokens, reservedOutputTokens].every(Number.isSafeInteger) ||
        inputTokens < 0 ||
        reservedOutputTokens < 0 ||
        usableTokens <= 0 ||
        windowTokens - reservedOutputTokens !== usableTokens ||
        inputTokens > usableTokens ||
        (accuracy !== 'estimated' && accuracy !== 'measured')
      )
        return !!before;
      this.activity.context = {
        inputTokens,
        windowTokens,
        reservedOutputTokens,
        usableTokens,
        accuracy,
        at: new Date(event.createdAt).toISOString(),
      };
      return true;
    }
    const context =
      event.type === 'run.context.compacting' ||
      event.type === 'run.context.compacted' ||
      event.type === 'run.context.skipped';
    if (
      !context &&
      event.type !== 'message.reasoning_text.done' &&
      event.type !== 'message.intermediate.completed'
    ) {
      return false;
    }
    this.received.add(event.sequence);
    const at = new Date(event.createdAt).toISOString();
    if (context) {
      // A newer start or skip can arrive live before replay supplies the preceding
      // success. Keep that success on the timeline without hiding an active attempt.
      if (event.type === 'run.context.compacted') {
        // Never retain a pre-compaction percentage while awaiting a new count.
        if (event.sequence > this.lastUsage && this.activity) {
          this.lastUsage = event.sequence;
          this.activity.context = undefined;
        }
        if (event.sequence > this.latestSuccess) {
          this.latestSuccess = event.sequence;
          this.previous = { state: 'compacted', at };
          if (this.contextSkipped) task.compaction = this.previous;
        }
        addActivity(this.activity, 'compaction', 'Context automatically compacted', at, event.sequence);
        if (event.sequence < this.lastContext) return true;
      }
      if (event.sequence <= this.lastContext) return false;
      this.lastContext = event.sequence;
      this.contextSkipped = event.type === 'run.context.skipped';
      task.compaction = event.type === 'run.context.compacting' ? { state: 'compacting', at } : this.previous;
      return true;
    }
    const payload = fields(event.payload);
    if (event.type === 'message.reasoning_text.done') {
      // The Responses adapter emits completed user-facing summaries. Other adapters may
      // map private reasoning to similar event names, so do not infer support for them.
      if (
        !/^(openai|azure)\//.test(task.model) ||
        payload.summarySource !== 'responses' ||
        typeof payload.contentItemId !== 'string' ||
        !/^gaia_reasoning_\d+$/.test(payload.contentItemId)
      )
        return false;
      return this.append('reasoning', payload, at, event.sequence);
    }
    const message = fields(payload.message);
    if (message.role !== 'assistant' || !Array.isArray(message.content)) return false;
    let changed = false;
    for (const item of message.content) {
      const value = fields(item);
      if (value.type === 'intermediate_text')
        changed = this.append('progress', value, at, event.sequence) || changed;
    }
    return changed;
  }

  private append(
    kind: 'progress' | 'reasoning',
    item: Record<string, unknown>,
    at: string,
    sequence: number,
  ) {
    if (typeof item.text !== 'string' || !item.text.trim()) return false;
    if (typeof item.contentItemId === 'string') {
      const id = kind + ':' + item.contentItemId;
      if (this.content.get(id) === item.text) return false;
      this.content.set(id, item.text);
    }
    return addActivity(this.activity, kind, item.text, at, sequence);
  }
}
