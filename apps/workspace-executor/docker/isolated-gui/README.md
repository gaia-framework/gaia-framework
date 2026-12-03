# Private graphical workload component

This optional image exercises the protected workload's X11 actions. It does not
replace either existing Docker executor image, and machine profiles still refuse
GUI admission while the complete authenticated Run journey is under development.

The workload starts its own Xvfb display with a private, mode-0600 authority file
inside a mode-0700 session directory on a separate private tmpfs mount. The fixed
`/run/gaia-display` mount must be owned by the workload UID, mode 0700, unaliased and
actually tmpfs. A missing mount, OS-disk fallback or shared public directory fails
before display startup. X11 requires its cookie and does not listen
on TCP. No VNC server, published display port, host display, Docker socket or
management credentials are required. Screenshots and input use the existing
workspace/generation-bound Unix action transport; the trusted supervisor retains
the authenticated runner connection and protected command receipts.

The image runs as UID 1000 with a read-only root, separate PID/network namespaces,
no capabilities and no network. Its launcher must supply only the declared
workspace file mount, generation socket mount and bounded writable temporary
filesystem. A missing graphical dependency fails startup before action readiness.
The private display tmpfs is mounted only into the workload at `/run/gaia-display`
with `rw,nosuid,nodev,noexec,uid=1000,gid=1000,mode=0700,size=1m`; it is separate from
the generation action socket and protected supervisor state.
Display loss drains the action endpoint and fails the workload; it never retries
an uncertain command or silently creates another display.

Build from the repository root:

```sh
docker build -f apps/workspace-executor/docker/isolated-gui/Dockerfile -t gaia-private-gui:local .
```

`PrivateX11Display.acceptance.test.ts` is an opt-in suite intended only for a
disposable workload container. It owns display `:99`, `/workspace` and the private
action socket. Set `GAIA_RUN_PRIVATE_X11_ACCEPTANCE=true` and run that compiled
file through `node --test`. The dedicated component workflow builds both optional
images without publishing, runs all four actual GUI checks with no skips, and
captures logs, image identities and original screenshot/input bytes before cleanup.
Failed CI resources last only as long as the ephemeral runner; captured artifacts
are retained for 14 days. Local failed qualification containers and files remain
retained separately under their original attempt identities.

Local Docker and Ubuntu VM component checks cover cookie rejection, TCP refusal,
display collision/loss, real pointer/text/screenshot actions and normal shutdown.
Separate checks exercise headless shutdown and stopping during display startup.
These display results do not qualify a production GUI Computer, managed Git,
outbound network access, live model operation or long duration.

## Private browser component

The optional image also contains Firefox ESR. `GAIA_WORKLOAD_BROWSER=true` requires
`GAIA_WORKLOAD_GUI=true`; both remain off by default. The production machine
launcher does not enable either capability yet. Existing Docker/VNC images and
their setup remain unchanged.

The browser uses only the fixed `/workspace-home/.gaia-browser` profile. Its home
and profile must be canonical, workload-owned directories with mode 0700. Supply
the workspace's retained home mount, separately from files, the generation action
socket and protected supervisor state. No management or cloud credentials enter
the browser. Browser arguments expose neither a remote debugging service nor a
display server, and include no sandbox-disabling option.

An image-owned Firefox startup policy prevents automatic restoration of old pages
while preserving site storage. Normal startup opens a private readiness document.
Its one-use HTTP acknowledgement binds only to loopback inside the workload and
closes before the action endpoint becomes ready. It cannot proxy requests or
serve files. A mapped X11 window alone does not prove that browser content is ready.
The policy uses Mozilla's [Homepage](https://firefox-admin-docs.mozilla.org/reference/policies/homepage/)
and [Preferences](https://firefox-admin-docs.mozilla.org/reference/policies/preferences/)
contracts. It does not weaken TLS or browser sandbox settings.

Shutdown first drains actions, then requests application quit through the owned
browser window so pending site databases can flush. It verifies process-group
exit before stopping the display. Forced termination fails normal shutdown;
unexpected browser loss drains the workload without a browser restart or profile
reset. This is not a backup/restore or host-loss guarantee.

`PrivateFirefoxBrowser.acceptance.test.ts` exercises four real cases with a fresh
private home: shared/aliased storage refusal, original typed/screenshot bytes and
site-state retention across browser restart, unexpected loss without replay, and
normal packaged entrypoint shutdown. It uses only an isolated loopback test site
with container networking disabled. The component workflow runs these four checks
in addition to the four display checks and captures original evidence before
successful owned cleanup. Failed local attempts retain their resources.

Native Ubuntu and local Docker component evidence does not enable production
machine GUI/Run/browser admission. The tested browser's user-namespace probe reports
`EPERM` under the container restrictions; complete browser sandbox and hosted
isolation qualification remain open. Managed Git, safe egress, normal installed
upgrades, provider duration and live-model journeys remain separate gates.
