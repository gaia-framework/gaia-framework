# GAIA Local Agent App

To use existing tabs in GAIA Code, [install from the Chrome Web Store](docs/chrome.md#install-from-the-chrome-web-store) or [load the extension from source](docs/chrome.md#install-a-development-build). Both paths use a [native bridge](docs/chrome.md#configure-the-server-and-desktop) on the computer running Chrome. A [private task browser](../code-frontend/docs/task-browser.md#pick-a-destination) works without this extension.

This private workspace builds the standalone host for the shared [local-agent runtime](../../packages/local-agent). Use it on the machine you intend GAIA to operate. The [Windows app](https://github.com/gaia-framework/gaia-windows) can supervise its packaged executable. Use the published `@gaia-framework/local-agent` library when writing your own host, or the user CLI’s `gaia agent start` command for an interactive session. See [local agent setup and session management](../../docs/docs/using-gaia/local-agent.mdx).

## Desktop installation

- [Windows MSI](installers/windows/README.md) covers packaging and installer checks.
- [macOS package](installers/macos/README.md) covers the installer and disposable Mac rehearsal.
- [Linux packages](installers/linux/README.md) covers DEB, RPM, Alpine APK and the optional systemd user service.
- [Windows and macOS updates](installers/UPDATE.md) describes verification and rollback.
- [Approve a folder of local repositories](docs/code-folders.md) covers discovery, explicit approval, rescanning and revocation.

## Running from source

From the repository root, build the runtime dependencies and start the host with an existing session:

```sh
yarn build:local-agent
yarn workspace @gaia-framework/local-agent-app start --session-id <session-id>
```

Authentication for desktop/app-host launches can be supplied with `LOCAL_AGENT_API_ACCESS_TOKEN`. The older `API_KEY` environment fallback still works for CLI-style and automation scenarios, but desktop hosts should prefer the local-agent-specific name so the environment contract is clear.

Headless/custom device hosts can supply a connected-device key with `LOCAL_AGENT_DEVICE_KEY` or `--device-key`. Device keys use the format `gdk_<publicPrefix>_<randomSecret>`, are issued through connected-device enrollment, and can only create/verify local-agent sessions for their own device. They are not normal user bearer tokens.

Resident session creation and reconnect:

```bash
LOCAL_AGENT_API_ACCESS_TOKEN=<access-token> yarn workspace @gaia-framework/local-agent-app start --auto-session --reconnect
```

`--auto-session` creates a pending local-agent session through the backend before connecting. `--reconnect` keeps the actuator resident across recoverable WebSocket/backend/network drops by creating fresh sessions under the same connected-device id. Explicit `--session-id` remains supported for AI-created/manual sessions and does not silently create unrelated sessions.

Environment equivalents:

```text
LOCAL_AGENT_AUTO_SESSION=true
LOCAL_AGENT_RECONNECT=true
LOCAL_AGENT_DEVICE_KEY=gdk_<publicPrefix>_<randomSecret>
```

Stable connected-device identity can be supplied by a host with `--device-id <id>` or `LOCAL_AGENT_DEVICE_ID=<id>`. Desktop hosts should persist the `local_agent_device_registered` id in their own user-local settings and pass it back on later starts. That keeps the packaged actuator stateless and lets each host decide where local mutable state belongs.

## Single Executable Build

The app can optionally be packaged as a Node single executable application (SEA):

```bash
yarn workspace @gaia-framework/local-agent-app sea:build
```

Outputs:

- Windows: `apps/local-agent/dist/sea/gaia-local-agent.exe`
- macOS/Linux: `apps/local-agent/dist/sea/gaia-local-agent`

For side-by-side builds, append `--output-dir <absolute-path>` to the command.
Choose a fresh directory under `apps/local-agent/dist/`, the repository's
`artifacts/` directory, or the system temporary directory (including `/tmp` on
macOS). Use an absolute local path without `.` or `..` components. The parent
must already exist and resolve inside an approved staging directory.

For an external release drive, set `GAIA_SEA_OUTPUT_ROOT` in the trusted build
environment to an existing, dedicated staging directory. For example, set it
to `D:\Releases\GAIA` on Windows or `/srv/releases/gaia` on Linux. Pass a fresh
child path under that directory to `--output-dir`. A filesystem root cannot
authorize a whole drive.

The build refuses to reuse a custom directory, so rebuilding cannot replace a
signed binary there. The default build refreshes only generated SEA files
in `dist/sea`. Keep signed releases elsewhere.

The executable is a packaging artifact for desktop installers and service hosts. It should not replace the normal TypeScript build or workspace package flow.

## How `scripts/build-sea.ts` Works

The SEA builder performs these packaging steps:

1. Bundle `src/index.ts` with `esbuild` into `local-agent.bundle.cjs` in a private staging directory.
2. Check whether the active Node runtime supports `node --build-sea`.
3. If `--build-sea` is available, ask Node to generate the executable directly.
4. If `--build-sea` is not available, use the Node 24 compatible fallback:
   - generate a SEA preparation blob with `node --experimental-sea-config`
   - copy the current Node executable
   - best-effort remove the copied binary signature with `signtool` or `codesign`
   - inject the blob with `postject`
5. Copy the generated files to the output directory and remove the temporary staging directory.
6. Leave final signing to release CI before bundling the executable with a desktop installer.

The script uses erasable TypeScript and runs directly under Node 24 with ESM imports and top-level `await`, without a separate compilation step.

## CommonJS Bundle Format

The package source remains ESM through `"type": "module"` in `package.json`. The SEA bundle is intentionally emitted as CommonJS:

```json
{
  "mainFormat": "commonjs"
}
```

That setting only applies to the generated `local-agent.bundle.cjs` file embedded into the executable. It is safe for this app because `esbuild` bundles the ESM TypeScript entrypoint and workspace dependencies into a single CommonJS artifact. This is the most conservative SEA format for Node 24 compatibility and avoids relying on ESM loader behavior inside the injected executable.

## Desktop Packaging

For the WinUI desktop app, the installer should include the signed SEA executable as an install-time dependency, for example:

```text
<install-root>/Agents/gaia-local-agent.exe
```

The desktop app should launch that executable as a child process or service helper. Mutable local-agent state, such as device identity, should live under the user's app data directory, not beside the packaged executable.

The desktop host should pass the user's short-lived desktop access token through `LOCAL_AGENT_API_ACCESS_TOKEN`, not as a command-line argument. Command-line arguments can be inspected by other local processes more easily than a child-process environment block.

Desktop hosts that own auth refresh, such as WinUI, may supervise helper restarts themselves. In that setup the desktop app refreshes the user token, creates a fresh local-agent session, and restarts the helper with the same stored device id after recoverable drops. The helper still reports structured lifecycle events through `--lifecycle-events`.

## Release Artifact Workflow

For development, open the [Local Agent Artifact workflow](https://github.com/gaia-framework/gaia-framework/actions/workflows/local-agent-artifact.yml), select a successful branch build, and download `gaia-local-agent-win-x64` under **Artifacts**. Relevant pushes to `main` and `develop` build this unsigned development ZIP. Maintainers can also select **Run workflow** and choose a branch. Branch builds require no signing credentials.

For installation, choose the [Framework release](https://github.com/gaia-framework/gaia-framework/releases) matching the server. Look for the platform's `gaia-local-agent-vX.Y.Z-PLATFORM-SHA256SUMS.txt` alongside the downloads. Verify the file and publisher before running it.

| Platform | Download |
| --- | --- |
| [Windows x64](installers/windows/README.md#framework-release-downloads) | Signed MSI for the tray, or the ZIP for the standalone executable |
| [macOS 14+](installers/macos/README.md#install-a-stable-release) | Signed, notarized PKG for Apple silicon or Intel |
| [Linux](installers/linux/README.md#verified-release-downloads) | DEB, RPM or Alpine APK for x86-64 or ARM64 with GitHub provenance |

The [Local Agent installers workflow](../../.github/workflows/local-agent-installers.yml) rehearses packaging on relevant PRs. The [release guide](../../docs/docs/deployment/versioning.md#local-agent-installers) covers signing configuration, retries and verification. If a release lacks a download, developers can [build the executable locally](#single-executable-build) from its tag. The WinUI app can load `apps/local-agent/dist/sea/gaia-local-agent.exe` from its ignored artifact folder.

### SEA script typecheck

`build-sea.ts` runs with Node 24 native type stripping after dependencies are installed. It keeps the
CommonJS SEA bundle and executable output names unchanged. Check the operational source without
packaging or injecting a binary:

```sh
yarn node node_modules/typescript/bin/tsc -p apps/local-agent/scripts/tsconfig.json
```


### Optional Code debugger

Use `--allow-debug` only when creating a grant for an approved repository.
Set `interactive` and `shell` on the matching Code target. Install Docker
and the [selected adapter images](../workspace-executor/docker/debug/README.md)
on this machine. Restart the Agent with the image IDs in its environment.
The debugger runs in a temporary copy of the signed worktree. It cannot
open a general host shell. `--deny-shell` disables both checks and debugging.
To remove access, revoke the grant and issue a new one without the flag.
