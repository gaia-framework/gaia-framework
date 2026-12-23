# Computer management

For a development installation, start with the guide for the host that will run the workspace.

| Where the guest runs | Setup entry point | Who powers the guest |
| --- | --- | --- |
| Mac or Windows workstation, or a local Linux hypervisor | [Create and enroll a local Linux VM](../deployment/local-vm-computers.md) | The developer starts the VM in Lima, Hyper-V or the local hypervisor. |
| Dedicated private Azure VM | [Enroll an operator-managed VM](../deployment/azure/personal-computers.md#enroll-an-existing-vm) | The operator provisions the VM and manages Azure power. |
| Azure VM provisioned for an owner on demand | [Configure hosted Azure Computers](../deployment/azure/personal-computers.md#enable-on-demand-allocation) | GAIA's maintenance worker provisions, deallocates and wakes the VM. |

Once the Computer is ready, the owner can follow [Use your personal Computer](../using-gaia/personal-computer.md) from any supported client.

Computers group a user's workspaces under a persistent execution placement. They do not
change conversation access or tool approval authority. Existing Docker installations need
no additional service. Workspace IDs, Docker volume names and existing endpoints stay intact.

On an installation with an enrolled Linux execution VM, the operator assigns a machine
profile and mounts persistent storage for its workspaces. Selecting that Computer in
chat sends the Run to the assigned agent. Local Docker remains available. One-shot `execute_runtime` jobs can use Docker or ACI. For persistent coding work, use a qualified profile
with a POSIX filesystem that supports the repository's permissions and symlinks.

## Defaults and existing workspaces

An operator can also offer a named Kubernetes execution pool for headless work. The inventory exposes its profile ID and per-workspace CPU, memory and volume capacity. Select the profile when adding a Computer, start it, and use the account default or conversation preference to choose where subsequent Runs work. Files belong to the original workspace on that Computer. A GUI machine profile provides the interactive desktop. [Configure a workspace pool](../deployment/kubernetes-workspaces.md)

With workspace execution enabled and no named profiles configured, the default Docker
provider uses **Local Docker** (`local-docker`). GAIA creates the default Computer on
first use. The existing `WORKSPACE_EXECUTOR_PROVIDER=docker` setting still works.

Existing Computer bindings retain their stored placement and revision. GAIA
recognizes the original `legacy-docker` placement and accepts its ID from older clients
when the built-in profile is enabled. It reuses the same per-owner default Computer
key, so preferences and retained files remain associated with the same Computer.
Listing Computers binds previously unassigned workspaces once without moving their
storage. No manual database edits are needed for the profile rename.

If you already configured a profile named `local-docker`, it keeps its own policy
and revision. Configuring named profiles disables new execution on the built-in
profile. The built-in and custom profiles have distinct default Computers, even
when both use the same Docker host.

An operator may configure named profiles and `workspace-execution.defaultProfile`.
New workspaces persist the resolved profile and revision. Changing that default affects
new admissions. Removing or changing a saved profile cannot reroute it to Docker.

## User interfaces

The web sidebar's **Computers** page lists Computer state and its workspaces. Create a
Computer with a name and an optional operator-configured profile ID, then start it before
selecting **Use for new execution**. The chat composer also offers ready Computers.
Run creation accepts `computerId`; the backend validates ownership before saving the
trigger and retains selection in its execution snapshot. Older clients omit this field.

For a file task, select a ready Computer in the chat composer and ask the AI to create
a file and publish it to the chat. The owner can download the published attachment
after the workspace finishes. The attachment and the copy on the persistent disk have
separate lifetimes. To verify retention after a VM update, start a new Run on the same
Computer, reopen the retained workspace, and read the existing file before publishing
it again. Compare its bytes with the original.

For an active desktop-enabled workspace, choose **Open Computer desktop** in the
originating chat. **Take control** gives the owner exclusive desktop input. On machine
profiles that track workspace activity, unresolved actions can prevent takeover. While
the owner has control, these profiles refuse new Run actions on the workspace. Existing
processes can keep running. Choose **Return control to Run** to let the AI send input again. The backend checks the
signed-in user, workspace, controlling Run and current control state. Keep a downloaded
or signed attachment link private.

The SDK exposes `client.computers.list`, `inspect`, `create`, `workspaces` and `operate`.
Lifecycle operations require a UUID that identifies that request across reconnects:

```typescript
const computer = await client.computers.create({ name: 'Development' });
const operationId = crypto.randomUUID();
await client.computers.operate(computer.id, 'start', operationId);
// Retry the same request with operationId if its result was not received.
```

Failed operation IDs remain failed; a deliberate new attempt uses a new ID. Accepted
pending operations can reconcile through the same ID after a backend restart. The backend
does not interpret a disconnected client as cancellation.

The CLI provides `gaia computers list`, `get <id>`, `create --name <name>`,
`workspaces <id>`, and `start|drain|stop|delete <id>`. Use `--operation-id <uuid>`
when retrying a lifecycle request. Generated IDs are printed to standard error before
submission. JSON results go to standard output. List commands support cursor pagination.

## Lifecycle and retention

- **Start** accepts new workspace admissions.
- **Drain** blocks new admissions and retained-executor restarts. It leaves active work running.
- **Stop** requires no active work. For existing local Docker, it stops Computer admission,
  not the shared Docker daemon. Cancel a Run through its existing cancellation endpoint.
- **Delete** additionally requires retained workspaces to be explicitly deleted through
  their existing owner-authorized workspace endpoint. It never implicitly deletes files.

The control-plane records and storage bindings remain for reconciliation and audit.
The migration refuses downgrade while those execution bindings exist.

### Interrupted signed update

If a stopped Compose agent has a pending selection guard, keep admission closed.
Preserve the previous container, persistent disk, operation ID, signed releases and
maintenance records. A host log showing that the updater exited helps diagnose the
failure. Clearing the guard requires a disposition supported by the installed updater.
If the installed version cannot resolve that operation, leave the source fenced and
use the independently authenticated restore procedure once it is qualified. A
previously published chat attachment remains accessible to its owner during the fence.

HTTP management routes are owner-scoped under `/computers`. Creation accepts only name
and profile ID; operations accept only action and operation ID. Users cannot supply
Docker definitions, host paths, VM parameters or cloud credentials. Workspace summaries
exclude runner metadata and callback/credential configuration. Enrollment and provider
administration belong to the operator surface, not these routes.
