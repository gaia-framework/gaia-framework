import { applyPatch, createTwoFilesPatch, FILE_HEADERS_ONLY } from 'diff';
import type { PatchTarget } from '../../domain/PatchTarget.js';
import { pins, verifyGraph } from './GraphIntegrity.js';
import { verifiesPatchLock } from '../release/Dependency.js';
import { solve, type SolverInput } from './IsolatedResolver.js';
import { PreparationBlocked, type Dependency } from './ManifestPatch.js';
import type { PinnedSnapshot } from './PinnedSnapshot.js';
import { manifest, parseLock, solverManifest, updateManifest, workspaces } from './Project.js';

type Initial = Awaited<ReturnType<PinnedSnapshot['files']>>;
type Change = { path: string; before: string; after: string };
const limits = () => new PreparationBlocked('The dependency change exceeds private review limits.');

function diff({ path, before, after }: Change, index: number) {
  if (before === after)
    throw new PreparationBlocked(
      'Choose a change that updates both the selected manifest and its root lockfile.',
    );
  const patch = createTwoFilesPatch('a/' + path, 'b/' + path, before, after, undefined, undefined, {
    headerOptions: FILE_HEADERS_ONLY,
    context: index ? 2 : 1,
    maxEditLength: 2500,
    timeout: 1500,
  });
  if (
    !patch ||
    Buffer.byteLength(patch) > 131072 ||
    applyPatch(before, patch, { autoConvertLineEndings: false }) !== after
  )
    throw limits();
  return patch;
}

const file = (workspace: string) => (workspace === '.' ? 'package.json' : workspace + '/package.json');

async function collectInputs(repository: PinnedSnapshot, tree: string, initial: Initial) {
  const root = manifest(initial.manifest);
  const patterns = workspaces(root, initial.config);
  const members = await repository.members(tree, patterns);
  members.set('.', initial.manifest);
  const input: SolverInput = { lock: initial.lockName, files: { [initial.lockName]: initial.lock } };
  for (const [workspace, contents] of members)
    input.files[file(workspace)] = solverManifest(manifest(contents));
  if (initial.config !== undefined)
    input.files['pnpm-workspace.yaml'] = JSON.stringify({ packages: patterns });
  return { members, input };
}

/** The solver supplies only lock bytes. Host code controls filenames and rechecks every target. */
export async function graphPatch(
  target: PatchTarget,
  releases: Dependency[],
  repository: PinnedSnapshot,
  tree: string,
  initial: Initial,
  image: string,
  signal: AbortSignal,
) {
  const { lock, lockName } = initial;
  const baseline = pins(lockName, parseLock(lockName, lock));
  const { members, input } = await collectInputs(repository, tree, initial);
  const original = members.get(target.workspace);
  if (!original)
    throw new PreparationBlocked('Choose a declared workspace with a regular package.json file.');
  const { after, project, packageName, declarations } = updateManifest(original, releases);
  const path = file(target.workspace);
  input.files[path] = solverManifest(project);
  const hashes = new Map<string, string>();
  const generated = await solve(input, image, signal, hashes);
  const revised = lock.includes('\r\n') ? generated.replaceAll(/\r?\n/g, '\r\n') : generated;
  const data = parseLock(lockName, revised);
  for (const item of declarations) {
    const declaration = {
      ...item,
      kind: 'dependency' as const,
      workspace: target.workspace,
      packageName,
      repo: target.repo,
      commit: target.head,
    };
    if (!verifiesPatchLock(lockName, data, declaration))
      throw new PreparationBlocked('Resolution did not verify every requested version in this workspace.');
  }
  const changes = [
    { path, before: original, after },
    { path: lockName, before: lock, after: revised },
  ];
  const patch = changes.map((change, index) => diff(change, index)).join('');
  if (Buffer.byteLength(patch) > 131072 || /[\u2028-\u202e\u2066-\u2069]/u.test(patch)) throw limits();
  if (/localhost|127\.0\.0\.1|_authToken|BEGIN [A-Z ]+PRIVATE KEY|:\/\/[^/\s]+@/i.test(patch)) throw limits();
  await verifyGraph(baseline, pins(lockName, data), releases, hashes, signal);
  return { changes, patch };
}
