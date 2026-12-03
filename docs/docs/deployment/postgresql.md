---
title: PostgreSQL Setup and Upgrades
sidebar_position: 2
---

# PostgreSQL setup and upgrades

The supplied Compose and local Kubernetes configurations use PostgreSQL 18 with
pgvector. CI runs GAIA's PostgreSQL persistence suites against the same pinned
image, including the full migration chain and vector search through the GAIA DAO.
SQLite remains available for standalone installations.

Configure `database.type: pg` and the `database.postgres` connection settings in
your backend configuration. `POSTGRES_DATABASE_URL` is a **hostname**, despite
its name. Set the database, user, password, port and TLS settings separately.
See [configuration](../getting-started/configuration.md).

GAIA's database user must be able to apply application migrations when
`DATABASE_MIGRATIONS_MODE=auto`. Install the `vector` and `uuid-ossp` extensions
in each GAIA database, or grant the migration user permission to create them.
For Azure, allow these extensions through the server's `azure.extensions`
parameter first. Use TLS with certificate verification for remote databases.

## New installations

An empty database can start directly on PostgreSQL 18. The Compose `db` service
uses the pgvector image, with its persistent volume mounted at
`/var/lib/postgresql`. PostgreSQL 18 stores data in `18/docker` under that mount.
The local Kubernetes PostgreSQL manifest uses the same layout.

The optional PostgreSQL dependency in the GAIA Helm chart uses Bitnami's separate
image and `/bitnami/postgresql` storage layout. It remains disabled by default.
The dependency and database image digest are pinned; its image includes pgvector.
Do not substitute the pgvector Docker image into the Bitnami chart: their startup
scripts, environment variables, permissions and filesystem layouts differ.

For an externally managed PostgreSQL server, leave `postgresql.enabled: false`.
Changing GAIA's chart does not upgrade that external server. Follow the
[Kubernetes guide](./kubernetes.md) to configure the backend connection and Secrets.

## Existing PostgreSQL 16 or 17 installations

**Do not point a PostgreSQL 18 container at an older database's data directory.**
A major server upgrade requires `pg_upgrade`, logical dump/restore, or a managed
service's supported upgrade procedure. Changing the image tag or the mount path
does not migrate data. GAIA's Knex migrations update application tables; they do
not perform a PostgreSQL major-version upgrade.

Before changing the deployment:

1. Record the server version, installed extensions, database names, roles and
   deployment settings. Check all databases on a shared server.
2. Take a backup and restore it to a separate PostgreSQL 18 instance. Check
   extension compatibility, table contents, indexes and application behavior.
3. Schedule a maintenance window. Stop every API, worker and external writer that
   uses the affected databases, then take the final backup or run the planned
   in-place upgrade. A rehearsal snapshot does not include subsequent writes.
4. Apply GAIA migrations once, then start APIs and workers. Check readiness,
   sign-in, conversation persistence, vector search, jobs and device events.
5. Retain the old database/volume and backups until validation completes. After
   writes resume on PostgreSQL 18, returning to an old snapshot would lose those
   writes unless they are explicitly reconciled.

PostgreSQL supports direct major upgrades; upgrading 16 to 18 does not require a
separate running 17 installation. Review both intervening releases' migration
notes and the extensions you actually use.

## Compose: migrate into a new volume

These Bash commands illustrate the default local Compose database `gaia`, owned
by `postgres`. Use your actual database names and user. Keep backups and local
override files outside Git. For custom roles and permissions, also export roles
with `pg_dumpall --globals-only`, restore them deliberately, and preserve ownership
and grants rather than using the simplified restore options below.

While still using the old checkout and PostgreSQL image, stop the backend and any
other writers. Leave the database running for the backup:

```sh
docker compose stop backend
docker compose exec -T db pg_dump -U postgres -d gaia \
  --format=custom --file=/tmp/gaia-before-pg18.dump
docker cp "$(docker compose ps -q db):/tmp/gaia-before-pg18.dump" \
  /path/to/private/gaia-before-pg18.dump
docker inspect "$(docker compose ps -q db)" --format '{{json .Mounts}}'
docker compose stop db
```

Record the old image, volume name and Compose project name for recovery. Do not
run `docker compose down --volumes` or remove the old volume.

Check out the release containing the PostgreSQL 18 configuration. Create a private
Compose override that selects a **new, empty** volume:

```yaml
# /path/to/private/postgres18.local.yml
volumes:
  pgdata:
    name: gaia-postgres18
```

Use the same Compose project name as before. Start only the new database, wait
until `pg_isready` succeeds, then restore:

```sh
docker compose -f docker-compose.yml \
  -f /path/to/private/postgres18.local.yml up -d db

docker compose -f docker-compose.yml \
  -f /path/to/private/postgres18.local.yml exec -T db \
  pg_isready -U postgres -d gaia

docker cp /path/to/private/gaia-before-pg18.dump \
  "$(docker compose ps -q db):/tmp/gaia-before-pg18.dump"

docker compose -f docker-compose.yml \
  -f /path/to/private/postgres18.local.yml exec -T db \
  pg_restore -U postgres -d gaia --no-owner --no-acl --exit-on-error \
  /tmp/gaia-before-pg18.dump

docker compose -f docker-compose.yml \
  -f /path/to/private/postgres18.local.yml exec -T db \
  psql -U postgres -d gaia -c 'ANALYZE;'
```

The simplified restore makes `postgres` own the restored objects. Check the
restored data before restarting GAIA with the **same override**. Keep that override
in subsequent Compose commands, or put the chosen volume name in your maintained
deployment configuration. Run the full upgrade procedure separately for every
database in the old instance.

Until new writes are accepted, recovery can use the saved old Compose definition,
old PostgreSQL image and untouched old volume. Stop the new writers and database
first. Never start PostgreSQL 17 against the new PostgreSQL 18 volume.

## Kubernetes and Helm upgrades

The backend chart's move from PostgreSQL dependency 13.x to 18.x changes its
bundled database from PostgreSQL 16 to 18. Existing releases with
`postgresql.enabled: true` need a database migration **before** applying this
chart version. Helm does not convert a PostgreSQL data directory.

Prefer a separately managed database for production. Rehearse restoration into
a new PostgreSQL 18 instance/PVC, stop writers, transfer the final data, and update
the connection Secret. Preserve the previous PVC and deployment definition for
recovery. Review the upstream chart's changed values, credentials, security
contexts and storage settings as well as the server upgrade.

The files under `infra/k8s/local/` are development examples. Their existing PVC
requires the same migration discipline; changing its mount path alone is unsafe.
The distributed Compose fixture is also a development/acceptance topology, not a
production backup or database lifecycle manager.

## Azure Flexible Server

An Azure in-place major upgrade applies to **all databases on the server** and
causes downtime. Inventory applications sharing that server, including local
development processes. Check extension support, available storage, backup
retention and replicas before proceeding.

First restore a point-in-time backup to a separate server and rehearse the upgrade
there. Verify that the restored server contains the expected databases and that
GAIA can read and write them. Remove the temporary server after qualification.

Enable downloadable upgrade logs before starting: set `logfiles.download_enable`
to `on` and choose an appropriate `logfiles.retention_days` value. Azure exposes
upgrade diagnostics under `PG_Upgrade_Logs`. Parameter changes are rejected while
the server is busy upgrading, so prepare this before the maintenance window.
Treat downloaded logs as private operational data.

With Azure CLI 2.89 or later, run validation independently of the upgrade:

```sh
az postgres flexible-server upgrade \
  --resource-group YOUR_RESOURCE_GROUP --name YOUR_SERVER \
  --version 18 --validate-only
```

Wait for a completed validation report and resolve blockers. During the agreed
maintenance window, stop writers, record a pre-upgrade restore point and confirm
the backups are available. Burstable servers do not support customer on-demand
backups; verify automatic backup retention and point-in-time recovery instead.
A logical dump taken after writers stop provides an additional recovery copy.
See [Azure backup and restore](https://learn.microsoft.com/en-us/azure/postgresql/backup-restore/concepts-backup-restore).

Then run:

```sh
az postgres flexible-server upgrade \
  --resource-group YOUR_RESOURCE_GROUP --name YOUR_SERVER --version 18
```

Azure performs prechecks and takes an implicit backup before running `pg_upgrade`.
After completion, verify the server version, extensions and indexes; run `ANALYZE`
in each application database, then resume and validate GAIA.

If Azure rolls back a failed upgrade, verify extension versions as well as
application data before retrying.

Azure cannot downgrade a successfully upgraded server in place. Recovery uses a
point-in-time restore from before the upgrade into a **new server**, followed by
connection-setting changes. Account for writes accepted since that restore point.

## References

- [PostgreSQL major upgrades](https://www.postgresql.org/docs/18/upgrading.html)
- [PostgreSQL Docker image and PostgreSQL 18 volume layout](https://hub.docker.com/_/postgres)
- [pgvector installation and upgrades](https://github.com/pgvector/pgvector)
- [Bitnami PostgreSQL chart upgrade notes](https://github.com/bitnami/charts/tree/main/bitnami/postgresql#upgrading)
- [Azure major-version upgrade requirements](https://learn.microsoft.com/en-us/azure/postgresql/configure-maintain/concepts-major-version-upgrade)
