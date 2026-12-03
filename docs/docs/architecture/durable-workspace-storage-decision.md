---
sidebar_position: 4
---

# Durable workspace storage

A persistent Computer retains files and command receipts across compute restarts. Choose a placement whose storage supports the filesystem operations your workloads need, including executable modes, symbolic links, atomic rename and exclusive creation. The Docker placement can use persistent volumes. Enrolled Linux machines use their private ext4 data disk. Kubernetes headless pools create per-workspace persistent volume claims. [Computer placement](./computers-management.md) · [Kubernetes workspace pools](../deployment/kubernetes-workspaces.md).

## Ownership and recovery

- Keep workload files, its retained home and the supervisor's command journal under their correct ownership. Workspace code must not be able to change protected receipts or management credentials.
- Retain the volume when a Run finishes, compute stops or a lease expires. Follow the placement's explicit deletion flow when an owner wants to discard the workspace and its files.
- Before attaching an existing disk to replacement compute, confirm that the prior writer has stopped and that the persisted owner, assignment and generation match. A missing heartbeat or an expired lease does not establish exclusive access. A Kubernetes `ReadWriteOnce` volume can be mounted by multiple pods on the same node. [Kubernetes volume access modes](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes).
- If a command stopped before its receipt was committed, keep the original command ID and inspect its recorded outcome before attempting another write.
- Back up the control-plane database, workspace storage and protected receipts at a consistent recovery point. A snapshot of files alone cannot reconstruct who owned them or which commands already took effect. [Workspace backups](../deployment/self-hosted-backup.md#back-up-computer-workspaces).

For Azure deployments that use persistent Computers, choose an enrolled or GAIA-managed VM, or a Kubernetes headless pool with suitable persistent storage. Azure Container Instances remains an option for configured one-shot runtime jobs; it does not provide a persistent Computer placement. [Azure Computers](../deployment/azure/personal-computers.md).
