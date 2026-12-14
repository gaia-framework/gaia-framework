export type Tracker =
  | { kind: 'pr'; repo: string; number: number }
  | { kind: 'release'; repo: string; tag: string }
  | { kind: 'npm'; name: string; version: string }
  | { kind: 'consumer'; repo: string; name: string; version: string };
const repo = /^[\w-]{1,100}\/[a-z0-9_][\w.-]{0,99}$/i;
const coordinate =
  /^((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)@(\d{1,9}\.\d{1,9}\.\d{1,9}(?:-[a-zA-Z0-9][a-zA-Z0-9.-]*)?)$/;
export const reserved = (label: string) => /^(?:pr|release|npm|consumer)\s/.test(label);
export function tracker(label: string): Tracker | undefined {
  const parts = label.split(' ');
  const [kind, first, last] = parts;
  if (kind === 'pr' && parts.length === 2) {
    const match = /^([^#]+)#([1-9]\d{0,8})$/.exec(first);
    if (match && repo.test(match[1])) return { kind, repo: match[1], number: Number(match[2]) };
  }
  if (kind === 'release' && parts.length === 3 && repo.test(first) && /^[\w][\w.-]{0,99}$/.test(last))
    return { kind, repo: first, tag: last };
  if (kind === 'npm' && parts.length === 2) {
    const hit = coordinate.exec(first);
    if (hit) return { kind, name: hit[1], version: hit[2] };
  }
  if (kind === 'consumer' && parts.length === 3 && repo.test(first)) {
    const hit = coordinate.exec(last);
    if (hit) return { kind, repo: first, name: hit[1], version: hit[2] };
  }
}
export interface Proof {
  done: boolean;
  actionable?: boolean;
  detail: string;
  source?: string;
  url?: string;
}
export type Checks = Map<string, Proof>;
export const unknownProof = (): Proof => ({
  done: false,
  detail: 'Unverified. Check access or try again later.',
});
