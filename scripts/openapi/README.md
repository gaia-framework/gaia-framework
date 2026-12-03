# OpenAPI Repository Tooling

See [OpenAPI Generation and Maintenance](../../docs/docs/guides/openapi-generation.md)
for the generation pipeline, source ownership, commands and consumer extensions. This page
describes the compatibility checker's baseline and security policies.

## Repository tooling

These entrypoints run from the repository root and coordinate artifacts across packages:

| File | Responsibility |
| --- | --- |
| `generate.ts` | Generate the registered service specifications from their owning contracts. |
| `compare.ts` | Generate the exact target revision's specifications independently and check compatibility with pinned oasdiff. |
| `distribute.ts` | Prepare the hosted reference and release downloads, including the manifest, checksums and local Scalar assets. |
| `ignores/<service>.txt` (optional) | Native oasdiff error-ignore lines for reviewed, intentional breaks in one service. |
| `*.test.ts` | Verify compatibility enforcement, safe evidence handling and distribution output. |

Package-local `scripts/generate-openapi.ts` files instead generate only that package's operational
listener contract during its build. They do not depend on repository-wide release tooling or start
the listener. Maintained endpoint definitions stay beside their owning HTTP adapters.

## Run the compatibility check

Run `yarn build:backend`, `yarn openapi:check`, `yarn openapi:distribution-check` and
`yarn openapi:package-check` before requesting review. The **OpenAPI Verification**
workflow runs these checks once, without an additional Docker matrix, and saves
each service's JSON/YAML specifications and validation logs. These checks read SDK
source without requiring compiled SDK outputs. When the target revision contains the
workspace machine protocol, the comparison builds that revision's copy before generating
the capacity schemas. SDK builds and tests remain in `main.yml`.

Install the official `oasdiff` **v1.34.1** executable, then compare with the exact
target commit:

```sh
node --import tsx scripts/openapi/compare.ts --base <40-character-target-sha> --output artifacts/openapi
```

Set `OASDIFF_BINARY` to the absolute path of your trusted installation, or install it on PATH.
The optional legacy `--oasdiff` argument can only name that same executable.
The checker rejects other versions. The workflow declares `OASDIFF_VERSION` once for its download
filenames and URLs, then verifies the release archive against the release's SHA256 checksums.
The workflow test checks that this pin matches `oasdiffVersion` in `compare.ts`.

Run this developer tool only against trusted repository revisions, with a trusted
Git/Yarn installation and checker executable. Baseline generation executes that
revision's generator; it is not a sandbox for untrusted code. Commands use argument
arrays without a shell. The CLI writes to `artifacts/openapi` in the candidate checkout
and checks the directory for symlinks and junctions. To retain several comparisons,
copy the finished reports to your archive between runs.

Git is resolved to an absolute executable before each invocation through the same
resolver used by the Compose and Helm tooling. Relative PATH entries are ignored;
`GIT_BINARY`, when set, must be an absolute path. The selected installation and
PATH directories must still be trusted.

Evidence files must be regular files, not symbolic links or hard links. Writes
use exclusive temporary files and atomic replacement, so they do not truncate a
linked target. Tests exercise path escapes, linked directories, linked files,
ordinary report replacement and malformed executable arguments. Temporary baseline
cleanup separately verifies the owned parent, generated directory name and exact
checkout child before removing it.

## Security review boundaries

The comparison tool intentionally executes a locally installed, version-checked
`oasdiff` binary and the selected Git revision's pinned Yarn/generator code. Its
CLI parameters are local operator inputs, not HTTP request data. Absolute paths,
separate argument arrays, exact SHA validation and evidence containment prevent
accidental command/path interpretation; they do not make an attacker-supplied
executable or baseline safe to execute. Do not run untrusted revisions with secrets.

Candidate CI installation permits locked dependency lifecycle scripts because the
backend tests use native dependencies. Baseline installation uses `--mode=skip-build`.
Disabling candidate scripts without qualifying those native modules would change
what the application build tests. This is an intentional CI trust boundary, not
permission to execute arbitrary external pull requests with repository secrets.

The static reference allows inline **styles** for Scalar's generated styles and
layout attributes. Scripts remain restricted to locally packaged assets; inline
scripts, external proxies and request execution are disabled. Contracts are built
from reviewed repository sources, not user-authored content. Removing the style
allowance requires a renderer-compatible replacement and a fresh rendering check.

The comparison creates a temporary detached worktree at the target SHA. It installs the
baseline's pinned Yarn and immutable lockfile and runs that revision's generator. Every
candidate document and every previously registered baseline document must exist. The first
revision to introduce the browser startup service or either private recovery listener can
compare against a baseline that predates its owning source. The report identifies each new
service. After comparison the tool removes the temporary worktree and retains the reports
under the requested output directory.

For pull requests the target is `pull_request.base.sha`, not a merge base or the
branch name. The workflow verifies all PRs, including drafts. Relevant pushes to
`main` or `develop` use the event's previous commit; if the branch was just created,
`push.created` selects fetched `origin/develop` instead. Missing or malformed
baselines fail validation. A manual run requires an explicit commit SHA.

Feature branches use PR verification, local commands or manual dispatch rather
than duplicate push and PR runs. Baseline selection does not query GitHub for open
PRs and needs no pull-request API permission.

The workflow keeps selection and comparison in separate steps. `Choose commit for compatibility check`
validates the chosen SHA before writing the `sha` step output. The comparison step passes that output
unchanged to `compare.ts`; it does not choose another target. No API comparison runs inside the
selection step.

Run the production YAML selection step's regression tests alongside the real checker tests:

```sh
node --import tsx --test scripts/openapi/workflow.test.ts scripts/openapi/compare.test.ts
```

The workflow tests execute the actual Bash from the YAML with controlled Git responses.
They cover PR/manual events, existing and newly created branch pushes, missing or malformed
baselines, failed Git lookups and the SHA output handoff. Logged commands use explicitly selected
Bash with `pipefail`, so `tee` preserves diagnostics without hiding command failures. Regression
tests inject failures into each logged step and check its exit status and saved log. They also verify the workflow triggers
avoid duplicate feature-branch push and PR runs. No test contacts GitHub.

## Initial adoption

Commit `3f464cde85d78644f90412a0726999393b468183` is approved to omit
`scripts/openapi/generate.ts`: it predates this contract system. Comparing against
that exact commit records initial adoption after candidate validation. This target includes
the realtime authentication/CSRF fix (#2968) and bodyless account DELETE migration (#2969),
including its TOTP persistence fix and reviewed SDK test import, and the persisted one-off task
resume fix (#2967), and unlimited durable Run defaults (#2957). It also includes the earlier
durable Runs/workspaces and Muse Wonder/startup updates. If develop advances again before initial
adoption, review that exact revision and update the pin explicitly. Every other missing generator
is an error. There is no general skip-baseline flag.

The first promotion to main in PR #2972 also permits the exact main baseline
`6c549cc5c80b431d8bde84bdadd09dd9570d6be5` (merge of #2919). Its tree predates
`scripts/openapi/generate.ts`; the generator arrived on develop in `269752fad`.
The candidate must still generate and validate all registered contracts before adoption.
This records first-adoption evidence, not a successful compatibility comparison
against an old generated contract. No ignore files are permitted during adoption.
Once main contains the generator, its own locked dependencies and exact contract
generation are used normally. Any other missing-generator baseline still fails.

A previously reviewed exception may become unnecessary after its API change reaches develop, while main still
awaits initial adoption. Retire that exception after checking the current develop contract
and delete its file if no entries remain. Do not relax the adoption guard or change the
comparison target to accommodate a retired exception.

## Reviewed breaking changes

Compatibility checks fail on error-level breaking changes by default. There are no ignore files
checked in initially. For an intentional break, first review the unfiltered finding and document the
reason, affected clients, migration and rollout in the pull request and release documentation.

Use oasdiff's native `--err-ignore` format; do not add a custom JSON policy. Create only the owning
service's file under `scripts/openapi/ignores/`:

| Document | Optional ignore file |
| --- | --- |
| Backend | `openapi.txt` |
| Voice-media worker | `voice-media-worker.txt` |
| Shared worker health | `worker-health.txt` |
| FCM preflight | `fcm-preflight.txt` |
| MCP gateway | `mcp-gateway.txt` |
| CLI loopback | `cli-loopback.txt` |

Each line contains the exact HTTP method, path and finding description. For example, an approved
removal could have this line in `scripts/openapi/ignores/openapi.txt`:

```text
GET /items api path removed without deprecation
```

This is an illustrative entry, not an approved GAIA change. Use the actual finding text from
`<service>.breaking-unfiltered.json`. Keep entries specific to the reviewed operation and finding;
do not use a blanket ignore for a service. The checker passes each optional file directly to
`oasdiff breaking --err-ignore` for that service only. Without the file it runs the normal check.
See [oasdiff's native ignore format](https://github.com/oasdiff/oasdiff/blob/v1.34.1/docs/BREAKING-CHANGES.md#ignoring-specific-breaking-changes).

Review the ignore-file diff alongside the API change. These files do not verify reviewer approval,
expire entries or reject stale entries automatically. Remove each entry in a follow-up once the
target branch contains the change; delete the file when empty. Prefer compatible evolution and
deprecation over exceptions. Initial adoption cannot introduce ignore files because it has no
baseline findings to review.

The checker preserves both unfiltered and effective JSON reports, plus checker diagnostics, under
the evidence directory. Native ignore-file read errors fail the check. Neither a listed finding nor
an ordinary GitHub approval disables other compatibility checks.

## Existing SDK finding

The caller inventory checks statically declared SDK methods and parameterized
paths, including compatibility aliases. It does not establish response typing:
`AssistantsClient.getAssistant()` currently returns the server's `{ assistant }`
envelope while its TypeScript declaration promises `Assistant`. The OpenAPI
contract follows the actual controller; a client correction needs a separate
compatibility decision and caller regression test.
