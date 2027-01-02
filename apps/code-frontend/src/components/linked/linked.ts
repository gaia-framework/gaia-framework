import { archivedSession, latestSessions } from '@gaia-framework/code-preview-client/attention';
import type {
  CodeCapabilities,
  CodeClient,
  CodeSession,
  CodeSummary,
  Organization,
} from '@gaia-framework/code-preview-client';

type Base = { id: string; requestId: string; version: number; targetId: string };

export type Operation = Readonly<
  Base &
    (
      | { kind: 'checks'; revision: string }
      | { kind: 'handoff'; prompt: string; model: string; reasoningEffort?: string | null }
    )
>;

export type Result =
  | { state: 'accepted'; session: CodeSession }
  | { state: 'uncertain'; retry: Operation }
  | { state: 'denied' | 'outdated' | 'rejected' };

export function candidates(rows: CodeSummary[], org: Organization, project: string) {
  const membership = new Map(org.items.map((item) => [item.sessionId, item]));
  return latestSessions(rows).filter((row) => {
    const item = membership.get(row.id);
    return (
      (!project || item?.projectId === project) &&
      !archivedSession(row, item)
    );
  });
}

export function available(session: CodeSession, caps: CodeCapabilities) {
  const target = caps.targets.find((t) => t.id === session.targetId);
  const ready =
    !!target &&
    caps.enabled &&
    caps.canReview &&
    session.state === 'review' &&
    !!session.review?.revision &&
    !session.queuedPrompt;
  return {
    checks: ready && session.checkConfigured !== false && session.accessMode !== 'read' && caps.actions?.includes('rerun') === true,
    handoff: ready && caps.canCreate && !session.routine && !session.interruptedBase,
    local: target?.local,
  };
}

export function plan(
  session: CodeSession,
  caps: CodeCapabilities,
  handoff?: { prompt: string; model: string; reasoningEffort?: string | null },
): Operation {
  const actions = available(session, caps);
  if (!session.targetId || !session.review) throw new Error('Review unavailable');
  const base = {
    id: session.id,
    version: session.version,
    targetId: session.targetId,
    requestId: crypto.randomUUID(),
  };
  if (!handoff && actions.checks)
    return Object.freeze({ ...base, kind: 'checks', revision: session.review.revision });
  const prompt = handoff?.prompt.trim();
  if (
    !actions.handoff ||
    !prompt ||
    prompt.length > 4000 ||
    !handoff?.model ||
    (handoff.model !== session.model && !caps.turnModels) ||
    (caps.models && !caps.models.includes(handoff.model))
  )
    throw new Error('Review the destination, instructions and model.');
  const reasoningEffort = handoff.reasoningEffort;
  if (reasoningEffort != null && !caps.reasoningEfforts?.[handoff.model]?.includes(reasoningEffort))
    throw new Error('Choose a reasoning level supported by the destination model.');
  return Object.freeze({ ...base, kind: 'handoff', prompt, model: handoff.model, reasoningEffort });
}

// Send only the approved operation to each existing writer. Never synthesize a new
// idempotency key when the client loses an acknowledgement.
export async function dispatch(api: Pick<CodeClient, 'action' | 'turn'>, op: Operation): Promise<Result> {
  const { id, requestId, version } = op;
  try {
    const session =
      op.kind === 'checks'
        ? await api.action(id, { action: 'rerun', revision: op.revision, requestId, version })
        : await api.turn(id, {
            prompt: op.prompt,
            model: op.model,
            ...(op.reasoningEffort !== undefined && { reasoningEffort: op.reasoningEffort }),
            requestId,
            version,
          });
    if (session.id !== id || session.targetId !== op.targetId) return { state: 'denied' };
    return { state: 'accepted', session };
  } catch (error) {
    const status = (error as { status?: number } | null)?.status;
    if (status === 401 || status === 403 || status === 404) return { state: 'denied' };
    if (status === 409) return { state: 'outdated' };
    if (!status || status >= 500 || status === 408 || status === 429)
      return { state: 'uncertain', retry: op };
    return { state: 'rejected' };
  }
}

export function runLinked(api: Pick<CodeClient, 'action' | 'turn'>, ops: Operation[]) {
  if (
    ops.length < 1 ||
    ops.length > 2 ||
    new Set(ops.map((x) => x.id)).size !== ops.length ||
    (ops.length > 1 && ops.some((x) => x.kind !== 'checks'))
  )
    throw new Error('Choose distinct tasks for checks or a single handoff.');
  return Promise.all(ops.map((op) => dispatch(api, op)));
}

export function pendingChecks(
  batch: NonNullable<Organization['checkBatch']>,
  rows: CodeSession[],
  caps: CodeCapabilities,
) {
  const operations: Operation[] = [];
  if (
    !caps.checkBatches ||
    batch.length < 2 ||
    batch.length > 8 ||
    new Set(batch.map((item) => item.sessionId)).size !== batch.length ||
    new Set(batch.map((item) => item.requestId)).size !== batch.length
  )
    return operations;
  for (const receipt of batch) {
    const row = rows.find((item) => item.id === receipt.sessionId);
    if (
      !row?.targetId ||
      !available(row, caps).checks ||
      !receipt.requestId ||
      row.version !== receipt.version ||
      row.review?.revision !== receipt.revision
    )
      continue;
    operations.push({
      id: row.id,
      version: receipt.version,
      targetId: row.targetId,
      kind: 'checks',
      revision: receipt.revision,
      requestId: receipt.requestId,
    });
  }
  return operations;
}

// Keep the existing two-writer concurrency ceiling for larger selections.
// The server-issued receipt survives a closed tab or a lost acknowledgement.
export async function runCheckBatch(api: Pick<CodeClient, 'action' | 'turn'>, ops: Operation[]) {
  if (
    ops.length > 8 ||
    ops.some((op) => op.kind !== 'checks') ||
    new Set(ops.map((op) => op.id)).size !== ops.length
  )
    throw new Error('Choose up to eight different tasks for checks.');
  const results: Result[] = [];
  for (let i = 0; i < ops.length; i += 2) {
    const pair = await runLinked(api, ops.slice(i, i + 2));
    results.push(...pair);
    if (pair.some((result) => result.state === 'denied')) break;
  }
  return results;
}
