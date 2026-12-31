import { useLayoutEffect, useRef, useState } from 'react';
import { FiCheck, FiChevronRight, FiGitBranch, FiUsers } from 'react-icons/fi';
import type { AgentActivity, CodeClient, DelegationMode } from '@gaia-framework/code-preview-client';
import { AgentConversation } from './AgentConversation';
import { TurnPopover, TurnText } from '@gaia-framework/code-preview-client/react';
import { active, agentCounts, agentPreview, editLabels, editOutcome } from './presentation';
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

function Option({ active, label, hint, choose }: Readonly<{
  active: boolean;
  label: string;
  hint?: string;
  choose: () => void;
}>) {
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
}: Readonly<Picker>) {
  if (!modes?.length) return null;
  const teamLabel = () => {
    if (value === 'team') return 'Agent team';
    if (value === 'standard') return 'Subagents';
    return 'Off';
  };

  const label = teamLabel();
  const workspaceScope = () => {
    if (workspace === 'shared') return 'Shared workspace';
    if (workspace === 'isolated') return 'Separate worktrees';
    return 'Advice only';
  };

  const scope = workspaceScope();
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

export function AgentGroup({ agents, open }: Readonly<{ agents?: AgentActivity[]; open?: () => void }>) {
  if (!agents?.length) return null;
  const teamTitle = () => {
    if (agents[0].team) return 'Agent team';
    if (agents.length === 1) return 'Subagent';
    return 'Subagents';
  };

  const title = teamTitle();
  return (
    <button type="button" className="agents-summary" onClick={open} title="View agent activity">
      <FiUsers aria-hidden /> <span>{title} · {agentCounts(agents)}</span> <FiChevronRight aria-hidden />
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
  visible: boolean;
  openFile?: (path: string) => void;
};

function AgentCard({ agent, open }: Readonly<{ agent: AgentActivity; open: () => void }>) {
  const result = editOutcome(agent);
  const status = agent.status[0].toUpperCase() + agent.status.slice(1);
  const detail = result ? status + ' · ' + result : status;

  return (
    <button
      type="button"
      className="agent-card"
      aria-label={'Open ' + agent.name + ' · ' + detail}
      data-agent={agent.id}
      data-conflict={result === editLabels.conflict || undefined}
      data-pending={result === editLabels.pending || undefined}
      onClick={open}
    >
      <i data-status={agent.status} />
      <span className="agent-card-title">
        <strong>{agent.name}</strong>
        <small>{detail}</small>
      </span>
      <FiChevronRight aria-hidden />
      <span className="agent-card-preview"><TurnText text={agentPreview(agent)} /></span>
    </button>
  );
}

export function AgentPanel({
  agents = [], mode, editing, workspace, api, session, activity, visible, openFile,
}: Readonly<PanelProps>) {
  const [selected, setSelected] = useState<string>();
  const current = agents.find(agent => agent.id === selected);
  const list = useRef<HTMLElement>(null);
  const scroll = useRef(0);

  useLayoutEffect(() => {
    if (visible && list.current) list.current.scrollTop = scroll.current;
  }, [visible, current]);

  if (current && activity) {
    return (
      <AgentConversation
        agent={current}
        visible={visible}
        activity={activity}
        session={session}
        api={api}
        openFile={openFile}
        back={() => {
          setSelected(undefined);
          requestAnimationFrame(() => {
            if (!list.current) return;
            const cards = list.current.querySelectorAll<HTMLButtonElement>('[data-agent]');
            Array.from(cards).find(card => card.dataset.agent === current.id)?.focus({ preventScroll: true });
          });
        }}
      />
    );
  }

  if (!visible) return null;

  const groups = [
    { title: 'Active', members: agents.filter(active) },
    { title: 'Finished', members: agents.filter(agent => !active(agent)) },
  ];
  const workspaceHint = () => {
    if (agents.length) {
      if (workspace === 'shared') return 'Agents share this task’s files. Open an agent to see its work.';
      if (editing) return 'Agents work in separate worktrees. The lead reviews their edits.';
      return 'Open an agent to see its conversation and context.';
    }
    if (mode) return 'Agent updates will appear here when the lead delegates work.';
    return 'Choose Subagents or Agent team when starting a new task.';
  };

  return (
    <section
      ref={list}
      className="agent-panel"
      aria-label="Agent activity"
      onScroll={event => { scroll.current = event.currentTarget.scrollTop; }}
    >
      <h3>{mode === 'team' || agents[0]?.team ? 'Agent team' : 'Subagents'}</h3>
      <p>
        {workspaceHint()}
      </p>
      {groups.map(({ title, members }) =>
        members.length ? (
          <section key={title}>
            <h4>{title} · {members.length}</h4>
            {members.map(agent => (
              <AgentCard key={agent.id} agent={agent} open={() => setSelected(agent.id)} />
            ))}
          </section>
        ) : null,
      )}
    </section>
  );
}
