# AGENTS.md

This repository is the GAIA Framework monorepo. Agents working here must preserve the framework architecture, package boundaries, and code style described below.

## Source of Truth

- Follow the backend architecture in `docs/docs/architecture/backend-architecture.md` whenever touching backend or shared framework code.
- For GAIA Code installation, pairing or repository access problems, use the [setup-gaia-code skill](.agents/skills/setup-gaia-code/SKILL.md).
- Prefer existing local patterns over new styles. Search nearby files before adding a new abstraction, dependency, folder, or naming convention.
- Keep changes focused. Do not refactor unrelated areas, move ownership boundaries, or alter public APIs unless the task requires it.
- Treat generated/build output (`build/`, `dist/`, coverage, logs, local data) as derived unless the task explicitly targets it.
- Do not modify generated files unless the generator/source file is also updated or the task explicitly targets generated output.

## Package Management

- Use Yarn only for package management. Do not use npm or pnpm commands in this repository.
- Do not edit lockfiles manually. Let Yarn update lockfiles through normal install/add/remove commands.
- Prefer workspace-aware commands such as `yarn workspace <package> <script>` for package-specific work.
- Do not add new dependencies unless the task clearly requires it. Prefer existing packages, platform APIs, and local utilities first.

## Package and platform releases

- Follow [CONTRIBUTING.md](CONTRIBUTING.md) for setup, validation and release notes. Keep user-visible package changes with their Changesets. The release process generates each affected package’s `CHANGELOG.md`. The [root changelog](CHANGELOG.md) indexes the package histories and explains how to export platform notes from GitHub Releases.
- Target contributor PRs at `develop`. For a change that ships in a public package, run `yarn changeset`, select each affected package, and commit the note with the code. Include a bump for a new or newly public workspace. For a release-neutral edit inside a public package, use `yarn changeset --empty` and explain why in the PR.
- Review the combined plan with `yarn changeset status --verbose`. Changesets takes the highest proposed bump per package and writes the versions and changelogs during release preparation. GitVersion calculates the platform version separately.
- Pushes to `release/X.Y.Z` and `hotfix/X.Y.Z` prepare package release candidates. Once the latest candidate passes testing, a maintainer runs **Package versions** on that branch to finalize. Use a merge commit for the release PR into `main`, then verify synchronization back to `develop` before the next release.
- Keep `PUBLISH_TO_NPM` disabled until a maintainer explicitly authorizes npm publishing. Test release changes locally with `node --test scripts/release/rehearse.test.ts`. See [contributor guidance](CONTRIBUTING.md#changes-to-published-packages) and the [release guide](docs/docs/deployment/versioning.md#npm-package-releases).
- Keep `PUBLISH_CONTAINERS` disabled until the maintainer authorizes the public registry launch. Container betas build from the prepared release commit, and stable images build from the verified platform release tag. Keep routine CI and forks free of registry write access. Test publication changes with `node --test scripts/release/containers.test.ts`. Set `GAIA_CONTAINER_REGISTRY_REHEARSAL=true` to also exercise two disposable local registries.

## Repository Map

The root workspace uses Yarn workspaces for `apps/*` and `packages/*`.

### Apps

- `apps/backend` (`@gaia-framework/backend`): runtime backend application and process entrypoints. It depends on `@gaia-framework/backend-core` and starts API and worker processes.
- `apps/frontend` (`@gaia-framework/frontend`): main React/Vite user-facing frontend. It consumes `@gaia-framework/browser-sdk` and shared auth UI.
- `apps/code-frontend` (`@gaia-framework/code-frontend`): GAIA Code web client. Follow the [workbench development guide](apps/code-frontend/docs/development.md) for task UI and client validation.
- `apps/local-agent` (`@gaia-framework/local-agent-app`): standalone desktop host, tray, installers and [Chrome integration](apps/local-agent/docs/chrome.md). Keep reusable runtime behavior in `packages/local-agent`.
- `apps/admin-frontend` (`@gaia-framework/admin-frontend`): React/Vite admin interface. It uses the same browser SDK/auth UI family and admin-specific UI such as data grids.
- `apps/workspace-executor` (`@gaia-framework/workspace-executor`): workspace execution service. It depends on `@gaia-framework/action-executor-core` and exposes execution behavior over Express/WebSocket primitives.

### Packages

- `packages/backend-core` (`@gaia-framework/backend-core`): the main reusable backend framework. This contains backend `core/`, `modules/`, root `infrastructure/`, `shared/`, runtime startup, workers, persistence, integrations, and public backend exports.
- `packages/action-executor-core` (`@gaia-framework/action-executor-core`): reusable action/workspace execution primitives used by the workspace executor app.
- `packages/core-sdk` (`@gaia-framework/core-sdk`): shared TypeScript SDK foundation for GAIA client APIs.
- `packages/browser-sdk` (`@gaia-framework/browser-sdk`): browser SDK built on `core-sdk`, including browser-only capabilities such as WebAuthn helpers.
- `packages/node-sdk` (`@gaia-framework/node-sdk`): Node.js SDK built on `core-sdk`.
- `packages/auth-ui` (`@gaia-framework/auth-ui`): shared React authentication UI components used by frontends.
- `packages/cli` (`@gaia-framework/cli`): Node CLI for GAIA operations.

### Other Top-Level Areas

- `docs/`: Docusaurus documentation, including architecture documentation and diagrams.
- `charts/`, `infra/`, `docker/`: deployment, Helm, Kubernetes, observability, and container assets.
- `examples/`: example applications and usage patterns.
- `runtimes/`, `scripts/`: runtime helpers and repository automation.

## Backend Architecture Rules

`packages/backend-core/src` follows DDD, Clean Architecture, Onion Architecture, and Hexagonal Architecture. Keep the dependency direction explicit:

- `core/`: fundamental AI capabilities. It is a bounded context with `domain/`, `application/`, and `infrastructure/` layers.
- `modules/`: business bounded contexts such as `admin`, `auth`, `executions`, `integrations`, `notifications`, `user`, `webhooks`, and `workspaces`. Each module owns its domain and follows the same layered structure.
- `infrastructure/`: root composition and adapter edge. Use it for server setup, middleware, router mounting, DI wiring, process role composition, and worker startup. Do not put reusable domain/application utilities here.
- `shared/`: dependency-light cross-context contracts, types, ports, runtime helpers, and technical primitives. `shared/` may be imported by `core/`, `modules/`, and root `infrastructure/`; it must not depend on them.
- `config/`: typed global configuration and environment mapping.

Boundary rules:

- Domain code must not depend on infrastructure, Express, database clients, SDK clients, queues, or framework adapters.
- Application services implement use cases and coordinate domain behavior through ports/interfaces.
- Infrastructure implements ports and adapts external systems such as HTTP, persistence, queues, WebSockets, SDKs, storage, telemetry, and third-party APIs.
- Bounded contexts may coordinate only through public application services, shared contracts, or explicit ports. Never reach into another module's private domain services, repositories, or infrastructure.
- `core/` must not import `modules/` or root `infrastructure/`. Cross-context contracts consumed by `core/` belong in `shared/`.
- Controllers, routes, and workers should stay thin: validate/authorize/translate transport concerns, then call application use cases.
- Durable workflow state should be modeled explicitly in application/domain/persistence layers, not hidden in transport controllers or page-local frontend state.

## Design Principles

Apply these principles consistently:

- Use DDD to model bounded contexts, aggregates, value objects, domain services, repositories, and domain events where they clarify the business behavior.
- Use Onion/Clean/Hexagonal boundaries so business rules remain independent of delivery mechanisms and external vendors.
- Favor SOA: expose cohesive services with clear contracts, explicit inputs/outputs, and stable responsibilities.
- Follow SOLID. Each class/function/module should have one clear reason to change; depend on abstractions at boundaries; keep interfaces focused.
- Follow DRY, but do not create premature abstractions. Extract shared code only when reuse is real, ownership is clear, and coupling is reduced.
- Aim to keep cyclomatic complexity at 10 or less and cognitive complexity at 15 or less for every function/method. Split complex branching into small named functions, policy objects, strategy classes, validators, or use-case steps.
- Prefer composition over inheritance. Use dependency injection, ports/adapters, strategy, factory, repository, command, mediator, and adapter patterns when they fit the existing design.
- Make modules reusable and testable by isolating pure logic from I/O and side effects.
- Keep public APIs and exported types intentional, stable, and documented by clear naming.

## TypeScript and Code Style

- Use TypeScript with ESM syntax and existing project compiler settings.
- Prefer explicit, domain-revealing names over abbreviations.
- Avoid `any` where possible; use precise types, discriminated unions, branded/value-object types, generics, or `unknown` with validation where appropriate.
- Keep functions small, cohesive, and easy to test. If a function needs multiple nested conditionals, extract named collaborators.
- Make invalid states hard to represent. Validate inputs at boundaries and pass typed, normalized values inward.
- Use async/await consistently. Handle cancellation, timeouts, retries, and idempotency deliberately for worker or external-service flows.
- Preserve existing error handling patterns. Map domain/application errors to transport errors only at adapter edges.
- Keep logging and telemetry useful but not noisy; do not log secrets, tokens, credentials, or sensitive personal data.
- Never commit real secrets, tokens, credentials, private keys, or local `.env` values.
- Use documented example environment files or placeholders when configuration examples are needed.
- Add comments only for non-obvious design intent or complex invariants. Let names and structure carry ordinary meaning.

## Frontend Style

- Keep React components focused and composable. Separate API/client logic, state orchestration, and presentational UI when complexity grows.
- Use the existing design system and dependencies already present in each frontend app, especially MUI, Bootstrap/React Bootstrap, auth UI, and the browser SDK.
- Do not duplicate SDK calls or auth flows inside components when a shared client/service/hook already exists.
- Prefer accessible, predictable UI with clear loading, empty, error, and success states.
- Keep frontend state recoverable for durable backend workflows. Do not rely only on page-local booleans for run or conversation state that must survive refresh/reconnect.

## Testing and Verification

When a browser or headless test signs in, use a disposable account and an isolated cookie jar.
Reuse the sign-in for the run and log it out in teardown before closing the browser or backend.
See [browser session cleanup](docs/docs/core-concepts/auth.md). Keep the operator's existing
browser profile and other sessions out of automated cleanup.

### Backend configuration reference

- When changing `BackendConfigSchema` or `apps/backend/config.yaml`, run `yarn config:reference` from the repository root. Review and commit any changes to `docs/static/config-reference.json`, then run `yarn config:reference:check`.
- When adding a cross-field validation rule, add a matching scenario and regression assertion in `scripts/config-reference/` so the reference describes when the rule applies.

### HTTP API Contracts

- Agents must use the [api-contract-review skill](.agents/skills/api-contract-review/SKILL.md)
  when adding, changing or removing HTTP endpoints, changing validation, serialization or
  middleware that affects their contracts, or reviewing API contract accuracy.
- For each backend wire contract change, identify the SDKs and clients that expose or consume it.
  Update and test affected in-repo SDKs in the same PR. For affected external clients, link the
  companion change or record the follow-up and its impact on shipped versions.
- For new or materially changed HTTP interfaces, design the request, serialized response, errors,
  authorization and synthetic examples before or alongside controller implementation. Reuse pure
  HTTP request validators in runtime handlers and contracts; controllers must not import OpenAPI
  modules. Keep domain and application layers independent of transport/documentation schemas.
- For existing endpoints, establish their actual wire behavior before changing the contract. Do not
  change runtime behavior merely to fit a proposed schema. Verify implemented requests and responses
  with contract tests and compatibility checks; generated documentation is not runtime enforcement.

- Every new HTTP endpoint must have an operation in its owning `*.openapi.ts` contract. Include
  conditional routes, aliases and explicit HEAD operations. When adding a router or HTTP listener,
  include its contract in the owning service's document composition and route-coverage checks.
- For every new or changed endpoint, describe applicable request and response schemas, status codes,
  parameters, headers, content types, authentication, permissions and feature prerequisites. Update
  the contract when router, controller, validation, middleware or serialization changes affect the
  HTTP interface. Describe actual wire values, including null versus omission, dates, multipart
  fields, binary bodies and SSE framing.
- Include realistic synthetic examples for applicable requests, successful responses and meaningful
  failures. Keep examples consistent with the schemas and actual behavior; never use real credentials
  or private data. Keep small examples inline and separate large or shared collections when useful.
- Keep contracts beside their owning HTTP adapters. Group multiple contracts and documentation-only
  schemas/examples in a local `openapi/` folder when useful. An endpoint normally extends its router's
  existing contract; separate contract, schema and example files are not required for every router.
- Reuse pure runtime request validators from the owning HTTP adapter's `requests/` directory. Extract
  controller-local validators unchanged before sharing them. Describe differing wire representations
  explicitly instead of changing runtime validation to fit the documentation. Contract modules must
  import safely without starting services, loading environment files or initializing providers;
  do not import controllers into offline generation.
- Give substantial reused HTTP schemas stable component IDs and reuse their definitions so generated
  documents preserve internal `$ref` references. Keep small endpoint-specific wrappers inline; do not
  merge distinct contracts just because their fields currently look alike.
- Add or update relevant contract tests, including request boundaries and actual serialized responses
  when those change. Run `yarn openapi:generate` and `yarn openapi:check` for generation, route coverage,
  schema/example validation, serving tests and lint. After a backend build, also run
  `yarn openapi:package-check` when changing package exports, artifacts or offline composition.
- Review generated compatibility changes against the target branch. Document intentional breaking
  changes and update affected callers; never replace a comparison baseline with the candidate to
  bypass review. See `docs/docs/guides/openapi-generation.md` for generation, ownership and extension details.

### General Checks

- Run the narrowest reliable verification for the files changed, then broaden when touching shared behavior or public contracts.
- In Sinon tests, prefer `sandbox.createStubInstance(ClassName)` with `sinon.SinonStubbedInstance<T>` for class collaborators over hand-built `any` mocks with manually stubbed methods. Stubbed instances stay aligned with the class API as it changes.
- Preserve existing formatting. Run the relevant formatter/linter when the changed package defines one.
- Do not reformat unrelated files.
- Backend-core has a lint script; run `yarn workspace @gaia-framework/backend-core lint` for backend-core TypeScript changes when practical.
- Useful root commands:
	- `yarn build:backend`
	- `yarn build:frontend`
	- `yarn build:admin-frontend`
	- `yarn build:sdks`
	- `yarn build:cli`
- Backend-core commands:
	- `yarn workspace @gaia-framework/backend-core build`
	- `yarn workspace @gaia-framework/backend-core test:unit`
	- `yarn workspace @gaia-framework/backend-core test:integration`
	- `yarn workspace @gaia-framework/backend-core lint`
- Frontend commands:
	- `yarn workspace @gaia-framework/frontend build`
	- `yarn workspace @gaia-framework/frontend test`
	- `yarn workspace @gaia-framework/admin-frontend build`
	- `yarn workspace @gaia-framework/admin-frontend test`

## Change Discipline

- Before editing, identify the owning app/package and layer.
- Keep domain, application, infrastructure, shared, and UI responsibilities separate.
- Do not introduce circular dependencies or cross-layer shortcuts.
- Do not bypass DI/service contracts for convenience.
- Do not put module-specific logic into `shared/`; `shared/` is for truly cross-context primitives and contracts.
- Do not put reusable code needed by `core/` or `modules/` into root `infrastructure/`.
- When adding a feature, prefer this order: domain model/invariant, application use case, port/interface, infrastructure adapter, transport/UI integration, tests.
- When fixing a bug, fix the root cause at the correct architectural layer and add focused regression coverage when practical.
- If a task appears to require broad architectural changes, public API changes, package moves, or large refactors, pause and explain the tradeoff before proceeding.
- Keep abstractions honest: every abstraction should reduce complexity, protect a boundary, or encode a stable concept in the framework architecture.
