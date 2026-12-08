import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  Workflow,
  WorkflowExecution,
  WorkflowEvent,
  WorkflowStep,
  WorkflowToolApproval,
  WorkflowVersion,
  WorkflowsClient,
} from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { messageOf } from './useWorkflowAction';

export const terminal = new Set(['completed', 'failed', 'cancelled']);

export function useWorkflowExecution(id: string) {
  const { workflowsService: api } = useServices();
  const [record, setRecord] = useState<WorkflowExecution>();
  const [workflow, setWorkflow] = useState<Workflow>();
  const [version, setVersion] = useState<WorkflowVersion>();
  const [steps, setSteps] = useState<WorkflowStep[]>([]);
  const [events, setEvents] = useState<WorkflowEvent[]>([]);
  const [approval, setApproval] = useState<WorkflowToolApproval>();
  const [loadError, setLoadError] = useState('');
  const [accessLost, setAccessLost] = useState(false);
  const cursor = useRef(0);
  const abort = useRef<AbortController | undefined>(undefined);
  const refresh = useCallback(async () => {
    if (abort.current && !abort.current.signal.aborted) return;
    const controller = new AbortController();
    abort.current = controller;
    const options = { signal: controller.signal };
    try {
      const [current, occurrences] = await Promise.all([api.getExecution(id, options), api.steps(id, options)]);
      const { next, after, history } = await readHistory(api, current, cursor.current, options);
      if (controller.signal.aborted) return;
      const firstAvailable = next.firstAvailableSequence ?? 1;
      setRecord(next);
      setSteps(occurrences);
      setLoadError('');
      setAccessLost(false);
      cursor.current = Math.max(after, cursor.current);
      if (next.historyPrunedAt) setEvents((previous) => previous.filter((event) => event.sequence >= firstAvailable));
      if (history.length) {
        cursor.current = Math.max(cursor.current, ...history.map((event) => event.sequence));
        setEvents((prev) =>
          [...new Map([...prev, ...history].map((event) => [event.sequence, event])).values()].sort(
            (a, b) => a.sequence - b.sequence,
          ),
        );
      }
      await readPendingApproval(api, occurrences, controller.signal, setApproval, setLoadError);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setLoadError(messageOf(cause));
        if ([401, 403, 404].includes(errorStatus(cause))) {
          setAccessLost(true);
          setRecord(undefined);
          setWorkflow(undefined);
          setVersion(undefined);
          setSteps([]);
          setEvents([]);
          setApproval(undefined);
          cursor.current = 0;
        }
      }
    } finally {
      if (abort.current === controller) abort.current = undefined;
    }
  }, [api, id]);
  useEffect(() => {
    void refresh();
    return () => abort.current?.abort();
  }, [refresh]);
  useEffect(() => {
    if (!record?.workflowId) return;
    const controller = new AbortController();
    Promise.all([
      api.get(record.workflowId, { signal: controller.signal }),
      api.version(record.workflowId, record.version, { signal: controller.signal }),
    ])
      .then(([value, snapshot]) => {
        if (!controller.signal.aborted) {
          setWorkflow(value);
          setVersion(snapshot);
        }
      })
      .catch(() => {
        /* The execution remains readable if its definition is unavailable. */
      });
    return () => controller.abort();
  }, [api, record?.workflowId, record?.version]);
  useEffect(() => {
    if (accessLost || (record && terminal.has(record.status) && cursor.current >= record.sequence)) return;
    const timer = window.setInterval(() => void refresh(), 2000);
    return () => window.clearInterval(timer);
  }, [accessLost, record, refresh]);
  return { record, workflow, version, steps, events, approval, loadError, refresh };
}

function errorStatus(cause: unknown) {
  return cause && typeof cause === 'object' && 'status' in cause ? Number(cause.status) : 0;
}

async function readHistory(
  api: WorkflowsClient,
  current: WorkflowExecution,
  cursor: number,
  options: { signal: AbortSignal },
) {
  const id = current.id;
  let next = current;
  let after = Math.max(cursor, (next.firstAvailableSequence ?? 1) - 1);
  let history: WorkflowEvent[];
  try {
    history = await api.events(id, after, options);
  } catch (cause) {
    if (errorStatus(cause) !== 410) throw cause;
    next = await api.getExecution(id, options);
    after = (next.firstAvailableSequence ?? 1) - 1;
    history = await api.events(id, after, options);
  }
  return { next, after, history };
}

async function readPendingApproval(
  api: WorkflowsClient,
  occurrences: WorkflowStep[],
  signal: AbortSignal,
  setApproval: (approval?: WorkflowToolApproval) => void,
  setLoadError: (error: string) => void,
) {
  const pending = occurrences.find(
    (step) => step.status === 'waiting' && (step.kind === 'tool' || step.kind === 'device'),
  );
  if (!pending) setApproval(undefined);
  if (pending) {
    try {
      const subject = await api.toolApproval(pending.operationId, { signal });
      if (!signal.aborted) setApproval(subject);
    } catch (cause) {
      if (!signal.aborted) {
        setApproval(undefined);
        setLoadError(messageOf(cause));
      }
    }
  }
}
