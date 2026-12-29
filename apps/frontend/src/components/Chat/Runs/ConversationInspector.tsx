import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton } from '@mui/material';
import ChevronRightIcon from '@mui/icons-material/ChevronRight';
import CloseIcon from '@mui/icons-material/Close';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import RefreshIcon from '@mui/icons-material/Refresh';
import type { ConversationInspection, ConversationTurn, RunVersions } from '@gaia-framework/browser-sdk';
import { useServices } from '../../../hooks/useServices';
import { useTheme } from '../../../hooks/useTheme';
import { RunInspector } from './RunInspector';
import { Fields } from './RunInspectionDetails';
import { duration, elapsed } from './runInspectionTiming';
import './ConversationInspector.css';

type Usage = ConversationInspection['usage'];
type Props = Readonly<{ conversationId: string; onClose: () => void }>;

function UsageBreakdown({ label, usage }: Readonly<{ label: string; usage: Usage }>) {
  return (
    <section>
      <h3>{label}</h3>
      <Fields items={[
        ['Model reservations', usage.reservations],
        ['Input tokens', usage.inputTokens],
        ['Output tokens', usage.outputTokens],
        ['Cached input', usage.cachedInputTokens],
        ['Reasoning output', usage.reasoningOutputTokens],
        ['Reported cost (micro-units)', usage.reportedCostMicroUnits],
        ['Additional estimate (micro-units)', usage.estimatedCostMicroUnits],
        ['Without pricing', usage.unpriced || undefined],
        ['Incomplete token reports', usage.missingTokenReports || undefined],
      ]} />
    </section>
  );
}

const parts: [keyof RunVersions, string][] = [
  ['release', 'release'], ['instructions', 'instructions'], ['settings', 'model settings'],
  ['tools', 'tools'], ['agent', 'agent'],
];

function changed(turn: ConversationTurn, previous?: ConversationTurn) {
  return parts.filter(([key]) => {
    const value = turn.versions?.[key];
    return value && previous?.versions?.[key] && value !== previous.versions[key];
  }).map(([, name]) => name).join(', ');
}

function TurnCost({ usage }: Readonly<{ usage: Usage }>) {
  const reported = usage.reportedCostMicroUnits;
  const estimate = usage.estimatedCostMicroUnits;
  const amounts = [
    reported != null && reported.toLocaleString() + ' reported',
    estimate != null && estimate.toLocaleString() + ' estimated',
  ].filter(Boolean);

  if (!amounts.length) return usage.unpriced ? <small>Pricing unavailable</small> : null;

  return (
    <small>
      Cost (micro-units) · {amounts.join(' · ')}
      {usage.unpriced > 0 && ' · ' + usage.unpriced.toLocaleString() + ' unpriced'}
    </small>
  );
}

type Comparison = 'History' | 'Elapsed';
type TurnProps = Readonly<{
  data: ConversationInspection;
  inspect: (id: string) => void;
  comparison: Comparison;
  compare: (mode: Comparison) => void;
}>;

function TurnList({ data, inspect, comparison, compare }: TurnProps) {
  const values = data.turns.map(turn => comparison === 'History'
    ? turn.historyMessages : elapsed(turn.createdAt, turn.completedAt));
  const peak = Math.max(1, ...values.map(value => value ?? 0));

  return (
    <>
      <div className="conversation-inspector__heading">
        <h3>Turns</h3>
        <div className="conversation-inspector__compare" role="group" aria-label="Compare turns by">
          {(['History', 'Elapsed'] as const).map(mode => (
            <button type="button" key={mode} aria-pressed={comparison === mode} onClick={() => compare(mode)}>{mode}</button>
          ))}
        </div>
      </div>
      <small>Newest first · {comparison === 'History' ? 'History size in messages' : 'Total time including waits'}</small>
      <ol className="conversation-inspector__turns">
        {data.turns.map((turn, index) => {
          const changes = changed(turn, data.turns[index + 1]);
          const time = elapsed(turn.createdAt, turn.completedAt);
          const usage = turn.usage;
          const value = values[index];
          const counts = [
            turn.historyMessages != null && turn.historyMessages.toLocaleString() + ' in history',
            turn.inputContextTokens != null && turn.inputContextTokens.toLocaleString() + ' context tokens',
            usage.reservations + (usage.reservations === 1 ? ' reservation' : ' reservations'),
            turn.toolCalls + (turn.toolCalls === 1 ? ' tool' : ' tools'),
            turn.childRuns > 0 && turn.childRuns + (turn.childRuns === 1 ? ' subagent' : ' subagents'),
          ].filter(Boolean);

          return (
            <li key={turn.runId}>
              <button type="button" data-turn={index} onClick={() => inspect(turn.runId)}>
                <span className="conversation-inspector__line">
                  <strong>{turn.model ?? 'Model unavailable'}</strong>
                  <span className="run-inspector__outcome" data-status={turn.status}>
                    {turn.status}{time != null && ' · ' + duration(time)}
                  </span>
                </span>
                <time dateTime={turn.createdAt}>
                  {new Date(turn.createdAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' })}
                </time>
                {value != null && (
                  <span className="conversation-inspector__track" aria-hidden="true">
                    <span style={{ width: 100 * value / peak + '%' }} />
                  </span>
                )}
                <small>{counts.join(' · ')}</small>
                {turn.team && (
                  <small className="conversation-inspector__changes">
                    Agent team · {turn.team.status} · {turn.team.accepted}/{turn.team.tasks} accepted ·{' '}
                    {turn.team.attempts} {turn.team.attempts === 1 ? 'attempt' : 'attempts'}
                  </small>
                )}
                <TurnCost usage={usage} />
                {changes && <small className="conversation-inspector__changes">Changed {changes}</small>}
                <ChevronRightIcon aria-hidden="true" fontSize="small" />
              </button>
            </li>
          );
        })}
      </ol>
    </>
  );
}

function Page({ paged, ...turns }: TurnProps & { readonly paged: boolean }) {
  const { data } = turns;
  if (!data.turns.length) return <p>No retained runs for this conversation.</p>;

  const { usage, childUsage } = data;
  const entries = [
    ['Turns', data.turns.length], ['Reservations', usage.reservations],
    ['Tool requests', data.toolCalls], ['Model switches', data.modelSwitches],
  ] as const;

  return (
    <>
      {paged && <p>Totals cover the turns on this page.</p>}
      {data.partial && <p className="run-inspector__notice">Some records are missing or limited. Totals may be incomplete.</p>}
      <dl className="conversation-inspector__stats">
        {entries.map(([label, count]) => <div key={label}><dt>{label}</dt><dd>{count.toLocaleString()}</dd></div>)}
      </dl>
      <details>
        <summary>Usage and cost <ExpandMoreIcon /></summary>
        <UsageBreakdown label="All model reservations" usage={usage} />
        {data.childRuns > 0 && <UsageBreakdown label="Included subagent usage" usage={childUsage} />}
        {data.models.map(row => (
          <UsageBreakdown key={row.model ?? ''} label={row.model ?? 'Model unavailable'} usage={row.usage} />
        ))}
        <small>Subagents, cached input and reasoning are included in the totals. Estimates cover only requests
          without a reported cost. Tool counts include rejected requests. Context tokens show the first
          measured input for each turn.</small>
      </details>
      <TurnList {...turns} />
    </>
  );
}

function usePage(conversationId: string, before?: string) {
  const { runChatService } = useServices();
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    conversationId: string; before?: string; revision: number; data?: ConversationInspection; error?: string;
  }>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    runChatService.getConversationInspection(conversationId, before, signal).then(data => {
      if (!signal.aborted) setResult({ conversationId, before, revision, data });
    }).catch(() => {
      if (!signal.aborted) setResult({ conversationId, before, revision, error: 'Could not load this conversation. Its history may have expired.' });
    });

    return () => controller.abort();
  }, [conversationId, before, revision, runChatService]);

  const current = result?.conversationId === conversationId && result.before === before && result.revision === revision ? result : undefined;
  return { current, retry: () => setRevision(value => value + 1) };
}

export default function ConversationInspector({ conversationId, onClose }: Props) {
  const { theme } = useTheme();
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState<string>();
  const id = useId();
  const content = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);
  const [comparison, compare] = useState<Comparison>('History');
  const returnTo = useRef<number | undefined>(undefined);
  const { current, retry } = usePage(conversationId, cursors.at(-1));
  const page = current?.data;
  const older = page?.nextBefore;

  useLayoutEffect(() => {
    const body = content.current;
    if (!body || selected) return;

    body.scrollTop = scroll.current;
    if (returnTo.current != null) {
      body.querySelector<HTMLButtonElement>('[data-turn="' + returnTo.current + '"]')?.focus({ preventScroll: true });
      returnTo.current = undefined;
    }
  }, [selected, current]);

  function inspect(runId: string) {
    scroll.current = content.current?.scrollTop ?? 0;
    returnTo.current = page?.turns.findIndex(turn => turn.runId === runId);
    setSelected(runId);
  }

  function navigate(next: string[]) {
    scroll.current = 0;
    setCursors(next);
  }

  if (selected) return <RunInspector runId={selected} onBack={() => setSelected(undefined)} onClose={onClose} />;

  return (
    <Dialog open onClose={onClose} fullWidth maxWidth="sm" aria-labelledby={id}
      slotProps={{ paper: { className: 'message-source-surface run-inspector ' + theme } }}>
      <div className="run-inspector__header">
        <DialogTitle id={id}>Conversation inspector</DialogTitle>
        <IconButton aria-label="Refresh conversation details" onClick={retry} disabled={!current}>
          <RefreshIcon fontSize="small" />
        </IconButton>
        <IconButton aria-label="Close inspector" onClick={onClose}><CloseIcon fontSize="small" /></IconButton>
      </div>
      <DialogContent ref={content} dividers aria-busy={!current}>
        {!current && <p role="status">Loading turns…</p>}
        {current?.error && <p role="alert">{current.error} <Button onClick={retry}>Retry</Button></p>}
        {page && <Page data={page} comparison={comparison} compare={compare} paged={!!older || cursors.length > 0} inspect={inspect} />}
      </DialogContent>
      <DialogActions disableSpacing>
        <div>
          {cursors.length > 0 && <Button onClick={() => navigate(cursors.slice(0, -1))}>Newer turns</Button>}
          {older && <Button onClick={() => navigate([...cursors, older])}>Older turns</Button>}
        </div>
        <Button variant="contained" disableElevation onClick={onClose}>Done</Button>
      </DialogActions>
    </Dialog>
  );
}
