import { v4 as uuid } from 'uuid';
import { ReviewRelease, releaseName, ReleaseStep } from './ReleaseSteps';
import { canChoose } from './decision';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Delegation, DelegationCapabilities } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
const ratings: Record<string, string> = {
  wrong_result: 'Wrong result',
  already_resolved: 'Already resolved',
  bad_timing: 'Bad timing',
  wrong_context: 'Wrong context',
};
const labels: Record<string, string> = {
  acknowledge: 'Acknowledge reminder',
  audit: 'Check daily until expiry',
  authorize: 'Review one-time permission',
  start: 'Start assignment',
  check: 'Check now',
  confirm: 'Confirm step',
  approve: 'Review change',
  reject: 'Reject',
  stop: 'Stop',
  pause: 'Pause',
  resume: 'Resume',
};
const when = (value: string) => new Date(value).toLocaleString();
const inspectionNames: Record<string, string> = {
  ready: 'Check pull request readiness',
  merged: 'Verify the merge',
  sync: 'Verify branch ancestry',
  published: 'Verify the release tag',
  build: 'Check the build',
  dependency: 'Verify the dependency',
  patch: 'Prepare a dependency patch',
};
function readableDetail(detail: string) {
  return detail.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, (value) =>
    Number.isNaN(Date.parse(value)) ? value : when(value),
  );
}

function describeStep(step: Delegation['steps'][number]) {
  const [verb, at, ...parts] = step.label.split(' ');
  if (step.kind === 'wait' && verb === 'wait') return 'Wait until ' + when(at);
  if (step.kind === 'remind' && verb === 'remind')
    return 'Remind me at ' + when(at) + ' · ' + parts.join(' ');
  if (step.kind === 'appointment') return 'Verify the meeting on ' + when(parts.at(-1) ?? '');
  const name = inspectionNames[step.kind];
  if (typeof name === 'string') return name + ' · ' + step.label.replace(/^after [^:]+: /, '').split(' ')[1];
  return step.label;
}

function StepSummary({ step, current }: Readonly<{ step: Delegation['steps'][number]; current: boolean }>) {
  const scheduled = ['wait', 'remind'].includes(step.kind);
  return (
    <>
      {releaseName(step.kind) ? (
        <ReleaseStep step={step} current={current} />
      ) : (
        <>
          <strong>{describeStep(step)}</strong>
          <p>
            {step.status}
            {(!scheduled || step.verifiedAt) && ' · ' + readableDetail(step.detail)}
          </p>
        </>
      )}
      {step.patch && (step.status === 'verified' || step.kind === 'apply-patch') && (
        <details className="activity-patch">
          <summary>Review private diff</summary>
          <pre aria-label="Dependency changes">
            {step.patch.split('\n').map((line, index) => (
              <span
                key={index}
                data-line={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : 'context'}
              >
                {line + '\n'}
              </span>
            ))}
          </pre>
          <a
            download="dependency.patch"
            href={'data:text/plain;charset=utf-8,' + encodeURIComponent(step.patch)}
          >
            Download patch
          </a>
        </details>
      )}
      {step.dependsOn && (
        <small>
          {step.dependsOn.length
            ? (step.dependsOn.length === 1 ? 'Requires step ' : 'Requires steps ') + step.dependsOn.join(', ')
            : 'Independent check'}
        </small>
      )}
      {(scheduled || Object.hasOwn(inspectionNames, step.kind)) && (
        <details>
          <summary>{scheduled ? 'Exact time and parameters' : 'Exact source and parameters'}</summary>
          <code>{step.label}</code>
        </details>
      )}
    </>
  );
}

function Share({ id }: Readonly<{ id: string }>) {
  const { activityService: api } = useServices();
  const [ticket, setTicket] = useState<{ code: string; expiresAt: string }>();
  const [error, setError] = useState(false);
  useEffect(() => {
    if (!ticket) return;
    const timer = setTimeout(
      () => setTicket(undefined),
      Math.max(0, Date.parse(ticket.expiresAt) - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [ticket]);
  return (
    <section className="activity-card">
      <h2>Continue on another device</h2>
      <p>Use a code in Activity on a device signed in to this account. It works once for one minute.</p>
      {ticket ? (
        <>
          <output>{ticket.code}</output>
          <button
            onClick={() =>
              void api
                .revoke(ticket.code)
                .then(() => setTicket(undefined))
                .catch(() => setError(true))
            }
          >
            Revoke code
          </button>
        </>
      ) : (
        <button
          onClick={() => {
            setError(false);
            void api
              .share(id)
              .then(setTicket)
              .catch(() => setError(true));
          }}
        >
          Generate code
        </button>
      )}
      {error && <p role="alert">Couldn’t update the code. Refresh and try again.</p>}
    </section>
  );
}
export default function Assignment({
  data: a,
  caps,
  context,
  update,
  refresh,
}: Readonly<{
  data: Delegation;
  caps: DelegationCapabilities;
  context: boolean;
  update: (a: Delegation) => void;
  refresh: () => void;
}>) {
  const { activityService: api } = useServices();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [decision, setDecision] = useState<{ command: string; revision: number }>();
  const current = a.steps.find((s) => !['verified', 'confirmed'].includes(s.status));
  async function run(command: string) {
    setBusy(true);
    setError('');
    try {
      const request = { revision: a.revision, requestId: uuid() };
      update(await (command === 'start' ? api.start(a.id, request) : api.command(a.id, command, request)));
    } catch {
      setError('Couldn’t confirm the change. Review the refreshed assignment before retrying.');
      refresh();
    } finally {
      setBusy(false);
      setDecision(undefined);
    }
  }
  return (
    <div className="activity-detail">
      <section className="activity-card">
        <span className="activity-type">
          {a.status} · {a.done} of {a.total} {a.total === 1 ? 'step' : 'steps'}
        </span>
        <h2>{a.title}</h2>
        <p>{a.detail}</p>
        {a.status === 'proposed' && a.replaces && (
          <p>
            Starting this plan stops the{' '}
            <Link to={'/activity/' + encodeURIComponent(a.replaces.id)}>
              paused assignment at revision {a.replaces.revision}
            </Link>
            . You’ll need to review its checks and approvals again.
          </p>
        )}
        <p>
          Permission ·{' '}
          {a.permission === 'release'
            ? 'One release plan'
            : a.permission === 'selected'
              ? 'One personal reminder'
              : a.permission === 'review'
                ? 'Ask before changes'
                : a.permission === 'prepare'
                  ? 'Private report'
                  : 'Monitor only'}
        </p>
        {a.changeLimit != null && a.permission !== 'track' && a.permission !== 'prepare' && (
          <p>
            Changes used · {a.changesUsed ?? 0} of {a.changeLimit}
          </p>
        )}
        <p>Expires {when(a.expiresAt)}</p>
        <ol>
          {a.steps.map((s, index) => (
            <li key={s.label}>
              <StepSummary step={s} current={s === current} />
              {s.kind === 'patch' &&
                s.patch &&
                a.status === 'completed' &&
                caps.releaseActions?.includes('apply-patch') && (
                  <div className="activity-patch-id">
                    <small>Source for a new branch · Step {index + 1}</small>
                    <code>{a.id}</code>
                    <Link to={'/activity/new?from=' + a.id + '&patchStep=' + (index + 1)}>
                      Review a new branch
                    </Link>
                  </div>
                )}

              {s.verifiedAt && (
                <small>
                  {s.status === 'confirmed' ? 'Confirmed' : 'Verified'} {when(s.verifiedAt)}
                </small>
              )}
              {s.executionId && s.kind === 'remind' && (
                <Link className="activity-source-link" to="/tasks">
                  Review reminder
                </Link>
              )}
              {s.executionId && s.kind === 'workflow' && (
                <Link className="activity-source-link" to={'/workflow-executions/' + s.executionId}>
                  Review execution
                </Link>
              )}
            </li>
          ))}
        </ol>
        {error && <p role="alert">{error}</p>}
        {decision && decision.revision === a.revision ? (
          <div className="activity-confirm" role="group" aria-label="Confirm decision">
            {decision.command === 'approve' && current && releaseName(current.kind) && (
              <div className="activity-confirm-target">
                <small>
                  Step {a.steps.indexOf(current) + 1} of {a.steps.length} · {releaseName(current.kind)}
                </small>
                <strong>{current.label.split(' ')[1]}</strong>
              </div>
            )}
            {decision.command === 'authorize' && a.permission === 'release' ? (
              <ReviewRelease plan={a} />
            ) : (
              <p>
                {decision.command === 'authorize'
                  ? 'Allow GAIA to schedule this once, after all checks pass? ' +
                    describeStep(a.steps[a.steps.length - 1]) +
                    ' · Permission expires ' +
                    when(a.expiresAt) +
                    '. Pause or freeze changes to withdraw before scheduling.'
                  : decision.command === 'approve'
                    ? 'Approve ' +
                      (current && releaseName(current.kind) ? 'this change' : current?.label) +
                      ' now? ' +
                      current?.detail
                    : decision.command === 'confirm'
                      ? 'Mark this step as confirmed by you? ' + current?.label
                      : a.status === 'completed'
                        ? 'Stop read-only follow-up checks? Previously scheduled work will continue.'
                        : 'Stop this assignment? Work already dispatched may still take effect.'}
              </p>
            )}
            {decision.command === 'approve' && current?.patch && (
              <pre className="activity-confirm-patch">{current.patch}</pre>
            )}
            <button
              className={['stop', 'reject'].includes(decision.command) ? '' : 'activity-primary'}
              disabled={busy || !canChoose(decision.command, a, caps)}
              onClick={() => void run(decision.command)}
            >
              {decision.command === 'authorize'
                ? a.permission === 'release'
                  ? 'Authorize release plan'
                  : 'Allow once and start'
                : decision.command === 'approve'
                  ? 'Approve and run'
                  : decision.command === 'confirm'
                    ? 'Mark done'
                    : a.status === 'completed'
                      ? 'Stop follow-up'
                      : 'Stop assignment'}
            </button>
            <button disabled={busy} onClick={() => setDecision(undefined)}>
              Cancel
            </button>
          </div>
        ) : (
          <div className="activity-actions">
            {a.actions
              .filter((cmd) => Object.hasOwn(labels, cmd))
              .map((cmd) => (
                <button
                  key={cmd}
                  disabled={busy || !canChoose(cmd, a, caps)}
                  className={
                    ['approve', 'authorize', 'start', 'confirm'].includes(cmd) ? 'activity-primary' : ''
                  }
                  onClick={() =>
                    ['stop', 'reject', 'approve', 'confirm', 'authorize'].includes(cmd)
                      ? setDecision({ command: cmd, revision: a.revision })
                      : void run(cmd)
                  }
                >
                  {cmd === 'authorize' && a.permission === 'release'
                    ? 'Review release plan'
                    : cmd === 'stop' && a.status === 'completed'
                      ? 'Stop follow-up'
                      : (labels[cmd] ?? cmd)}
                </button>
              ))}
          </div>
        )}
        {a.actions.some((cmd) => Object.hasOwn(ratings, cmd)) && (
          <details>
            <summary>Give feedback</summary>
            <p>Record a correction. This won’t change the assignment or authorize new work.</p>
            <div className="activity-actions">
              {a.actions
                .filter((cmd) => Object.hasOwn(ratings, cmd))
                .map((cmd) => (
                  <button key={cmd} disabled={busy || !canChoose(cmd, a, caps)} onClick={() => void run(cmd)}>
                    {ratings[cmd]}
                  </button>
                ))}
            </div>
          </details>
        )}
        {a.status === 'paused' && !a.steps.some((s) => s.authorizedAt) && (
          <Link to={'/activity/new?replace=' + a.id}>Revise plan</Link>
        )}
        {context && <Link to={'/activity/new?from=' + a.id}>Use this plan</Link>}
        {a.result && (
          <>
            <h2>Private report</h2>
            <pre>{a.result}</pre>
            <a
              download="assignment.txt"
              href={'data:text/plain;charset=utf-8,' + encodeURIComponent(a.result)}
            >
              Download report
            </a>
          </>
        )}
      </section>
      <aside>
        {context && <Share id={a.id} />}
        <section className="activity-card">
          <h2>Recent changes</h2>
          {a.events.map((e, index) => (
            <div key={e.at + index}>
              <small>{when(e.at)}</small>
              <p>{e.message}</p>
            </div>
          ))}
        </section>
      </aside>
    </div>
  );
}
