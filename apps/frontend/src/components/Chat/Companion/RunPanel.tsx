import { useEffect, useState, type ComponentProps } from 'react';
import { Link } from 'react-router-dom';
import { FiArrowUpRight, FiChevronRight, FiMinus, FiX } from 'react-icons/fi';
import { RunStage } from './RunStage';
import type { Work } from './activity';
import './RunPanel.css';

const labels: Record<Work['phase'], string> = {
  working: 'Working on your request',
  responding: 'Writing a reply',
  researching: 'Researching',
  tool: 'Using a tool',
  approval: 'Approval needed',
  waiting_for_budget: 'Paused for budget',
  waiting_for_recovery: 'Paused for recovery',
  cancelling: 'Cancelling',
  detached: 'Connection paused',
  restoring: 'Reconnecting',
  completed: 'Response ready',
  failed: 'Task failed',
  cancelled: 'Cancelled',
};

function Duration({ work }: Readonly<{ work: Work }>) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (work.ended) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [work.ended]);
  const elapsed = Math.max(0, Math.floor(((work.ended ?? now) - work.started) / 1000));
  return <time dateTime={'PT' + elapsed + 'S'}>{Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}</time>;
}

type Props = ComponentProps<typeof RunStage> & {
  dismiss: () => void;
  next?: () => void;
  count: number;
  docked: boolean;
  dock: () => void;
  status: boolean;
  compact?: boolean;
};

export function RunPanel({ dismiss, docked, dock, count, next, status, compact, ...stage }: Props) {
  const { inline, work } = stage;
  const link = work.phase === 'approval' ? 'Review request' : work.ended ? 'View chat' : 'Open chat';
  return <section className="run-companion" aria-label={inline ? 'Chat companion' : 'Background task'}
    data-place={inline ? 'chat' : 'floating'} data-state={work.phase} data-docked={docked} data-compact={compact}>
    {!compact && <RunStage {...stage} />}
    <div className="run-companion-info">
      <div className="run-companion-title">
        <span role="status">{status ? statusLabel(work.phase, inline) : 'GAIA'}</span>
        {status && <Duration work={work} />}
      </div>
      {!inline && <div className="run-companion-links">
        <Link to={'/conversations/' + encodeURIComponent(work.conversationId)}
          state={work.phase === 'approval' ? { reviewCompanionRun: work.runId } : undefined}>
          {link} <FiArrowUpRight aria-hidden />
        </Link>
        {next && <button type="button" onClick={next} aria-label={'Next task, ' + count + ' tasks'}>
          {count} tasks <FiChevronRight aria-hidden />
        </button>}
      </div>}
    </div>
    <div className="run-companion-actions">
      {!inline && <button type="button" className="run-companion-pin" onClick={dock}
        aria-label={docked ? 'Float task' : 'Dock task under header'} title={docked ? 'Float task' : 'Dock task under header'}>
        {docked ? <FiArrowUpRight /> : <FiMinus />}
      </button>}
      <button type="button" onClick={dismiss} aria-label={compact ? 'Dismiss background task update' : 'Dismiss companion for this task'} title="Hide companion for this task">
        <FiX />
      </button>
    </div>
  </section>;
}

function statusLabel(phase: Work['phase'], inline: boolean) {
  if (inline && phase === 'approval') return 'Waiting for approval';
  if (inline && phase === 'completed') return 'Completed';
  return labels[phase];
}
