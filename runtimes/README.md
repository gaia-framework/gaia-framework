# GAIA Runtime Images

These non-root images support the hardened one-shot `execute_runtime` tool.

| Image | Tool runtime |
|:--|:--|
| `node-runtime` | `node` |
| `jupyter-runtime` | `python` |
| `ubuntu-runtime` | `ubuntu` |

For a published GAIA release, use the digest for each runtime from that
release's `containers.json`. Set `RUNTIME_EXECUTOR_DOCKER_NODE_IMAGE`,
`RUNTIME_EXECUTOR_DOCKER_PYTHON_IMAGE`, and
`RUNTIME_EXECUTOR_DOCKER_UBUNTU_IMAGE` to the published Node, Jupyter and
Ubuntu references respectively. GHCR uses `ghcr.io/gaia-framework`. Docker
Hub uses `docker.io/gaiaframework` with the same digests.

Build from the repository root:

```powershell
docker build -t node-runtime:latest -f runtimes/node/Dockerfile runtimes/node
docker build -t jupyter-runtime:latest -f runtimes/jupyter/Dockerfile runtimes/jupyter
docker build -t ubuntu-runtime:latest -f runtimes/ubuntu/Dockerfile runtimes/ubuntu
```

GAIA starts a fresh container for each invocation. Docker mode uses a read-only root filesystem and script mount, private output mounts, disabled networking, and Docker resource limits. ACI mode creates a private container group and mounts a per-run Azure Files share. The launcher checks the image identity and capabilities, and the operator's subnet policy controls egress.

The default Jupyter image includes the scientific and media stack. The smaller `notebook-pdf` build supports basic Python notebooks and PDF tasks. Both work with Docker and ACI. See [Python image selection](jupyter/README.md#choosing-an-image).

Dependencies must be baked into the images because arbitrary runtime internet access is disabled. Use digest-pinned references outside local development.

The Node image supplies the Node standard library. It does not install npm
dependencies or use `isolated-vm`; Docker isolation is enforced by the executor.

## Supplemental images

`runtimes/python` provides a standalone Python 3.13 image with data analysis,
plotting, scikit-learn, HTML parsing and JupyterLab. Its direct dependencies are
pinned, including Pillow 13.0.0. It does not include the full media/NLP dependency
set from `jupyter-runtime` and is not the backend's default Python image.

`runtimes/dotnet` provides .NET 10 LTS. It no longer installs the unsupported .NET
Core 3.1, .NET 5 or .NET 6 SDKs. Projects that target those frameworks must migrate
or use a separately maintained image; they are not automatically retargeted. This
image is not a supported `execute_runtime` type, so do not configure it as the
Node, Python or Ubuntu image. It remains available for explicit custom execution.

Both supplemental images run as UID/GID 10001. Mount inputs read-only and use
explicit writable output/tmp directories. The .NET entry point creates a private
`XDG_RUNTIME_DIR` for named mutexes, keeping read-only home directories usable.
On a `noexec` temporary mount, build managed applications with `UseAppHost=false`
and invoke them through `dotnet` rather than a generated native launcher.

## Image checks

Build supplemental images from the repository root:

```sh
docker build -t gaia-python-runtime:check runtimes/python
docker build -t gaia-dotnet-runtime:check runtimes/dotnet
```

Run `python -m pip check` in each Python image. The existing `runtimes.yml`
workflow also runs the offline suites in `runtimes/python/tests`,
`runtimes/dotnet/tests` and `runtimes/jupyter/tests`. These verify retained
capabilities as non-root users with no network, a read-only root filesystem and
bounded resources. Node and Ubuntu have direct execution checks.

## Authenticated GAIA execution

The opt-in suite at
[`RuntimeDocker.acceptance.ts`](../packages/backend-core/test/acceptance/runtimes/RuntimeDocker.acceptance.ts)
starts a disposable backend, signs in, creates real Runs, and invokes the registered
`execute_runtime` tool through the normal coordinator. Each configured image must
execute code, publish an output through Media and return the exact bytes through
an authenticated media lookup and signed download.

After `yarn build:backend`, set these variables in a separate terminal:

```powershell
$env:GAIA_RUN_RUNTIME_DOCKER_ACCEPTANCE='true'
$env:GAIA_TEST_NODE_IMAGE='node-runtime:latest'
$env:GAIA_TEST_JUPYTER_IMAGE='jupyter-runtime:latest'
$env:GAIA_TEST_UBUNTU_IMAGE='ubuntu-runtime:latest'
node packages/backend-core/test/acceptance/runtimes/RuntimeDocker.acceptance.ts
```

The suite owns its temporary database, filesystem object store and random loopback
port. It uses a deterministic provider, makes no paid model calls and does not
redirect existing services. It does not qualify Azure Container Instances or cloud
storage. See the Jupyter README for its video libraries and advisory notes.

## Updating images

Base images use versioned tags and verified multi-platform digests. Dependabot can
propose tag/digest updates; capability checks must pass before publication. Direct
Python requirements are exact versions, while pip resolves their transitive ranges.
Record the resulting image digest for deployments rather than assuming a rebuild
will select identical transitive packages. Do not bypass a parent's declared range
to silence an advisory.
