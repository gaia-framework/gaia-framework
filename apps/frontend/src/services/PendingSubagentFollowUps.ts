import type { MessageContentInput } from '@gaia-framework/browser-sdk';

export interface PendingSubagentFollowUp {
  text: string;
  key: string;
  fingerprint: string;
  parentRunId: string;
  content: MessageContentInput[];
}

export interface SubagentFollowUpScope {
  endpoint: string;
  userId: string;
}

const storageError = () =>
  new Error('Unable to save or restore the original follow-up. Allow session storage before retrying.');

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

function isContentInput(value: unknown): value is MessageContentInput {
  if (
    !isRecord(value)
    || (value.contentItemId !== undefined && typeof value.contentItemId !== 'string')
  )
    return false;

  if (['text', 'reasoning_text', 'intermediate_text'].includes(String(value.type)))
    return typeof value.text === 'string';

  return ['image', 'audio', 'video', 'document', 'file'].includes(String(value.type))
    && ((typeof value.mediaId === 'string' && value.url === undefined)
      || (typeof value.url === 'string' && value.mediaId === undefined));
}

function isPendingFollowUp(value: unknown): value is PendingSubagentFollowUp {
  return isRecord(value)
    && typeof value.key === 'string'
    && value.key.length > 0
    && typeof value.parentRunId === 'string'
    && value.parentRunId.length > 0
    && typeof value.text === 'string'
    && Array.isArray(value.content)
    && value.content.every(isContentInput)
    && value.fingerprint === JSON.stringify({ content: value.content, parentRunId: value.parentRunId })
    && value.text === value.content.flatMap(item => item.type === 'text' ? [item.text] : []).join('\n\n');
}

/** Retain uncertain requests in this tab until the server confirms their outcome. */
export class PendingSubagentFollowUps {
  private readonly operations = new Map<string, PendingSubagentFollowUp>();
  private readonly dispatchReceipts = new Map<string, string>();

  constructor(private readonly scope?: SubagentFollowUpScope) {
  }

  private storageKey(id: string) {
    return `gaia.pendingSubagentFollowUp.v1:${JSON.stringify([this.scope?.endpoint, this.scope?.userId, id])}`;
  }

  get(id: string): PendingSubagentFollowUp | undefined {
    const cached = this.operations.get(id);

    if (cached || !this.scope || !this.scope.userId)
      return cached;

    try {
      const raw = window.sessionStorage.getItem(this.storageKey(id));

      if (!raw)
        return undefined;

      const saved: unknown = JSON.parse(raw);

      if (
        !isRecord(saved)
        || saved.endpoint !== this.scope.endpoint
        || saved.userId !== this.scope.userId
        || saved.workerId !== id
        || !isPendingFollowUp(saved.operation)
      )
        throw storageError();

      this.operations.set(id, saved.operation);

      return saved.operation;
    } catch {
      throw storageError();
    }
  }

  peek(id: string) {
    try {
      return this.get(id);
    } catch {
      // Rendering remains available; admission still requires a successful read and write.
      return undefined;
    }
  }

  set(id: string, operation: PendingSubagentFollowUp) {
    const dispatchReceipt = crypto.randomUUID();

    if (this.scope) {
      if (!this.scope.userId)
        throw new Error('Sign in before sending a follow-up.');

      try {
        window.sessionStorage.setItem(this.storageKey(id), JSON.stringify({
          ...this.scope,
          workerId: id,
          operation,
          dispatchReceipt,
        }));
      } catch {
        throw storageError();
      }
    }

    this.operations.set(id, operation);
    this.dispatchReceipts.set(id, dispatchReceipt);

    return dispatchReceipt;
  }

  delete(id: string, expectedDispatchReceipt?: string) {
    if (expectedDispatchReceipt && this.dispatchReceipts.get(id) !== expectedDispatchReceipt)
      return;

    if (this.scope) {
      // An older response must not clear a newer request stored by a recreated service.
      const raw = window.sessionStorage.getItem(this.storageKey(id));
      const saved: unknown = raw ? JSON.parse(raw) : undefined;
      const matchingOperation = isRecord(saved)
        && isPendingFollowUp(saved.operation)
        && saved.operation.key === this.operations.get(id)?.key
        && saved.operation.fingerprint === this.operations.get(id)?.fingerprint;

      if (
        expectedDispatchReceipt
        && (!matchingOperation || saved.dispatchReceipt !== expectedDispatchReceipt)
      )
        return;

      if (matchingOperation)
        window.sessionStorage.removeItem(this.storageKey(id));
    }

    this.operations.delete(id);
    this.dispatchReceipts.delete(id);
  }
}
