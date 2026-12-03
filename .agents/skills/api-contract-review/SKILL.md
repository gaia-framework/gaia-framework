---
name: api-contract-review
description: >-
  Review GAIA HTTP behavior, OpenAPI accuracy and client compatibility when adding,
  changing or removing endpoints, changing validation, serialization or authentication,
  or reviewing a PR for HTTP contract accuracy.
---

# API contract review

Follow the HTTP API Contracts rules in [AGENTS.md](../../../AGENTS.md).
Use the [maintenance guide](../../../docs/docs/guides/openapi-generation.md) for
contract locations, registration, commands and compatibility handling.

## Scope the change

- Establish the requested PR base or comparison revision. Include relevant staged
  and unstaged changes when reviewing local work. Do not assume `HEAD~1` represents
  the entire PR.
- Identify affected HTTP operations, including callers of changed shared validators,
  middleware and serializers. Review new, changed and removed routes, conditional
  mounts, aliases and explicit HEAD handlers. Internal refactoring with no HTTP effect
  does not require contract edits merely to produce a diff. If no HTTP contract is
  affected, report that conclusion and stop this workflow.
- For an implementation request, maintain the affected contracts and tests as part of
  the change. For a review-only request, report findings without editing files. Skill
  invocation does not authorize merging, publishing or deployment.

## Trace behavior to the contract

For each affected operation, trace runtime registration and middleware through the
controller, request validator and response mapping. Inspect application policies and
persistence conversion where they determine the wire behavior. Compare this evidence
with the owning `*.openapi.ts` operation and generated document:

- Method, mounted path, parameters, content types and request constraints.
- Authentication alternatives, cookie CSRF, permissions and feature prerequisites.
- Success and meaningful failure statuses, headers and serialized response bodies.
  Check omission versus null, date representations, envelopes and filtered fields;
  TypeScript types alone do not establish the JSON response.
- Synthetic examples and relevant transport behavior. For streaming, uploads,
  redirects, webhooks or binary responses, use the corresponding guidance and tests
  instead of treating every operation as ordinary JSON.

Follow **Add a router** in the guide for new routers/listeners, including composition
and route coverage. Extend the existing contract for another endpoint on an existing
router. For removals, check for stale operations. Consumer applications use the
guide's extension mechanism rather than framework catalogs.

If evidence contradicts the contract, distinguish incorrect documentation from a
runtime bug before proposing a fix. Do not alter established runtime behavior to make
the schema pass, loosen schemas to hide a mismatch, or edit generated YAML/JSON.
A correct existing contract may need new regression coverage rather than schema edits.

## Check SDK and client impact

Trace the changed route, field or event to request builders, response decoders and
callers. For a new operation, check which clients are intended to expose it. Start
with these locations on the relevant client revision:

- **TypeScript** — Check shared types and methods in `packages/core-sdk`, then the
  exports and platform-specific behavior in `packages/browser-sdk` and `packages/node-sdk`.
  A shared change can cover both. Exercise the affected public SDK entry point.
- **Windows (C#)** — In `gaia-windows`, check `src/Gaia.Sdk` for the client method,
  serialized models and error handling. Run the relevant .NET tests for that revision.
- **iOS (Swift)** — In `gaia-ios`, trace the service through its networking client
  and Codable models. On `main`, start at `Gaia/Utilities/Networking/APIClient.swift`
  and look in `GaiaTests` for relevant coverage.
- **Android (Kotlin)** — In `gaia-android`, start at `core/network` and follow the
  API models into any affected mappers. Exercise the relevant serialization or client tests.

Use representative wire data in the affected client tests. For example, if a field
becomes nullable, exercise the decoder with an explicit JSON null. For an added
optional field, verify whether the existing decoder already accepts the new payload.

Record which clients are affected, the evidence checked, and any unavailable repo or
test environment. Link companion changes when available. If the backend change would
break an installed client, plan a compatible transition or a versioned endpoint before
rollout. Merging a client fix alone does not update existing installations.

## Verify and report

- Add or select focused HTTP tests for the affected behavior, including relevant
  invalid requests and authorization failures. Validate actual serialized responses.
  Confirm examples and registration coverage; passing route inventory alone does not
  prove schema accuracy.
- Follow **Generate and verify** in the guide. Build the backend before tests that
  import compiled output, then run `yarn openapi:check`. Run packaging/distribution
  checks when their inputs change. Do not repeat completed checks on unchanged code
  without a reason; identify the revision and evidence being reused.
- Review compatibility against the actual target revision using **Review
  compatibility** in the guide. Report intentional breaks and their migration needs;
  do not change baselines or add ignores just to clear a failure.
- Report actionable findings with operation, file location, observed behavior and
  contract mismatch. State which operations and revisions were reviewed, which
  commands passed or failed, and what remains unverified. Separate source review,
  controlled HTTP tests and external live validation. If no issues are found, say so
  without claiming that every route or production integration was tested.
