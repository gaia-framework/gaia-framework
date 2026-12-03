# Runtime Docker acceptance

Run `RuntimeDocker.acceptance.ts` from the repository root after building the
backend and the three candidate runtime images. See `runtimes/README.md` for
commands and required environment variables.

The suite requires an explicit opt-in. It starts its own authenticated backend,
SQLite database, filesystem object store and random loopback port. Three real
HTTP-created Runs invoke `execute_runtime` through a deterministic provider and
the production tool coordinator. Each must produce bounded stdout and a file
whose bytes survive Media publication and signed download.

The process clears application configuration while preserving Docker's selected
daemon/context, home/config directories and transport credentials. Build candidate
images against that same daemon before running the suite. It never redirects
retained services.
It shuts down its backend and removes its private temporary state. Default test
discovery does not run it. Provider quality, ACI, Azure Blob Storage and arbitrary
user scripts remain outside this suite's evidence.
