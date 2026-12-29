import type { ActivityContinuity } from '@gaia-framework/browser-sdk';
import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { RoutineTime, validTimestamp } from './RoutineTime';
import type { Act } from './Planner';

type Options = NonNullable<ActivityContinuity['planning']>;
type Routine = ActivityContinuity['routines'][number];

export function Assistance({
  options,
  act,
  onEdit,
}: Readonly<{
  options: Options;
  act: Act;
  onEdit: (base?: string) => void;
}>) {
  const [prefs, setPrefs] = useState(options);
  const [base] = useState(JSON.stringify(options));
  const stale = JSON.stringify(options) !== base;
  const dirty = JSON.stringify(prefs) !== base;
  const set = (next: Options) => {
    setPrefs(next);
    onEdit(JSON.stringify(next) === base ? undefined : base);
  };
  const { limit, maxReplans, suggestPlans, autoReplan, suggestRoutines } = prefs;
  return (
    <details className="briefing-options">
      <summary>Planning preferences</summary>
      <p>Choose how GAIA helps in this destination. You review each new plan before it runs.</p>
      <label className="briefing-check">
        <input
          type="checkbox"
          checked={suggestPlans}
          onChange={(e) => set({ ...prefs, suggestPlans: e.target.checked })}
        />
        {"Suggest checks for named releases, packages and pull requests"}
      </label>
      <label className="briefing-check">
        <input
          type="checkbox"
          checked={suggestRoutines}
          onChange={(e) => set({ ...prefs, suggestRoutines: e.target.checked })}
        />
        {"Suggest routines when outcome learning is on"}
      </label>
      {limit > 0 && (
        <>
          <label className="briefing-check">
            <input
              type="checkbox"
              checked={autoReplan}
              onChange={(e) => set({ ...prefs, autoReplan: e.target.checked, maxReplans: maxReplans || 1 })}
            />
            {"Suggest a new plan when work stalls"}
          </label>
          {autoReplan && (
            <label>
              {"Suggestions per problem"}
              <select
                value={maxReplans}
                onChange={(e) => set({ ...prefs, maxReplans: Number(e.target.value) })}
              >
                {Array.from({ length: limit }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
          )}
        </>
      )}
      {stale && <p role="alert">Planning preferences changed on another device. Reload before saving.</p>}
      <div className="briefing-actions">
        <button
          disabled={!dirty || stale}
          onClick={() =>
            void act({ action: 'planning', maxReplans, suggestPlans, autoReplan, suggestRoutines }).then(
              (ok) => {
                if (ok) onEdit();
              },
            )
          }
        >
          Save planning preferences
        </button>
        {(dirty || stale) && (
          <button
            onClick={() => {
              setPrefs(options);
              onEdit();
            }}
          >
            {stale ? 'Reload preferences' : 'Discard preference changes'}
          </button>
        )}
      </div>
    </details>
  );
}

export function Results({ state, act }: Readonly<{ state: ActivityContinuity; act: Act }>) {
  const counts = state.reliability;
  return (
    <>
      {state.recommendations?.map((r) => (
        <article key={r.assignmentId} className="briefing-options">
          <Link to={'/activity/' + r.assignmentId}>{r.title}</Link>
          <p>{r.reason}</p>
          <button
            onClick={() =>
              void act({
                action: 'plan',
                assignmentId: r.assignmentId,
                assignmentRevision: r.assignmentRevision,
              })
            }
          >
            Review a new plan
          </button>
        </article>
      ))}
      {counts && (
        <details className="briefing-options">
          <summary>Outcome history · {state.lessons.length}</summary>
          <p>
            Up to 100 recent assignments. GAIA counts a result as verified when every step has external
            evidence.
          </p>
          <dl className="briefing-counts">
            {Object.entries({
              Verified: counts.verified,
              'Confirmed by you': counts.confirmed,
              Uncertain: counts.uncertain,
              Failed: counts.failed,
              'Feedback received': counts.corrected,
              'Outcome changed': counts.reversed,
            }).map(([name, count]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{count}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </>
  );
}

function RecentRuns({ routine }: Readonly<{ routine: Routine }>) {
  if (!routine.executions?.length) return null;
  return (
    <details className="routine-runs">
      <summary>Recent assignments ({routine.executions.length})</summary>
      {routine.executions.map((run) => (
        <Link key={run.assignmentId} to={'/activity/' + run.assignmentId} className="briefing-item">
          <strong>{run.title}</strong>
          <small>
            Version {run.version} · {run.status.replaceAll('_', ' ')} ·{' '}
            <time dateTime={run.updatedAt}>{new Date(run.updatedAt).toLocaleString()}</time>
          </small>
        </Link>
      ))}
    </details>
  );
}

function PreviousDefaults({ snapshot }: Readonly<{ snapshot: NonNullable<Routine['history']>[number] }>) {
  const saved = snapshot.parameters?.filter((p) => p.value);
  return (
    <details className="routine-previous">
      <summary>
        Version {snapshot.version} · {snapshot.title}
      </summary>
      {snapshot.enabled !== undefined && (
        <small>{snapshot.enabled ? 'Previews allowed' : 'Previews disabled'}</small>
      )}
      {saved?.length ? (
        <dl>
          {saved.map((p) => (
            <div key={p.key}>
              <dt>{p.label}</dt>
              <dd>{p.value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p>{snapshot.parameters ? 'No saved defaults.' : 'This server did not include prior defaults.'}</p>
      )}
    </details>
  );
}

const examples: Record<string, string> = {
  pull: 'owner/repo#42',
  repository: 'owner/repo',
  package: 'package@1.2.3',
  commit: 'Full 40-character SHA',
  branch: 'release/1.2.3',
  tag: 'v1.2.3',
  channel: 'latest',
  path: 'apps/web',
};

export function RoutineEditor({
  routine: r,
  act,
  onEdit,
}: Readonly<{
  routine: Routine;
  act: Act;
  onEdit: (id: string, dirty: boolean) => void;
}>) {
  const initial = Object.fromEntries((r.parameters ?? []).map((p) => [p.key, p.value ?? '']));
  const saved = { inputs: initial, enabled: r.enabled !== false, title: r.title };
  const [fields, setFields] = useState(saved);
  const { inputs, enabled, title } = fields;
  const version = r.version ?? 1;
  const [origin] = useState(version);
  const stale = origin !== version;
  const modified = (next: typeof saved) =>
    next.title !== r.title ||
    next.enabled !== saved.enabled ||
    JSON.stringify(next.inputs) !== JSON.stringify(initial);
  const dirty = modified(fields);
  const update = (patch: Partial<typeof saved>) => {
    const next = { ...fields, ...patch };
    setFields(next);
    onEdit(r.id, modified(next) || stale);
  };
  const fieldsPanel = useRef<HTMLDetailsElement>(null);
  const emptyFields = (r.parameters ?? []).filter((p) => !inputs[p.key]?.trim());
  const invalidDate = r.parameters?.some((p) => p.kind === 'date' && !validTimestamp(inputs[p.key] ?? ''));
  const tooLong = (key: string) => (inputs[key]?.trim().length ?? 0) > 160;
  const oversized = r.parameters?.some((p) => tooLong(p.key));
  const invalid = invalidDate || oversized;
  const missingCount = emptyFields.length;
  const missing = missingCount > 0;
  const inputStatus = () => {
    if (oversized) return 'Shorten input';
    if (invalidDate) return 'Check date and time';
    if (missing) return missingCount + ' missing';
    return r.parameters?.length + ' ready';
  };
  const focusInput = () => {
    const panel = fieldsPanel.current;
    if (!panel) return;
    panel.open = true;
    const target = invalid ? 'input[aria-invalid="true"]' : 'input[data-empty]';
    panel.querySelector<HTMLInputElement>(target)?.focus();
  };
  const reset = () => {
    setFields(saved);
    onEdit(r.id, false);
  };
  return (
    <div className="routine-editor">
      <small>
        Version {version} · {r.enabled === false ? 'Disabled' : 'Available'}{dirty && ' · Unsaved changes'}
      </small>
      {!!r.parameters?.length && (
        <details ref={fieldsPanel} className="routine-inputs" open={r.parameters.length <= 3 || undefined}>
          <summary>
            Inputs · {inputStatus()}
          </summary>
          <p>Changes apply to this preview. Save a version to reuse them as defaults.</p>
          <div className="routine-fields" data-long={r.parameters.length > 6 || undefined}>
            {r.parameters.map((p) =>
              p.kind === 'date' ? (
                <RoutineTime
                  key={p.key}
                  label={p.label}
                  value={inputs[p.key] ?? ''}
                  change={(value) => update({ inputs: { ...inputs, [p.key]: value } })}
                />
              ) : (
                <label key={p.key}>
                  {p.label}
                  <input
                    spellCheck={false}
                    autoCapitalize="none"
                    autoComplete="off"
                    aria-invalid={tooLong(p.key)}
                    placeholder={examples[p.kind]}
                    data-empty={!inputs[p.key]?.trim() || undefined}
                    value={inputs[p.key] ?? ''}
                    onChange={(e) => update({ inputs: { ...inputs, [p.key]: e.target.value } })}
                  />
                  {tooLong(p.key) && <small role="alert">Use at most 160 characters.</small>}
                </label>
              ),
            )}
          </div>
        </details>
      )}
      {(invalid || missing) && (
        <div className="briefing-actions">
          <button type="button" onClick={focusInput}>
            {invalid ? 'Go to first invalid input' : 'Go to first missing input'}
          </button>
          {missing && !invalid && <small>With blank inputs, GAIA can only preview a manual checklist.</small>}
        </div>
      )}
      {stale && <p role="alert">This routine changed on another device. Reload it before continuing.</p>}
      <div className="briefing-actions">
        {r.enabled !== false && (
          <button
            disabled={stale || invalid}
            className="activity-primary"
            onClick={() => void act({ action: 'plan', routineId: r.id, inputs })}
          >
            {missing ? 'Preview checklist' : 'Preview routine'}
          </button>
        )}
        {(dirty || stale) && <button onClick={reset}>Discard edits</button>}
      </div>
      <RecentRuns routine={r} />
      <details>
        <summary>Manage versions</summary>
        <label>
          {"Routine name"}
          <input value={title} maxLength={200} onChange={(e) => update({ title: e.target.value })} />
        </label>
        <label className="briefing-check">
          <input type="checkbox" checked={enabled} onChange={(e) => update({ enabled: e.target.checked })} />
          {"Allow previews"}
        </label>
        <button
          disabled={!dirty || stale || invalid || !title.trim()}
          onClick={() =>
            void act({
              action: 'editRoutine',
              routineId: r.id,
              version,
              title,
              defaults: inputs,
              enabled,
            }).then((ok) => {
              if (ok) {
                onEdit(r.id, false);
              }
            })
          }
        >
          Save new version
        </button>
        {r.history?.map((v) => (
          <article key={v.version}>
            <PreviousDefaults snapshot={v} />
            <button
              disabled={stale || dirty}
              onClick={() => {
                if (
                  window.confirm(
                    'Restore the name, availability and defaults from version ' +
                      v.version +
                      ' as a new version? This clears any preview of this routine.',
                  )
                )
                  void act({
                    action: 'restoreRoutine',
                    routineId: r.id,
                    version,
                    restoreVersion: v.version,
                  }).then((ok) => {
                    if (ok) onEdit(r.id, false);
                  });
              }}
            >
              Restore version {v.version}
            </button>
          </article>
        ))}
      </details>
    </div>
  );
}
