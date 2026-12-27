import { FiChevronDown, FiChevronRight, FiUsers } from 'react-icons/fi';
import type { AgentActivity, DelegationMode } from '@gaia-framework/code-preview-client';
import { ContextMeter, TurnText } from '@gaia-framework/code-preview-client/react';
import './agents.css';

type Picker = {
  modes?: DelegationMode[];
  value?: DelegationMode;
  change: (mode?: DelegationMode) => void;
  busy: boolean;
};

export function DelegationPicker({ modes, value, change, busy }: Picker) {
  if (!modes?.length) return null;
  const label = value === 'team' ? 'Agent team' : value === 'standard' ? 'Subagents' : 'Off';
  return (
    <label
      className="agent-mode"
      data-enabled={!!value || undefined}
      title={
        'Delegation · ' + label + '. Specialists analyze assignments. The lead handles repository actions.'
      }
    >
      <FiUsers aria-hidden />
      {value && <span>{label}</span>}
      <select
        aria-label="Delegate work for this task"
        value={value ?? ''}
        disabled={busy}
        onChange={(e) => change((e.target.value || undefined) as DelegationMode | undefined)}
      >
        <option value="">Delegation off</option>
        {modes.includes('standard') && <option value="standard">Subagents</option>}
        {modes.includes('team') && <option value="team">Agent team</option>}
      </select>
    </label>
  );
}

const active = (agent: AgentActivity) => ['queued', 'running'].includes(agent.status);

export function AgentGroup({ agents, open }: { agents?: AgentActivity[]; open?: () => void }) {
  if (!agents?.length) return null;
  const working = agents.filter(active).length;
  const failed = agents.filter((agent) => agent.status === 'failed').length;
  const stopped = agents.filter((agent) => agent.status === 'stopped').length;
  const title = agents[0].team ? 'Agent team' : agents.length === 1 ? 'Subagent' : 'Subagents';
  const detail = [
    working && working + ' active',
    failed && failed + ' failed',
    stopped && stopped + ' stopped',
    !working && !failed && !stopped && agents.length + ' completed',
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <button type="button" className="agents-summary" onClick={open} title="View agent activity">
      <FiUsers /> {title} · {detail} <FiChevronRight />
    </button>
  );
}

function AgentCard({ agent }: { agent: AgentActivity }) {
  const date = new Date(agent.updatedAt);
  return (
    <details className="agent-card">
      <summary>
        <i data-status={agent.status} />
        <strong>{agent.name}</strong>
        <small>{agent.status}</small>
        <FiChevronDown />
        <span>{agent.summary || agent.task}</span>
      </summary>
      <div>
        <strong>Assignment</strong>
        <p>{agent.task || 'Assignment unavailable'}</p>
        {agent.summary && (
          <>
            <strong>{active(agent) ? 'Latest update' : 'Last update'}</strong>
            <p>
              <TurnText text={agent.summary} />
            </p>
          </>
        )}
        <footer>
          <small>{agent.model}</small>
          {Number.isFinite(+date) && (
            <time dateTime={agent.updatedAt} title={date.toLocaleString()}>
              {date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            </time>
          )}
          <ContextMeter usage={agent.context} />
        </footer>
      </div>
    </details>
  );
}

export function AgentPanel({ agents = [], mode }: { agents?: AgentActivity[]; mode?: DelegationMode }) {
  const groups = [
    { title: 'Active', members: agents.filter(active) },
    { title: 'Finished', members: agents.filter((agent) => !active(agent)) },
  ];
  return (
    <section className="agent-panel" aria-label="Agent activity">
      <h3>{mode === 'team' || agents[0]?.team ? 'Agent team' : 'Subagents'}</h3>
      <p>
        {agents.length
          ? 'Each agent has its own context. The lead handles repository actions.'
          : mode
            ? 'Ask the lead to delegate independent work. Agent updates will appear here.'
            : 'Select Subagents or Agent team when starting a new task to delegate work.'}
      </p>
      {groups.map(({ title, members }) =>
        members.length ? (
          <section key={title}>
            <h4>
              {title} · {members.length}
            </h4>
            {members.map((agent) => (
              <AgentCard key={agent.id} agent={agent} />
            ))}
          </section>
        ) : null,
      )}
    </section>
  );
}
