# Workspace Executor GUI image

GAIA launches two containers from the same pinned GUI image. The workload runs
Xvfb on `DISPLAY=:99`, XFCE, D-Bus and the action service under supervisord.
The trusted supervisor connects to the display through a read-only mount of the
per-run X11 socket directory. It runs x11vnc under a separate unprivileged
account with a temporary viewer password. The workload never receives that password.

Build from the **monorepo root**:

```sh
docker build -f apps/workspace-executor/docker/gui/Dockerfile -t gaia-workspace-executor-gui:local .
```

Launch through the backend Workspace service. Configure the full API root and
a WebSocket URL reachable from the supervisor container. GAIA supplies callback
credentials and the viewer password exclusively to that supervisor.

GAIA maps container port 5900 to a dynamically assigned port on the Docker host's
loopback address. Connect a VNC viewer on that host to `127.0.0.1` using the port
and temporary password for the Run. For remote access, forward the port over SSH.
For example, replace `HOST_PORT` with the assigned port in
`ssh -N -L 5901:127.0.0.1:HOST_PORT user@docker-host` and connect your viewer to
local TCP port 5901.

If a private network requires direct access, set `WORKSPACE_EXECUTOR_VNC_BIND_ADDRESS`
on the backend (or `workspace-executor.vncBindAddress` in YAML) to the Docker host's
private IP before starting a new container. Restrict access to trusted viewers.
VNC passwords do not encrypt the connection. Never commit Run tokens or VNC passwords.

The desktop runs as `myuser` in the workload. Desktop commands retain access to
passwordless sudo in that disposable container. Keep host files, credentials,
private workspace state and the Docker socket out of the workload. GUI acceptance requires a
live display; a Docker build alone does not verify clicks, typing or screenshots.

For runtime configuration, actions, artifact publication and validation commands, see
the [Workspace Executor README](../../README.md).
