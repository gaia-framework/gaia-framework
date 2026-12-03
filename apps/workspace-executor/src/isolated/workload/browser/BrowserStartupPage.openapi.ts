import {
  BROWSER_STARTUP_ACKNOWLEDGEMENT, BROWSER_STARTUP_ACKNOWLEDGEMENT_BYTES,
  BrowserStartupAcknowledgementSchema, renderBrowserStartupDocument,
} from './requests/BrowserStartupAcknowledgement.js';

const nonce = '111111111111111111111111111111111111';
const noStore = { description: 'Every handler response forbids caching.', schema: { type: 'string', const: 'no-store' }, example: 'no-store' };
const nonceParameter = { name: 'nonce', in: 'path', required: true,
  description: 'Current private instance nonce, synthetic here. Prerequisite only; not a machine/Run authorization grant.',
  schema: { type: 'string', minLength: 36, maxLength: 36, pattern: '^[a-f0-9]{36}$' }, example: nonce };
function emptyResponse(description: string) { return { description: `${description} Empty body; Content-Type omitted.`, headers: { 'Cache-Control': noStore } }; }
const transportResponses = {
  '400': { description: 'Node may refuse malformed HTTP before the handler; raw transport response, no backend JSON envelope or handler cache-header guarantee.' },
  '408': { description: 'Node request/header timeout may close the request before the handler; raw transport response.' },
  '431': { description: 'Node may refuse headers exceeding 2048 bytes before the handler; raw transport response.' },
};

/** Offline instance-private contract: no listener/controller, environment or provider imports. */
export function createBrowserStartupHttpDocument() {
  return {
    openapi: '3.1.0',
    info: { title: 'Private browser startup', version: '1.0.0', license: { name: 'MIT', identifier: 'MIT' },
      description: 'Instance-private ephemeral 127.0.0.1 listener inside the isolated GUI workload. Relative references resolve ONLY against that live instance. Not mounted on the executor API and not another runtime service. Requires the private display/network namespace and current nonce; examples are synthetic. maxConnections=2, headers=2048 bytes, configured request/header timeouts=3000ms.' },
    servers: [{ url: '/', description: 'Relative to the original loopback listener at its OS-assigned ephemeral port.' }],
    tags: [{ name: 'Private startup', description: 'One-use usable-input handshake, independently guarded by original PID/window/focus and liveness.' }],
    security: [],
    components: { schemas: { BrowserStartupAcknowledgementSchema } },
    paths: {
      '/session/{nonce}': { get: {
        operationId: 'getPrivateBrowserStartupDocument', tags: ['Private startup'],
        summary: 'Serve the current nonce startup document', parameters: [nonceParameter], security: [],
        description: 'Exact URL only: query strings, wrong nonce/path or method receive 404. The visible marker waits for an actual first-contentful-paint entry and same-document visible/focused state before posting; load/RAF alone is insufficient.',
        responses: {
          ...transportResponses,
          '200': { description: 'Nonce-specific startup HTML; Content-Type is text/html; charset=utf-8.', headers: { 'Cache-Control': noStore,
            'Content-Security-Policy': { schema: { type: 'string' }, example: `default-src 'none'; script-src 'nonce-${nonce}'; connect-src 'self'` } },
            content: { 'text/html': { schema: { type: 'string' }, example: renderBrowserStartupDocument(nonce) } } },
          '404': emptyResponse('No matching live GET document URL.'),
        },
      } },
      '/ready/{nonce}': { post: {
        operationId: 'acknowledgePrivateBrowserUsableInput', tags: ['Private startup'],
        summary: 'Consume one canonical usable-input acknowledgement', parameters: [nonceParameter], security: [],
        description: `Requires a served current document and original owned PID/nonce window/focus already armed at REQUEST ENTRY and still live at body settlement. Replay is refused. Application/json, optional UTF-8 charset, Content-Encoding absent/identity only. Maximum 512 actual bytes. Exact canonical UTF-8 serialization (no BOM, whitespace, duplicate/extra fields or alternative ordering): ${BROWSER_STARTUP_ACKNOWLEDGEMENT_BYTES}. Body literals do not replace native ownership checks. No keyboard/scroll or marker focus before FCP; marker focus uses preventScroll after FCP.`,
        requestBody: { required: true, content: { 'application/json': {
          schema: { $ref: '#/components/schemas/BrowserStartupAcknowledgementSchema' }, example: BROWSER_STARTUP_ACKNOWLEDGEMENT,
        } } },
        responses: {
          ...transportResponses,
          '200': emptyResponse('Same current armed instance accepted its single acknowledgement.'),
          '400': emptyResponse('Malformed UTF-8/JSON or noncanonical/duplicate/extra/missing/false packet. Pre-handler Node parser errors need not carry handler cache headers.'),
          '404': emptyResponse('Wrong exact URL, nonce, query, path or method.'),
          '409': emptyResponse('Unserved, unarmed at entry, consumed, stopped or revoked instance.'),
          '413': emptyResponse('Actual request body exceeds 512 bytes; no decompression.'),
          '415': emptyResponse('Unsupported media type, charset or content encoding.'),
        },
      } },
    },
  };
}
