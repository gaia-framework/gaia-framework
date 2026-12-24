# Optional GAIA Code debuggers

Personal Assistant and the standard workspace executor need none of these layers. Build only the profiles wanted on a trusted Code host or Local Agent. Install each image on that host and set its immutable ID in the environment of the process that runs Docker. A remote worker never needs a debugger image.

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
| Chromium | HTML, JS, TS, JSX or TSX | Bundled entry or default React component, guest-only development server, interactive JPEG preview and click input. The DAP bridge maps breakpoints through esbuild maps and controls Chromium over CDP. |
| .NET | C# file, executable project or compatible DLL | NetCoreDbg on Linux x64. Debug or Release. Use standalone MSTest or an executable Microsoft.Testing.Platform project for tests. A library needs a referencing executable. ASP.NET Core servers listen only inside the guest. Optimized code can omit variables and merge lines. |
| Go | Go file | Delve, single-file build or test binary |
| C and C++ | C, CPP, CC or CXX file | Clang and LLDB DAP, single translation unit |
| Rust | Rust file | rustc and LLDB DAP, executable or test harness |
| Java | Java main class | Microsoft Java Debug Core and JDI. Match the package directory to the class name relative to the repository root. |

For a multi-project .NET repository, select the executable project as the launch path. In the web client use **Find projects** and choose the project, then enter the path to the referenced source under **Initial breakpoint file** and supply a line. Both paths are relative to the repository root. The launch project and breakpoint file can be different. The project integration test exercises this flow with an ASP.NET Core server and a class library.

Use preinstalled dependencies and an offline build. This setup does not install packages from a project on the host. Java build systems, Cargo workspaces, external web services, arbitrary development server commands, legacy VSTest attach, GUI process attach and host device debugging require separate integrations. Chromium uses container isolation and launches with its own sandbox disabled. Use a dedicated execution environment for untrusted code. Keep debugger images off shared privileged hosts.

## Authorization and isolation

1. A managed target needs `interactive: true` and `shell: true`. Pair a dedicated Code client. Open **Terminal → Open or resume shell → Debugger**. Launch uses the reviewed Git tree even if you changed a file in the terminal. A new revision requires reopening the shell.
2. A Local Agent requires the same target flags plus the local grant option `--allow-debug`, shell execution permission, Docker and locally installed images. Its lease accepts only open, read, debug and close. There is no general host shell. The signed grant revision and worktree revision must both match.
3. Model access additionally needs `agentDebug: true` on a managed target. Review **Allow debugging for this turn** for each manual request. It allows program output, selected locals and browser text to reach the model. Treat these as sensitive. Never use a checkout with live credentials or private customer data. Before and after JPEGs stay on the Code review with their revision. The next prompt clears the previous pair. Side conversations, Assistant drafts, queued prompts and routines have no debugger approval.
4. Each launch uses a new unprivileged, read-only, networkless Docker container with temporary filesystems, process and memory restrictions and no host mounts or exposed ports. The disposable guest expires after five minutes. Closing a client does not grant another client access. Use Stop or end the lease to release resources. Debug output does not satisfy project checks.

## Adapter integration and tests

The action executor package exports `./debug`. Its registry maps profile IDs to suffixes, execution images, modes, capabilities, build arguments and fixed launch settings. Clients use the returned descriptors. Protocol framing and connection handling live in `DapChannel`. `DebugSession` owns revision checks, capacity and cleanup. `Debugger` tracks verified points per source, frames, threads and scoped variable references. Watches traverse returned values, with no general expression evaluator. A restart recreates the checkout and reapplies requested breakpoints, exception settings and watches. Launch preferences remain local to the client.

With the libraries built, run the following tests from the repository root. The matrix covers configured profiles only. Pass profile IDs as arguments to require specific ones.

```sh
node packages/backend-core/test/acceptance/code/debug-matrix.mjs
node packages/backend-core/test/acceptance/code/debug-project.mjs
node packages/backend-core/test/acceptance/code/debug-adapters.mjs
GAIA_CODE_TEST_LOCAL_DEBUG=1 node --import tsx --test packages/local-agent/src/runtime/CodeWorktree.test.ts
```

The project test needs the .NET image. The last two commands need the base image. The Local Agent test creates and removes a synthetic Git repository. Run only with Docker available.
