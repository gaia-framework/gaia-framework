# Interrupted machine maintenance

A machine update involves a running service, its installed release, its private state and the workspace data disk. A stopped service alone cannot tell the control plane whether an operation completed. The agent and updater keep the original operation identity and persist their observations across restarts.

## When an update stops partway

1. Stop admitting new work to the affected machine. Keep the original installation, private maintenance records, workspace receipts, data disk and release manifest.
2. Inspect the installed revision and the state of the original service and writers. Use the operator tools shipped with that agent revision. Match their observations to the installation UUID, assignment, original operation and disk.
3. If the disposition is uncertain, keep the machine fenced. Deleting a pending file, clearing a systemd mask by hand or starting a second agent on the same storage can allow two writers or repeat a completed operation.
4. Where the installed updater supports an explicit disposition, use the supported inspection and recovery procedure. The predecessor's retained record remains the record of what happened. A successor must prove its own installation, resource and writer bindings before admission resumes.

Quarantine prevents further ordinary work. It does not assert that an interrupted command failed, undo its side effects or make another machine the owner of the original storage. If the installed updater cannot establish a safe outcome, preserve the affected state for operator investigation. [Machine installer and recovery procedure](https://github.com/gaia-framework/gaia-framework/blob/HEAD/apps/workspace-machine-agent/deploy/README.md) · [Execution machine authority](./workspace-machine-authority.md) · [Backup and recovery](../deployment/self-hosted-backup.md#back-up-computer-workspaces).
