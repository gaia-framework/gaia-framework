import { occurrenceKeys, scrollRegion } from '@gaia-framework/code-preview-client/react';
import { useEffect, useState, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { RevisionNotes } from './components/review/RevisionNotes';
import { CodeClient, type CodeSession, type CodeEvidence } from '@gaia-framework/code-preview-client';
import {
  FiCheck,
  FiChevronDown,
  FiColumns,
  FiCopy,
  FiCpu,
  FiFileText,
  FiFolder,
  FiDownload,
  FiGitBranch,
  FiGitCommit,
  FiMessageSquare,
  FiMoon,
  FiPlay,
  FiRefreshCw,
  FiSidebar,
  FiSun,
  FiTerminal,
  FiX,
  FiXCircle,
} from 'react-icons/fi';
import './styles/style.css';

const mark = new URL('./gaia.svg', import.meta.url).href;
const api = new CodeClient({
  request: (path, init) => {
    const headers = new Headers(init.headers);
    headers.set('X-Code-Preview', '1');
    return fetch('/api/v1' + path, { ...init, headers, credentials: 'omit' });
  },
});

function CheckOutput({ evidence }: { evidence: CodeEvidence }) {
  return evidence.checks.map((check) => (
    <section key={check.name} className="report">
      <strong>{check.name}</strong>
      <pre>{check.output}</pre>
    </section>
  ));
}

function Changes({ review }: Readonly<{ review: CodeEvidence }>) {
  const [copy, setCopy] = useState('');
  const lines = review.diff.split('\n');
  const first = lines.findIndex((line) => line.startsWith('@@'));
  const lineKey = occurrenceKeys();
  let oldLine = 0,
    newLine = 0;
  async function copyPatch() {
    try {
      await navigator.clipboard.writeText(review.diff + '\n');
      setCopy('Copied');
    } catch {
      setCopy('Select the patch to copy');
    }
    setTimeout(() => setCopy(''), 2500);
  }
  return (
    <>
      <div className="fileline">
        <FiFileText />
        calendar.js
        <Counts review={review} />
        <button className="icon" title="Copy patch" aria-label="Copy patch" onClick={copyPatch}>
          {copy === 'Copied' ? <FiCheck /> : <FiCopy />}
        </button>
        <output>{copy}</output>
      </div>
      {review.truncated && <p>Partial diff</p>}
      <div className="diff" ref={scrollRegion} aria-label="Changes to calendar.js">
        {lines.slice(Math.max(0, first)).map((line) => {
          const header = line.startsWith('@@');
          const plus = line.startsWith('+'),
            minus = line.startsWith('-');
          const rowClass = () => {
            if (header) return 'hunk';
            if (plus) return 'add';
            if (minus) return 'remove';
            return '';
          };

          const row = rowClass();
          return (
            <div className={row} key={lineKey([row, oldLine, newLine, line].join(':'))}>
              <span>{header || plus ? '' : ++oldLine}</span>
              <span>{header || minus ? '' : ++newLine}</span>
              <code>{line}</code>
            </div>
          );
        })}
      </div>
      <div className="footnote">
        <FiGitCommit /> Base <code>{review.base?.slice(0, 8)}</code> · Uncommitted
      </div>
    </>
  );
}

function Counts({ review }: Readonly<{ review: CodeEvidence }>) {
  const lines = review.diff.split('\n');
  return (
    <span className="counts">
      <b>+{lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length}</b>
      <b>−{lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length}</b>
    </span>
  );
}

type Pane = 'Changes' | 'Checks' | 'Notes';

const panes = [
  { name: 'Changes', Icon: FiFileText },
  { name: 'Checks', Icon: FiTerminal },
  { name: 'Notes', Icon: FiMessageSquare },
] as const;

function exportReview(session: CodeSession) {
  if (session.state !== 'review' || !session.review) return;
  const { id, title, repository, branch, host, state, model, version, updatedAt, review } = session;
  const file = new Blob(
    [
      JSON.stringify(
        { id, title, repository, branch, host, state, model, version, updatedAt, review },
        null,
        2,
      ),
    ],
    { type: 'application/json' },
  );
  const link = document.createElement('a');
  const url = URL.createObjectURL(file);
  link.href = url;
  link.download = 'calendar-review.json';
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Workbench() {
  const [session, setSession] = useState<CodeSession>();
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Pane>('Changes');
  const [sidebar, setSidebar] = useState(() => window.innerWidth >= 1150);
  const [expanded, setExpanded] = useState(true);
  const [panel, setPanel] = useState(() => window.innerWidth >= 880);
  const [light, setLight] = useState(() => localStorage.getItem('code-theme') === 'light');
  const [pending, setPending] = useState(false);
  const retry = useRef<{ version: number; requestId: string; prompt: string } | null>(null);
  const [refresh, setRefresh] = useState(0);
  function accept(next: CodeSession) {
    setSession((old) => (old && old.version > next.version ? old : next));
    setError('');
  }
  useEffect(() => {
    const abort = new AbortController();
    const options = { signal: abort.signal };
    let timer: number;
    async function poll() {
      try {
        const [entry] = await api.list(options);
        const value = await api.get(entry.id, options);
        if (abort.signal.aborted) return;
        accept(value);
        timer = window.setTimeout(poll, value.state === 'running' ? 1000 : 10000);
      } catch {
        if (!abort.signal.aborted) setError('Checkout unavailable. Reconnect to refresh this review.');
      }
    }
    function focus() {
      setRefresh((v) => v + 1);
    }
    function key(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setSidebar(false);
        setPanel(false);
      }
    }
    void poll();
    window.addEventListener('online', focus);
    window.addEventListener('focus', focus);
    window.addEventListener('keydown', key);
    return () => {
      abort.abort();
      clearTimeout(timer);
      window.removeEventListener('online', focus);
      window.removeEventListener('focus', focus);
      window.removeEventListener('keydown', key);
    };
  }, [refresh]);
  function inspect(pane: Pane) {
    setTab(pane);
    setPanel(true);
    if (innerWidth < 1150) setSidebar(false);
  }
  async function run() {
    if (!session || pending || session.state !== 'review') return;
    setPending(true);
    if (retry.current?.version !== session.version)
      retry.current = { version: session.version, requestId: crypto.randomUUID(), prompt: 'Rerun checks' };
    try {
      accept(await api.turn(session.id, retry.current));
      retry.current = null;
      setRefresh((v) => v + 1);
    } catch {
      setError('Could not confirm the run. Reconnect to check its status.');
    } finally {
      setPending(false);
    }
  }
  const busy = pending || session?.state === 'running';
  const review = session?.review;
  const passed =
    session?.state === 'review' &&
    review &&
    !review.truncated &&
    review.checks.length > 0 &&
    review.checks.every((check) => check.status === 'passed');
  const taskPhase = () => {
    if (busy) return 'Running checks';
    if (session?.state === 'blocked') return 'The run outcome is unknown. Further changes are paused.';
    if (review) return 'Review the check output';
    return 'Checking status';
  };

  const phase = taskPhase();
  const status = (
    <span className={busy ? 'spin' : 'muted'}>
      {busy ? <FiRefreshCw /> : session && <FiXCircle />}
      {phase}
    </span>
  );
  return (
    <div className={'app ' + (light ? 'light' : '')}>
      {sidebar && (
        <>
          <button aria-label="Dismiss navigation" className="veil" onClick={() => setSidebar(false)} />
          <aside>
            <header>
              <img src={mark} alt="" />
              <span>GAIA Code</span>
              <button className="icon" title="Hide sidebar" onClick={() => setSidebar(false)}>
                <FiSidebar />
              </button>
            </header>
            <h2>Workspace</h2>
            <button className="project" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              <FiFolder />
              Calendar
              <FiChevronDown />
            </button>
            {expanded && session && (
              <button
                className="task"
                onClick={() => {
                  setPanel(false);
                  if (innerWidth < 1150) setSidebar(false);
                }}
              >
                <span>{session.title}</span>
                <small>
                  <FiGitBranch />
                  develop
                </small>
              </button>
            )}
            <footer>
              <FiCpu /> Local Docker
              <button
                className="icon"
                title={light ? 'Dark theme' : 'Light theme'}
                onClick={() => {
                  localStorage.setItem('code-theme', light ? 'dark' : 'light');
                  setLight(!light);
                }}
              >
                {light ? <FiMoon /> : <FiSun />}
              </button>
            </footer>
          </aside>
        </>
      )}
      <main>
        <header>
          {!sidebar && (
            <button
              title="Show sidebar"
              className="icon"
              onClick={() => {
                if (innerWidth < 1150) setPanel(false);
                setSidebar(true);
              }}
            >
              <FiSidebar />
            </button>
          )}
          <span className="crumb">Calendar &nbsp; /</span>
          <strong>{session?.title ?? 'Connecting…'}</strong>
          {session && review && (
            <button
              className="icon export"
              title="Download review for GAIA Code"
              onClick={() => exportReview(session)}
            >
              <FiDownload />
            </button>
          )}
          <button title="Toggle review" className="icon" onClick={() => setPanel(!panel)}>
            <FiColumns />
          </button>
        </header>
        <div className="scroll">
          <article>
            {error && (
              <div role="alert">
                {error} <button onClick={() => setRefresh((v) => v + 1)}>Reconnect</button>
              </div>
            )}
            {session && (
              <>
                <div className="ask">
                  Fix the failing timezone test on develop, then verify the change in a fresh container.
                </div>
                <div className="brand">
                  <img src={mark} alt="" />
                  <span>GAIA</span> <small>Run summary · {session.model.replace('openai/', '')}</small>
                </div>
                <p>The calendar used UTC. At 04:30 UTC on January 1, it was still December 31 in New York.</p>
                {session.initial && (
                  <details>
                    <summary>
                      <FiXCircle className="negative" />
                      Reproduced the failure
                      <FiChevronDown className="disclosure" />
                    </summary>
                    <CheckOutput evidence={session.initial} />
                  </details>
                )}
                <p>
                  The patch updates <code>calendar.js</code> to format dates in <code>America/New_York</code>.
                  The test covers both winter and daylight saving time.
                </p>
                {review && (
                  <div className="summary">
                    <button onClick={() => inspect('Changes')}>
                      <FiFileText />1 changed file
                      <Counts review={review} />
                      <span>View diff</span>
                    </button>
                    <button onClick={() => inspect('Checks')}>
                      <FiTerminal />
                      Timezone test
                      <span className={passed ? 'positive' : 'negative'}>
                        {passed ? 'Passed' : 'Check output'}
                      </span>
                    </button>
                  </div>
                )}
                {!passed && (
                  <output className="result">
                    {status}
                  </output>
                )}
                {passed && (
                  <p className="muted">
                    The same patch passed after compute restarted. The checkout is retained for review.
                  </p>
                )}
              </>
            )}
          </article>
        </div>
        <div className="actions">
          <div>
            <FiGitBranch />
            develop <small>· Calendar pilot</small>
            <button
              title="Run the fixed test in a new container without another model call"
              onClick={run}
              disabled={busy || session?.state !== 'review' || !!error}
            >
              <FiPlay />
              {busy ? 'Running…' : 'Rerun checks'}
            </button>
          </div>
        </div>
      </main>
      {panel && (
        <section className="right" aria-label="Review">
          <header>
            {panes.map(({ name, Icon }) => (
              <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}>
                <Icon />
                {name}
              </button>
            ))}
            <button className="icon" title="Close review" onClick={() => setPanel(false)}>
              <FiX />
            </button>
          </header>
          {review && session ? (
            <>
              {tab === 'Changes' && <Changes review={review} />}
              {tab === 'Checks' && <CheckOutput evidence={review} />}
              {tab === 'Notes' && (
                <RevisionNotes key={session.id + '/' + review.revision} id={session.id} revision={review.revision} />
              )}
            </>
          ) : (
            <p><output>{phase}</output></p>
          )}
        </section>
      )}
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<Workbench />);
