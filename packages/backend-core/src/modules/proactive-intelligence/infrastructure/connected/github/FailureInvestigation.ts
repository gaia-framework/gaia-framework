import { z } from 'zod';
import type { Reader } from './ReleaseChecks.js';

const changed = z.array(z.object({ filename: z.string() })).max(100);
const annotations = z
  .array(
    z.object({
      annotation_level: z.string(),
      path: z.string(),
      start_line: z.number().int().positive(),
      message: z.string().max(65536),
    }),
  )
  .max(50);
const hints = [
  [
    /cannot find module|module not found|could not resolve/i,
    'Dependency resolution failed. Compare the manifest and lockfile with the last passing run.',
  ],
  [
    /assertion|expected .*received|test failed/i,
    'An assertion failed. Reproduce the named test against the base and current head.',
  ],
  [
    /type error|typecheck|error TS\d+|not assignable/i,
    'The diagnostic indicates a type mismatch. Check the changed call site against its declared type.',
  ],
  [
    /lint|formatting|prettier/i,
    'The diagnostic concerns style or formatting. Run the repository lint check on the changed file.',
  ],
] as const;

// Never forward untrusted logs, source code, secret-bearing output or raw
// annotations to a model, a notification or the journal.
export async function failureInvestigation(
  root: string,
  number: number,
  id: number,
  token: string,
  signal: AbortSignal,
  read: Reader,
) {
  try {
    const [files, notes] = await Promise.all([
      read(root + '/pulls/' + number + '/files?per_page=100', token, changed, signal),
      read(root + '/check-runs/' + id + '/annotations?per_page=50', token, annotations, signal),
    ]);
    const match = notes.find(
      (n) => n.annotation_level === 'failure' && files.some((f) => f.filename === n.path),
    );
    if (!match)
      return 'No failure annotation matched a changed file in the checked sample. Review the failing job before assigning a cause.';
    const detail =
      hints.find(([pattern]) => pattern.test(match.message))?.[1] ??
      'Review the failing line and compare it with the last passing run.';
    const location = /^[\w./-]{1,150}$/.test(match.path)
      ? ' in ' + match.path + ' at line ' + match.start_line
      : ' in a changed file';
    return (
      'A failure annotation overlaps this pull request' +
      location +
      '. ' +
      detail +
      ' This overlap alone does not prove the change caused the failure.'
    );
  } catch {
    return 'The check failed. File and annotation evidence was unavailable, so the cause is unverified.';
  }
}
