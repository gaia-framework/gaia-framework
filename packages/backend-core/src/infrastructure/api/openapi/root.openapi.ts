import { z } from 'zod';
import type { HttpApiContract } from '../../../shared/http/openapi/HttpApiContract.js';
import { jsonResponse } from '../../../shared/http/openapi/contractHelpers.js';

export const readinessSchema = z
  .object({
    ready: z.boolean(),
    initialized: z.boolean(),
    draining: z.boolean(),
    instanceId: z.string().optional(),
    processRole: z.string().optional(),
    dependencies: z.record(z.string(), z.enum(['ready', 'unavailable'])),
  })
  .meta({ id: 'ServerReadiness' });

const readinessExample = { ready: true, initialized: true, draining: false, dependencies: { database: 'ready' } };
const unavailableExample = {
  ready: false,
  initialized: true,
  draining: false,
  dependencies: { database: 'unavailable' },
};
const associationCacheHeaders = {
  'Cache-Control': {
    description: 'Public platform association caching policy.',
    schema: { type: 'string' as const, const: 'public, max-age=300' },
  },
};
const metadataSchema = z.object({
  issuer: z.url(),
  gaia_mobile: z.object({
    version: z.literal(1),
    apple_login: z.literal('app_scheme_v1').optional(),
    apple_https_redirect_uris: z.array(z.url()).optional().describe('Exact iOS HTTPS login callbacks registered for signed builds.'),
    winui_login: z.literal('loopback_v1').optional(),
    android_login: z.literal('verified_app_link_v1').optional(),
    android_redirect_uris: z.array(z.url()).min(1).optional().describe('Exact login callbacks for enabled Android discovery.'),
    frontend_url: z.url(),
    api_base_url: z.url(),
  }).optional(),
  authorization_endpoint: z.url(),
  token_endpoint: z.url(),
  revocation_endpoint: z.url(),
  jwks_uri: z.url(),
  response_types_supported: z.array(z.string()),
  grant_types_supported: z.array(z.string()),
  code_challenge_methods_supported: z.array(z.string()),
  token_endpoint_auth_methods_supported: z.array(z.string()),
});

export const rootHttpContract: HttpApiContract = {
  router: 'GaiaHttpServer',
  tags: [{ name: 'Discovery', description: 'Public discovery and process health, outside the configured API prefix.' }],
  paths: {
    '/': {
      get: {
        operationId: 'getApiWelcome',
        tags: ['Discovery'],
        summary: 'Identify the GAIA API',
        security: [],
        responses: {
          '200': jsonResponse(z.object({ message: z.string() }), 'API welcome', {
            message: 'Welcome to the GAIA Framework API',
          }),
        },
      },
    },
    '/health': {
      get: {
        operationId: 'getBackendHealth',
        tags: ['Discovery'],
        summary: 'Check HTTP process health',
        security: [],
        description: 'A successful probe does not establish dependency readiness; use /health/ready for admission.',
        responses: {
          '200': { description: 'Process responds', content: { 'text/html': { schema: z.string(), example: 'OK' } } },
        },
      },
    },
    '/health/live': {
      get: {
        operationId: 'getBackendLiveness',
        tags: ['Discovery'],
        summary: 'Check process liveness',
        security: [],
        responses: {
          '200': jsonResponse(z.object({ status: z.literal('live') }), 'Live process', { status: 'live' }),
          '500': jsonResponse(z.object({ status: z.literal('live') }), 'Liveness check failed', { status: 'live' }),
        },
      },
    },
    '/health/ready': {
      get: {
        operationId: 'getBackendReadiness',
        tags: ['Discovery'],
        summary: 'Check initialization and dependencies',
        security: [],
        responses: {
          '200': jsonResponse(readinessSchema, 'Ready to accept traffic', readinessExample),
          '503': jsonResponse(
            readinessSchema,
            'Initializing, draining, or a dependency is unavailable',
            unavailableExample,
          ),
        },
      },
    },
    '/.well-known/apple-app-site-association': {
      get: {
        operationId: 'getAppleAppAssociation',
        tags: ['Discovery'],
        summary: 'Discover Apple application associations',
        security: [],
        responses: {
          '200': {
            ...jsonResponse(
              z.object({
                applinks: z.object({
                  apps: z.array(z.string()),
                  details: z.array(z.object({ appID: z.string(), paths: z.array(z.string()) })),
                }),
                webcredentials: z.object({ apps: z.array(z.string()) }).optional(),
              }),
              'Configured Apple association',
              {
                webcredentials: { apps: ['EXAMPLETEAM.com.example.gaia'] },
                applinks: {
                  apps: [],
                  details: [
                    {
                      appID: 'EXAMPLETEAM.com.example.gaia',
                      paths: ['/oauth/native/ios/callback', '/account-access/native/ios/callback'],
                    },
                  ],
                },
              },
            ),
            headers: associationCacheHeaders,
          },
          '404': jsonResponse(z.object({ error: z.string() }), 'Association is not configured', {
            error: 'Apple app association is not configured',
          }),
        },
      },
    },
    '/.well-known/assetlinks.json': {
      get: {
        operationId: 'getAndroidAssetLinks',
        tags: ['Discovery'],
        summary: 'Discover Android application associations',
        security: [],
        responses: {
          '200': {
            ...jsonResponse(
              z.array(
                z.object({
                  relation: z.array(z.string()),
                  target: z.object({
                    namespace: z.literal('android_app'),
                    package_name: z.string(),
                    sha256_cert_fingerprints: z.array(z.string()),
                  }),
                }),
              ),
              'Configured Android associations',
              [
                {
                  relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
                  target: {
                    namespace: 'android_app',
                    package_name: 'com.example.gaia',
                    sha256_cert_fingerprints: [new Array(32).fill('AA').join(':')],
                  },
                },
              ],
            ),
            headers: associationCacheHeaders,
          },
          '404': jsonResponse(z.object({ error: z.string() }), 'Association is not configured', {
            error: 'Android app association is not configured',
          }),
        },
      },
    },
    '/.well-known/oauth-authorization-server': {
      get: {
        operationId: 'getOAuthAuthorizationServer',
        tags: ['Discovery'],
        summary: 'Discover OAuth authorization endpoints',
        security: [],
        responses: {
          '200': jsonResponse(metadataSchema, 'Authorization server metadata', {
            issuer: 'https://gaia.example',
            gaia_mobile: {
              version: 1, apple_login: 'app_scheme_v1', android_login: 'verified_app_link_v1',
              apple_https_redirect_uris: ['https://connect.gaia.example/oauth/native/ios/callback'],
              android_redirect_uris: ['https://connect.gaia.example/oauth/native/android/callback'],
              frontend_url: 'https://chat.gaia.example', api_base_url: 'https://gaia.example/api/v1',
            },
            authorization_endpoint: 'https://gaia.example/api/v1/oauth/authorize',
            token_endpoint: 'https://gaia.example/api/v1/oauth/token',
            revocation_endpoint: 'https://gaia.example/api/v1/oauth/revoke',
            jwks_uri: 'https://gaia.example/.well-known/jwks.json',
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
          }),
        },
      },
    },
    '/.well-known/jwks.json': {
      get: {
        operationId: 'getOAuthSigningKeys',
        tags: ['Discovery'],
        summary: 'Discover public token verification keys',
        security: [],
        responses: {
          '200': jsonResponse(
            z.object({
              keys: z.array(
                z
                  .object({
                    kty: z.string(),
                    kid: z.string().optional(),
                    use: z.string().optional(),
                    alg: z.string().optional(),
                    n: z.string().optional(),
                    e: z.string().optional(),
                    crv: z.string().optional(),
                    x: z.string().optional(),
                    y: z.string().optional(),
                  })
                  .loose(),
              ),
            }),
            'JSON Web Key Set; public key parameters vary by signing algorithm',
            { keys: [] },
          ),
        },
      },
    },
  },
};
