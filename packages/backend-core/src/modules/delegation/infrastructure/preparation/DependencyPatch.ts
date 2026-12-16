import { createHash } from 'node:crypto';
import { patchTarget, type PatchTarget } from '../../domain/PatchTarget.js';
import { SourceError } from '../../../proactive-intelligence/infrastructure/connected/SourceChecks.js';
import { validPackageEvidence, verifiedPublication } from '../PackageEvidence.js';
import { graphPatch } from './GraphPatch.js';
import { manifestPatch, PreparationBlocked, type Dependency } from './ManifestPatch.js';
import { PinnedSnapshot } from './PinnedSnapshot.js';

interface PatchEvidence {
  done: boolean;
  detail: string;
  patch?: string;
}

type Changes = { path: string; before: string; after: string }[];
interface Preview extends PatchEvidence {
  changes?: Changes;
}

const blocked = (detail: string): Preview => ({ done: false, detail });
const stale = () => blocked('The default branch changed. Review the current commit and request a new patch.');

function explain(error: unknown): Preview {
  if (error instanceof PreparationBlocked) return blocked(error.message);
  if (error instanceof SourceError) throw error;
  if (error instanceof SyntaxError || error instanceof RangeError)
    return blocked('The source files are invalid or too deeply nested for private review.');
  throw new SourceError('unavailable');
}

async function stage(
  target: PatchTarget,
  releases: Dependency[],
  repository: PinnedSnapshot,
  tree: string,
  files: Awaited<ReturnType<PinnedSnapshot['files']>>,
  signal: AbortSignal,
  image?: string,
) {
  // Preserve the narrow two-blob path. It needs no external engine or public graph lookups.
  if (target.workspace === '.' && releases.length === 1 && files.lockName === 'package-lock.json') {
    try {
      const result = manifestPatch(files, releases[0]);
      return {
        ...result,
        mode: 'Replayed both file edits from ' + result.from + ' to ' + releases[0].version,
      };
    } catch (error) {
      if (!(error instanceof PreparationBlocked)) throw error;
    }
  }
  if (!image || image === 'disabled')
    throw new PreparationBlocked(
      'This project needs an isolated package resolver. Ask the operator to configure a pinned resolver image.',
    );
  const result = await graphPatch(target, releases, repository, tree, files, image, signal);
  return {
    ...result,
    mode:
      'Replayed ' +
      files.lockName +
      ' resolution twice in isolation for ' +
      target.coordinates.length +
      (target.coordinates.length === 1 ? ' direct package' : ' direct packages'),
  };
}

async function preview(label: string, token: string, signal: AbortSignal, image?: string): Promise<Preview> {
  const requested = patchTarget(label);
  if (!requested || !token || requested.coordinates.some((spec) => !validPackageEvidence('npm ' + spec)))
    throw new SourceError('incomplete');
  const { repo, head, coordinates } = requested;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(120_000)]);
  const snapshot = new PinnedSnapshot(repo, token, deadline);
  try {
    const tree = await snapshot.rootTree(head);
    if (!tree) return stale();
    const files = await snapshot.files(tree);
    const releases: Dependency[] = [];
    for (const coordinate of coordinates) {
      const proof = await verifiedPublication('npm ' + coordinate, deadline);
      if (!proof.done) return proof;
      releases.push(proof.published);
    }
    const { patch, changes, mode } = await stage(requested, releases, snapshot, tree, files, deadline, image);
    if ((await snapshot.rootTree(head)) !== tree) return stale();
    deadline.throwIfAborted();
    const digest = createHash('sha256').update(patch).digest('hex');
    return {
      done: true,
      detail:
        'Verified requested package bytes. ' +
        mode +
        ' at ' +
        head +
        '. Patch SHA-256 ' +
        digest +
        '. No project scripts, builds or repository changes.',
      patch,
      changes,
    };
  } catch (error) {
    signal.throwIfAborted();
    if (deadline.aborted) throw new SourceError('timeout');
    return explain(error);
  }
}

export async function prepareDependency(
  label: string,
  token: string,
  signal: AbortSignal,
  image?: string,
): Promise<PatchEvidence> {
  const { done, detail, patch } = await preview(label, token, signal, image);
  return patch ? { done, detail, patch } : { done, detail };
}

/** Never persist full source files. Re-resolve against the pinned tree and match the entire approved diff. */
export async function materializeDependency(
  label: string,
  token: string,
  signal: AbortSignal,
  expectedPatch: string,
  image?: string,
): Promise<Changes> {
  const actual = await preview(label, token, signal, image);
  if (!actual.done || !actual.changes || !expectedPatch || actual.patch !== expectedPatch)
    throw new PreparationBlocked('The dependency diff changed. Review a fresh preparation.');
  return actual.changes;
}
