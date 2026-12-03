import type { ZodOpenApiComponentsObject } from 'zod-openapi';

export const httpSecuritySchemes: NonNullable<ZodOpenApiComponentsObject['securitySchemes']> = {
  azureGuestIdentity: { type: 'http', scheme: 'bearer', description: 'Azure system-assigned VM identity token for the configured GAIA guest audience and tenant.' },
  bearerAuth: {
    type: 'http',
    scheme: 'bearer',
    description: 'GAIA access token. Required permissions depend on the operation.',
  },
  apiKeyAuth: {
    type: 'apiKey',
    in: 'header',
    name: 'x-api-key',
    description: 'GAIA API key. Human-session-only operations do not accept API keys.',
  },
  browserSession: {
    type: 'apiKey',
    in: 'cookie',
    name: '__Host-gaia_access',
    description: 'Production HttpOnly GAIA browser access cookie, issued by login.',
  },
  browserSessionDevelopment: {
    type: 'apiKey',
    in: 'cookie',
    name: 'gaia_access',
    description: 'Development browser access cookie. Production uses __Host-gaia_access.',
  },
  csrfToken: {
    type: 'apiKey',
    in: 'header',
    name: 'X-GAIA-CSRF',
    description: 'CSRF token associated with the browser session. Required for protected cookie-authenticated writes.',
  },
  deviceAuth: {
    type: 'http',
    scheme: 'Device',
    description:
      'Device credential: Authorization: Device <key>. The compatibility Bearer form is also accepted where documented.',
  },
  workspaceRunToken: {
    type: 'http',
    scheme: 'bearer',
    description: 'Short-lived workspace run credential, scoped to the run and operation.',
  },
  workspaceRenewalToken: {
    type: 'http',
    scheme: 'bearer',
    description:
      'Opaque workspace credential-renewal token, scoped to one run. This is distinct from its workspace access JWT and a user session.',
  },
  githubSignature: {
    type: 'apiKey',
    in: 'header',
    name: 'X-Hub-Signature-256',
    description: 'GitHub HMAC-SHA256 signature of the unmodified request bytes.',
  },
  livekitSignature: {
    type: 'http',
    scheme: 'bearer',
    description: 'LiveKit webhook JWT including the checksum of the unmodified request body.',
  },
};
