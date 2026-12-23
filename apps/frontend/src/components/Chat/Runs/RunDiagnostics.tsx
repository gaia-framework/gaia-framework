import { useEffect, useRef, useState } from 'react';
import { Button } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { RunFeedback, RunInspection, RunOperation } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { duration } from './runInspectionTiming';

function words(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ');
}

const titles: Record<string, string> = {
  model: 'Model request', attempt: 'Worker attempt', approval: 'Approval wait',
  prepare: 'Preparation', context: 'Context', context_recovery: 'Context recovery',
  memory: 'Memory', retrieval: 'Retrieval', tool: 'Tool', retry: 'Retry', media: 'Media', voice: 'Voice',
};

function OperationRow({ item, start, span }: Readonly<{ item: RunOperation; start: number; span: number }>) {
  const offset = Math.max(0, Date.parse(item.at) - start);
  const name = [item.name, item.provider, item.model].filter(Boolean).join(' · ').replaceAll('_', ' ');
  return (
    <details className="operation-row">
      <summary>
        <span>{titles[item.kind] ?? words(item.kind)}{name && <small>{name}</small>}</span>
        <span className="operation-track" aria-hidden="true">
          <span data-status={item.status} style={{
            left: Math.min(99, offset / span * 100) + '%',
            width: (item.durationMs ?? 0) / span * 100 + '%',
          }} />
        </span>
        <strong>{item.durationMs == null ? '—' : duration(item.durationMs)}</strong><ExpandMoreIcon />
      </summary>
      <div className="operation-note">
        <strong>{words(item.status)}</strong> · Started at +{duration(offset)}
        {item.retries != null && ' · Additional sends ' + item.retries}
        {item.waitMs != null && ' · Backoff ' + duration(item.waitMs)}
        {item.httpStatus != null && ' · HTTP ' + item.httpStatus}
        {item.reason && ' · ' + words(item.reason)}
        {item.inputTokens != null && ' · ' + item.inputTokens.toLocaleString() + ' input tokens'}
        {item.outputTokens != null && ' · ' + item.outputTokens.toLocaleString() + ' output tokens'}
      </div>
    </details>
  );
}

export function Waterfall({ data }: Readonly<{ data: RunInspection }>) {
  const diagnostics = data.diagnostics;
  if (!diagnostics?.operations.length) return null;
  const { operations, truncated, warnings } = diagnostics;
  const start = Math.min(Date.parse(data.createdAt), ...operations.map(op => Date.parse(op.at)));
  const end = Math.max(...operations.map(op => Date.parse(op.at) + (op.durationMs ?? 0)),
    data.completedAt ? Date.parse(data.completedAt) : start);
  const span = Math.max(1, end - start);

  return (
    <details className="execution-breakdown">
      <summary>Execution timing <ExpandMoreIcon /></summary>
      <small>Intervals can overlap and include work before the run was created or after it finished.
        Expand a row for the outcome. A dash means timing was unavailable.</small>
      {truncated && <p className="run-inspector__notice">Only part of the operation history is available.</p>}
      {warnings.includes('repeated_tool') && <p className="run-inspector__notice">
        The same tool ran at least four times in succession. Review the timeline for a possible loop.
      </p>}
      <div className="operation-ticks"><span>Start</span><span>+{duration(span)}</span></div>
      {operations.map((op, i) => <OperationRow key={[op.kind, op.at, i].join('-')} item={op} start={start} span={span} />)}
    </details>
  );
}

type Tree = NonNullable<RunInspection['tree']>;

export function usageLabel(usage: Tree['usage']) {
  const counts = [];
  if (usage.inputTokens != null) counts.push(usage.inputTokens.toLocaleString() + ' in');
  if (usage.outputTokens != null) counts.push(usage.outputTokens.toLocaleString() + ' out');
  if (usage.reportedCostMicroUnits != null) counts.push(usage.reportedCostMicroUnits.toLocaleString() + ' reported');
  if (usage.estimatedCostMicroUnits != null) counts.push(usage.estimatedCostMicroUnits.toLocaleString() + ' estimated');
  if (usage.unpriced) counts.push(usage.unpriced + ' unpriced');
  if (usage.missingTokenReports) counts.push('Incomplete usage');

  return counts.join(' · ') || 'Usage unavailable';
}

export function ExecutionTree({ tree, inspectChild }: Readonly<{ tree?: Tree; inspectChild: (id: string) => void }>) {
  if (!tree || tree.nodes.length <= 1) return null;
  const children = new Map<string, Tree['nodes']>();
  for (const node of tree.nodes) {
    if (node.parentRunId) {
      const list = children.get(node.parentRunId) ?? [];
      list.push(node);
      children.set(node.parentRunId, list);
    }
  }

  function branch(node: Tree['nodes'][number], depth: number) {
    const name = node.model ?? (depth ? 'Subagent' : 'Main agent');
    return (
      <li key={node.runId}>
        {depth ? <Button onClick={() => inspectChild(node.runId)}>{name}</Button> : <strong>{name}</strong>}
        {' · '}{words(node.status)}
        <small>{usageLabel(node.usage)}</small>
        {depth < 8 && children.has(node.runId) && <ul>{children.get(node.runId)?.map(child => branch(child, depth + 1))}</ul>}
      </li>
    );
  }

  return (
    <details className="operation-tree">
      <summary>Agent tree · {tree.nodes.length} runs <ExpandMoreIcon /></summary>
      <small>Tokens in and out · Costs in micro-units. Totals include this run and its listed descendants.</small>
      {tree.partial && <p className="run-inspector__notice">Partial tree or usage history</p>}
      <ul>{branch(tree.nodes[0], 0)}</ul>
      <div className="operation-note"><strong>Combined usage</strong><small>{usageLabel(tree.usage)}</small></div>
    </details>
  );
}

const reasons = { incorrect: 'Incorrect answer', wrong_tool: 'Wrong tool', incomplete: 'Incomplete task',
  slow: 'Too slow', instructions: 'Missed instructions', other: 'Other' } as const;

export function RunRating({ data }: Readonly<{ data: RunInspection }>) {
  const { runChatService } = useServices();
  const [rating, setRating] = useState(data.feedback);
  const [choosing, setChoosing] = useState(false);
  const [status, setStatus] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  async function submit(value: RunFeedback) {
    const controller = new AbortController();
    active.current?.abort();
    active.current = controller;
    setStatus('Saving…');
    try {
      await runChatService.rateRun(data.runId, value, controller.signal);
      if (controller.signal.aborted) return;
      setRating(value);
      setChoosing(false);
      setStatus('Saved');
    } catch {
      if (!controller.signal.aborted) setStatus('Could not save feedback. Try again.');
    }
  }

  return (
    <section className="run-rating" aria-label="Run feedback">
      <strong>Was this run helpful?</strong>
      <div>
        <Button aria-pressed={rating?.rating === 'positive'} disabled={status === 'Saving…'}
          onClick={() => void submit({ rating: 'positive' })}>Yes</Button>
        <Button aria-pressed={rating?.rating === 'negative'} aria-expanded={choosing} disabled={status === 'Saving…'}
          onClick={() => {
            setStatus('');
            setChoosing(!choosing);
          }}>No</Button>
        <small role="status">{status || (rating?.reason && reasons[rating.reason])}</small>
      </div>
      {choosing && <div>
        {Object.entries(reasons).map(([key, name]) =>
          <Button key={key} disabled={status === 'Saving…'} aria-pressed={rating?.reason === key}
            onClick={() => void submit({ rating: 'negative', reason: key as RunFeedback['reason'] })}>{name}</Button>)}
        <Button disabled={status === 'Saving…'} onClick={() => void submit({ rating: 'negative' })}>Skip reason</Button>
      </div>}
    </section>
  );
}
