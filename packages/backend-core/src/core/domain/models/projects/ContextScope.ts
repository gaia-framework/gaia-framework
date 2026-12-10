/** Trusted, provider-neutral access captured at admission; never a model tool argument. */
export interface ContextScope {
  readonly fresh?: true;
  readonly version: 1;
  readonly projectId: string | null;
  readonly mode: 'default' | 'project-only';
}

export const PERSONAL_CONTEXT_SCOPE: ContextScope = Object.freeze({
  version: 1,
  projectId: null,
  mode: 'default',
});

export function sameContextScope(left: ContextScope, right: ContextScope): boolean {
  return left.version === right.version && left.projectId === right.projectId && left.mode === right.mode && left.fresh === right.fresh;
}
