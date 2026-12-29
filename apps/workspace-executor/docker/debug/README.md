# Optional GAIA Code debuggers

Personal Assistant and the standard workspace executor need none of these layers. Build only the profiles wanted on a trusted Code host or Local Agent. Install each image on that host and set its immutable ID in the environment of the process that runs Docker. A remote worker never needs a debugger image.

## Guest source and runtime

Run `yarn workspace @gaia-framework/workspace-executor test:debug` from the repository root after installing the workspace dependencies. This checks the TypeScript sources and runs the browser and .NET helper tests without Docker.

The guest sources use TypeScript modules. BuildKit runs a pinned esbuild during image construction to create the Node entrypoints that the debugger launches. The script target supplies `/opt/web/transpile.cjs`. The web target adds `/opt/web/browser.cjs`. The independent .NET target supplies `/opt/compile.cjs`. These paths are a runtime contract. Rebuild and repin the affected image after changing its sources.

## Build on Linux containers

Start with the pinned standard executor specified in your Code configuration. Run these commands from the repository root in a POSIX shell. The first command builds the Python and Node base required by the script and browser targets. The native, JVM and .NET images build independently.

```sh
root=apps/workspace-executor/docker/debug
docker build --build-arg EXECUTOR="$PINNED_EXECUTOR" -t gaia-debug:base "$root"
docker build --build-arg BASE=gaia-debug:base --target script -t gaia-debug:script "$root/web"
docker build --build-arg BASE=gaia-debug:base -t gaia-debug:web "$root/web"
docker build -t gaia-debug:dotnet "$root/dotnet"
docker build -t gaia-debug:native "$root/native"
docker build -t gaia-debug:jvm "$root/jvm"
```

Set only the variables for the profiles you intend to offer. The web image already includes the TypeScript tooling. The optional script target leaves out the browser engine. An explicit TypeScript setting takes precedence.

```sh
image_id() { docker image inspect "$1" --format '{{.Id}}'; }
export GAIA_CODE_DEBUG_IMAGE="$(image_id gaia-debug:base)"
export GAIA_CODE_DEBUG_TYPESCRIPT_IMAGE="$(image_id gaia-debug:script)"
export GAIA_CODE_DEBUG_WEB_IMAGE="$(image_id gaia-debug:web)"
export GAIA_CODE_DEBUG_DOTNET_IMAGE="$(image_id gaia-debug:dotnet)"
export GAIA_CODE_DEBUG_NATIVE_IMAGE="$(image_id gaia-debug:native)"
export GAIA_CODE_DEBUG_JVM_IMAGE="$(image_id gaia-debug:jvm)"
```

After updating an image, retain the previous digest until active sessions drain. Refresh the environment and restart the owning process. Launch uses `--pull=never`. A missing or invalid digest prevents launch. For a registry deployment use a locally provisioned `repository@sha256:...` reference. Node and Python can be configured separately using `GAIA_CODE_DEBUG_NODE_IMAGE` and `GAIA_CODE_DEBUG_PYTHON_IMAGE`.

## Choose a profile

| Profile | Entry point | Test and runtime boundaries |
| --- | --- | --- |
| Node.js | JS, MJS or CJS | Microsoft js-debug, source maps, Node test runner in the same process |
| Python | Python file | debugpy, unittest |
| TypeScript | TS, TSX, CTS or MTS | TypeScript emits source maps into a disposable directory. Test mode uses the Node test runner. |
| Chromium | HTML, JS, TS, JSX or TSX | HTML with Vite or a standalone script or React component with esbuild. The adapter maps source locations and controls a sandboxed Chromium page over a private pipe. |
| .NET | C# file, executable project or compatible DLL | NetCoreDbg on Linux x64. Debug or Release. Use standalone MSTest or an executable Microsoft.Testing.Platform project for tests. A library needs a referencing executable. ASP.NET Core servers listen only inside the guest. Optimized code can omit variables and merge lines. |
| Go | Go file | Delve, single-file build or test binary |
| C and C++ | C, CPP, CC or CXX file | Clang and LLDB DAP, single translation unit |
| Rust | Rust file | rustc and LLDB DAP, executable or test harness |
| Java | Java main class | Microsoft Java Debug Core and JDI. Match the package directory to the class name relative to the repository root. |

For a multi-project .NET repository, select the executable project as the launch path. In the web client use **Find projects** and choose the project, then enter the path to the referenced source under **Initial breakpoint file** and supply a line. Both paths are relative to the repository root. The launch project and breakpoint file can be different. The project integration test exercises this flow with an ASP.NET Core server and a class library.

Use preinstalled dependencies and an offline build. The pilot does not install project packages on the host. Java build systems, Cargo workspaces, arbitrary server commands, legacy VSTest attach and host device debugging require separate integrations. GAIA Code for Windows can independently debug an approved unpackaged x64 WinUI build on the desktop.

## Chromium isolation

Provision a browser-only profile on each machine running Docker for this task. Use an administrator-controlled path outside repositories, checkouts, upload directories and shared writable folders. The helper verifies a pinned upstream Moby default profile before adding the namespace operations and chroot Chromium needs. It never modifies Docker's global configuration. For offline provisioning, pass a local copy of the pinned Moby file as the second argument. Place this regular file in the destination directory, your home directory or the working directory. The helper refuses paths containing parent traversal and never overwrites an existing output.

```sh
node --import tsx apps/workspace-executor/docker/debug/web/profile.ts /absolute/path/gaia-chromium.json
export GAIA_CODE_DEBUG_BROWSER_SECCOMP=/absolute/path/gaia-chromium.json
```

For offline use, keep the pinned input under your home directory, the current working directory or the profile output directory. The helper reads a regular file and checks the exact upstream digest before creating the output.

The host checks the profile digest before launch. If no profile is specified Docker applies its default. A compatible host must support unprivileged user namespaces. Keep all Linux capabilities dropped, the read-only root, network isolation and no-new-privileges. The browser checks PID and network namespaces and Seccomp-BPF before loading application content. It terminates on failure. Rebuild the web image, update its digest and regenerate earlier static check recipes to pick up these protections. Remove any older browser images from the configured profiles once active sessions drain.

## Run an app in the side pane

The optional web guest serves both the debugger and interactive app previews.
Opening a document in Files does not start a guest. **Run app** uses a
saved revision in an isolated Chromium profile. It does not open a host
port. For existing installations, rebuild the web image from this directory,
update the immutable digest on the debugger host and restart the service
after active sessions drain. Set the image on the Local Agent as well if
that is where the checkout runs.

Clients can request `debugOnly: true` when opening a shell lease. A managed
host then avoids starting a spare terminal and copying the checkout twice.
Existing leases keep their original mode. A preview-only lease accepts
debugger requests, reads and close. To work in a terminal afterwards, end
the preview lease and open a regular shell. The usual access, checkout
revision, sequence, isolation, capacity, expiry and revocation checks apply.

Use the `browserInput` adapter feature and the live debugger snapshot's
`browserInput` flag to identify a compatible host and guest. When the
runtime is `browser` and the state is `running`, send a `click` in the
current viewport or use action `browserInput` with one operation.

When the adapter offers `browserViewport`, send the pane's measured CSS
`width` and `height` on start. Use integer values from 160 to 4096 on each
axis. The host scales large pairs proportionally within 8,388,608 pixels.
The actual live values are `debug.viewportWidth` and `debug.viewportHeight`.
Use them to map gestures from the visible image, excluding any letterbox
space. The encoded JPEG may be smaller than the layout. If a pinned guest
omits the dimensions, use 1280 × 720 and disable live resizing. Debounce
layout changes and wait for the latest frame before accepting clicks.
Authorized coding agents can use `workspace_debug_resize` to verify breakpoints
in a responsive layout.

| Operation | Arguments |
| --- | --- |
| `resize` | Integer `width` and `height` as on start. Leaves the existing page loaded. |
| `text` | `text` for the focused field, up to 1,024 UTF-16 code units per message, no control characters |
| `key` | `key` from the supported editing and navigation keys in BrowserInput.ts |
| `scroll` | Integer `x` and `y` in viewport pixels and signed `deltaX` and `deltaY` up to 1,200 pixels per axis |
| `back`, `forward`, `reload` | No arguments. History navigation stays on the app origin. |

Each gesture returns a fresh JPEG and a page text excerpt. Sequence requests
one at a time. If a response is lost, read the current lease and request
a new capture. Do not replay a gesture automatically. Closing the preview
discards guest state. Avoid real credentials and personal information in
test data, as the project controls the page and can log input.

### Recovering a browser view

Docker counts Linux threads against the guest PID limit. A high-core host
can hit that limit even on a small page. Browser previews and Chromium
checks reserve headroom for renderer changes with a limit of 384 tasks.
The web guest uses two raster threads, reuses the initial blank tab and
bounds the Go build worker to two logical processors. Other debugger
guests keep their original limit of 256. Rebuild the browser image and
update its digest on the host when changing the launch options.

The live project test checks the guest's `pids.events` counter on hosts
that provide it. A nonzero `max` means the kernel refused worker creation,
even if Chromium managed to return an image later.

An HTTP 503 can occur after Chromium has already changed the page. A managed
host or updated Local Agent can include a `reason` alongside the error.

| Reason | Client behavior |
| --- | --- |
| `browser_input_unconfirmed` | Hide the old picture. Check the page before deciding whether another action is needed. |
| `browser_capture_unavailable` | The picture was unavailable. Only request another picture. |
| `browser_disconnected` | The session closed. Check the lease before offering to reopen the app. |

If a reply is missing or the host provides no reason, assume the last action
may have completed. Discard queued gestures. Read the shell to reconcile its
sequence, then request `capture` with the current sequence. Accept new gestures
only after a fresh frame arrives. Closing, stopping and disconnecting must
remain available. Do not log typed text, screenshots, tokens or page content
when investigating an interruption.

If a resize takes more than 1.5 seconds to acknowledge, the host can
confirm the new size directly from a fresh frame. An old size cannot
confirm the resize. The host waits for the original acknowledgement and
checks again if necessary. This only works for a viewport change. A
picture cannot confirm whether a click, key press or submit succeeded.

The host retries a declined capture once after 100 ms. It never resends
input or retries an unconfirmed request. When a view cannot be recovered,
the host clears the last picture and text and rejects further gestures with
HTTP 409 until a successful capture. Clients must also handle a lost HTTP
reply after a successful capture, which the host cannot detect.

With the optional browser guest configured, run
`node --import tsx packages/backend-core/test/acceptance/code/debugger/debug-web-project.ts --authenticated --lost-reply`
to exercise a real counter in Chromium with a deliberately dropped tap reply
and a dropped picture. Both cases should require just one new capture.

For links and history actions, the guest allows up to 1.5 seconds for a
pending main-frame navigation before taking the picture. A slower page or
an app that fetches data after rendering may need **Refresh view**. Refresh
captures the current page without resubmitting the previous action.

Keep only the latest live frame in the client. On Stop, discard the JPEG
and page text even if the terminal stays open. Repeated variable expansions
share Chromium handles for the current pause. Resuming invalidates those
handles, and destroying a document removes its script mappings. To check
the guest bookkeeping without launching Docker, run
`yarn workspace @gaia-framework/workspace-executor test:debug` from the
repository root.

## Debug an existing web app

Choose Chromium, **Find web apps** and the HTML entry. The directory containing that file becomes the Vite root. Enter a repository-relative breakpoint file and executable line, for example `apps/site/src/App.tsx` line 12. A launch can also specify `path`, `breakpointPath` and `lines` through the client API. Breakpoints in a selected stack frame use that frame's source. Checking an HTML entry differs from launching an individual component, which uses a small React root.

The base image provides Vite and React. For other imports, build a dedicated derivative with reviewed, pinned dependencies under `/opt/web/node_modules`. Use an operator-owned `/opt/web/projects.json` for an alternate starting route, dependency prebundling or exact workspace imports. Each key is an entry file. Alias destinations are relative to the checkout. The configuration stays in the image. The launcher ignores repository Vite config, environment files and package scripts.

```json
{
  "apps/site/index.html": {
    "route": "/dashboard",
    "alias": { "@example/ui": "packages/ui/src/index.ts" },
    "include": ["react", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"]
  }
}
```

An application can also use an exact query such as `/api/count?page=1&size=10`.
Map this string to a fixed upstream path. The guest must supply the same
keys, values and order. There are no wildcards. Up to eight distinct
ASCII key/value pairs are supported without URL encoding. Never use secrets
in these selectors. Nothing from the query is appended to the upstream URL.

The guest never receives a host network connection. For a live read-only dependency, the operator can set `GAIA_CODE_DEBUG_BROWSER_ROUTES` to a JSON array on the debugger host. Each mapping must match the exact checkout revision and entry. Use only endpoints returning public or disposable data safe for any user with the same checkout, including the model if given debugging consent. A new revision requires a new mapping. For example, substitute the complete checkout tree ID below.

```json
[
  {
    "revision": "FULL_CHECKOUT_TREE_ID",
    "entry": "apps/site/index.html",
    "route": "/api/count",
    "url": "https://qa.example.org/count"
  }
]
```

Vite forwards a matching GET through the adapter to the host. The host requests only the fixed HTTPS endpoint or a loopback HTTP test service. No caller cookies, credentials, body, redirects or query strings are forwarded. The response must be JSON of at most 128 KiB. Each debugger launch allows 32 requests, up to four concurrent, with a four-second timeout. Unlisted API routes are denied. A route can include up to eight exact, distinct query selectors (for example `/api/count?page=1&size=10`). Query selectors never become upstream parameters. The URL remains fixed. Writes and general network access are disabled.

For a service that requires authentication, add this optional property to **one** trusted route, replacing every placeholder:

```json
{
  "bearer": {
    "name": "COUNT_QA",
    "sessionId": "EXACT_CODE_TASK_ID",
    "owner": "EXACT_TASK_OWNER_ID",
    "expiresAt": "REPLACE_WITH_SHORT_UTC_EXPIRY"
  }
}
```

Provide the scoped read-only credential through `GAIA_CODE_BROWSER_TOKEN_COUNT_QA` on the debugger host. Keep it out of the JSON, guest, repository and launch arguments. The managed backend supplies the owner and task from its authorized session. Launches without that scope cannot see the route. The host checks the expiry again on each read and rejects a direct token echo. Never point this at endpoints that echo headers, return private records or mutate state on GET. All response data is visible to the untrusted project. Restrict credentials and responses to synthetic QA data, prefer HTTPS, and revoke at the provider to end access immediately. Restart the executor after deployment configuration changes.

Run `node --import tsx packages/backend-core/test/acceptance/code/debugger/debug-web-project.ts --authenticated` from a configured checkout for the synthetic React service test. The test requires the pinned browser image and sandbox policy. It does not access a production account.

## Authorization and isolation

1. A managed target needs `interactive: true` and `shell: true`. Pair a dedicated Code client. Open **Terminal → Open or resume shell → Debugger**. Launch uses the reviewed Git tree even if you changed a file in the terminal. A new revision requires reopening the shell.
2. A Local Agent requires the same target flags plus the local grant option `--allow-debug`, shell execution permission, Docker and locally installed images. Its lease accepts only open, read, debug and close. There is no general host shell. The signed grant revision and worktree revision must both match.
3. Model access additionally needs `agentDebug: true` on a managed target. Review **Allow debugging for this turn** for each manual request. It allows program output, selected locals and browser text to reach the model. Treat these as sensitive. Never use a checkout with live credentials or private customer data. Before and after JPEGs stay on the Code review with their revision. The next prompt clears the previous pair. Side conversations, Assistant drafts, queued prompts and routines have no debugger approval.
4. Each launch uses a new unprivileged, read-only, networkless Docker container with temporary filesystems, process and memory restrictions and no host mounts or exposed ports. Manual sessions renew on successful authorized reads and input. Use `idleTimeoutSeconds` (currently 1800) to time visible keepalives. The guest exits on loss of its host pipe or after 90 seconds without the host heartbeat. Automated debugger runs have a separate five-minute deadline. Closing a client does not grant another client access. Use Stop or end the lease to release resources. Debug output does not satisfy project checks.

## Adapter integration and tests

The action executor package exports `./debug`. Its registry maps profile IDs to suffixes, execution images, modes, capabilities, build arguments and fixed launch settings. Clients use the returned descriptors. Protocol framing and connection handling live in `DapChannel`. `DebugSession` owns revision checks, capacity and cleanup. `Debugger` tracks verified points per source, frames, threads and scoped variable references. Watches traverse returned values, with no general expression evaluator. A restart recreates the checkout and reapplies requested breakpoints, exception settings and watches. Launch preferences remain local to the client.

With the libraries built, run the following tests from the repository root. The matrix covers configured profiles only. Pass profile IDs as arguments to require specific ones.

```sh
node --import tsx packages/backend-core/test/acceptance/code/debugger/debug-matrix.ts
node --import tsx packages/backend-core/test/acceptance/code/debugger/debug-project.ts
node --import tsx packages/backend-core/test/acceptance/code/debugger/debug-web-project.ts
node --import tsx packages/backend-core/test/acceptance/code/debugger/debug-web-project.ts --vanilla
node --import tsx packages/backend-core/test/acceptance/code/debugger/debug-adapters.ts
GAIA_CODE_TEST_LOCAL_DEBUG=1 node --import tsx --test packages/local-agent/src/runtime/CodeWorktree.test.ts
```

The project tests require the respective .NET or web image. The last two commands need the base image. The Local Agent test creates and removes a synthetic Git repository. Run only with Docker available.

### Debug an existing checkout

To run the GAIA Code workbench itself, add its React, Markdown, diff, editor and terminal dependencies to the optional browser image. The example `web/gaia-code/projects.json` supplies the workspace package alias and dependency list. Keep the browser seccomp profile configured as described above.

```sh
docker build --build-arg WEB=gaia-debug:web -t gaia-debug:workbench "$root/web/gaia-code"
GAIA_CODE_DEBUG_WEB_IMAGE="$(image_id gaia-debug:workbench)" node --import tsx packages/backend-core/test/acceptance/code/debugger/debug-workbench.ts
GAIA_CODE_TEST_LOCAL_BROWSER=1 node --import tsx --test packages/local-agent/src/runtime/CodeWorktree.test.ts
```

The first test reads committed sources at HEAD, starts the HTML entry and pauses in the Access component. It checks a local variable and a rendered frame. The second exercises both Python and a small browser project through a signed Local Agent grant. It requires the base and web images. Rebuild and pin a new image after adapter changes. Regenerate any previously saved static screenshot commands with the updated browser-check tool.
