# Database setup and operations

GAIA stores accounts, conversations, Runs and knowledge in a relational database through Knex. Use SQLite for a standalone installation or local development. Choose PostgreSQL with pgvector for shared API and worker deployments. Neo4j is optional graph storage, and uploaded file bytes use [object storage](./storage.md).

Start with [SQLite](#sqlite) or [PostgreSQL](#postgresql), then choose who will [run migrations](#migrations). For applications built on `backend-core`, see [application-owned tables](#application-owned-tables). The [data model](#collections) explains ownership and how these records relate.

## Configuration

The consuming application owns runtime configuration, typically `apps/backend/config.yaml` with local overrides in `apps/backend/config.local.yaml`. `backend-core` parses and validates it. Environment variables supply values through the placeholders declared in that configuration; custom applications can choose their own variable names while retaining the typed config keys.

See [Configuration](../getting-started/configuration.md) and [Environment Variables](./env.md) for the broader loading contract.

### Reference application settings

The reference application's database configuration is:

```yaml
database:
  type: ${DATABASE_TYPE:-sqlite}
  migrations:
    mode: ${DATABASE_MIGRATIONS_MODE:-auto}
  postgres:
    host: ${POSTGRES_DATABASE_URL:-localhost}
    user: ${POSTGRES_USER:-postgres}
    password: ${POSTGRES_PASSWORD:-postgres}
    port: ${POSTGRES_PORT:-5432}
    database: ${POSTGRES_DATABASE_NAME:-gaia}
    ssl:
      enabled: ${POSTGRES_DATABASE_SSL_ENABLED:-false}
      caCertPath: ${POSTGRES_DATABASE_SSL_CA_CERT_PATH:-""}
      rejectUnauthorized: ${POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED:-true}
  sqlite:
    filename: ${SQLITE_FILENAME:-:memory:}
```

| Environment variable | Meaning |
|:--|:--|
| `DATABASE_TYPE` | `sqlite` or `pg`. |
| `DATABASE_MIGRATIONS_MODE` | Startup migration policy: `auto`, `validate`, or `disabled`. |
| `SQLITE_FILENAME` | `:memory:`, a relative filename, or an absolute SQLite path. |
| `POSTGRES_DATABASE_URL` | PostgreSQL **hostname**, despite the variable's name; this is not a connection URI. |
| `POSTGRES_PORT` | PostgreSQL port; defaults to `5432`. |
| `POSTGRES_USER` | Database login role. |
| `POSTGRES_PASSWORD` | Database password; supply production credentials through deployment secrets. |
| `POSTGRES_DATABASE_NAME` | Target database name. |
| `POSTGRES_DATABASE_SSL_ENABLED` | Enable TLS for PostgreSQL connections. |
| `POSTGRES_DATABASE_SSL_CA_CERT_PATH` | Optional PEM CA file, resolved relative to the backend process working directory. |
| `POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED` | Certificate verification; defaults to `true`. |

### SQLite

Set `DATABASE_TYPE=sqlite`. `SQLITE_FILENAME=:memory:` creates an ephemeral database whose contents are lost when its connection closes.

For file persistence, the current adapter prepends `data/` to relative filenames:

- `SQLITE_FILENAME=gaia.db` resolves to `data/gaia.db` relative to the backend process working directory.
- With the reference app running from `apps/backend`, that is `apps/backend/data/gaia.db`.
- An absolute filename is used as supplied. Missing parent directories are created.
- Avoid `SQLITE_FILENAME=./data/gaia.db` unless you intend the extra `data/` prefix: it resolves to `data/data/gaia.db`.

The adapter enables SQLite foreign keys and attempts to load `sqlite-vec` on each connection. If the extension cannot load, it logs a warning and falls back to brute-force vector search. SQLite is a standalone option; distributed mode requires PostgreSQL.

### PostgreSQL

Set `DATABASE_TYPE=pg` and configure `database.postgres` using the variables above. The repository's `docker-compose.yml` includes local PostgreSQL with pgvector; match connection settings to whether the backend runs on the host or in the Compose network.

Use a reachable hostname, database, role, password, and port. Install the required [extensions](#pgvector) and apply [migrations](#migrations) before starting workloads that validate the schema.

#### SSL/TLS

Set `POSTGRES_DATABASE_SSL_ENABLED=true` to use TLS. Keep `POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED=true` for certificate verification, including on Azure.

`POSTGRES_DATABASE_SSL_CA_CERT_PATH` is optional when Node already trusts the server's CA chain. If supplied, the adapter reads the PEM file relative to the backend working directory and appends it to Node's root certificates. If the file cannot be read, the adapter logs an error and continues with default trust; a connection still fails if the server certificate cannot be verified. Supply a trusted CA for private or development certificates rather than disabling verification.

For Azure, use the server's DNS hostname and maintain the CA trust required by Microsoft's current [TLS connection guidance](https://learn.microsoft.com/en-us/azure/postgresql/security/security-tls-how-to-connect).

## Azure PostgreSQL Flexible Server

Azure PostgreSQL Flexible Server hosts the same PostgreSQL schema and Knex migrations used by GAIA elsewhere. Configure connectivity, extension permissions, and certificate trust before running the migration command.

### Configuration

Use deployment secrets for the password and configure the reference application with:

```dotenv
DATABASE_TYPE=pg
POSTGRES_DATABASE_URL=your-server.postgres.database.azure.com
POSTGRES_PORT=5432
POSTGRES_DATABASE_NAME=gaia
POSTGRES_USER=your-database-role
POSTGRES_PASSWORD=replace-with-a-deployment-secret
POSTGRES_DATABASE_SSL_ENABLED=true
POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED=true
```

If the backend's Node trust store needs additional roots, set `POSTGRES_DATABASE_SSL_CA_CERT_PATH` to a readable PEM CA bundle. Confirm that the backend's network can resolve and reach the configured server endpoint.

### Extensions

Allowlist `vector` and `uuid-ossp` in the server's `azure.extensions` parameter, then install them in the GAIA database using a role with sufficient permissions. The server allowlist alone does not create extensions in each database. See Microsoft's [extension creation procedure](https://learn.microsoft.com/en-us/azure/postgresql/extensions/how-to-create-extensions).

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
```

GAIA migrations also issue extension creation statements. Make the extensions available and ensure migration permissions are sufficient before schema initialization. `vector` supports pgvector projections; `uuid-ossp` supplies UUID generation used by existing migrations.

## Migrations

The backend discovers feature migration directories under:

```text
packages/backend-core/src/core/infrastructure/persistence/db/knex/migrations/*
packages/backend-core/src/modules/*/infrastructure/persistence/db/knex/migrations/*
```

Source execution loads TypeScript migrations; compiled execution loads the corresponding JavaScript migrations from the build. Migration files stay with the core feature or module that owns their schema.

On each ordinary standalone startup, GAIA waits for the database and calls Knex's `migrate.latest()` in `auto` mode. Knex records applied filenames in `knex_migrations` and applies only pending files. A restart against the same persistent database with the same package version leaves already-applied migrations alone. An in-memory SQLite database starts empty with each process.

To apply GAIA migrations explicitly, run the backend-core executable from the consuming app's directory with its runtime configuration and the same persistent database as the API. Set `database.migrations.mode` to `auto` for that process. With the reference configuration this is `DATABASE_MIGRATIONS_MODE=auto`.

```bash
yarn gaia-backend migrate
```

From the Framework repository, run:

```bash
yarn build:backend
yarn workspace @gaia-framework/backend migrate
```

The command connects to the configured database and follows the same migration mode as normal startup; it does not force `auto`. With `auto` it applies pending migrations and exits with a failure status on error. With `validate` it only checks for pending migrations, and with `disabled` it skips migration work:

| Mode | Startup behavior |
|:--|:--|
| `auto` | Apply pending migrations; the standalone default. |
| `validate` | Fail startup if migrations are pending. |
| `disabled` | Skip migration inspection and execution. |

| Deployment | Default migration behavior |
| --- | --- |
| Standalone deployments, local development, standalone Helm | Start or upgrade the backend. It checks and applies pending migrations on startup. |
| Distributed Helm profile | Install or upgrade the release. A pre-install/pre-upgrade Job applies pending migrations, then each API and worker Pod validates at startup. Scaling the Pods does not rerun the Job. |

To use startup migration in the distributed profile, override `migrations.job.enabled: false` in your Helm values. The chart then sets API and worker Pods to `auto`. Setting the Job to `true` selects one migrator even in standalone Helm. Custom apps should map `database.migrations.mode` to `${DATABASE_MIGRATIONS_MODE:-auto}` so the chart controls the policy. See [deployment migration behavior](../deployment/multi-instance.md#migrations).

## Knex

Migration authoring belongs to the `@gaia-framework/backend-core` workspace, which provides `migrate:create`. For example, from the repository root:

```bash
yarn workspace @gaia-framework/backend-core migrate:create add_voice_metadata --migrations-directory=./src/core/infrastructure/persistence/db/knex/migrations/voices
```

The script invokes Knex's `migrate:make` with the TypeScript stub extension. The directory is relative to the backend-core workspace. Choose the existing owning feature directory, or its module-owned equivalent, and implement the migration using nearby patterns for both supported engines.

Give each new migration a unique timestamped filename and ship the compiled file in the updated backend-core package or image. Preserve previously shipped filenames and add a new migration for subsequent changes. Consumers pick up the new GAIA migration when they deploy the updated dependency and run the startup or Job flow above.

### Application-owned tables

An application that adds tables can register one migration directory in its own `config.yaml`:

```yaml
database:
  migrations:
    mode: ${DATABASE_MIGRATIONS_MODE:-auto}
    application:
      directory: ./build/migrations
      tableName: example_app_migrations
```

Ship the directory in the application image with at least one runnable Knex migration (`.js`, `.mjs` or `.cjs`) directly inside it. Relative directories resolve from the process working directory. For TypeScript, compile the files before starting the backend or migration Job. Use the same image, working directory and registration in all processes.

Choose an unused history table name of up to 58 lowercase ASCII letters, digits and underscores, beginning with a letter. Knex also owns its companion `_lock` table. Keep both names separate from GAIA and application data tables. If adopting existing app migrations, use their existing compatible history table and filenames so they are recognized as applied.

In `auto` mode GAIA applies its own migrations first, then the application's, in the same database with separate histories. If the app migration fails, startup or the Job fails. Retrying resumes from the recorded histories. In `validate` mode both histories must be current. In `disabled` mode both are skipped. Omitting `application` keeps GAIA's built-in migrations as the only set. Applications using their own migration tooling can continue to run it separately.

On PostgreSQL, each `auto` process uses one additional connection for the duration of migration. A transaction-scoped advisory lock serializes concurrent first starts on an empty database. It releases on success or failure. The migrations themselves retain their own Knex transaction settings, including nontransactional DDL.

## Pgvector

Use `DATABASE_TYPE=pg` with PostgreSQL's `vector` extension. The local Compose PostgreSQL image provides pgvector; a hosted server must make it available before migrations can create it. On Azure, follow the [extension allowlist and installation steps](#extensions).

Knowledge and memory vectors are rebuildable projections of canonical records. See [Embeddings](./embeddings.md) for embedding spaces, generations, coverage, and activation; connection setup does not replace that feature-level lifecycle.

## Knowledge Graph

Neo4j is optional and configured independently of the primary database. It is disabled by default through `knowledgeGraph.enabled`.

### Neo4j

For local graph development, start a separate container using a development-only password:

```bash
docker run --name neo4j -d -p 127.0.0.1:7474:7474 -p 127.0.0.1:7687:7687 -e NEO4J_AUTH=neo4j/replace-with-a-local-password neo4j:5
```

Configure matching values in the backend environment:

```dotenv
ENABLE_KNOWLEDGE_GRAPH=true
NEO4J_URI=neo4j://localhost:7687
NEO4J_USERNAME=neo4j
NEO4J_PASSWORD=replace-with-a-local-password
```

The reference config maps these values to `knowledgeGraph.enabled` and `knowledgeGraph.neo4j.uri`, `username`, and `password`. Use the container's network hostname instead of `localhost` when the backend runs in a separate container.

The graph's user-ID uniqueness constraint can be created with:

```cypher
CREATE CONSTRAINT unique_user_id IF NOT EXISTS
FOR (u:User) REQUIRE u.id IS UNIQUE;
```

See [Object storage](./storage.md) for media bytes and [Embeddings](./embeddings.md) for knowledge and memory vectors.

## Data model {#collections}

These tables describe the data covered here; individual features own additional tables and migrations.

| Table | Purpose |
|:--|:--|
| `api_keys` | API keys generated for user authentication and service access. |
| `assistants` | Private Assistant metadata, required owner `createdBy`, linked instruction IDs, and tool defaults. |
| `prompts` | Private reusable Prompt templates with required owner `userId`. |
| `owner_bootstrap` | Singleton, permanently sealed initial-owner authority and historical first-owner reference. |
| `conversations` | Conversation sessions linked to users, including the bound `assistantId` and stable personalization `instructionsId`. |
| `conversation_participants` | Internal users who participate in a conversation. |
| `conversation_participant_state` | Each participant's read cursor and per-user summary projection version. |
| `messages` | Individual chat messages with durable per-conversation sequence ordering for unread cursors. |
| `instructions` | Normalized user-owned instruction content referenced by Assistants, conversations, and user preferences. |
| `user_preferences` | Account preferences, including the `customInstructionsId` link to account-level personalization. |
| `embeddings` | Canonical user-owned text chunks for generic knowledge; vectors are stored separately. |
| `embedding_spaces` | Immutable provider/model/dimension/modality/metric/profile definitions keyed by a deterministic definition hash. |
| `embedding_projection_targets` | Desired, active, building, and retained previous generation pointers per feature and scope. |
| `embedding_projection_generations` | Versioned knowledge, memory, and Conversation Recall projection builds with coverage and activation state. |
| `embedding_projections` | Rebuildable generic-knowledge vectors keyed by canonical embedding and generation. |
| `memories` | Canonical personal memory records with required, cascading `userId` ownership. Normalized content hashes prevent exact duplicates per user, and a recency index supports deterministic baseline selection. |
| `memory_embeddings` | Internal leased semantic projections keyed by memory and generation. Ownership and deletion cascade from `memories`; vectors, hashes, retry state, and provider-safe failure codes stay internal. |
| `media` | Metadata about uploaded or generated images, audio, documents, and other media. See [Object Storage](./storage.md) for file storage. |
| `auth_sessions` | Durable per-client human authorization authority, assurance, expiry, and revocation state. |
| `auth_refresh_tokens` | Opaque refresh-token selectors and HMAC hashes used for rotation and replay detection; plaintext tokens are never stored. |
| `oauth_authorization_codes` | Hashed, one-time PKCE authorization codes bound to an exact client and redirect URI. |
| `users` | User profiles and account identity; see [Linked Identities](./linked-identities.md) for external-provider identity relationships. |

### Instruction ownership notes

Instruction text and its owning aggregates are intentionally separated:

- The `assistants` table stores metadata plus `instructionsId`; the `instructions` table stores the instruction text.
- Assistant reads hydrate `assistant.instructions` from the linked instruction row, preserving the public API shape.
- Assistant-bound conversations load current identity through `assistantId` and retain only thread personalization in their instruction record.
- Conversations snapshot explicit or user-global personalization through `instructionsId`.
- Each Run resolves the current Assistant identity, composes it with personalization, and persists the final string for immutable recovery.
- `user_preferences.customInstructionsId` stores account-level personalization.
- Parent replacement and deletion clean up orphaned instruction records transactionally.

See [Assistants](./assistants.md) and [Instructions](./instructions.md) for the full behavior.

### Assistant conversation notes

An Assistant-bound conversation stores `conversation.assistantId`. This gives the thread a stable Assistant identity, lets Runs inherit Assistant-aware defaults, and avoids requiring every Run request to repeat that binding.

Conversation activity metadata supports sidebar recency and notification policy:

- `createdAt` is immutable conversation creation time.
- `lastActivityAt` tracks the latest durable, user-visible message persisted into the conversation.
- `lastActivityType` distinguishes user messages, assistant messages, scheduled task messages, and system messages.

Activity changes when messages are persisted, not on streaming deltas, Run state transitions, retries, delivery attempts, or recovery internals.

Participation and unread state are separate from the conversation summary. `conversation_participants` records participating users, `conversation_participant_state` records each user's read cursor and `summaryVersion`, and `messages.sequence` provides durable in-thread ordering.

`summaryVersion` is a per-user counter for the conversation's summary state. It lets `GET /conversations` and the account-scoped user-event channel on `/session` describe the same ordering. If a client has version 41, version 42 replaces it; a later stale event or HTTP response at version 40 can be ignored for that same user and conversation.

The current participant model constrains `participantType` to `user`. Assistants remain bound through `conversation.assistantId` rather than being inserted as participants. See [Conversation State](./conversation-state.md) and [User Events and Notifications](../architecture/user-events-and-notifications.md).

### Knowledge and memory

Canonical records and semantic projections have different lifecycles. Knowledge and memory remain user-owned data; vectors are generation-specific, rebuildable projections. Memory projection details are not exposed through memory APIs. See [Embeddings](./embeddings.md), [Memory](./memory.md), and [Conversation Recall](../using-gaia/conversation-recall.mdx).
