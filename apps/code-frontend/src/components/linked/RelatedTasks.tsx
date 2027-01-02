import { useEffect, useRef, useState, type ReactNode } from 'react';
import { archivedSession } from '@gaia-framework/code-preview-client/attention';
import type { CodeClient, CodeSession, Organization, RelatedTask } from '@gaia-framework/code-preview-client';
import { PullLink } from '@gaia-framework/code-preview-client/react';
import { FiCheckCircle, FiChevronRight, FiGitBranch, FiLayers, FiX } from 'react-icons/fi';
import { taskLabels } from '../../state/taskStatus';

function checksPassed(task: RelatedTask) {
  return !task.needsInput && task.state === 'review' && !!task.checks?.length &&
    task.checks.every(check => check === 'passed');
}

function taskProgress(task: RelatedTask) {
  if (task.needsInput) return 'Needs you';
  if (task.checks?.includes('failed')) return 'Checks failed';
  if (checksPassed(task)) return 'Checks passed';
  return taskLabels[task.state];
}

function asRelated(session: CodeSession): RelatedTask {
  return { ...session, failureId: session.failure?.id, checks: session.review?.checks.map(check => check.status),
    paths: session.review?.files?.slice(0, 8).map(file => file.path),
    changedFiles: session.review?.files?.length, needsInput: !!(session.question || session.approval) };
}

function needsAttention(task: RelatedTask, org?: Organization) {
  const item = org?.items.find(entry => entry.sessionId === task.id);
  if (archivedSession(task, item)) return false;
  if (task.needsInput || task.state === 'blocked') return true;
  if (task.failureId && task.failureId === item?.acknowledgedFailureId) return false;
  return task.state === 'failed' || task.checks?.includes('failed');
}

function counted(count: number, singular: string, plural: string) {
  if (!count) return '';
  return count + ' ' + (count === 1 ? singular : plural);
}

function summaryFor(tasks: RelatedTask[], org?: Organization) {
  const attention = org ? tasks.filter(task => needsAttention(task, org)).length : 0;
  const pulls = tasks.filter(task => task.pullRequest).length;
  const files = tasks.reduce((count, task) => count + (task.changedFiles ?? 0), 0);
  return [
    counted(files, 'changed file', 'changed files'),
    counted(pulls, 'pull request', 'pull requests'),
    counted(attention, 'needs attention', 'need attention'),
  ].filter(Boolean).join(' · ');
}

export function RelatedTasks({ api, org, session, open, disabled, localStatus, children }: Readonly<{
  api: CodeClient;
  org?: Organization;
  session: CodeSession;
  open: (id: string) => void;
  disabled: boolean;
  localStatus?: string;
  children?: ReactNode;
}>) {
  const panel = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [parent, setParent] = useState<CodeSession>();
  const parentId = session.parentTaskId;
  useEffect(() => {
    let active = true;
    if (parentId) api.get(parentId).then(value => {
      if (active && value.id === parentId && value.relatedTasks?.some(t => t.id === session.id)) setParent(value);
    }).catch(() => { if (active) setParent(undefined); });
    return () => { active = false; };
  }, [api, parentId, session.id, session.version]);
  const root = parentId && parent?.id === parentId ? parent : session;
  const tasks = [asRelated(root), ...(root.relatedTasks ?? [])].map(task =>
    task.id === session.id ? asRelated(session) : task);
  if (tasks.length < 2 && !parentId) return children;
  const summary = summaryFor(tasks, org);
  const title = tasks.length > 1 ? 'Repositories (' + tasks.length + ')' : 'Repositories';
  const filter = query.trim().toLowerCase();
  const progressFor = (task: RelatedTask) =>
    (task.id === session.id && localStatus) || taskProgress(task);
  // Keep the selected repository first, then surface blocked or failed work
  // even when a large list extends well below the fold.
  const priority = (task: RelatedTask) => {
    if (task.id === session.id) return 0;
    return needsAttention(task, org) ? 1 : 2;
  };
  const visible = tasks
    .filter(task => [task.repository, task.host, task.branch, task.pullRequest, progressFor(task)]
      .some(text => text?.toLowerCase().includes(filter)))
    .sort((a, b) => priority(a) - priority(b));
  function pick(id: string) {
    panel.current?.close();
    if (id !== session.id) open(id);
  }
  return (
    <div className="related-repos">
      <button type="button" aria-haspopup="dialog" onClick={() => panel.current?.showModal()}>
        <FiLayers aria-hidden />
        <span>{title}<small>{summary || 'View linked work'}</small></span>
        <FiChevronRight aria-hidden />
      </button>
      <dialog ref={panel} aria-label="Repositories" className="repo-inspector" onClose={() => setQuery('')}>
        <header>
          <div><strong>{title}</strong><small>{summary}</small></div>
          <button type="button" aria-label="Close repositories" onClick={() => panel.current?.close()}><FiX /></button>
        </header>
        {tasks.length > 5 && <input type="search" aria-label="Search repositories" value={query}
          onChange={event => setQuery(event.target.value)} placeholder="Search repositories, branches or hosts" />}
        <div className="repository-scroll">
          {parentId && root === session && <button type="button" disabled={disabled} onClick={() => pick(parentId)}>Back to main task</button>}
          {!visible.length && <output>No matching repositories.</output>}
          {visible.map(task => {
            const current = task.id === session.id;
            const verifying = current && localStatus;
            const progress = progressFor(task);
            const passed = !verifying && checksPassed(task);
            const tone = task.checks?.includes('failed') ? 'repo-fail' : undefined;
            return <div className="related-repo" key={task.id}>
              <button type="button" disabled={disabled} aria-current={current ? 'true' : undefined}
                onClick={() => pick(task.id)}>
                <span className="repo-name">{task.repository}{current && <small>Current</small>}</span>
                <span className="repo-branch"><FiGitBranch aria-hidden />{task.branch}</span>
                <small>{task.host}</small>
              </button>
              <div className="repo-result">
                <span className={passed ? 'repo-pass' : tone}>
                  {passed && <FiCheckCircle aria-hidden />} {progress}
                </span>
                {task.changedFiles !== undefined && <small>{task.changedFiles} {task.changedFiles === 1 ? 'file' : 'files'}</small>}
                <PullLink session={task} repository={task.repository} />
              </div>
            </div>;
          })}
        </div>
        {children && !filter && <details className="repo-actions">
          <summary><span>GitHub · {session.repository}</span><FiChevronRight aria-hidden /></summary>{children}
        </details>}
      </dialog>
    </div>
  );
}
