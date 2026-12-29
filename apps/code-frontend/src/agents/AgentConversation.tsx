import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FiArrowLeft, FiArrowUpRight, FiCheck, FiGitBranch, FiRefreshCw, FiTool } from 'react-icons/fi';
import type { AgentActivity, AgentMessages, CodeClient } from '@gaia-framework/code-preview-client';
import { ContextMeter, TurnText, useScrollRegion } from '@gaia-framework/code-preview-client/react';
import { CopyText } from '../preview/CopyText';
import { active, editLabels } from './presentation';

type Props = {
  api: CodeClient;
  session: string;
  activity: string;
  agent: AgentActivity;
  visible: boolean;
  back: () => void;
  openFile?: (path: string) => void;
};

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function WorkerChanges({ agent, openFile }: Readonly<Pick<Props, 'agent' | 'openFile'>>) {
  if (!agent.changes?.length) return null;
  const title = agent.workspace === 'shared' ? 'Shared workspace' : 'Separate worktree';
  return (
    <section className="worker-changes" aria-label={title}>
      <h4><FiGitBranch aria-hidden /> {title}</h4>
      {agent.changes.map(file => {
        const state = file.state ?? agent.integration;
        return (
          <div key={file.path}>
            {state === 'applied' && openFile ? (
              <button
                type="button"
                className="worker-file"
                aria-label={'Open current file ' + file.path}
                title="Open the current file in Files"
                onClick={() => openFile(file.path)}
              >
                <code>{file.path}</code>
                <FiArrowUpRight aria-hidden />
              </button>
            ) : (
              <code>{file.path}</code>
            )}
            <span className="worker-delta">
              <span>+{file.additions}</span> <span>−{file.deletions}</span>
            </span>
            {state && (
              <small data-state={state}>
                {state === 'applied' && <FiCheck aria-hidden />} {editLabels[state]}
              </small>
            )}
          </div>
        );
      })}
    </section>
  );
}

export function AgentConversation({ api, session, activity, agent, visible, back, openFile }: Readonly<Props>) {
  const [cursors, setCursors] = useState<string[]>([]);
  const [page, setPage] = useState<AgentMessages>();
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const previous = useRef<HTMLButtonElement>(null);
  const feed = useRef<HTMLElement>(null);
  const attachFeed = useScrollRegion(feed);
  const scroll = useRef(0);
  const before = cursors.at(-1);
  const live = active(agent);

  useLayoutEffect(() => {
    if (!visible) return;
    if (feed.current) feed.current.scrollTop = scroll.current;
    previous.current?.focus({ preventScroll: true });
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const signal = controller.signal;
    let timer: ReturnType<typeof setTimeout>;
    let loading = false;
    async function refresh() {
      if (document.hidden || loading || signal.aborted) return;
      loading = true;
      clearTimeout(timer);
      try {
        const result = await api.agentMessages(session, activity, agent.id, before, signal);
        if (!signal.aborted) {
          setPage(result);
          setError(false);
        }
      } catch {
        if (!signal.aborted) setError(true);
      } finally {
        loading = false;
        if (!signal.aborted && live && !before) timer = setTimeout(refresh, 3500);
      }
    }

    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [api, session, activity, agent.id, live, before, attempt, visible]);

  function navigate(next: string[]) {
    setPage(undefined);
    setError(false);
    setCursors(next);
    scroll.current = 0;
    feed.current?.scrollTo({ top: 0 });
    feed.current?.focus();
  }

  // Keep one page and its cursor while another tab is open, without hidden DOM or requests.
  if (!visible) return null;

  const earlier = page?.before;
  return (
    <section className="agent-thread" aria-label={'Conversation with ' + agent.name}>
      <div className="agent-heading">
        <button ref={previous} onClick={back} type="button"><FiArrowLeft aria-hidden /> Agents</button>
        <h3 title={agent.name}>{agent.name}</h3>
        <ContextMeter usage={agent.context} agentName={agent.name} />
      </div>
      <section
        className="agent-feed"
        ref={attachFeed}
        aria-label="Agent messages"
        onScroll={event => { scroll.current = event.currentTarget.scrollTop; }}
      >
        <div className="worker-caption">
          <span data-status={agent.status}>{agent.status}</span>
          <span>{agent.model}</span>
        </div>
        <WorkerChanges agent={agent} openFile={openFile} />
        {earlier && (
          <button className="agent-page" type="button" onClick={() => navigate([...cursors, earlier])}>
            Earlier messages
          </button>
        )}
        {error && (
          <div>
            <output>Couldn’t load the conversation.</output>{' '}
            <button type="button" className="agent-page" onClick={() => setAttempt(n => n + 1)}>
              <FiRefreshCw /> Retry
            </button>
          </div>
        )}
        {!error && !page && <p><output>Loading messages…</output></p>}
        {!page?.messages.length && (page || error) && (
          <>
            <h4>Assignment</h4>
            <div className="worker-text"><TurnText text={agent.task} /></div>
            {agent.summary && (
              <>
                <h4>Last update</h4>
                <div className="worker-text"><TurnText text={agent.summary} /></div>
              </>
            )}
          </>
        )}
        {page?.messages.map(item => {
          const at = new Date(item.at);
          const tool = item.role === 'tool' || item.role === 'status';
          const who = item.role === 'lead' ? 'Lead' : agent.name;
          return (
            <article className="worker-message" key={item.id} data-role={item.role}>
              <div className="worker-label">
                {tool ? <><FiTool aria-hidden /> {item.text}</> : <strong>{who}</strong>}
                {Number.isFinite(+at) && (
                  <time dateTime={item.at} title={at.toLocaleString()}>{clock.format(at)}</time>
                )}
                {!tool && <CopyText label={'Copy message from ' + who} text={item.text} />}
              </div>
              {!tool && <div className="worker-text"><TurnText text={item.text} /></div>}
            </article>
          );
        })}
        {before && (
          <button type="button" className="agent-page" onClick={() => navigate(cursors.slice(0, -1))}>
            Newer messages
          </button>
        )}
      </section>
    </section>
  );
}
