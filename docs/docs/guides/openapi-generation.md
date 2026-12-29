# OpenAPI Generation and Maintenance

This guide explains how GAIA generates its OpenAPI 3.1 specifications, validates them and distributes
them with packages, documentation and releases. It also covers adding operations and extending the
reference from a consuming application. For browsing the reference and making API requests, see
[HTTP API Reference](../core-concepts/http-reference.md).

For day-to-day changes, start with [Add a router](#add-a-router),
[Change an operation](#change-an-operation), or
[Extend a consuming application](#extend-a-consuming-application), then run
[Generate and verify](#generate-and-verify).

For agent-assisted changes, the repository includes the `api-contract-review` skill
under `.agents/skills/`. Ask the agent to use `$api-contract-review` to review endpoint
changes against their contracts. `AGENTS.md` also requires its use for HTTP contract
changes. The skill follows this guide and reports findings and validation limits;
contributors can follow the same steps directly without an agent. CI remains required.

## How generation works

Router-owned `*.openapi.ts` files describe operations, reuse Zod request validators and define
serialized response schemas. Static composition combines their paths, security schemes and components
into one OpenAPI 3.1.1 document per HTTP service. `zod-openapi` generates the document; `js-yaml`
serializes the equivalent YAML output.

The config-reference and OpenAPI generators load the workspace machine schemas from TypeScript source using `scripts/tsconfig.generators.json`. They can run on a fresh dependency installation before the machine agent or its protocol package has been built. The full `openapi:check` also exercises a compiled backend and builds the protocol for that runtime check.

`yarn openapi:generate` writes all services under their owning packages' `build/openapi/`
directories without starting GAIA or contacting providers. Builds package these files; Scalar renders
them in the hosted reference and the opt-in backend reference. Redocly checks specification structure,
HTTP tests check behavior, and oasdiff checks compatibility.

Edit maintained sources and tests together. Generated YAML/JSON is ignored by Git.

## Contract-first changes

Design new requests, serialized responses, errors, authorization and examples before or alongside
controller implementation. Share pure request validators between handlers and contracts; controllers
must not import `.openapi.ts` modules. Domain and application code remain independent of HTTP docs.

For an existing endpoint, establish its actual behavior first. Investigate a mismatch instead of
changing runtime behavior merely to fit a proposed schema. Generation does not enforce controller
responses; verify them through HTTP contract tests.

## Add a router

For a new built-in backend router:

1. Design its HTTP contract before or alongside the handler: relative paths, methods, request and
   response schemas, status codes, authentication, permissions and feature prerequisites. Include
   synthetic request, success and meaningful failure examples. See [Contract-first changes](#contract-first-changes).
2. Add the owning `RouterName.openapi.ts` beside the router or in its local `openapi/` folder. Export
   an `HttpApiContract` with a unique `router` name and stable operation IDs. Use `{id}` for OpenAPI
   path parameters, even when the Express declaration uses `:id`. Reuse pure request validators and
   named response components; keep small examples inline.
3. Register the actual router through the existing HTTP composition code with its middleware and
   feature conditions. A documentation contract does not register a runtime route or enforce security.
4. Include the exported contract in the appropriate static catalog under `packages/backend-core/src/`:

   | HTTP area | Contract catalog |
   | --- | --- |
   | Core APIs | `core/infrastructure/api/v1/openapi/coreContracts.ts` |
   | Module APIs | `infrastructure/api/openapi/moduleContracts.ts` |
   | Device and media APIs | `infrastructure/api/openapi/deviceMediaContracts.ts` |

   Add the router's relative mount to `gaiaRouterMounts` in
   `infrastructure/api/openapi/createGaiaOpenApiDocument.ts`, matching runtime registration. Root
   health/discovery handlers belong in `root.openapi.ts` and root composition instead.
5. Check source coverage in `test/unit/openapi/infrastructure/RouteInventory.test.ts`. New static routers should be
   discovered automatically. If a new registration pattern is unsupported, extend the bounded
   inventory parser and its tests; do not add an exclusion to hide an undocumented route. Include
   conditional branches, aliases and explicit HEAD operations.
6. Add HTTP contract tests for the new behavior, including relevant authentication/authorization
   failures, request boundaries and actual serialized responses. Update affected SDK callers and
   caller coverage when they expose the new endpoint.
7. Run [Generate and verify](#generate-and-verify), review the generated operations and compatibility
   result, and commit the maintained sources and tests together. Do not commit generated YAML/JSON.

For another endpoint on an existing router, extend its existing contract and follow
[Change an operation](#change-an-operation); another catalog entry is unnecessary. For removals or
path changes, update runtime registration, the contract, examples, tests and affected callers in the
same change, then follow [Review compatibility](#review-compatibility).

An independently hosted HTTP listener owns a separate contract and document factory. Add it to raw
listener coverage and, for a new service document, generation, packaging, distribution and compatibility
checks. Applications consuming `backend-core` use [consumer extensions](#extend-a-consuming-application)
instead of editing the framework's static catalogs.

## Change an operation

1. Read the route's authentication and validation middleware, controller, application request policies,
   DTO mapping and service result. Describe the actual wire value after JSON serialization, including
   nullability, omitted fields, date strings, status codes and content types.
2. Update the owning `*.openapi.ts` schema. Use stable, unique `operationId` values and namespaced
   schema IDs. Keep free-form provider metadata explicit, while describing known resource fields.
3. Add realistic synthetic request, success and meaningful failure examples beside the router. Examples
   must never contain working tokens, private data or deployment-specific secrets. Account for
   JSON, form, multipart, binary and SSE bodies separately.
4. Match the security alternatives to the operation. Cookie-authenticated writes combine the
   cookie and CSRF schemes in one requirement. Preserve public callbacks, provider signatures,
   human-session restrictions, scoped service keys and Run/device authority.
5. Add focused tests for changed behavior. Route inventories establish coverage; they do not prove
   a response shape. Exercise the actual controller/DTO output and validate its serialized value
   against the generated schema when that boundary changes.
6. Regenerate, validate and inspect the resulting diff, including changes to required fields,
   enums, security, replay cursors and multipart encodings.

## Generate and verify

Run these commands from the repository root using the repository's supported Node version and Yarn:

```sh
yarn openapi:generate
yarn build:backend
yarn openapi:check
yarn openapi:distribution-check
yarn openapi:package-check
```

`openapi:check` generates documents, checks route coverage, schemas/examples and deterministic
JSON/YAML output, exercises HTTP behavior, and runs Redocly. Use `openapi:lint` for lint alone.
`openapi:package-check` needs a backend build. It then builds `action-executor-core` and the executor
before checking the actual packed backend and executor archives offline. The executor check loads
its pure factory and shared request codec from the archive alongside generated JSON/YAML.

The **OpenAPI Verification** workflow runs these checks. SDK caller coverage reads source; SDK
compilation stays in the main CI workflow. Neither generation nor schema validation qualifies
external providers.

The compiled-backend smoke test starts an isolated server with disposable SQLite and local object
storage. Its fixture allows up to four minutes for cold module loading and then up to 90 seconds
for server startup. Phase messages identify which deadline failed; neither deadline disables the
HTTP assertions. This accommodates slow cold SDK imports on Windows without giving server startup
an unbounded wait. The test uses a controlled model provider and does not verify external providers.

| Artifact basename | Output directory |
| --- | --- |
| `openapi.json` / `openapi.yaml` | `packages/backend-core/build/openapi/` |
| `voice-media-worker.json` / `.yaml` | `packages/backend-core/build/openapi/` |
| `code-tasks.json` / `.yaml` | `packages/backend-core/build/openapi/` |
| `code-worker.json` / `.yaml` | `packages/backend-core/build/openapi/` |
| `worker-health.json` / `.yaml` | `packages/backend-core/build/openapi/` |
| `cold-recovery-authority.json` / `.yaml` (private recovery listener) | `packages/backend-core/build/openapi/` |
| `cold-recovery-blob.json` / `.yaml` (private recovery listener) | `packages/backend-core/build/openapi/` |
| `fcm-preflight.json` / `.yaml` | `apps/backend/build/openapi/` |
| `mcp-gateway.json` / `.yaml` | `apps/mcp-gateway/build/openapi/` |
| `cli-loopback.json` / `.yaml` | `packages/cli-core/build/openapi/` |
| `browser-startup.json` / `.yaml` | `apps/workspace-executor/build/openapi/` |

The backend package also includes Scalar's local bundle and license. Backend and CLI document versions come from
the owning package manifests; the private browser protocol declares version `1.0.0` in its pure factory. Backend package builds generate their contracts; the root generator writes all
registered documents. The executor build compiles the pure factory and codec; root generation writes its
browser JSON/YAML before packing. Generation needs installed dependencies, but no secrets, database or running API.

## Source ownership

Paths below are relative to `packages/backend-core/src/` unless another package is named.

| Location | Responsibility |
| --- | --- |
| `core/infrastructure/api/v1/routers/` | Core HTTP contracts beside their routers |
| `modules/*/infrastructure/api/` | Module contracts, response schemas and examples |
| Owning adapter's `requests/` | Pure runtime request validators, imported by handlers and contracts |
| `shared/http/openapi/` | Cross-module HTTP types, schemas and helpers |
| `infrastructure/api/openapi/` | Mounts, composition, generation and opt-in serving |
| Worker, FCM and CLI listener adapters | Listener-specific contracts beside their handlers |
| `apps/mcp-gateway/server.openapi.ts` | Internal gateway contract, using the request and result schemas from `packages/mcp-runtime` |

Keep contracts safe to import offline: no controllers, application configuration, DI initialization,
workers or provider connections. Extract controller-local request validators unchanged before sharing
them. Define response schemas explicitly; the generator cannot inspect TypeScript types or controller
branches to infer serialization, permissions, errors or cookies.

Use a local `openapi/` folder when an HTTP area has several contracts or supporting schemas/examples.
Keep small contracts beside the router and small examples inline; three files per router are not
required. Connected devices, for example, share validators from `api/requests/` while their contracts,
response schemas and examples live in `api/openapi/`.

Media contracts follow the feature folders under `routers/media/`:

| Folder | Responsibility |
| --- | --- |
| `images/`, `videos/` | Image/video routers and their contracts |
| `audio/openapi/` | Speech, voice catalogs and audio aliases |
| `live/openapi/` | Realtime bootstrap, voice sessions and `VoiceSessionHttpSchemas.ts` |
| `library/openapi/` | Media library and content delivery |
| `shared/openapi/` | `MediaHttpSchemas.ts`, `MediaHttpExamples.ts` and other definitions shared across media features |

Feature-only definitions stay with that feature; media-wide definitions do not belong in the global
shared layer. Runtime validators stay in `requests/`.

Package-local `scripts/generate-openapi.ts` entrypoints generate independent listener documents.
For example, the FCM preflight command has an optional health listener for diagnostic and App Service
warmup probes; generating its contract does not run Firebase checks. The root generator includes it,
worker listeners and the CLI OAuth loopback listener alongside the backend API.

## Extend a consuming application

Use the package's pure OpenAPI entrypoint to compose contracts without bootstrapping GAIA:

```ts
import { z } from 'zod';
import {
  createGaiaOpenApiDocument,
  jsonResponse,
  HttpErrorSchema,
  readSecurity,
  type HttpApiContract,
} from '@gaia-framework/backend-core/openapi';

const widgets: HttpApiContract = {
  router: 'ExampleWidgets',
  tags: [{ name: 'Widgets' }],
  paths: {
    '/': {
      get: {
        operationId: 'exampleListWidgets',
        summary: 'List widgets',
        tags: ['Widgets'],
        security: readSecurity,
        responses: {
          200: jsonResponse(
            z.array(z.object({ id: z.string() })),
            'Widgets owned by the authenticated user',
            [{ id: 'widget-example' }],
          ),
          401: jsonResponse(HttpErrorSchema, 'Authentication required', { error: 'Unauthorized' }),
        },
      },
    },
  },
};

const document = createGaiaOpenApiDocument({
  apiBasePath: '/api/v1',
  extensions: [{ id: 'example-widgets', mountPath: '/widgets', contract: widgets }],
});
```

This produces `/api/v1/widgets`. Add all failures and headers produced by the actual router and
middleware; this example shows composition only. Declare a compatible `zod` version as a direct
application dependency. Prefix custom schema names to avoid framework collisions. Composition rejects
duplicate extension/operation IDs, method/path conflicts and incompatible component names.

Helpers return ordinary OpenAPI definitions. `jsonBody`, `jsonResponse`, `pathParameter` and
`queryParameter` reduce repetition. `readSecurity` describes bearer, API-key and browser sessions;
`writeSecurity` also requires CSRF for browser-session writes. Choose security from the installed
middleware, use `[]` for public operations, and declare custom schemes where needed.

`HttpErrorSchema` describes the standard JSON error envelope. Use [shared middleware responses](#shared-middleware-responses-and-output)
where applicable and endpoint-owned schemas for other shapes. Helpers do not register routes,
validate requests or enforce security.

For the served reference, pass the same contract when registering your actual Express router:

```ts
builder.registerRouter('/widgets', widgetsRouter, { openapi: widgets });
```

The two-argument registration form still works without documentation. To include custom routes in
both live and offline references, share the same static contract and mount in router registration
and `createGaiaOpenApiDocument`. Offline generation never executes plugin callbacks. The Express
router must install the authentication and authorization described by the contract.

See [HTTP API Reference](../core-concepts/http-reference.md) for hosting configuration and client use.

## Application metadata

Share one static metadata object between offline generation and `createGaiaBackend`:

```ts
const metadata = {
  info: { title: 'Example API', version: '1.0.0', description: 'Example application API.' },
  servers: [{ url: '/' }],
};
const builder = createGaiaBackend({ openapi: metadata });
const document = createGaiaOpenApiDocument({ ...metadata, extensions });
```

`openapi` in backend options accepts only `info` and `servers`. Hosting still requires
`openapi.enabled=true`; the running API prefix comes from backend configuration. Register custom
routers with their contracts as described above. Use the same prefix and extensions offline.
Metadata is copied when documentation is configured, and survives extension registration and cache
invalidation. Forwarded host headers do not determine document servers. The default server `/`
keeps requests on the same origin. Cross-origin servers also require the deployment's CORS and
CSP policy; specifying a server does not grant browser access.

## Shared middleware responses and output

Consumers can select documented failures from GAIA's installed middleware:

```ts
import { jsonResponse, middlewareErrorResponses } from '@gaia-framework/backend-core/openapi';

const responses = {
  200: jsonResponse(WidgetSchema, 'Widget', { id: 'widget-example' }),
  ...middlewareErrorResponses(400, 401, 403, 413, 415, 500),
};
```

Choose only applicable statuses. Supported selections are 400 (shared parser rejection), 401
(authentication, including the optional bearer challenge), 403 (origin/account policy), 413
(parser body/parameter limit), 415 (parser encoding/charset), and 500 (unexpected server failure).
These helpers neither install middleware nor infer authentication. A public route should omit 401.
Use endpoint-owned definitions for validation failures, uploads with different limits, provider errors
or any other response shape. If a status can come from both middleware and a controller, describe both
variants rather than overwriting one with the other. Router-owned examples can remain inline.

The same parser definitions feed the framework's generated parser-error responses. Changes to shared
middleware behavior must update those definitions and their real HTTP tests together.

For a consumer's build script, use the public writer instead of duplicating serialization:

```ts
import { writeOpenApiDocument } from '@gaia-framework/backend-core/openapi';

writeOpenApiDocument('build/openapi', 'openapi', document);
```

This Node.js utility creates the directory and writes `openapi.json` and `openapi.yaml` with identical
normalized values and deterministic formatting. The name is a lowercase, hyphenated basename without
an extension or path separators. The caller chooses the directory; the writer does not discover
routers, read application configuration, start services or validate the contract. Continue to run
Redocly and the contract tests after generation. Importing the utility does not write files.

## Reusable schema components

Give substantial reused HTTP models a stable, descriptive `.meta({ id: 'ModelName' })` identifier.
Reuse the same schema instance at its call sites; the generator emits it once under
`components.schemas` and uses internal `$ref` references. Keep module-owned schemas with their
contracts. Cross-module HTTP representations, such as account recovery and API-key metadata, belong
in `shared/http/openapi/` when their wire contracts are identical. Do not merge schemas solely because
they currently have similar fields. Small endpoint-specific wrappers can remain inline.

The bundled YAML and JSON preserve OpenAPI `$ref` references and remain self-contained. The YAML
writer's `noRefs: true` option disables YAML anchors and aliases only; it does not expand or remove
OpenAPI references. This keeps YAML and JSON using the same standard reference format.

## Schema and middleware details

### Validation and serialization

Reuse the handler's Zod schemas rather than maintaining a second copy of field constraints.
Cross-field refinements need explicit OpenAPI metadata and tests comparing valid/invalid inputs with
runtime validation. Examples include Apple callback alternatives, user/service account rules and
nonblank tool names.

Use `normalizedTextHttpSchema.ts` when validation trims input before applying limits. A normalized
length limit is not a raw-body `maxLength`. The installed Zod string-length checks and JSON Schema
count Unicode code points, but an additional domain refinement using JavaScript `.length` counts
UTF-16 code units instead. Describe those refinements separately and test supplementary Unicode
characters against the runtime validator. Describe constraints that cannot be represented faithfully
as server validation. These helpers preserve runtime validation and the emitted email pattern.

Also check policies applied after parsing, such as image-edit media IDs, video reference roles and
WebAuthn proof verification. Provider capabilities and account-specific authorization remain runtime
checks.

`zod-openapi` accepts Zod schemas in media content. Parameters should use the shared parameter
helpers or a Zod schema with `.meta({ param: { name, in, … } })`. A raw OpenAPI parameter or response
header's nested `schema` must be JSON Schema, such as `{ type: 'string' }`; putting a Zod instance
there can emit invalid output even if the TypeScript source looks plausible.

`contractExamples.ts` attaches reviewed examples without changing validation. Schemas may also use
`.meta({ example })` with the JSON body/response helpers. Declare examples for union alternatives
when they teach materially different behavior, such as a browser session versus an OAuth token or
an additional authentication challenge. A schema-valid example alone is not evidence that a live
provider or deployment is healthy.

Validate real serialized responses alongside synthetic examples. Database reads can preserve SQL
nulls, SQLite boolean flags as 0/1, epoch milliseconds or timestamp text even when TypeScript
declarations use optional fields, booleans or dates. Model the observed wire representation until an
API migration changes it. Exercise provider-to-HTTP mappers and parser/error middleware too: their
fields and content types can differ from the controller's direct result. The compiled-backend smoke tests validate catalogs, admin and
owned-resource reads, persisted conversations and memory CRUD against the emitted schemas.

### Shared middleware

`requestParserResponses.ts` adds malformed-body (400), size/parameter-limit (413) and encoding/charset
(415) errors to framework operations accepting JSON, URL-encoded or octet-stream bodies. It preserves
controller variants and examples. Raw GitHub webhooks keep their own limits and errors; worker,
loopback and consumer contracts describe their own parsing behavior.

`rateLimitResponses.ts` adds the shared IP limiter's 429 response and retry headers to backend API,
webhook, documentation and consumer operations while preserving endpoint-specific variants. Root
health/discovery handlers run before the limiter and are excluded.

When changing parsers or limits in `server.ts`, update these contracts and their real HTTP tests.

## Review compatibility

Check changes against the target branch's generated document. Removed operations, newly required
request fields, narrowed values, changed authentication and changed response shapes can break callers.
Update affected SDKs and migration guidance; never replace the baseline with candidate output.

With the pinned oasdiff v1.34.1 executable installed:

```sh
node --import tsx scripts/openapi/compare.ts --base <40-character-target-sha> --output artifacts/openapi
```

The comparison uses a temporary detached worktree, the exact target commit's locked dependencies and
its generator. Reports retain filtered/unfiltered findings and logs. Only the recorded initial-adoption
commit may lack a generator; missing or failed baselines otherwise fail validation. Output must remain
inside the candidate checkout, outside `.git`, without symlink/junction ancestors.

**OpenAPI Verification** runs for opened, reopened and updated PRs, including drafts, against their
exact target SHA. Relevant pushes to `main`/`develop` compare with the previous commit; newly created
branches use fetched `develop`. Missing or malformed baselines fail. Feature branches use PR checks,
local commands or manual dispatch with an explicit SHA, avoiding duplicate push/PR runs.

For intentional breaks, add an oasdiff native `<service>.txt` file under `scripts/openapi/ignores/`.
Each entry identifies the exact method, path and finding description; the checker passes it to
`--err-ignore`. Review the reason, affected clients, migration and rollout with the API change.
Remove entries once the target branch includes that change, and delete empty files. These optional
files do not enforce approval, expiry or stale-entry cleanup.

See the [comparison policy](https://github.com/gaia-framework/gaia-framework/blob/main/scripts/openapi/README.md)
for ignore syntax, baseline rules, executable trust boundaries and commands for the comparison and
workflow tests. Run both test suites when changing baseline selection or comparison behavior.
Redocly's pointer-scoped lint exceptions are separate and do not authorize API breaks.

## Publish reference assets

Keep maintained contracts modular and distribute one self-contained YAML/JSON pair per HTTP service.
Consumers do not need the source-module layout or a directory of external references to import an API.
All generated specifications remain ignored by Git, including copies prepared for documentation.

```sh
yarn openapi:distribution-check
```

This regenerates the contracts, prepares `docs/generated/api-reference/` and
`artifacts/openapi/release/`, then verifies matching bytes, checksums, YAML/JSON equivalence and the
hosted renderer's configuration. The manifest records the checked-out commit and owning package
versions. Local uncommitted edits can affect generated content; release CI generates from a clean tag
checkout. The Scalar bundle and its license are copied from the locked dependency, without a CDN.

The docs build copies the generated reference to `/api-reference/` through Docusaurus static assets.
Install dependencies in both the repository root and `docs/` before running `yarn build` in `docs/`.
No backend build, configuration secrets, database or running API is needed. Docs CI passes those
generated assets to the Docker build from the same run. For a local container build, first run
`yarn openapi:distribute` at the root, then `docker build -t gaia-docs ./docs`.

`openapi-release.yml` checks out the exact release tag, regenerates and lints the contracts,
then attaches their YAML/JSON files, manifest and checksums to the existing GitHub release. The normal
release workflow calls it explicitly because releases created using `GITHUB_TOKEN` do not trigger
another release-event workflow. Manually published releases also trigger it. A manual dispatch with
an existing tag can retry attachment; matching assets are retained, and differing assets fail rather
than overwriting a published contract. Only the attachment job has repository write permission.
Tags predating OpenAPI adoption cannot generate these assets and must not receive another version's
specifications. The workflow does not publish packages or create additional releases.

## Reviewed Redocly warnings

Keep lint enabled and investigate new warnings. The current backend reference has these reviewed
cases; they do not justify disabling validation for new operations:

| Rule | Scope | Reason |
| --- | --- | --- |
| `no-path-trailing-slash` | Private recovery Blob container URL | The listener accepts GET and HEAD with either spelling of the container URL. The contract records the trailing-slash alias used by clients. |
| `no-ambiguous-paths` | Seven media/device path templates | `/media/{id}/library` uses PUT/DELETE while `/media/content/{token}` uses GET/HEAD. `/connected-devices/event-rules/{ruleId}` uses PATCH/DELETE while the six device subresources use GET/POST. No flagged pair competes for the same method. |
| `operation-2xx-response` | Nine OAuth/auth navigation operations | Successful handlers return 302 or 303 with a Location header. A fabricated 200 response would misrepresent the API. |
| `no-unused-components` | `TranscriptionResult`, `CoreDeliveredMessage`, `CoreLocalAgentMetadata` | The generator emits companion schemas; HTTP responses reference their `Output` forms. Retain generator-managed names and input/output distinctions instead of rewriting references or pruning schemas after generation. |
| `no-unused-components` | `TranscriptionEvent`, `CoreRunRecoveryRequiredEvent`, `CoreRunCompletedEvent` | These describe JSON data inside SSE frames. Their operations link them through `x-sse-data-schema` or the named `x-sse-event-schemas` map. Redocly's usage rule does not count those extension references. The response schema remains a string because the HTTP body is SSE, not a JSON object. |

The framework pins the seven path and nine redirect exceptions to specific pointers in
`packages/backend-core/.redocly.lint-ignore.yaml`. The temporary FCM preflight service has one
additional `operation-2xx-response` exception: its App Service `robots{digits}.txt` probe intentionally returns
404. The rule asks for a 2xx response even though that handler deliberately has none.
Unused-component warnings remain visible. Operational documents omit unused built-in security
schemes; they must not imply that public health probes require API credentials.

Consumers linting the combined document with Redocly's minimal rules see 22 warnings: seven path,
nine redirect and six component warnings. They do not need a copied ignore file to generate a valid
reference. If an application elects to suppress a reviewed warning, use an exact document/pointer
exception, account for its API prefix, and revisit it whenever the corresponding route changes.
Do not suppress a rule globally or add fictional responses to make lint quiet.

## Swagger Editor warnings

Account DELETE requests use path parameters and verification headers instead of JSON bodies.
Allowlist removal identifies the email in `/admin/allowed-users/{email}`; TOTP removal and identity
unlinking accept optional `X-Passkey-Verification-Token` headers. See the
[account DELETE migration](./account-delete-migration.md) for the coordinated client rollout.
The generated contracts describe these requests without `requestBody`.

Avoid request bodies on GET, HEAD and DELETE when designing new endpoints.
[OpenAPI 3.1.1 permits DELETE bodies](https://spec.openapis.org/oas/v3.1.1.html#operation-object),
but recommends avoiding them because HTTP does not define general semantics for them.

Schema examples use the JSON Schema `examples` array. The singular `example` field is deprecated
on Schema Objects; it remains supported on OpenAPI Media Type, Parameter and Header Objects.
The example-validation tests enforce this distinction for all generated service specifications.


## Private browser startup

`apps/workspace-executor/src/isolated/workload/browser/BrowserStartupPage.openapi.ts` owns the sixth
service document, `browser-startup` (OpenAPI 3.1.0). It documents the ephemeral workload loopback
listener, not the public executor API. Its shared request codec and owning HTTP tests cover the
canonical acknowledgement, HTML/empty responses, errors, instance nonce, bounds and headers.
The nonce is a private instance prerequisite; it grants no Run or machine authority.

The served page and its intentionally tightened acknowledgement change together. Exact-target
comparison introduces this document only when both its owning source and generated document were
absent from that commit. A generated baseline contradiction or a new-contract ignore refuses.
The existing five services retain their real baselines; candidate validation comes from the ordinary
`openapi:check` command, not a manufactured historical comparison.

After the normal package builds, run the owning wire/readiness tests:

```sh
node --test apps/workspace-executor/dist/isolated/workload/browser/BrowserStartupPage.test.js apps/workspace-executor/dist/isolated/workload/browser/PrivateFirefoxBrowser.test.js
```

Run the existing generation, check, distribution, package and exact-target comparison commands too.
These checks preserve source route inventory and synthetic examples; image/browser qualification
remains a separate operator task. They add no runtime service or qualification controller.
