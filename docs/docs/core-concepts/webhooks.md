# Webhooks

## Overview

GAIA receives provider webhooks, records their delivery and processes them asynchronously. Delivery and execution status are tracked separately so failed work can be inspected and retried.

---

## Webhook Processing Flow

### 1. Receipt

- The backend receives a webhook HTTP request from an external provider.
- The request is validated for authenticity (e.g., signature verification).
- The payload is normalized and key metadata is extracted (provider, event, externalId).

### 2. Storage

- The webhook delivery is upserted into the `webhook_deliveries` table for idempotency.
- Payloads can be stored directly in the database or in Azure Blob Storage, depending on configuration.
- Each delivery is assigned a unique internal ID.

### 3. Execution Run

- An `execution_runs` record is created or recovered with idempotency key
  `webhook-delivery:<deliveryId>`.
- The run is initialized with status `queued` and references the delivery’s internal ID.

### 4. Queueing

- Concurrent intake and provider redelivery converge on the same queued execution Run.
- A job is enqueued with the execution Run ID as its deterministic job ID and contains the
  internal delivery ID plus execution Run ID.
- The job is stored in Redis and will be processed asynchronously.
- Worker startup reconciles queued webhook Runs from PostgreSQL. A process crash after database
  commit but before queue acknowledgement therefore recovers the same job instead of creating a
  second execution.

#### **Queue Provider Configuration**

> The GAIA Framework supports two queue providers for webhook job processing:
>
> - **BullMQ** (default for production): Durable, distributed job queue backed by Redis. Jobs are processed asynchronously by worker processes (`yarn worker`). Recommended for production and scalable deployments.
> - **In-memory** (default for local/dev): Simple, non-durable queue processed in the main app process. No Redis required. Recommended for development and testing.
>
> The queue provider is selected via the `queues.defaultProvider` config option:
>
> ```yaml
> queues:
>   defaultProvider: ${QUEUE_PROVIDER:-bullmq} # Use 'memory' for local/dev
>   ...
> ```
>
> BullMQ requires `cache.redis.enabled: true` and a reachable Redis service.
>
> For in-memory, set `queues.defaultProvider: memory` and `cache.redis.enabled: false`.

#### **Worker Process**

> - **BullMQ:** Start the worker process with `yarn worker` to process jobs from Redis.
> - **In-memory:** No worker process needed; jobs are processed in the main app process.

#### **Local Development vs Production**

> - **Local/dev:** Use in-memory provider for ease of setup.
> - **Production:** Use BullMQ for reliability and scalability.

---

**Summary:**  
- Document both queue providers and their config.
- Explain the difference in processing and setup.
- Make it clear how to configure for local/dev vs production.

**This will help users understand and configure the system correctly!**

> ```yaml
> queues:
>   defaultProvider: ${QUEUE_PROVIDER:-bullmq} # Use 'memory' for local/dev
>   ...
> ```
>
> BullMQ requires `cache.redis.enabled: true` and a reachable Redis service.
>
> For in-memory, set `queues.defaultProvider: memory` and `cache.redis.enabled: false`.

#### **Worker Process**

> - **BullMQ:** Start the worker process with `yarn worker` to process jobs from Redis.
> - **In-memory:** No worker process needed; jobs are processed in the main app process.

#### **Local Development vs Production**

> - **Local/dev:** Use in-memory provider for ease of setup.
> - **Production:** Use BullMQ for reliability and scalability.

### 5. Processing

- Workers pick up jobs from the queue.
- The execution Run is conditionally claimed before any provider effect.
- A duplicate job or retry that cannot claim the Run performs no effects.
- The delivery status is updated to `processing`.
- The payload is loaded (from DB or object storage).
- Provider-specific handlers process the event.

### 6. Completion

- On success, the execution run status is set to `succeeded` and the delivery status to `processed`.
- On failure, statuses are updated to `failed` and error details are recorded.
- BullMQ handles retries automatically based on queue configuration.

---

## Status Tracking

- All webhook deliveries and execution runs are tracked in the database.
- Execution status covers the whole deployment. Poll with an active `admin` or `owner` account.
  Ordinary accounts receive HTTP 403. If you operate an external monitor, check the role of its
  polling account before upgrading.
- Status responses include the run ID, type, status, attempts, trigger and timestamps.
  Queue details, worker leases, idempotency keys, error details and metadata stay internal.
- Durable history is maintained for auditing and troubleshooting.

---

## Idempotency

- Webhook deliveries are inserted once using provider and external ID.
- The delivery ID is also the unique execution-run idempotency key.
- BullMQ and in-memory queues use the execution Run ID as the stable job ID.
- Duplicate deliveries, concurrent intake, lost queue acknowledgements, worker retries, and
  startup reconciliation recover one execution instead of creating another.

An external handler can still succeed before its acknowledgement is lost. Provider adapters must
therefore preserve their own idempotency keys where a remote side effect supports them.

## GitHub App Lifecycle

GitHub App webhooks update the global installation lifecycle projection. Installation suspension
keeps private user links but blocks execution until GitHub reports unsuspension. Installation
deletion marks the global installation deleted and removes only `app_installation` links for that
installation across users. A GitHub App user-authorization revocation removes matching
`app_oauth` credentials; private installation links remain visible but require reconnection.

Webhook transport does not create private user links and organization membership is not link
authority. Install and link callbacks must prove access through the current user's GitHub App user
token. Code Review and reconciliation remain explicit service-owned consumers of installation
tokens; ordinary Conversation, Workspace, scheduled, bot-delegated, and recovered Runs do not.

---

## Object Storage

- Payloads can be stored in Azure Blob Storage for large or sensitive data.
- The delivery record stores a reference to the payload location.
- If object storage is disabled, payloads are stored directly in the database in the optional `payload` column.
---

## Extensibility

- The system supports multiple providers and event types.
- New handlers can be added for additional integrations.

---

## Example Endpoints

- `POST /api/v1/webhooks/github` — Receives GitHub webhooks.
- `GET /api/v1/executions/:runId` — Polls execution run status by ID (`{ run }`).
- `GET /api/v1/executions?triggerKind=webhook_delivery&triggerId=<deliveryId>` — Lists runs for a delivery (`{ runs }`).

---

## Worker Setup

To process webhook jobs, start the worker process:

- Run: `yarn worker` in the backend package.
- The worker can be run as a separate container or process for scalability.
- Multiple workers can be started to handle higher throughput.

The worker connects to the queue and processes jobs asynchronously, updating execution run and delivery statuses in the database.

### Running with PM2

```json
{
  "apps": [
    {
      "name": "gaia-backend",
      "script": "build/src/start.js",
      "cwd": "./packages/backend"
    },
    {
      "name": "gaia-worker",
      "script": "build/src/modules/webhooks/infrastructure/workers/worker.js",
      "cwd": "./packages/backend"
    }
  ]
}
```

## Failure handling {#summary}

Inspect delivery and execution status separately when diagnosing failed webhooks.
Use the configured worker and retry policy to recover processing; do not resend
an event with a new identity to bypass idempotency checks.
