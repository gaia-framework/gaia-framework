---
title: Back up and restore a self-hosted installation
sidebar_label: Self-hosted backups
---

# Back up and restore a self-hosted installation

Use this procedure for the [single-host Docker Compose installation](./self-hosted.md). It stops GAIA while copying data so the database and uploaded files are captured at the same point in time. Allow enough downtime and free disk space to copy your data.

| What to keep | Where the Compose installation stores it |
| --- | --- |
| Conversations, accounts and other application records | PostgreSQL volume |
| Redis persistence | Redis volume |
| Original uploads saved to the filesystem | Backend data volume |
| Configuration, credentials, signing and encryption keys | `~/.gaia/self-hosted/` |
| Deployment files and runnable images | Compose recipe and add-ons, registry digests for released images, saved Docker images for local or private builds |

If you use Azure Blob or another external store, back up its objects separately. For a PostgreSQL major-version or CPU architecture change, take a logical database dump before the move. The volume restore below assumes a compatible host and the original database image. [PostgreSQL setup and upgrades](./postgresql.md)

## Back up Computer workspaces

If you offer Computers, back up application state and workspace files together. GAIA's database records who owns each workspace and which storage belongs to it. The files themselves live on the Computer's DATA disk or the workspace's persistent volume. Include that storage in your backup schedule even when GAIA and the Computer run on the same machine. This applies whether you deploy GAIA with Compose or Kubernetes. The shell commands below cover the Compose application volumes.

| Where the workspace runs | What to include |
| --- | --- |
| Local Linux VM | Back up the retained DATA disk to storage outside the physical host. Record which Computer it belongs to, the guest release and the configuration and key material needed to read it. |
| Azure VM | Back up the assigned DATA disk. Record the Computer and disk identities. Choose a backup destination and retention policy that survive deletion of the source VM and its resource group. |
| Kubernetes pod | Back up each workspace volume's contents and record its workspace, namespace, claim and backing volume identities. On K3s, copy node-local data off the storage node. On AKS, include the underlying CSI disk. |

**Choose a recovery point.** Decide how much recent work you can afford to lose and schedule copies at least that often. Before a coordinated copy, pause new work, settle active commands and stop workspace writers using the provider's normal controls. Stopping the Compose backend alone leaves remote writers running. Capture the database, file and object stores, workspace disks or volumes, and their identity records at the same recovery point. Preserve the command journals and receipts with their original storage.

**Plan for loss of the host.** Keep an encrypted, versioned copy on another system. Retain the recovery key and backup access credentials somewhere you can reach after losing the original host. Monitor the age of the last successful copy. The self-hoster chooses and operates this backup service.

**Rehearse a restore before you depend on it.** Create a known file in a test workspace, publish a copy to its conversation, and record its checksum outside GAIA. Take a backup. Restore copies into an isolated environment with production storage, agents, queues and integrations unreachable. Sign in as the original owner, download the attachment and compare its checksum. Separately, read the file from a read-only copy of the restored workspace storage and compare that checksum too. Record the age of the recovered data and how long recovery took.

These checks establish that you can recover the records and file contents. Automatic whole-installation recovery onto a replacement host is outside the current Computers release. If a restored Computer reports **Recovery required**, preserve the original disks and receipts. Keep the replacement offline until you can establish its identity and confirm the previous writer has stopped. Repeating a command whose outcome is unknown can perform the action twice.

## Prepare your shell

Open bash or zsh in the self-hosted Compose directory. For a framework checkout, start with `cd infra/compose/self-hosted`. On a recovery host, use the directory containing the extracted `compose.yaml`. For a custom installation directory, set `gaia_dir` before sourcing the helper. This loads the same `dc` command used at startup, including any private Compose override. The `volume_tar` shortcut runs `tar` in a temporary service container to preserve Linux file ownership.

```sh
. ./compose.sh
volume_tar() { dc run --rm --no-deps -T --user 0 --entrypoint tar "$@"; }
```

## Back up a running installation

The configuration archive includes your private Compose override. Additional service volumes and bind-mounted files outside the installation directory need their own backups. For the MQTT add-on, archive `/mosquitto/data` while the broker is stopped with `volume_tar mosquitto -czf - -C /mosquitto/data . > "$backup/mqtt.tgz"`. Include `mqtt` in the restore archive check and restore it with `volume_tar mosquitto -xzpf - -C /mosquitto/data < "$backup/mqtt.tgz"` before starting services. This preserves the device credentials and topic permissions alongside the TLS files in the private configuration archive. For the [Neo4j example](./self-hosted.md#optional-services), add `volume_tar neo4j -czf - -C /data . > "$backup/neo4j.tgz"` alongside the three base volume copies.

### Save the deployment while GAIA is still online

Run `dc ps` and confirm the services you intend to recover are running. Save the Compose files in their original directory layout. Record the actual service image references and IDs from the running containers. If you installed a named release, also record its version. These files let you restore without a Git checkout.

```sh
backup="$HOME/gaia-backup-$(date +%Y%m%d-%H%M%S)"
(
  set -eu
  umask 077
  mkdir "$backup"
  tar -czf "$backup/deployment.tgz" -C "$PWD" .
  for container in $(dc ps -q); do
    docker inspect --format '{{index .Config.Labels "com.docker.compose.service"}} {{.Config.Image}} {{.Image}}' "$container"
  done > "$backup/images.txt"
)
```

The columns in `images.txt` are service, image reference and local image ID. The stock database and Redis references already include registry digests. For any other released image you plan to pull, record its accessible `repository@sha256:<digest>` reference too. A local image ID alone cannot be pulled on another host.

Save a copy of **every locally built image or image whose registry may disappear**. For example, with the stock local backend and frontend, run the following in the same shell. It checks that the tags still identify the running images before saving them. Add any private add-on images to your backup too. Keep any files referenced by custom binds or includes in their corresponding paths.

```sh
(
  set -eu
  set --
  for service in backend frontend; do
    container=$(dc ps -q "$service")
    ref=$(docker inspect --format '{{.Config.Image}}' "$container")
    id=$(docker inspect --format '{{.Image}}' "$container")
    test "$(docker image inspect --format '{{.Id}}' "$ref")" = "$id" || {
      echo "Image reference changed for $service. Give the running image ID a recovery tag before saving it." >&2
      exit 1
    }
    set -- "$@" "$ref"
  done
  docker image save -o "$backup/local-images.tar" "$@"
)
```

### Copy the data

After the deployment files and images have been saved, run this block in the same shell. The exit trap restarts the services if copying a volume fails. Use only a complete, successful backup for recovery.

```sh
(
  set -eu
  umask 077
  trap 'dc up -d --wait' EXIT
  dc stop

  tar -czf "$backup/config.tgz" -C "$gaia_dir" .
  volume_tar db -czf - -C /var/lib/postgresql . > "$backup/db.tgz"
  volume_tar redis -czf - -C /data . > "$backup/redis.tgz"
  volume_tar backend -czf - -C /app/data . > "$backup/backend.tgz"
)
```

Confirm `dc ps` shows healthy services and the backup directory contains the configuration and volume archives, deployment files, image inventory and any required image or add-on archives. Encrypt the backup and keep a copy off the host. The configuration archive contains the keys and passwords for this installation.

## Restore on a fresh host

For an older backup that contains only a revision identifier alongside the data archives, obtain the matching deployment files and images from the original installation or a retained release first. The identifier alone cannot recreate a private build. If an earlier deployment archive includes the full `infra/compose/self-hosted/` path, use its original helper from the extraction root with `. ./infra/compose/self-hosted/compose.sh`.

1. Copy the backup to a fresh host. For the default installation, run `docker volume ls -q --filter label=com.docker.compose.project=gaia-self-hosted` there. Continue only if it prints nothing. If you set a custom Compose project name, use that name in the filter. For a rehearsal, isolate the host from production webhooks, queues and integrations before starting GAIA.
2. Set `backup` to the copied directory, for example `backup="$HOME/gaia-backup-20261123-090000"`. Use your actual directory name. In an empty recovery directory, extract the deployment files with `tar -xzf "$backup/deployment.tgz"` and run [Prepare your shell](#prepare-your-shell) there. Restore the same Compose project name and any environment overrides used at startup. The project name also determines the default locally built image tags.
3. Restore the private configuration into a **new** directory. Include any extra archive names (such as `neo4j`) in the loop. Run the whole block together so it stops if the destination already exists or an archive is unreadable.

```sh
(
  set -eu
  for archive in config db redis backend; do
    tar -tzf "$backup/$archive.tgz" > /dev/null
  done
  mkdir -p "$(dirname "$gaia_dir")"
  umask 077
  mkdir "$gaia_dir"
  tar -xzpf "$backup/config.tgz" -C "$gaia_dir"
)
```

4. After that succeeds, check `GAIA_HOST_DIR` in the restored `.env`. Set it to the absolute path of `gaia_dir` on this host. Keep the restored signing and encryption keys. Load any saved images with `docker image load -i "$backup/local-images.tar"` and pull the remaining images by their recorded registry digests. For each service, verify that `docker image inspect --format '{{.Id}}' <image-reference>` returns the ID in `images.txt` on the same architecture. If an original reference cannot be used offline, point the service at its loaded recovery tag in the private Compose override. Run `dc config --quiet` before restoring volumes. No build or initializer is needed.
5. Restore the volumes and start the services. Use a fresh Compose project with empty volumes. For the Neo4j example, insert `volume_tar neo4j -xzpf - -C /data < "$backup/neo4j.tgz"` immediately before the final startup command below.

```sh
(
  set -eu
  volume_tar db -xzpf - -C /var/lib/postgresql < "$backup/db.tgz"
  volume_tar redis -xzpf - -C /data < "$backup/redis.tgz"
  volume_tar backend -xzpf - -C /app/data < "$backup/backend.tgz"
  dc up --no-build --pull never -d --wait
)
```

Run `dc ps`, sign in with an existing account, open a known conversation and download a previously uploaded document. These checks exercise the restored credentials, database and original files before you switch traffic.

For a localhost deployment, keep using the restored installation or resume the original after an isolated rehearsal. To publish a Mac installation, continue with [Cloudflare Tunnel and Zero Trust](./mac-cloudflare.md). [Devices, bots and live media](./self-hosted-integrations.md) are optional on either path.
