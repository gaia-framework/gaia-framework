import type { ReactNode } from 'react';
import type { CodeCapabilities, CodeSummary } from '../CodeClient';

type Target = CodeCapabilities['targets'][number];
export type Options = { accessMode?: CodeSummary['accessMode']; baseBranch?: string; additionalTargetIds?: string[] };
export type Setup = {
  api?: Pick<import('../CodeClient').CodeClient, 'startingBranches'>;
  options: Options;
  target: Target;
  targets: Target[];
  integrations?: string;
  renderCheckout?: (baseBranch?: string) => ReactNode;
  change: (next: Options) => void;
};
const labels = { read: 'Read-only', workspace: 'Workspace', full: 'Full access' };

export function WorkspaceSettings({ setup, value, update, confirm, confirmation }: Readonly<{
  setup: Setup; value: Options; update: (next: Options) => void; confirm: (text: string) => void; confirmation: string;
}>) {
  const { target, targets, integrations } = setup;
  const available = targets.filter(t => target.relatedTargetIds?.includes(t.id));
  const ids = value.additionalTargetIds;
  return <>
    {target.accessModes && <label className="gaia-access-level"><span>Access</span>
      <select value={value.accessMode ?? 'workspace'} onChange={event => {
        confirm('');
        update({ ...value, accessMode: event.target.value as Options['accessMode'] });
      }}>{target.accessModes.map(mode => <option value={mode} key={mode}>{labels[mode]}</option>)}</select>
    </label>}
    {value.accessMode === 'full' && <label>
      {target.local ? 'Commands run as the computer user. They can access files, services and signed-in tools outside this worktree, including GitHub credentials.' :
        'Commands run in a temporary Docker container. The server host stays isolated.'} Type FULL to confirm.
      <input aria-label="Confirm full access" autoComplete="off" value={confirmation}
        onChange={event => confirm(event.target.value)} />
    </label>}
    {value.accessMode === 'read' && <small>Inspect files without edits, commands or publication.</small>}
    {available.length > 0 && <details>
      <summary><span>Other repositories</span><span>{ids ? ids.length + ' selected' : 'All approved'}</span></summary>
      <small>GAIA opens a separate checkout only when needed. Full access applies to the starting repository only.</small>
      <button type="button" onClick={() => update({ ...value, additionalTargetIds: ids?.length === 0 ? undefined : [] })}>
        {ids?.length === 0 ? 'Allow approved group' : 'Only this repository'}
      </button>
      {available.map(other => <label className="gaia-target-option" key={other.id}>
        <input type="checkbox" checked={ids?.includes(other.id) ?? true}
          onChange={event => {
            const current = ids ?? available.map(repo => repo.id);
            const next = event.target.checked ? [...current, other.id] : current.filter(id => id !== other.id);
            update({ ...value, additionalTargetIds: next.length === available.length ? undefined : next });
          }} />
        <span>{other.name}<small>{other.host}</small></span>
      </label>)}
      {(ids?.length ?? 0) > 15 && <small role="alert">Choose up to 15 other repositories.</small>}
    </details>}
    {target.githubRepository && <small className="gaia-branch-destination">
      GitHub · {target.githubRepository}<br />
      {target.githubAccount ? 'GAIA account · ' + (target.githubAccess ?? 'read') : 'Managed by the server'}
    </small>}
    {target.githubAccount && !integrations && <small>Manage the connection in GAIA Assistant under Integrations → GitHub.</small>}
    {integrations && target.githubAccount && (
      <a href={integrations} target="_blank" rel="noreferrer">Manage GitHub connection ↗</a>
    )}
  </>;
}
