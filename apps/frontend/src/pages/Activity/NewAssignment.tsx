import { v4 as uuid } from 'uuid';
import { ReleaseSteps } from './ReleaseSteps';
import { CalendarChoice } from './CalendarChoice';
import { AssignmentDestination } from './continuity/Destinations';
import { useState, useEffect, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { AssignmentLevel, DelegationCapabilities, Delegation } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';

function githubLink(raw: string) {
  const url = new URL(raw);
  if (
    url.origin !== 'https://github.com' ||
    url.username ||
    url.password ||
    !/^\/[^/]+\/[^/]+\/(pull\/\d+|releases\/tag\/[^/]+)\/?$/.test(url.pathname)
  )
    throw new Error();
  return url.origin + url.pathname;
}

export default function NewAssignment({ caps }: Readonly<{ caps: DelegationCapabilities }>) {
  const { activityService: api } = useServices();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [permission, setPermission] = useState<AssignmentLevel>('track');
  const canApply = caps.releaseActions?.includes('apply-patch') === true;
  const [source, setSource] = useState<Delegation>();
  const sourceId = params.get('from') || params.get('replace');
  const [title, setTitle] = useState('');
  const [openDraft, setOpenDraft] = useState(false);
  const [draftBase, setDraftBase] = useState('develop');
  const [steps, setSteps] = useState(params.get('appointment') ?? '');
  const [url, setUrl] = useState('');
  const [remindAt, setRemindAt] = useState('');
  const [message, setMessage] = useState('');
  const personal =
    !params.get('projectId') && !params.get('assistantId') && !source?.assistantId && !source?.projectId;
  const [device] = useState(() => uuid());
  const [changeLimit, setChangeLimit] = useState('');
  const seq = useRef(0);
  const [receipt, setReceipt] = useState<{ selectionId: string; expiresAt: string; title: string }>();
  const [prepared, setPrepared] = useState(false);
  const scope = {
    projectId: source?.projectId ?? params.get('projectId') ?? undefined,
    assistantId: source?.assistantId ?? params.get('assistantId') ?? undefined,
  };
  useEffect(() => {
    if (!sourceId) return;
    let live = true;
    void api
      .get(sourceId)
      .then((a) => {
        if (!live) return;
        setSource(a);
        if (params.has('patchStep') && !params.has('replace') && canApply) {
          const index = Number(params.get('patchStep')) - 1;
          const step = a.steps[index];
          if (
            !Number.isInteger(index) ||
            a.status !== 'completed' ||
            step?.kind !== 'patch' ||
            step.status !== 'verified' ||
            !step.patch
          )
            throw new Error('No verified patch.');
          const target = step.label.replace(/^after [^:]+: /, '').split(' ')[1];
          setPermission('review');
          setTitle('Apply dependency update in ' + target);
          setSteps(
            ['apply-patch', target, a.id, index + 1, 'gaia/dependencies-' + a.id.slice(0, 8)].join(' '),
          );
          setPrepared(true);
        }
        if (params.has('replace')) {
          setTitle(a.objective);
          setChangeLimit(String(a.changeLimit ?? ''));
          setSteps(a.steps.map((s) => s.label).join('\n'));
          setPermission(['release', 'selected'].includes(a.permission) ? 'review' : a.permission);
          setPrepared(true);
        }
      })
      .catch(() => {
        if (live) setError('Couldn’t load this assignment.');
      });
    return () => {
      live = false;
    };
  }, [api, sourceId, params, canApply]);
  useEffect(() => {
    if (!receipt) return;
    const ref = { deviceSessionId: device, selectionId: receipt.selectionId };
    const clear = () => {
      setReceipt(undefined);
      void api.clear(ref).catch(() => undefined);
    };
    const timer = setTimeout(clear, Math.max(0, Date.parse(receipt.expiresAt) - Date.now()));
    document.addEventListener('visibilitychange', clear);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', clear);
      void api.clear(ref).catch(() => undefined);
    };
  }, [api, device, receipt]);
  async function select(from?: Delegation) {
    setError('');
    setBusy(true);
    try {
      const reference = from ? { assignmentId: from.id, revision: from.revision } : { url: githubLink(url) };
      const result = await api.select({
        ...scope,
        ...reference,
        deviceSessionId: device,
        sequence: ++seq.current,
        observedAt: new Date().toISOString(),
        purpose: 'plan',
      });
      setReceipt(result);
      setUrl('');
    } catch {
      setError('Unable to verify this selection. Check permissions, the link and your connection.');
    } finally {
      setBusy(false);
    }
  }
  async function applySelection() {
    if (!receipt) return;
    setBusy(true);
    try {
      const result = await api.resolve({
        ...scope,
        deviceSessionId: device,
        selectionId: receipt.selectionId,
      });
      if (result.objective) setTitle(result.objective);
      setSteps((previous) => [previous, ...result.steps].filter(Boolean).join('\n'));
      setPrepared(true);
    } catch {
      setError('Selection changed or expired. Select it again.');
    } finally {
      setReceipt(undefined);
      setBusy(false);
    }
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    setBusy(true);
    setError('');
    const value = (key: string) => String(data.get(key) ?? '').trim();
    try {
      const checks = value('steps')
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean);
      if (
        permission === 'selected' ||
        (permission === 'review' && personal && (message.trim() || remindAt))
      ) {
        if (!message.trim() || !remindAt || new Date(remindAt).getTime() <= Date.now())
          throw new Error('Enter a message and choose a future time.');
        checks.push('remind ' + new Date(remindAt).toISOString() + ' ' + message.trim());
      }
      if (params.has('patchStep') && caps.drafts && openDraft && ['review', 'release'].includes(permission)) {
        const patch = checks.find((line) => line.startsWith('apply-patch '))?.split(' ');
        if (!patch || patch.length !== 5 || !draftBase.trim() || /\s/.test(draftBase.trim()))
          throw new Error('Check the new branch and choose a valid target branch for the draft.');
        checks.push(['draft-pr', patch[1], patch[4], draftBase.trim()].join(' '));
      }
      const plan = await api.propose({
        objective: value('objective'),
        permission,
        steps: checks,
        changeLimit: value('changeLimit') ? Number(value('changeLimit')) : undefined,
        expiresAt: value('expires') ? new Date(value('expires')).toISOString() : undefined,
        goalId: params.get('goalId') || source?.goalId || undefined,
        ...scope,
        replaces: params.has('replace') && source ? { id: source.id, revision: source.revision } : undefined,
      });
      navigate('/activity/' + plan.id, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t create a plan. Check the steps and try again.');
    } finally {
      setBusy(false);
    }
  }
  if (!caps.enabled) return <p>Delegation is disabled on this server.</p>;
  return (
    <form
      className="activity-card activity-editor"
      onSubmit={(e) => {
        e.preventDefault();
        void submit(e.currentTarget);
      }}
    >
      {!personal && <AssignmentDestination scope={scope} />}
      {sourceId && !prepared && source && caps.context && !receipt && (
        <button type="button" disabled={busy} onClick={() => void select(source)}>
          Select {source.title}
        </button>
      )}
      {params.has('replace') && (
        <p>Your original plan stays paused until you start the replacement. Checks will run again.</p>
      )}
      {receipt && (
        <div>
          <strong>{receipt.title}</strong>
          <p>
            Selected until {new Date(receipt.expiresAt).toLocaleTimeString()}. Only the checks are copied into
            this draft.
          </p>
          <div className="activity-actions">
            <button type="button" disabled={busy} onClick={() => void applySelection()}>
              Use in draft
            </button>
            <button type="button" onClick={() => setReceipt(undefined)}>
              Discard
            </button>
          </div>
        </div>
      )}
      <label>
        {"What should GAIA keep track of?"}
        <input
          required
          name="objective"
          maxLength={500}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Check that the release is available"
        />
      </label>
      {params.has('goalId') && (
        <p>Linked to your selected Insights goal. Leave checks empty to use its remaining steps.</p>
      )}
      <label>
        {"Permission"}
        <select value={permission} onChange={(e) => setPermission(e.target.value as AssignmentLevel)}>
          <option value="track">Monitor only</option>
          {['prepare', 'execute'].includes(caps.mode) && (
            <option value="prepare">Monitor and prepare a private report</option>
          )}
          {caps.mode === 'execute' &&
            (caps.reminders || caps.workflows || caps.drafts || !!caps.releaseActions?.length) && (
              <option value="review">Ask before changes</option>
            )}
          {caps.mode === 'execute' && caps.releases && !params.has('replace') && (
            <option value="release">Authorize one release plan</option>
          )}
          {personal && caps.selectedReminders && !params.has('replace') && (
            <option value="selected">Allow one personal reminder</option>
          )}
        </select>
      </label>
      {['release', 'review', 'selected'].includes(permission) && (
        <label>
          {"Change limit for this plan"}
          <input
            type="number"
            name="changeLimit"
            min={0}
            max={16}
            step={1}
            placeholder={params.has('replace') ? 'Keep previous limit' : 'One per listed change'}
            value={changeLimit}
            onChange={(event) => setChangeLimit(event.target.value)}
          />
          <small>Optional. Checks are free. Zero blocks all changes. Your daily limit still applies.</small>
        </label>
      )}
      {permission === 'selected' && (
        <p>
          Review the exact message and time before authorizing. GAIA can schedule it once after your checks
          pass. Pausing or freezing changes cancels this permission.
        </p>
      )}
      {permission === 'release' && (
        <p>
          After you review and authorize the plan, GAIA can perform each listed change once when its checks
          pass. Pause to require individual approvals.
        </p>
      )}
      {['track', 'prepare', 'review', 'release'].includes(permission) && (
        <ReleaseSteps
          key={permission}
          permission={permission}
          caps={caps}
          add={(line) => setSteps((previous) => [previous.trim(), line].filter(Boolean).join('\n'))}
        />
      )}
      {personal && !sourceId && permission !== 'release' && (
        <CalendarChoice
          add={(label) => setSteps((previous) => [previous.trim(), label].filter(Boolean).join('\n'))}
        />
      )}
      <label>
        {"Steps in order, one per line"}
        <textarea
          value={steps}
          onChange={(e) => setSteps(e.target.value)}
          name="steps"
          rows={4}
          placeholder={'release owner/repository v1.2.3\nnpm @scope/package@1.2.3\nReview the release notes'}
        />
      </label>
      {params.has('patchStep') && caps.drafts && ['review', 'release'].includes(permission) && (
        <div className="activity-related-draft">
          <label className="activity-check">
            <input type="checkbox" checked={openDraft} onChange={(e) => setOpenDraft(e.target.checked)} />
            {"Open a draft PR after verifying the new branch"}
          </label>
          {openDraft && (
            <label>
              {"Target branch"}
              <input
                required
                value={draftBase}
                onChange={(e) => setDraftBase(e.target.value)}
                spellCheck={false}
              />
            </label>
          )}
        </div>
      )}
      <p>
        {permission === 'release'
          ? 'Use release actions, checks or waits only.'
          : 'Plain text requires your confirmation.'}{' '}
        Provider checks need access through Insights. You can include up to {caps.maxSteps} steps.
      </p>
      <details className="activity-help">
        <summary>Release checks and dependencies</summary>
        <p>Use full commit IDs. Checks are read only. Enter each example on one line.</p>
        <ul>
          <li>
            <code>ready owner/repo#42 HEAD_SHA BASE_SHA</code> checks reviews, checks and merge readiness.
          </li>
          <li>
            <code>after 1: build owner/repo SHA Build</code> waits for step 1. Use <code>after 1,2:</code> for
            both, or <code>after none:</code> for an independent check.
          </li>
          <li>
            <code>published owner/repo TAG SHA</code> verifies the release and tag.
          </li>
          <li>
            <code>dependency owner/repo SHA packages/app name@1.2.3</code> checks the manifest and lockfile.
          </li>
          <li>
            <code>patch owner/repo SHA [workspace] name@1.2.3</code> prepares a private diff. Use up to six
            public packages. Public npm receives dependency names and versions.
          </li>
        </ul>
      </details>
      {personal && caps.reminders && ['review', 'selected'].includes(permission) && (
        <fieldset className="activity-reminder">
          <legend>Personal reminder{permission === 'review' ? ' (optional)' : ''}</legend>
          <label>
            {"Message"}
            <input
              maxLength={200}
              required={permission === 'selected' || !!remindAt}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Review the test results"
            />
          </label>
          <label>
            Remind me at ({Intl.DateTimeFormat().resolvedOptions().timeZone})
            <input
              type="datetime-local"
              value={remindAt}
              required={permission === 'selected' || !!message.trim()}
              onChange={(e) => setRemindAt(e.target.value)}
            />
          </label>
          <p>The reminder appears in a dedicated chat. Choose a time after the checks should finish.</p>
        </fieldset>
      )}
      {caps.context && !receipt && (
        <details>
          <summary>Add a GitHub link</summary>
          <label>
            {"Pull request or release URL"}
            <input
              type="url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://github.com/owner/repo/pull/123"
            />
          </label>
          <button type="button" disabled={!url || busy} onClick={() => void select()}>
            Check link
          </button>
        </details>
      )}
      <details>
        <summary>Supported checks</summary>
        <p>
          Package checks use the public npm registry. Only enter public package names. Use{' '}
          <code>artifact name@1.2.3 sha512-…</code> with the full digest to pin an archive.
        </p>
        <pre>
          {
            'pr owner/repo#123\nrelease owner/repo v1.2.3\nnpm @scope/package@1.2.3\nconsumer owner/app @scope/package@1.2.3\nworkspace <completed run ID>\nwait 2027-01-01T12:00:00Z'
          }
        </pre>
        <p>
          Use <code>checks owner/repo#123 &lt;commit SHA&gt; &lt;check name&gt;</code> for a specific check,{' '}
          <code>asset owner/repo v1.2.3 app.zip</code> for a release asset (append <code>sha256:…</code> with
          the full digest to verify the bytes), or <code>lock owner/app name@1.2.3</code> for a lockfile.
        </p>
        {permission === 'review' && caps.reminders && (
          <p>
            Use <code>remind 2027-01-01T12:00:00Z Review test results</code> for one reminder in a dedicated
            chat.
          </p>
        )}
        {permission === 'review' && caps.drafts && (
          <p>
            Use <code>draft-pr owner/repo source-branch base-branch</code> for a GitHub draft. The branches
            must already exist unless a preceding step creates the source branch from a reviewed patch.
          </p>
        )}
        {permission === 'review' && caps.workflows && (
          <p>
            Use <code>workflow</code> followed by the published workflow ID. GAIA will request approval for
            that version with empty input.
          </p>
        )}
      </details>
      <label>
        {"Stop checking at (local time)"}
        <input type="datetime-local" name="expires" />
      </label>
      <p>Defaults to seven days. Reviewing a plan saves a draft without starting it.</p>
      {error && <div role="alert">{error}</div>}
      <button type="submit" className="activity-primary" disabled={busy || !!receipt || (!!sourceId && !prepared)}>
        Review plan
      </button>
    </form>
  );
}
