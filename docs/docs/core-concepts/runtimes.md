# One-Shot Runtimes

## Overview

`execute_runtime` runs one bounded script in a fresh Node, Python, or Ubuntu container. It is intended for calculation, transformation, and generation tasks that do not need a persistent repository. Multi-step development belongs in a Workspace Run.

```text
authenticated Run
  -> isolated one-shot container
  -> bounded stdout and stderr
  -> safe files from /mnt/data
  -> durable Media records
  -> container and staging cleanup
```

Docker disables container networking. On ACI, operators must restrict outbound
traffic on the delegated subnet. Bake runtime dependencies into the image.
GAIA does not retry runtime executions automatically because submitted code may
have side effects.

## Runtime Contract

Supported `runtimeType` values are `node`, `python`, and `ubuntu`. The tool returns an exit code, bounded text streams, and canonical output references:

```json
{
  "runtimeType": "python",
  "exitCode": 0,
  "stdout": "completed",
  "outputs": [
    {
      "type": "file",
      "mediaId": "...",
      "fileName": "results.zip",
      "mimeType": "application/zip",
      "fileSize": 2048
    }
  ]
}
```

Signed URLs are added only at client-delivery boundaries. They are never stored in Run or tool state.

## Output Publication

`/mnt/data` is the complete publication boundary. Every safe regular file intentionally written there is validated, registered in Media storage, attached to the tool result, and listed in the Media Library. Files elsewhere in the container are discarded.

GAIA rejects symbolic links, special files, traversal, excessive nesting, duplicate paths, active web content, executables, encrypted or malformed archives, archive traversal, Office macros, and decompression bombs. Supported formats are JPEG, PNG, WebP, GIF, AVIF, MP3, WAV, Ogg, AAC/M4A, MP4, WebM, QuickTime, PDF, UTF-8 text, Markdown, JSON, CSV, ZIP, DOCX, XLSX, and PPTX.

Object storage is required only when files are produced. Text-only execution can succeed with storage disabled; file publication fails closed with `content_storage_unavailable`.

## Docker Mode

Build the three local images from the repository root:

```powershell
docker build -t node-runtime:latest -f runtimes/node/Dockerfile runtimes/node
docker build -t jupyter-runtime:latest -f runtimes/jupyter/Dockerfile runtimes/jupyter
docker build -t ubuntu-runtime:latest -f runtimes/ubuntu/Dockerfile runtimes/ubuntu
```

Docker mode requires a standalone backend process with access to the Docker daemon. Readiness checks the daemon, each image, and a non-root bind-mount write probe. Each execution uses a unique private directory and container with a read-only root filesystem, no network, all capabilities dropped, `no-new-privileges`, resource limits, one read-only input-file mount, and one private `/mnt/data` mount.

Use digest-pinned image references for production. Local tags remain convenient for development.

### Python PDF library

The Python image includes `pypdf` with encryption support. New runtime scripts
should use its maintained namespace:

```python
from pypdf import PdfReader, PdfWriter

reader = PdfReader("/mnt/data/report.pdf")
text = reader.pages[0].extract_text()
```

Existing scripts or notebooks importing `PyPDF2` must change those imports to
`pypdf` before using the updated image. GAIA does not rewrite submitted code or
provide a legacy import alias. Common `PdfReader`, `PdfWriter`, `pages`,
`extract_text`, metadata and encryption flows are covered by the packaged-runtime
tests; callers using other APIs must check compatibility for their own scripts.

Run the offline image checks using the commands in
[`runtimes/jupyter/README.md`](https://github.com/gaia-framework/gaia-framework/blob/main/runtimes/jupyter/README.md).

## ACI Mode

The ACI images must start as UID and GID 10001 with only that group and zero inherited, permitted, effective, and ambient capabilities. GAIA checks the identity before starting the interpreter and uses `setpriv --no-new-privs`. Custom images need `/bin/sh`, `/usr/bin/id`, `/usr/bin/grep`, and `/usr/bin/setpriv`, as provided by the supplied images.

Set `RUNTIME_EXECUTOR_ACI_REGION` to the location of the delegated subnet. If omitted, the backend uses the final segment of the resource-group name as before.

ACI mode requires all three configured images and `RUNTIME_EXECUTOR_ACI_SUBNET_RESOURCE_ID`. The subnet must have an NSG or equivalent egress policy that permits required Azure Container Registry and Storage infrastructure while denying arbitrary internet access.

Each execution creates one private Azure File Share with separate `input`, `internal`, and `output` directories. GAIA uploads the script directly to that share, waits for the container to terminate, downloads output into private staging, publishes it through the same Media pipeline as Docker, and deletes the container group and share. Credentials and SAS URLs are never placed in the container command.

ACI is the supported runtime backend for distributed deployments. Filesystem object storage is not supported with ACI; use Azure Blob Storage.

### Startup latency

ACI provisions a new container group for each script. The termination wait uses
`runtimeExecutor.timeoutMs` after group provisioning, so total wall time can
exceed that setting. A short script can spend
more time waiting for placement and the image pull than executing Python. To
investigate a slow Run, compare the container's `Pulling`, `Pulled` and
`Started` events with its start and finish timestamps. Use a registry in the
same region as the delegated subnet.

For a single-host installation that needs quick interactive results, Docker can
start a fresh container from an image already on the host. On ACI, operators
running basic Python and PDF jobs can select the smaller
[`notebook-pdf` image](https://github.com/gaia-framework/gaia-framework/blob/main/runtimes/jupyter/README.md#choosing-an-image).
The default image provides the full scientific and media stack.

## Configuration

Choose the backend with `RUNTIME_EXECUTOR_MODE`. Choose Python packages when
building the image with `PYTHON_RUNTIME_PROFILE`. GAIA uses the configured image
for every Python call on that deployment.

| Backend | Where each call runs | Python image setting |
| --- | --- | --- |
| `docker` | Fresh container on the standalone backend's Docker host | `RUNTIME_EXECUTOR_DOCKER_PYTHON_IMAGE` |
| `aci` | Fresh private Azure container group, created on demand and deleted after the Run | `RUNTIME_EXECUTOR_ACI_PYTHON_IMAGE` |

GAIA provisions ACI groups only when an execution starts. Allow for a cold
start on each call. Azure meters each group's compute from the first image pull
until the group stops. Registry, networking and storage have separate charges.
See the [ACI billing FAQ](https://learn.microsoft.com/en-us/azure/container-instances/container-instances-faq#pricing).

Both accept the default `full` build or the opt-in `notebook-pdf` build. Supply
an image reference in these settings. For example, build locally with
`docker build --build-arg PYTHON_RUNTIME_PROFILE=notebook-pdf -t gaia-jupyter:pdf runtimes/jupyter`
and set `RUNTIME_EXECUTOR_DOCKER_PYTHON_IMAGE=gaia-jupyter:pdf`. For ACI, push
the image to the configured registry and use its digest.

ACI additionally needs the following operator configuration:

- Set `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`, `RUNTIME_EXECUTOR_ACI_REGION`
  and `RUNTIME_EXECUTOR_ACI_SUBNET_RESOURCE_ID`. The backend's Azure identity
  needs permission to create, inspect and delete the groups and join the delegated subnet.
- Configure all three `RUNTIME_EXECUTOR_ACI_*_IMAGE` references and supply
  `AZURE_ACR_LOGIN_SERVER`, `AZURE_ACR_USERNAME` and `AZURE_ACR_PASSWORD` for image pulls.
- Supply `AZURE_STORAGE_ACCOUNT_NAME` and `AZURE_STORAGE_ACCOUNT_KEY` for the
  per-run Azure Files mount. Enable Azure Blob Storage for published downloads
  with `BLOB_STORAGE_ENABLED=true`, `BLOB_STORAGE_PROVIDER=azure` and
  `BLOB_STORAGE_BUCKET_NAME`. Keep credentials in deployment secrets.

```yaml
runtimeExecutor:
  enabled: false
  mode: docker
  timeoutMs: 120000
  maxInputBytes: 1048576
  maxStdoutBytes: 1048576
  maxStderrBytes: 262144
  outputs:
    maxFiles: 20
    maxFileBytes: 26214400
    maxTotalBytes: 104857600
  docker:
    networkMode: none
    memoryMb: 1024
    cpus: 1
    pidsLimit: 256
    tmpfsMb: 256
    images:
      node: node-runtime:latest
      python: jupyter-runtime:latest
      ubuntu: ubuntu-runtime:latest
  aci:
    subnetResourceId: ""
    images:
      node: ""
      python: ""
      ubuntu: ""
```

The historical root `runtimeExecutorEnabled` and `runtimeExecutorMode` keys are accepted as compatibility aliases when nested values are absent. New configuration should use `runtimeExecutor.*`.

The tool capability must also be enabled under `tools.capabilities.runtimeExecutor.enabled`
and selected for the Run as `runtimeExecutor` or `execute_runtime`. Enabling the
execution backend alone does not make the tool available to a model.

The opt-in Docker journey in
`packages/backend-core/test/acceptance/runtimes/RuntimeDocker.acceptance.ts` verifies
authenticated Runs, all three runtime images and exact artifact downloads with a
disposable backend and deterministic provider. Setup lives in `runtimes/README.md`.
The supplemental standalone Python and .NET images are separate from these three
registered runtime types.

## Failure And Cleanup

Stable failures distinguish disabled or unavailable backends, invalid requests, cancellation, timeout, resource limits, unsafe outputs, output quotas, and unavailable storage. Provider, Docker, Azure, registry, command, filesystem, and object-storage details are not returned to users.

Cancelling a Run during ACI provisioning requests deletion of that Run's group
and private file share. Azure can still be processing those deletions after the
Run shows `cancelled`. After execution, files already published to Media remain
available through their Media records.

To verify cleanup, list the container groups in the configured resource group
and the active shares in the runtime storage account. With Azure Files soft
delete enabled, `az storage share-rm list --storage-account <account> --include-deleted`
also returns deleted shares during the account's retention period. Check the
`deleted` field to distinguish them from active shares.

On startup and during scheduled cleanup, GAIA reconciles stale Docker containers
and expired ACI groups and shares left after interrupted cleanup.
`/health/ready` reports readiness of the enabled runtime backend. `/health/live`
reports process liveness.
