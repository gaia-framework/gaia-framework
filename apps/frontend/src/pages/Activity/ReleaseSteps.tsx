import { useState } from 'react';
import type { AssignmentLevel, Delegation, DelegationCapabilities } from '@gaia-framework/browser-sdk';

const commit = ['Commit SHA', '40 lowercase hexadecimal characters'];
const tag = ['Release tag', 'v1.2.3'];
const linked = ['Commit SHA or merge step', '40 characters or @1'];
const merge = ['Earlier merge step', '@1'];
const checks = new Set(['provenance', 'published', 'build']);
const catalog = [
  {
    kind: 'patch',
    name: 'Prepare a dependency update',
    fields: [
      commit,
      ['Workspace path', '.'],
      ['Packages and exact versions', '@scope/sdk@1.2.3 other@2.0.0'],
    ],
    hint: 'GAIA pins the selected direct dependencies to exact versions and validates a private diff. Public npm receives package names and versions. No branch is changed.',
  },
  {
    kind: 'apply-patch',
    name: 'Apply a reviewed patch',
    fields: [
      ['Completed assignment ID', 'ID from the private report'],
      ['Patch step number', '1'],
      ['New branch', 'gaia/update-sdk'],
    ],
    hint: 'Creates a new branch with the reviewed manifest and lockfile. Check the diff before authorizing.',
  },
  {
    kind: 'branch',
    name: 'Create a release branch',
    fields: [commit, ['New branch', 'release/1.2.3']],
    hint: 'Creates a release or gaia branch from the current develop commit, or a hotfix branch from main. Automation may run.',
  },
  {
    kind: 'draft-pr',
    name: 'Open a draft pull request',
    fields: [
      ['Source branch', 'gaia/update-sdk'],
      ['Target branch', 'develop'],
    ],
    hint: 'Choose existing branches or the result of an earlier patch step. Both revisions are checked before opening the draft.',
  },
  {
    kind: 'merge',
    name: 'Merge a reviewed pull request',
    fields: [
      ['Pull request number', '42'],
      ['Head SHA', 'Exact revision to merge'],
      ['Target branch', 'main'],
      ['Target SHA', 'Expected current commit'],
    ],
    hint: 'Waits for approval, resolved threads and successful required checks. Merging can start a deployment.',
  },
  {
    kind: 'rerun',
    name: 'Rerun failed jobs',
    fields: [['GitHub Actions run ID', '123456'], ['Failed attempt number', '1'], commit],
    hint: 'Retries the failed jobs and their dependents once. Jobs can repeat external changes.',
  },
  {
    kind: 'tag',
    name: 'Tag a verified merge',
    fields: [tag, merge],
    hint: 'Use @1 to reference the merge in step 1. Creates a new tag only. Tag workflows may run.',
  },
  {
    kind: 'draft-release',
    name: 'Create a draft release',
    fields: [tag, merge],
    hint: 'Enter the same tag and merge step as the preceding tag operation. GAIA creates a private draft for that revision.',
  },
  {
    kind: 'build',
    name: 'Wait for a successful check',
    fields: [linked, ['Check name', 'Build']],
    hint: 'Wait for the named GitHub check at this exact revision.',
  },
  {
    kind: 'published',
    name: 'Verify a published release',
    fields: [tag, linked],
    hint: 'Confirm the tag and published GitHub release before continuing to a dependent repository.',
  },
  {
    kind: 'provenance',
    name: 'Verify an npm package',
    fields: [['Package and version', '@scope/sdk@1.2.3'], ['Distribution tag', 'latest'], linked],
    hint: 'Checks the public npm registry, signed build provenance, source repository and commit. Use only public package names.',
  },
  {
    kind: 'dispatch',
    name: 'Run a GitHub workflow',
    fields: [['Workflow ID', '12345'], tag, linked],
    hint: 'Runs at the chosen tag with the workflow’s defaults. This can use secrets, publish or deploy.',
  },
  {
    kind: 'publish',
    name: 'Publish a draft release',
    fields: [['Draft ID or draft step', '12345 or @3'], tag, linked],
    hint: 'Makes the existing draft and its assets visible to the repository audience. Subscribers may be notified.',
  },
];

export function supportsRelease(kind: string, caps: DelegationCapabilities) {
  if (kind === 'draft-pr') return caps.drafts;
  return (
    kind !== 'patch' && catalog.some((c) => c.kind === kind) && caps.releaseActions?.includes(kind) === true
  );
}

export function ReleaseSteps({
  permission,
  caps,
  add,
}: Readonly<{
  permission: AssignmentLevel;
  caps: DelegationCapabilities;
  add: (step: string) => void;
}>) {
  const [verb, setVerb] = useState(permission === 'release' ? 'merge' : 'patch');
  const [repo, setRepo] = useState('');
  const [values, setValues] = useState<string[]>([]);
  const [added, setAdded] = useState('');
  const options = catalog.filter(
    (c) =>
      checks.has(c.kind) ||
      (c.kind === 'patch' && (permission === 'review' || permission === 'prepare')) ||
      (['review', 'release'].includes(permission) && supportsRelease(c.kind, caps)),
  );
  const choice = options.find((c) => c.kind === verb) ?? options[0];
  const complete =
    /^[\w-]+\/[\w.-]+$/.test(repo.trim()) &&
    choice.fields.every(([name], i) => name === 'Workspace path' || values[i]?.trim());
  const append = () => {
    if (!complete) return;
    const parts = choice.fields.map((_, i) => values[i]?.trim() || '.');
    const target = repo.trim() + (choice.kind === 'merge' ? '#' + parts.shift() : '');
    const step = [choice.kind, target, ...parts].join(' ');
    add(step);
    setAdded(choice.name + ' added to the plan.');
    setValues([]);
  };
  return (
    <details className="activity-builder">
      <summary>
        {permission === 'track'
          ? 'Add a release check'
          : permission === 'prepare'
            ? 'Prepare a dependency update'
            : 'Add a dependency or release step'}
      </summary>
      <div className="activity-builder-fields">
        {options.length > 1 && (
          <label>
            {"Operation"}
            <select
              value={choice.kind}
              onChange={(e) => {
                setVerb(e.target.value);
                setValues([]);
                setAdded('');
              }}
            >
              {options.map((c) => (
                <option key={c.kind} value={c.kind}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
        )}
        <p>{choice.hint}</p>
        {choice.fields.some(([name]) => name.includes('merge step')) && (
          <small>
            Use the step number after @. For example, @1 uses the verified merge from step 1 in this
            repository.
          </small>
        )}
        {choice.kind === 'patch' && !caps.resolverAvailable && (
          <p>
            Full resolution is off on this server. Only a single compatible npm leaf dependency at the root is
            available.
          </p>
        )}
        <label>
          {"GitHub repository"}
          <input
            value={repo}
            onChange={(e) => setRepo(e.target.value)}
            spellCheck={false}
            placeholder="owner/repository"
          />
        </label>
        {choice.fields.map(([label, hint], i) => (
          <label key={label}>
            {label}
            <input
              value={values[i] ?? ''}
              onChange={(e) => {
                const next = values.slice();
                next[i] = e.target.value;
                setValues(next);
              }}
              placeholder={hint}
              spellCheck={false}
              autoComplete="off"
            />
          </label>
        ))}
        <button type="button" disabled={!complete} onClick={append}>
          Add step
        </button>
        <small role="status">{added}</small>
      </div>
    </details>
  );
}

export function ReviewRelease({ plan }: Readonly<{ plan: Delegation }>) {
  return (
    <div className="activity-release-review">
      <h3>Authorize these changes once?</h3>
      <p>
        GAIA can run each listed change after its checks pass, even when you close the app. This permission
        expires {new Date(plan.expiresAt).toLocaleString()}.
      </p>
      {plan.changeLimit != null && (
        <p>Change limit · {plan.changeLimit} for this plan. Checks don’t count toward this limit.</p>
      )}
      <ol>
        {plan.steps.map((s) => (
          <li key={s.label}>
            <strong>{catalog.find((c) => c.kind === s.kind)?.name ?? 'Check'}</strong>
            <p>{s.detail}</p>
            <details>
              <summary>Exact step</summary>
              <code>{s.label}</code>
            </details>
            {s.patch && (
              <details className="activity-patch">
                <summary>Review exact changes</summary>
                <pre>{s.patch}</pre>
              </details>
            )}
          </li>
        ))}
      </ol>
      <p>
        Pause to require individual reviews for remaining changes. Stopping cannot undo work already sent to
        GitHub.
      </p>
    </div>
  );
}

export function releaseName(kind: string) {
  return catalog.find((c) => c.kind === kind && kind !== 'patch')?.name;
}

function targetLink(s: Delegation['steps'][number]) {
  const [, target, first] = s.label.split(' ');
  const [repo, pr] = target.split('#');
  if (!/^[\w-]+\/[\w.-]+$/.test(repo)) return;
  const github = 'https://github.com/' + repo;
  if (s.kind === 'merge') return github + '/pull/' + encodeURIComponent(pr);
  if (['draft-release', 'tag', 'published'].includes(s.kind))
    return github + '/releases/tag/' + encodeURIComponent(first);
  if (s.kind === 'publish') return github + '/releases';
  if (s.kind === 'rerun' || s.kind === 'dispatch') {
    const id = s.executionId || (s.kind === 'rerun' ? first : undefined);
    return id ? github + '/actions/runs/' + encodeURIComponent(id) : undefined;
  }
  if (s.kind === 'draft-pr' && s.executionId) return github + '/pull/' + encodeURIComponent(s.executionId);
  if (['branch', 'apply-patch'].includes(s.kind)) {
    if (s.executionId) return github + '/commit/' + encodeURIComponent(s.executionId);
    if (s.kind === 'branch') return github + '/commit/' + encodeURIComponent(first);
  }
}

export function ReleaseStep({ step: s, current }: Readonly<{ step: Delegation['steps'][number]; current: boolean }>) {
  const [, repo, x, y, z] = s.label.split(' ');
  const caption: Record<string, string> = {
    branch: y,
    'apply-patch': z,
    'draft-pr': x + ' → ' + y,
    merge: 'Into ' + y,
    tag: x,
    'draft-release': x,
    published: x,
    provenance: x + ' · ' + y,
    build: s.label.split(' ').slice(3).join(' '),
    publish: y,
    dispatch: 'Workflow ' + x + ' at ' + y,
    rerun: 'Run ' + x + ' · Attempt ' + y,
  };
  const url = targetLink(s);
  return (
    <div className="activity-release-step">
      <strong>{releaseName(s.kind)}</strong>
      <span className="activity-type">{s.status}</span>
      <p>
        {repo} · {caption[s.kind]}
      </p>
      <details open={current && s.status === 'pending'}>
        <summary>Target and permissions</summary>
        <p>{s.detail}</p>
        <code>{s.label}</code>
        {s.executionId && <code>GitHub receipt · {s.executionId}</code>}
      </details>
      {url && (
        <a href={url} rel="noopener noreferrer" target="_blank">
          View on GitHub ↗
        </a>
      )}
    </div>
  );
}
