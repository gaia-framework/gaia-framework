import { releaseGate } from './ReleaseGate.js';

export type PatchTarget = {
  repo: string;
  head: string;
  workspace: string;
  coordinates: string[];
};

/** Use the same repository, package and workspace grammar as dependency verification. */
export function patchTarget(label: string): PatchTarget | undefined {
  if (label.length > 512 || label.endsWith(' ') || /[^\S ]| {2}/.test(label)) return;
  const [kind, repo, head, ...coordinates] = label.split(' ');
  if (kind !== 'patch') return;
  const workspace = coordinates[0]?.includes('@') ? '.' : coordinates.shift();
  if (!workspace || !coordinates.length || coordinates.length > 6) return;

  const names = new Set<string>();
  try {
    for (const pin of coordinates) {
      const gate = releaseGate(['dependency', repo, head, workspace, pin].join(' '));
      if (gate?.kind !== 'dependency' || names.has(gate.name) || gate.name.length > 214) return;
      if (
        gate.version
          .replace('-', '.')
          .split('.')
          .some((part) => !part || /^0[0-9]+$/.test(part))
      )
        return;
      names.add(gate.name);
    }
    return { repo, head, workspace, coordinates };
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return;
  }
}
