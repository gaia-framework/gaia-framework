import { useState } from 'react';
import { Button } from '@mui/material';
import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import AutoAwesomeOutlinedIcon from '@mui/icons-material/AutoAwesomeOutlined';
import BuildOutlinedIcon from '@mui/icons-material/BuildOutlined';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutlined';
import CircleOutlinedIcon from '@mui/icons-material/CircleOutlined';
import ErrorOutlineIcon from '@mui/icons-material/ErrorOutlineOutlined';
import ScheduleOutlinedIcon from '@mui/icons-material/ScheduleOutlined';
import type { RunInspection, RunInspectionEvent, RunInspectionUsage } from '@gaia-framework/browser-sdk';
import { duration, elapsed } from './runInspectionTiming';

interface TimelineProps {
  readonly data: RunInspection;
  readonly inspectChild: (runId: string) => void;
}

const pageSize = 12;

function usageText(usage: RunInspectionUsage) {
  const parts = [
    usage.inputTokens != null && usage.inputTokens.toLocaleString() + ' input tokens',
    usage.outputTokens != null && usage.outputTokens.toLocaleString() + ' output tokens',
    usage.reportedCostMicroUnits != null && usage.reportedCostMicroUnits.toLocaleString() + ' reported micro-units',
    usage.estimatedCostMicroUnits != null && usage.estimatedCostMicroUnits.toLocaleString() + ' estimated micro-units',
  ];

  return parts.filter(Boolean).join(' · ');
}

function sentence(value: string) {
  return value.charAt(0).toUpperCase() + value.slice(1).replaceAll('_', ' ');
}

function describe(event: RunInspectionEvent): {
  icon: typeof CircleOutlinedIcon;
  name: string;
  status?: string;
  detail?: string;
  tone?: string;
} {
  switch (event.kind) {
    case 'state': {
      const name = sentence(event.state);
      if (event.state === 'completed') return { icon: CheckCircleOutlineIcon, name, tone: event.state };
      if (event.state === 'failed') return { icon: ErrorOutlineIcon, name, tone: event.state };

      return { icon: CircleOutlinedIcon, name, tone: event.state };
    }
    case 'tool':
      return { icon: BuildOutlinedIcon, name: event.name, status: event.status };
    case 'approval':
      return {
        icon: ScheduleOutlinedIcon,
        name: 'Approval requested',
        tone: 'approval',
        detail: sentence(event.status) + (event.decidedAt ? ' after ' + duration(elapsed(event.at, event.decidedAt)) : ''),
      };
    case 'subagent':
      return {
        icon: AccountTreeOutlinedIcon,
        name: 'Subagent run',
        status: event.status,
        detail: event.completedAt && duration(elapsed(event.at, event.completedAt)),
      };
    case 'reservation': {
      const held = event.reservedCostMicroUnits?.toLocaleString();
      return {
        icon: AutoAwesomeOutlinedIcon,
        name: 'Model reservation',
        tone: 'model',
        detail: [usageText(event.usage) || 'Usage unavailable', held && held + ' micro-units reserved'].filter(Boolean).join(' · '),
      };
    }
  }
}

function TimelineItem({ event, createdAt, inspectChild }: Readonly<{
  event: RunInspectionEvent;
  createdAt: string;
  inspectChild: (id: string) => void;
}>) {
  const { icon: Icon, name, detail, status, tone } = describe(event);

  return (
    <li data-tone={tone}>
      <time dateTime={event.at} title={new Date(event.at).toLocaleString()}>{duration(elapsed(createdAt, event.at))}</time>
      <Icon aria-hidden="true" />
      <div className="run-inspector__event">
        <div className="run-inspector__event-heading">
          <strong>{name}</strong>
          {status && <span className="run-inspector__outcome" data-status={status}>{sentence(status)}</span>}
        </div>
        {detail && <small>{detail}</small>}
        {event.kind === 'subagent' && (
          <Button onClick={() => inspectChild(event.runId)}>Inspect subagent</Button>
        )}
      </div>
    </li>
  );
}

export function RunInspectionTimeline({ data, inspectChild }: TimelineProps) {
  const [expanded, setExpanded] = useState(false);
  const count = data.timeline.length;
  const long = count > pageSize;
  // Keep the outcome visible and the toggle in place when more rows are revealed.
  const first = long ? data.timeline.slice(0, pageSize - 1) : data.timeline;
  const rest = long ? data.timeline.slice(expanded ? pageSize - 1 : -1) : [];

  function renderEvent(event: RunInspectionEvent, index: number) {
    return <TimelineItem key={event.at + '-' + index} event={event} createdAt={data.createdAt} inspectChild={inspectChild} />;
  }

  return (
    <section aria-label="Timeline">
      <div className="run-inspector__section-heading">
        <h3>Timeline</h3>
        <small>{count.toLocaleString()} {count === 1 ? 'event' : 'events'}</small>
      </div>
      {count === 0 ? <p>No timeline events are available.</p> : (
        <>
          <small>Times show when each item was first recorded. Status reflects the latest update.</small>
          <ol className="run-inspector__timeline">
            {first.map(renderEvent)}
            {long && (
              <li className="run-inspector__more">
                <Button aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
                  {expanded ? 'Show fewer events' : 'Show all ' + count + ' events'}
                </Button>
              </li>
            )}
            {rest.map(renderEvent)}
          </ol>
        </>
      )}
    </section>
  );
}
