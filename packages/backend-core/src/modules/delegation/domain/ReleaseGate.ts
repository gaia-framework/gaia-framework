type Pull = { repo: string; number: number; head: string };
type Snapshot = { repo: string; commit: string };

export type ReleaseGate =
  | (Pull & { kind: 'ready'; base: string })
  | (Pull & { kind: 'merged'; branch: string; commit: string })
  | (Snapshot & { kind: 'sync'; branch: string })
  | (Snapshot & { kind: 'provenance'; coordinate: string; distTag: string })
  | (Snapshot & { kind: 'published'; tag: string })
  | (Snapshot & { kind: 'build'; check: string })
  | (Snapshot & { kind: 'dependency'; workspace: string; name: string; version: string });

const repository = /^[\w-]{1,100}\/[a-zA-Z0-9_][\w.-]{0,99}$/;
const revision = /^[a-f0-9]{40}$/;
const segment = /^[\w-][\w.-]{0,99}$/;
const coordinate =
  /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)@(\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[a-zA-Z0-9][a-zA-Z0-9.-]*)?)$/;
const known = /^(?:ready|merged|sync|provenance|published|build|dependency)(?:\s|$)/;

function validPath(value: string, depth: number): boolean {
  const parts = value.split('/');
  return (
    parts.length <= depth &&
    parts.every(
      (part) => segment.test(part) && !part.includes('..') && !part.endsWith('.') && !part.endsWith('.lock'),
    )
  );
}

function invalid(syntax: string): never {
  throw new RangeError('Use ' + syntax + ' with full 40-character lowercase commit IDs.');
}

function pullGate(kind: 'ready' | 'merged', fields: string[]): ReleaseGate {
  const [target, head, base, commit] = fields;
  const match = /^([^#]+)#([1-9]\d{0,8})$/.exec(target);
  const syntax =
    kind === 'ready'
      ? 'ready owner/repo#42 HEAD_SHA BASE_SHA'
      : 'merged owner/repo#42 HEAD_SHA BASE_BRANCH MERGE_SHA';
  if (!match || !repository.test(match[1]) || !revision.test(head)) invalid(syntax);
  const pull = { repo: match[1], number: Number(match[2]), head };
  if (kind === 'ready') {
    if (fields.length !== 3 || !revision.test(base) || head === base) invalid(syntax);
    return { kind, ...pull, base };
  }
  if (fields.length !== 4 || !validPath(base, 8) || !revision.test(commit)) invalid(syntax);
  return { kind, ...pull, branch: base, commit };
}

function dependency(fields: string[]): ReleaseGate {
  const [repo, commit, workspace, spec] = fields;
  const match = coordinate.exec(spec);
  if (
    fields.length !== 4 ||
    !match ||
    !revision.test(commit) ||
    (workspace !== '.' && !validPath(workspace, 4))
  )
    invalid('dependency owner/repo COMMIT_SHA packages/app package@1.2.3');
  return { kind: 'dependency', repo, commit, workspace, name: match[1], version: match[2] };
}

/** Never silently downgrade a malformed release check to an owner-confirmed step. */
export function releaseGate(label: string): ReleaseGate | undefined {
  if (!known.test(label)) return;
  const [kind, ...fields] = label.split(' ');
  if (label.length > 240 || label.endsWith(' ') || /[^\S ]| {2}/.test(label)) invalid('one release step per line');
  if (kind === 'ready' || kind === 'merged') return pullGate(kind, fields);

  const [repo, first, second] = fields;
  if (!repository.test(repo)) invalid(kind + ' owner/repo followed by the requested pins');
  switch (kind) {
    case 'provenance': {
      const commit = fields[3];
      if (
        fields.length !== 4 ||
        !coordinate.test(first) ||
        !/^[a-z][a-z0-9._-]{0,39}$/.test(second) ||
        !revision.test(commit)
      )
        invalid('provenance owner/repo package@1.2.3 latest COMMIT_SHA');
      return { kind, repo, coordinate: first, distTag: second, commit };
    }
    case 'sync':
      if (fields.length !== 3 || !revision.test(first) || !validPath(second, 8))
        invalid('sync owner/repo COMMIT_SHA BRANCH');
      return { kind, repo, commit: first, branch: second };
    case 'published':
      if (fields.length !== 3 || !validPath(first, 1) || !revision.test(second))
        invalid('published owner/repo TAG COMMIT_SHA');
      return { kind, repo, tag: first, commit: second };
    case 'build':
      if (fields.length < 3 || !revision.test(first)) invalid('build owner/repo COMMIT_SHA CHECK_NAME');
      return { kind, repo, commit: first, check: fields.slice(2).join(' ') };
    default:
      return dependency(fields);
  }
}
