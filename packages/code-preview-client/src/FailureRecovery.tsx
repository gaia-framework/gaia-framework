import { useState } from 'react';
import { archivedSession } from './attention';
import { type CodeClient, type CodeSession, type Organization, type CodeSummary } from './CodeClient';

type Change = Omit<NonNullable<Parameters<CodeClient['organization']>[0]>, 'version'>;
type Props = {
  session: CodeSummary;
  org?: Organization;
  disabled: boolean;
  change: (change: Change) => Promise<void>;
};

export function Acknowledge({ session, org, disabled, change }: Readonly<Props>) {
  const failureId = session.failure?.id;
  if (!failureId || !org) return null;
  const saved = org.items.find(i => i.sessionId === session.id)?.acknowledgedFailureId === failureId;
  return (
    <button type="button" disabled={disabled} onClick={() => void change({
      action: 'acknowledgeFailure', sessionId: session.id, failureId, acknowledged: !saved,
    })}>{saved ? 'Undo acknowledgment' : 'Acknowledge failure'}</button>
  );
}

export function RecoveryExplanation({ session }: Readonly<{ session: CodeSession }>) {
  const reason = session.failure;
  if (reason?.outcome === 'unknown') return <>Verification outcome unknown. Inspect the workspace before continuing.</>;
  if (reason?.outcome === 'failed') return <>A check failed. Review its output before running it again.</>;
  if (reason?.phase === 'setup') return <>Checkout unavailable. Check repository access before starting a new task.</>;
  if (reason?.phase !== 'verification') return <>Task failed. Review the last step before continuing.</>;
  if (reason.outcome === 'unconfigured') return <>No check configured.</>;
  return <>{!!session.review?.files?.length && 'Changes saved. '}Verification didn’t complete.</>;
}

type RecoveryProps = Omit<Props, 'session'> & {
  session: CodeSession;
  retry?: () => void;
  resume?: () => void;
  notice?: string;
  archive?: boolean;
};

export function FailureRecovery({ session, disabled, org, retry, resume, change, notice, archive }: Readonly<RecoveryProps>) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  if (!session.failure) return null;
  const item = org?.items.find(i => i.sessionId === session.id);
  const archived = archivedSession(session, item);
  const saved = item?.acknowledgedFailureId === session.failure.id;
  const unavailable = disabled || pending;
  async function update(action: Change) {
    setPending(true);
    setError(false);
    try { await change(action); }
    catch { setError(true); }
    finally { setPending(false); }
  }
  return (
    <section className="code-recovery" aria-label="Task recovery">
      <strong><RecoveryExplanation session={session} /></strong>
      {notice && <output>{notice}</output>}
      <div>
        {session.failure.retryCheck && retry && <button type="button" className="recovery-retry" disabled={unavailable || !!notice} onClick={retry}>Retry check</button>}
        {session.canContinue && resume && <button type="button" className="recovery-continue" disabled={unavailable} onClick={resume}>Continue</button>}
        <Acknowledge session={session} org={org} change={update} disabled={unavailable} />
        {org && archive && <button type="button" disabled={unavailable} onClick={() => void update({
          action: 'archive', sessionId: session.id, sessionVersion: session.version, archived: !archived,
        })}>{archived ? 'Restore' : 'Archive'}</button>}
      </div>
      {org && !saved && !archived && <small>Acknowledging clears the alert and keeps the task in Recent.</small>}
      {saved && <output>Acknowledged. A new failure will alert you again.</output>}
      {error && <p role="alert">Couldn’t save this change. Refresh the task and try again.</p>}
    </section>
  );
}
