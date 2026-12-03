const MEDIA_CAPABILITY_PATH = /(\/media\/content\/)[^/?#]+/gi;

export function isIntegrationRequestPath(path: string): boolean {
  return /\/integrations\/(?:google|microsoft|mcp)(?:\/|[?#]|$)/i.test(path);
}

export function sanitizeRequestPathForObservability(path: string): string {
  if (isIntegrationRequestPath(path)) {
    // OAuth codes/state and signed owner download references are not diagnostic data.
    path = path.split(/[?#]/, 1)[0].replace(
      /(\/integrations\/(?:google|microsoft)\/downloads\/)[^/]+(\/?)$/i,
      '$1:reference$2',
    );
  }

  return path.replace(MEDIA_CAPABILITY_PATH, "$1:token");
}
