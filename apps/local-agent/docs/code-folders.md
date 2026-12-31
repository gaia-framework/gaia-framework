# Approve a folder of local repositories

Use **Local Agent** when tasks should start from repositories already on a
trusted computer. This workflow creates an individual grant for each eligible
checkout in a folder. The parent folder is only a search boundary. The agent
does not watch it or grant access to future clones.

For individual repositories, different checks or explicit GitHub export
approval, use [individual grants](../../../docs/docs/using-gaia/gaia-code/server.md#work-on-a-repository-through-a-paired-local-agent)
in a different configuration file. A folder grant never enables GitHub
export, debugging, desktop control or unrestricted file access.

## Register from the desktop

Have the administrator [trust the device once](../../../docs/docs/using-gaia/gaia-code/server.md#trust-a-code-device-once)
in the server’s private `GAIA_CODE_CONFIG`. The top-level `folderDevices`
entry must match the GAIA user ID and the durable Local Agent device ID.
The server assigns the host label and repository group. Check the group
before proceeding because the same owner can coordinate work across its
repositories. A Code client pairing alone does not enable registration.

Use a trusted server and a dedicated device key. Enter the key only on
the computer. Install Git and a current Local Agent. Check that
`gaia-local-agent --capabilities-json` reports `registerCodeFolders: true`.
Choose a dedicated projects folder and a private worktree folder outside
it. Review the Git roots and base branches before approving them. The
desktop controls replace the per-folder command line steps below.

### Windows

1. In GAIA Code choose **Grant access → Access scope → Repositories in
   a parent folder**. Choose the projects folder, private worktree folder
   and a separate private grant file. Review the preview and confirm.
2. In the Local Agent tray choose **Connect device**. Enter the endpoint
   ending in `/api/v1` and the matching device key. Under **Code workspace**
   choose **Choose grant file**, select that file and choose **Review**.
3. Check the server, approved repositories and worktree paths. Select
   **Register approved repositories with this server** and choose
   **Connect and register**.

### macOS

1. In the Local Agent menu choose **Grant Code folder**, choose both
   folders and approve the list. This menu creates grants without checks.
2. Open the **Folder** submenu for that parent and choose **Connect for
   Code**. Enter the endpoint and matching device key.
3. Check the server and roots. Select **Sync approved repositories with
   this server** and choose **Connect**. Folder connections are temporary.
   Use **Review new repositories** to add future clones and **Revoke
   folder grants** to withdraw access.

### Verify access

Refresh the repository picker in GAIA Code and check **Local Agent**,
the computer label and the base branch. If the target list changed,
standalone clients may need to pair again. Register the repositories
first. The registration checkbox is off by default on both platforms.

Registration runs over the current authenticated Code-only WebSocket.
The agent offers the approved grants when it connects, then rereads the
saved configuration every 15 seconds. Only changes trigger a new offer.
This refresh does not search for repositories. A disconnect removes
temporary targets from the server. A fresh connection registers them
again when enabled. Static links have their own lifetime.

The registration message carries repository names, branch names, handles,
revisions, path fingerprints and check availability. The grant keys stay
on the computer. The connection can reveal local paths to the server.
Approved tasks can read source, edit worktrees and send content to the
configured model. A working connection does not prove that registration
succeeded. Check the device identity and server policy if the agent
reports that registration is unavailable.

## Preview and approve from the command line

Install Git and GAIA Local Agent on the same machine. Choose a trusted parent
folder, a private configuration location and an existing private worktree
directory outside the source trees. Restrict the two private directories to
your user account. On macOS and Linux the configuration file must also be
private. Use absolute paths. The examples assume the packaged executable is
on the path. From source, run `yarn build:local-agent` and substitute
`node apps/local-agent/dist/index.js` for `gaia-local-agent`.

```sh
sources="$HOME/Projects"
private="$HOME/.gaia-code"
mkdir -p -m 700 "$private" "$private/worktrees"

gaia-local-agent --code-config "$private/grants.json" \
  --code-folder "$sources" --worktrees "$private/worktrees"
```

Review the JSON on this computer. Each `available` entry lists the repository,
label, proposed handle and checked-out local branch. Use a narrower parent
or approve repositories individually if the list is too broad. Copy the
returned `previewHash` into the next command.

```sh
gaia-local-agent --code-config "$private/grants.json" \
  --code-folder "$sources" --worktrees "$private/worktrees" \
  --apply --expected-preview "<previewHash>"
```

The CLI scans again before saving. A different selection, branch or check
policy invalidates the preview. Omitting `--apply` always previews. A direct
`--apply` without a hash approves the current scan, so interactive clients
should always pass the hash from the preview the user reviewed.

For a common workspace check, pass both `--check '<command>'` and
`--image '<registry>/<image>@sha256:<64 lowercase hex characters>'` on
the preview and apply commands. Use this only when the same check and
pinned image are appropriate for every new repository. Running checks
requires Docker and shell permission. Without a configured check a task
can still inspect and edit files, but it cannot report passing checks.

## Connect the approved repositories

Keep the configuration, key files and raw command output private. Each saved
grant has a distinct handle, revision and key. Previewing or saving grants
alone does not create server targets or start the agent.

Set `BACKEND_API_URL` to the trusted HTTPS endpoint ending in `/api/v1`.
Supply `LOCAL_AGENT_DEVICE_KEY` through the private environment as described
in [Local Agent setup](../../../docs/docs/using-gaia/local-agent.mdx).
Use WSS for a custom WebSocket endpoint. HTTP and WS are allowed only on
loopback. For a file containing just two grants, `calendar` and `api`,
sharing a single worktree directory, run the following command.

```sh
gaia-local-agent --auto-session --reconnect --require-code-only \
  --register-code-folders --code-config "$private/grants.json" \
  --root-dir "$sources/calendar" --allow-root "$sources/calendar" \
  --allow-root "$sources/api" --allow-root "$private/worktrees" \
  --deny-gui --deny-shell
```

Use the actual canonical paths. Include an exact `--allow-root` for each
approved repository and each distinct worktree directory. Keep the parent
out of the allowed roots. Do not use `--unrestricted`. Registration accepts
up to 128 folder grants and checks the whole file. A mixed file containing
individual grants, GitHub destinations or debugging grants is ineligible.

For a single [individual GitHub checkout](../../../docs/docs/using-gaia/gaia-code/server.md#register-an-individual-github-repository),
use a separate configuration with an exact export destination and fixed
check. The server must trust that device and GitHub owner. Keep the exact
roots, registration and Code-only flags in the example and omit
`--deny-shell` so the fixed check can run. Leave full access disabled.
The registration includes the approved owner and repository. Reconnect to
approve any replacement. The existing GAIA GitHub connection supplies
credentials on the server.
Reconnect after a change to roots. If you configured trusted Docker checks,
omit `--deny-shell` to let the Code workspace run those checks. The
Code-only agent still exposes no general shell unless the separate temporary full-access option is explicitly enabled.

### Temporary full access

Use the normal connection for approved edits and checks. System commands
run as the Local Agent user and can read credentials, reach other folders
or change remote repositories outside GAIA’s GitHub controls. Prefer an
isolated account with no unrelated data. A folder grant alone never
enables these commands.

Only when required, check that the CLI reports `allowCodeSystemAccess: true`
and the server’s trusted `folderDevices` entry has `allowFullAccess: true`.
Use a temporary Code-only connection. In the command above, omit
`--deny-shell`, add `--allow-code-system-access` and keep `--deny-gui`.
An explicit `LOCAL_AGENT_DENY_SHELL=true` also blocks this mode. On Mac,
leave **Save in Keychain** off and review the second warning. Require
explicit **Full access** selection for a new paired text task.

The agent issues a lease at checkout creation. Subsequent signed requests
must carry that lease and match the active grant revision. Disconnect and
stop the agent to end the temporary connection. A restarted agent gets a
different lease. Start a new task if full access is needed again.
See [server options](../../../docs/docs/using-gaia/gaia-code/server.md#select-workspace-permissions-and-repositories).

**Manual fallback.** If automatic registration is unavailable, leave
the checkbox off or omit `--register-code-folders`. For a backend and
agent sharing a trusted machine, [preview static links](../../../docs/docs/using-gaia/gaia-code/server.md#connect-the-grants-to-the-server)
using `link-folder`, review them and repeat with `--apply`. On macOS,
**Manual linking instructions** shows the paths for the selected folder.
Avoid linking the same grants both ways. A static target for a device
and handle takes precedence over a registration.

## Rescan or revoke

Run the preview and apply commands again to include new repositories.
`existing` grants keep their original branch, revision and permissions.
`owned: false` on an existing grant means an individual approval or another
folder owns it. A changed checkout can have a different `checkedOutBranch`
from the approved `branch`. Revoke and approve again to change that policy.

Use the same configuration and parent to preview and then remove all grants
owned by that folder. Removal uses saved ownership, so it still works if a
checkout has moved or disappeared.

```sh
gaia-local-agent --code-config "$private/grants.json" \
  --code-folder "$sources" --revoke

gaia-local-agent --code-config "$private/grants.json" \
  --code-folder "$sources" --revoke --apply --expected-preview "<previewHash>"
```

Stop active tasks before revoking. Revocation leaves source repositories,
worktrees, unrelated grants and existing key files intact. Disconnect and
reconnect with only the remaining approved roots. For static links, also
preview and apply `unlink-folder` on the server. To withdraw automatic
registration for a device, remove its `folderDevices` entry and restart
the active Code owner.

## Discovery boundaries

- The scan stops at a Git directory. It skips linked worktrees, submodules,
  symlinks, junctions, hidden folders, Git-ignored directories, dependencies
  and common build output. It never descends into a repository to grant nested
  projects.
- A normal checkout must have an approved local branch with a commit and
  pass the same repository checks used for individual grants. Detached heads,
  unsafe configuration and handle conflicts appear as `skipped`.
- Search depth is five directories below the selection. Scans exceeding
  1,024 directories, 16,000 entries or 128 detected repositories fail before
  saving. Select smaller folders for larger collections.
- Handles are derived from the canonical repository path. Moving a repository
  requires a new approval. A failed write cannot partially install a batch.

To exercise the compiled CLI against a disposable repository, run
`node --test apps/local-agent/scripts/folder-grants.test.ts` from the
repository root after building the agent.
