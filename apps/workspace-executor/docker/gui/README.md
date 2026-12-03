# Workspace Executor GUI image

GUI-capable variant of the per-Run Workspace Executor. Supervisor starts Xvfb on
`DISPLAY=:99`, XFCE, D-Bus, x11vnc and the executor agent. The agent uses the X11
display backend; the image also supplies browsers and desktop development tooling.

Build from the **monorepo root**:

```sh
docker build -f apps/workspace-executor/docker/gui/Dockerfile -t gaia-workspace-executor-gui:local .
```

Launch it through backend Workspaces services so it receives `RUN_ID`, `RUN_TOKEN`,
`BACKEND_WS_URL`, `BACKEND_HTTP_URL`, `WORKSPACE_DIR` and a generated `VNC_PASSWORD`.
Launching only a desktop with a VNC password does not establish a valid GAIA Run.
Use the full callback API root and a WebSocket URL reachable from the container.

VNC listens on container port 5900. The backend tracks the assigned host port and
the temporary password for that Run. Keep viewer access on a private/protected
network; VNC authentication is not a substitute for transport encryption. Never
commit Run tokens or VNC passwords.

The desktop runs as `myuser`; Supervisor and the agent configuration currently use
root, and the image grants the desktop user passwordless sudo. Its security boundary
is the disposable container, not a restricted desktop-user account. Do not mount host
files, credentials or a Docker socket into this image. GUI acceptance requires a
live display; a Docker build alone does not verify clicks, typing or screenshots.

For runtime configuration, actions, artifact publication and validation commands, see
the [Workspace Executor README](../../README.md).
