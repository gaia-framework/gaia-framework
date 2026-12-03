import type { Request } from 'express';

export const WORKSPACE_V2_MEDIA_TYPE = 'application/vnd.gaia.workspace.v2+json';
export const LEGACY_WORKSPACE_PROVIDERS = ['docker'] as const;

export function workspaceReadMediaType(req: Request): string | false {
  const acceptsV2 = req.accepts().some(type => type.toLowerCase() === WORKSPACE_V2_MEDIA_TYPE);
  return acceptsV2 ? req.accepts('application/json', WORKSPACE_V2_MEDIA_TYPE) : req.accepts('application/json');
}

export function isLegacyWorkspaceProvider(provider: string): boolean {
  const providers: readonly string[] = LEGACY_WORKSPACE_PROVIDERS;
  return providers.includes(provider);
}
