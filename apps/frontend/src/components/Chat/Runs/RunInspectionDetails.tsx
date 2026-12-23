import { useState } from 'react';
import { Button } from '@mui/material';
import ContentCopyOutlinedIcon from '@mui/icons-material/ContentCopyOutlined';
import CheckIcon from '@mui/icons-material/Check';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import type { RunInspection } from '@gaia-framework/browser-sdk';
import { ExecutionTree, RunRating, Waterfall } from './RunDiagnostics';
import { TeamDetails } from './TeamDetails';
import { RunInspectionTimeline } from './RunInspectionTimeline';
import { approvalTiming, duration, elapsed } from './runInspectionTiming';

const gapExplanation = {
  snapshot_unavailable: 'The admission snapshot is unavailable.',
  events_unavailable: 'Run events are unavailable.',
  records_limited: 'The timeline and totals include only the latest 100 records per category.',
};

function label(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ');
}

export function Fields({ items }: Readonly<{ items: [string, string | number | undefined][] }>) {
  return (
    <dl className="run-inspector__fields">
      {items.map(([name, value]) => value != null && (
        <div key={name}>
          <dt>{name}</dt>
          <dd>{value.toLocaleString()}</dd>
        </div>
      ))}
    </dl>
  );
}

function CopyValue({ name, value }: Readonly<{ name: string; value: string }>) {
  const [notice, setNotice] = useState('');

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setNotice('Copied');
    } catch {
      setNotice('Select the text to copy it manually.');
    }
  }

  return (
    <div className="run-inspector__identifier">
      <div>
        <small>{label(name)}</small>
        <code>{value}</code>
      </div>
      <Button aria-label={'Copy ' + name} onClick={copy} onBlur={() => setNotice('')}
        startIcon={notice === 'Copied' ? <CheckIcon /> : <ContentCopyOutlinedIcon />}>
        {notice === 'Copied' ? 'Copied' : 'Copy'}
      </Button>
      <span className={notice === 'Copied' ? 'run-inspector__sr' : undefined} role="status">
        {notice === 'Copied' ? label(name) + ' copied' : notice}
      </span>
    </div>
  );
}

function Accounting({ usage }: Readonly<{ usage: RunInspection['usage'] }>) {
  if (!usage.reservations) return <p>No model usage records are available for this run.</p>;

  return (
    <details className="run-inspector__accounting">
      <summary>Usage and cost <ExpandMoreIcon /></summary>
      <Fields items={[
        ['Model reservations', usage.reservations],
        ['Cached input tokens', usage.cachedInputTokens],
        ['Reasoning output tokens', usage.reasoningOutputTokens],
        ['Reported cost (micro-units)', usage.reportedCostMicroUnits],
        ['Additional estimate (micro-units)', usage.estimatedCostMicroUnits],
      ]} />
      {usage.unpriced > 0 && (
        <p>Pricing unavailable for {usage.unpriced} of {usage.reservations} model reservations.</p>
      )}
      <small>Totals cover this run only. Cached and reasoning tokens are already included.
        Costs exclude budget holds. Estimates cover only usage without a reported cost.</small>
    </details>
  );
}

function Summary({ data }: Readonly<{ data: RunInspection }>) {
  const { usage } = data;
  const timing = approvalTiming(data);
  const active = data.status === 'running' || data.status === 'queued';
  const created = new Date(data.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });

  return (
    <>
      <div className="run-inspector__overview">
        <strong>{data.model ?? 'Model unavailable'}</strong>
        <span className="run-inspector__state" data-status={data.status}>
          {label((active && data.statusDetail) || data.status)}
        </span>
        <small>{created}{data.origin && ' · ' + label(data.origin)}</small>
      </div>
      {active && <p role="status">This run is still active. Refresh to see the latest events.</p>}
      {data.gaps.length > 0 && (
        <p className="run-inspector__notice">Partial history. {data.gaps.map(gap => gapExplanation[gap]).join(' ')}</p>
      )}
      <div className="run-inspector__summary">
        <dl className="run-inspector__stats">
          <div><dt>Duration</dt><dd>{duration(elapsed(data.createdAt, data.completedAt))}</dd></div>
          <div><dt>Input tokens</dt><dd>{usage.inputTokens?.toLocaleString() ?? '—'}</dd></div>
          <div><dt>Output tokens</dt><dd>{usage.outputTokens?.toLocaleString() ?? '—'}</dd></div>
        </dl>
        {timing && (
          <div className="run-inspector__timing">
            <div className="run-inspector__bar" aria-hidden="true">
              <div style={{ width: (100 * timing.waiting / timing.total) + '%' }} />
            </div>
            <div className="run-inspector__legend">
              <span>Approval wait <strong>{duration(timing.waiting)}</strong></span>
              <span>Other time <strong>{duration(timing.other)}</strong></span>
            </div>
          </div>
        )}
      </div>
      {usage.missingTokenReports > 0 && (
        <p className="run-inspector__notice">
          Partial totals. {usage.missingTokenReports} of {usage.reservations} reservations lack complete token counts.
        </p>
      )}
      <Accounting usage={usage} />
    </>
  );
}

interface DetailProps {
  readonly data: RunInspection;
  readonly inspectChild: (runId: string) => void;
}

export function RunInspectionDetails({ data, inspectChild }: DetailProps) {
  const { context } = data;

  return (
    <>
      <Summary data={data} />
      {data.team && <TeamDetails team={data.team} data={data} inspectChild={inspectChild} />}
      <Waterfall data={data} />
      {data.versions && (
        <details>
          <summary>Configuration versions <ExpandMoreIcon /></summary>
          <Fields items={[
            ['Framework', data.versions.release],
            ['System instructions', data.versions.instructions],
            ['Tool selection', data.versions.tools],
            ['Model settings', data.versions.settings],
            ['Agent configuration', data.versions.agent],
          ]} />
          <small>Captured when the run started. Matching codes identify unchanged settings for this account.</small>
        </details>
      )}
      <ExecutionTree tree={data.tree} inspectChild={inspectChild} />
      <RunInspectionTimeline data={data} inspectChild={inspectChild} />
      <details>
        <summary>Context and identifiers <ExpandMoreIcon /></summary>
        <Fields items={[
          ['History messages', context.historyMessages],
          ...Object.entries(data.diagnostics?.context ?? {}).map(([name, count]): [string, number] =>
            [label(name.replaceAll(/[A-Z]/g, c => ' ' + c.toLowerCase())), count]),
          ['Tools in snapshot', context.availableTools],
          ['Memory claims', context.memoryClaims],
          ['Context scope', context.scope && label(context.scope)],
          ['Compactions', context.compactions],
          ['Token counts skipped', context.contextCountingSkips],
        ]} />
        <CopyValue name="run ID" value={data.runId} />
        {data.admissionTraceId && (
          <>
            <CopyValue name="admission trace ID" value={data.admissionTraceId} />
            <small>Worker attempts use separate traces. In Grafana Explore, run this Loki query over the run’s time range.</small>
            <CopyValue name="Loki query"
              value={'{service_name=~".+"} | gaia_run_id = ' + JSON.stringify(data.runId)} />
          </>
        )}
      </details>
      {data.feedbackEnabled && ['completed', 'failed', 'cancelled'].includes(data.status) && <RunRating key={[data.runId, data.feedback?.rating, data.feedback?.reason].join(':')} data={data} />}
    </>
  );
}
