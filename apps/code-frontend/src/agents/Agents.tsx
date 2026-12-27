import { useRef, useState } from 'react';
import { FiCheck, FiChevronRight, FiGitBranch, FiUsers } from 'react-icons/fi';
import type { AgentActivity, CodeClient, DelegationMode } from '@gaia-framework/code-preview-client';
import { AgentConversation } from './AgentConversation';
import { TurnPopover } from '@gaia-framework/code-preview-client/react';
import './agents.css';

type Picker = {
  modes?: DelegationMode[];
  value?: DelegationMode;
  change: (mode?: DelegationMode) => void;
  editable: boolean;
  shared: boolean;
  local: boolean;
  workspace?: AgentActivity['workspace'];
  setWorkspace: (workspace: 'shared' | 'isolated' | 'advice') => void;
  busy: boolean;
};

function Option({ active, label, hint, choose }: {
  active: boolean;
  label: string;
  hint?: string;
  choose: () => void;
}) {
  return (
    <button type="button" aria-pressed={active} className="agent-option" onClick={choose}>
      <span>{label}</span>
      {active && <FiCheck aria-hidden />}
      {hint && <small>{hint}</small>}
    </button>
  );
}

export function DelegationPicker({
  modes, value, change, busy, editable, shared, local, workspace, setWorkspace,
}: Picker) {
  if (!modes?.length) return null;
  const label = value === 'team' ? 'Agent team' : value === 'standard' ? 'Subagents' : 'Off';
  const scope = workspace === 'shared' ? 'Shared workspace' : workspace === 'isolated' ? 'Separate worktrees' : 'Advice only';
  return (
    <TurnPopover
      label={'Agent options · ' + label + (value ? ' · ' + scope : '')}
      trigger={(
        <>
          <FiUsers aria-hidden />
          {value && <span className="agent-choice-name">{label}</span>}
          {value && workspace === 'isolated' && <FiGitBranch aria-hidden />}
        </>
      )}
      enabled={value ? true : undefined}
      disabled={busy}
    >
      <div className="code-choice-heading">Delegation</div>
      <Option active={!value} label="Off" choose={() => change()} />
      {modes.includes('standard') && (
        <Option active={value === 'standard'} label="Subagents" hint="Delegate independent assignments."
          choose={() => change('standard')} />
      )}
      {modes.includes('team') && (
        <Option active={value === 'team'} label="Agent team" hint="Coordinate tasks with a shared plan."
          choose={() => change('team')} />
      )}
      {value && editable && (
        <>
          <div className="code-choice-heading agent-scope">Workspace</div>
          {shared && (
            <Option active={workspace === 'shared'} label="Shared workspace"
              hint="Agents work on this task’s files. Approval rules still apply." choose={() => setWorkspace('shared')} />
          )}
          <Option active={workspace === 'isolated'} label="Separate worktrees"
            hint={local ? 'The lead reviews drafts made from files shared with the server.'
              : 'The lead reviews each agent’s draft before applying edits.'}
            choose={() => setWorkspace('isolated')} />
          <Option active={!workspace} label="Advice only" hint="Only the lead can access files."
            choose={() => setWorkspace('advice')} />
        </>
      )}
    </TurnPopover>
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

type PanelProps = {
  api: CodeClient;
  session: string;
  activity?: string;
  editing?: boolean;
  workspace?: AgentActivity['workspace'];
  agents?: AgentActivity[];
  mode?: DelegationMode;
};

export function AgentPanel({ agents = [], mode, editing, workspace, api, session, activity }: PanelProps) {
  const [selected, select] = useState<string>();
  const current = agents.find(agent => agent.id === selected);
  const list = useRef<HTMLDivElement>(null);
  const scroll = useRef(0);

  if (current && activity) {
    return (
      <AgentConversation
        agent={current}
        activity={activity}
        session={session}
        api={api}
        back={() => {
          select(undefined);
          requestAnimationFrame(() => {
            if (!list.current) return;
            list.current.scrollTop = scroll.current;
            const cards = list.current.querySelectorAll<HTMLButtonElement>('[data-agent]');
            Array.from(cards).find(card => card.dataset.agent === current.id)?.focus({ preventScroll: true });
          });
        }}
      />
    );
  }

  const groups = [
    { title: 'Active', members: agents.filter(active) },
    { title: 'Finished', members: agents.filter(agent => !active(agent)) },
  ];
  return (
    <div ref={list} className="agent-panel" role="region" aria-label="Agent activity">
      <h3>{mode === 'team' || agents[0]?.team ? 'Agent team' : 'Subagents'}</h3>
      <p>
        {agents.length
          ? workspace === 'shared'
            ? 'Agents share this task’s files. Open an agent to see its work.'
            : editing
              ? 'Agents work in separate worktrees. The lead reviews their edits.'
              : 'Open an agent to see its conversation and context.'
          : mode
            ? 'Agent updates will appear here when the lead delegates work.'
            : 'Choose Subagents or Agent team when starting a new task.'}
      </p>
      {groups.map(({ title, members }) =>
        members.length ? (
          <section key={title}>
            <h4>{title} · {members.length}</h4>
            {members.map(agent => (
              <button
                type="button"
                className="agent-card"
                key={agent.id}
                aria-label={'Open ' + agent.name + ' · ' + agent.status}
                data-agent={agent.id}
                onClick={() => {
                  scroll.current = list.current?.scrollTop ?? 0;
                  select(agent.id);
                }}
              >
                <i data-status={agent.status} />
                <strong>{agent.name}</strong>
                <small>{agent.status}</small>
                <FiChevronRight aria-hidden />
                <span>{agent.summary || agent.task}</span>
              </button>
            ))}
          </section>
        ) : null,
      )}
    </div>
  );
}
