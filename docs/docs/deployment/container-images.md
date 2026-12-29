---
title: Container images
---

# Container images

All thirteen images build for `linux/amd64` and `linux/arm64`. Each version tag resolves to the same image index on `ghcr.io/gaia-framework/<image>` and `docker.io/gaiaframework/<image>`. Docker selects the matching Linux image automatically, including ARM64 on Apple silicon. Pin the index digest from the [Framework release](https://github.com/gaia-framework/gaia-framework/releases) `containers.json` to use one reference across both architectures.

Previously published tags keep their original platforms. Check a specific version with `docker buildx imagetools inspect ghcr.io/gaia-framework/backend:<version>`. The `unknown/unknown` entries are build attestations.

```sh
# Set VERSION to the verified release number without the leading v.
docker pull "ghcr.io/gaia-framework/backend:${VERSION:?Set VERSION to a release tag}"
docker pull "docker.io/gaiaframework/backend:${VERSION:?Set VERSION to a release tag}"
```

Pin a deployment by using a full reference such as `ghcr.io/gaia-framework/backend@sha256:<digest-from-containers.json>`. Stable releases can advance `latest`. A beta uses its exact tag, such as `1.1.0-beta.2`. Application npm packages have independent versions. See [release channels](./versioning.md).

## Applications and workspaces

| Image | What to run it for |
| --- | --- |
| `base` | Build a GAIA backend of your own. The Debian-based image supplies Node.js, Deno, Chromium, FFmpeg and yt-dlp. Add your own compiled app, production dependencies, configuration and startup command. |
| `backend` | Run the stock HTTP API and workers. Supply persistent storage, authentication keys and configuration for the selected process roles. |
| `frontend` | Serve the chat web client. Configure the public origin and the proxy upstream for your backend. |
| `code-frontend` | Serve the standalone GAIA Code workbench on port `8080`. Set `CODE_API_ORIGIN` to a trusted backend origin. Only the Code API is proxied. |
| `admin-frontend` | Serve the separate administration UI for authorized operators. Configure its backend and sign-in methods. |
| `voice-media` | Run the dedicated realtime media worker when the deployment enables that topology. Configure the worker's service credentials, storage and network route to the backend. |
| `gaia-workspace-executor` | Run the workspace executor for a compatible execution profile. Configure its callbacks and workspace lifecycle in the backend. |
| `gaia-workspace-executor-gui` | Run the graphical workspace executor for a compatible GUI profile. It needs the profile's display, input and delivery configuration. |

To run a complete installation, use the [single-host Compose recipe](./self-hosted.md) or [backend Helm chart](./kubernetes.md). Both handle service dependencies, secrets and volumes. For an application-owned backend, start with the [example application](https://github.com/gaia-framework/gaia-example-app) and [container configuration](./overriding-containers.md). See [realtime media](../using-gaia/realtime-media.mdx) for voice and [workspace execution](../core-concepts/workflow-runs.md) for executor configuration.

### Pair GAIA Code

1. On the backend that serves Code, set `GAIA_CODE_CONFIG` to the absolute path of a private configuration file with approved repositories. Mount that file inside the backend container. See the [server configuration guide](https://github.com/gaia-framework/gaia-framework/blob/develop/docs/proposals/gaia-code-local.md).
2. Set `VITE_GAIA_CODE_PREVIEW=true` on `frontend`. This shows **Code → Pair GAIA Code** in Assistant. The backend checks who can pair.
3. Set `CODE_API_ORIGIN` on `code-frontend` to the trusted backend origin without `/api/v1`. Expose the workbench through HTTPS. Enter the one-time code from Assistant in the workbench.

For optional popup pairing, set `VITE_GAIA_CODE_ORIGIN` on Assistant to the public workbench origin and `CODE_ASSISTANT_ORIGIN` on the workbench to the public Assistant origin. Use exact origins without paths or queries. Restart the affected containers and reload the pages after configuration changes.

## Execution runtimes

| Image | Role |
| --- | --- |
| `node-runtime` | Executes JavaScript for the built-in `node` one-shot runtime. |
| `jupyter-runtime` | Supplies the Python scientific and media stack for the built-in `python` one-shot runtime. |
| `ubuntu-runtime` | Executes shell scripts for the built-in `ubuntu` one-shot runtime. |
| `python-runtime` | Supplemental standalone Python environment for consumers that need the Python runner. |
| `dotnet-runtime` | Supplemental .NET environment for consumers running .NET workloads. |

For Docker execution, set `RUNTIME_EXECUTOR_DOCKER_NODE_IMAGE`, `RUNTIME_EXECUTOR_DOCKER_PYTHON_IMAGE` and `RUNTIME_EXECUTOR_DOCKER_UBUNTU_IMAGE` to the Node, **Jupyter** and Ubuntu images respectively. The backend launches a fresh container for each invocation. The [runtime guide](../core-concepts/runtimes.md) covers isolation, output files, readiness checks and Azure Container Instances.

## Host agents and firmware

The [local agent](../using-gaia/local-agent.mdx) runs on the machine whose files or desktop GAIA should operate. The standalone host in `apps/local-agent` uses the reusable `@gaia-framework/local-agent` package. For a board or Raspberry Pi, enroll a device and install its [device runtime](../using-gaia/device-runtimes.mdx). The [embedded firmware kit](https://github.com/gaia-framework/gaia-framework/tree/main/firmware/gaia-embedded-device-kit) and [GAIA Device Runtimes](https://github.com/gaia-framework/gaia-device-runtimes) provide the board and host components.
