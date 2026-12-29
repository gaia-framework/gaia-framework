import { randomUUID } from "node:crypto";
import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import type { LoggerService } from "../../../src/core/domain/ports/services/LoggerService.js";
import { KnexUserEventStoreDao } from "../../../src/core/infrastructure/persistence/dao/knex/KnexUserEventStoreDao.js";
import { up as createUserEvents } from "../../../src/core/infrastructure/persistence/db/knex/migrations/user_events/20260417000100_create_user_events_tables.js";
import { up as addUserEventDeliveryLeases } from "../../../src/core/infrastructure/persistence/db/knex/migrations/user_events/20260728000200_add_user_event_delivery_leases.js";
import type {
  ConnectedDeviceEvent,
  ConnectedDeviceEventWatcherEffectExecution,
  ConnectedDeviceEventWatcherExecution,
} from "../../../src/modules/devices/domain/entities/ConnectedDevice.js";
import { KnexConnectedDeviceDao } from "../../../src/modules/devices/infrastructure/persistence/dao/knex/KnexConnectedDeviceDao.js";
import { up as createConnectedDevices } from "../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260526000100_create_connected_devices_tables.js";
import { up as addConnectedDeviceEvaluationQueue } from "../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260728000300_add_device_event_evaluation_queue.js";
import { up as addConnectedDeviceAuthority } from "../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260802000100_add_connection_and_watcher_authority.js";
import { up as orderAdmittedDeviceEvents } from "../../../src/modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20261206000600_order_admitted_device_events.js";
import { KnexExecutionRunDao } from "../../../src/modules/executions/infrastructure/persistence/dao/knex/KnexExecutionRunDao.js";
import { up as createExecutionRuns } from "../../../src/modules/executions/infrastructure/persistence/db/knex/migrations/execution_runs/20260221023111_create_execution_runs_table.js";
import { up as addExecutionRunIdempotency } from "../../../src/modules/executions/infrastructure/persistence/db/knex/migrations/execution_runs/20260728000100_add_execution_run_idempotency_key.js";
import { KnexWebhookDeliveryDao } from "../../../src/modules/webhooks/infrastructure/persistence/dao/knex/KnexWebhookDeliveryDao.js";
import { up as createWebhookDeliveries } from "../../../src/modules/webhooks/infrastructure/persistence/db/knex/migrations/webhook_deliveries/20260221022219_create_webhook_deliveries_table.js";
import { up as addWebhookProcessingAuthority } from "../../../src/modules/webhooks/infrastructure/persistence/db/knex/migrations/webhook_deliveries/20260802000100_add_webhook_processing_authority.js";
import { KnexUserDao } from "../../../src/modules/user/infrastructure/persistence/dao/knex/KnexUserDao.js";
import { KnexUserIdentityDao } from "../../../src/modules/user/infrastructure/persistence/dao/knex/KnexUserIdentityDao.js";
import { KnexUserAuthenticatorDao } from "../../../src/modules/user/infrastructure/persistence/dao/knex/KnexUserAuthenticatorDao.js";
import { up as createUserIdentities } from "../../../src/modules/user/infrastructure/persistence/db/knex/migrations/user_identities/20260329000100_create_user_identities_table.js";
import { up as createUsers } from "../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js";
import { up as addUserStateVersion } from "../../../src/modules/user/infrastructure/persistence/db/knex/migrations/users/20260801000200_add_user_state_version.js";
import { up as createOwnerBootstrap } from "../../../src/modules/user/infrastructure/persistence/db/knex/migrations/owner_bootstrap/20260814000100_create_owner_bootstrap_table.js";
import { KnexAuthTokenDao } from "../../../src/modules/auth/infrastructure/persistence/dao/knex/KnexAuthTokenDao.js";
import { KnexAuthorizationSessionRepository } from "../../../src/modules/auth/infrastructure/persistence/repositories/KnexAuthorizationSessionRepository.js";
import { KnexTotpRecoveryCodeDao } from "../../../src/modules/auth/infrastructure/persistence/dao/knex/KnexTotpRecoveryCodeDao.js";
import { up as createAuthTokens } from "../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/auth_tokens/20260110020951_create_auth_tokens_table.js";
import { up as createRefreshTokens } from "../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/refresh_tokens/20250623003825_create_refresh_tokens_table.js";
import { up as createUserAuthenticators } from "../../../src/modules/user/infrastructure/persistence/db/knex/migrations/user_authenticators/20260331000100_create_user_authenticators_table.js";
import { up as addTotpSupport } from "../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/totp/20260402000100_add_totp_support.js";
import type { MicrosoftIdentityGateway } from "../../../src/modules/auth/application/ports/MicrosoftIdentityGateway.js";
import { KnexOAuthTempStateDao } from "../../../src/modules/integrations/infrastructure/persistence/dao/knex/KnexOAuthTempStateDao.js";
import { KnexOAuthTokenDao } from "../../../src/modules/integrations/infrastructure/persistence/dao/knex/KnexOAuthTokenDao.js";
import { up as createOAuthTempStates } from "../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/oauth_temp_states/20260201223720_create_oauth_temp_state_table.js";
import { up as createOAuthTokens } from "../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/oauth_tokens/20260201220535_create_oauth_tokens_table.js";
import { up as addOAuthRefreshCoordination } from "../../../src/modules/integrations/infrastructure/persistence/db/knex/migrations/oauth_tokens/20260801000100_add_refresh_coordination.js";
import { KnexAccountAccessRecoveryRequestDao } from "../../../src/modules/user/infrastructure/persistence/dao/knex/KnexAccountAccessRecoveryRequestDao.js";
import type { OwnerSignInCapabilities } from "../../../src/modules/user/domain/models/OwnerBootstrap.js";
import { up as createAccountRecovery } from "../../../src/modules/user/infrastructure/persistence/db/knex/migrations/account_access_recovery_requests/20260406000100_create_account_access_recovery_requests_table.js";
import { up as addAccountRecoveryClaims } from "../../../src/modules/user/infrastructure/persistence/db/knex/migrations/account_access_recovery_requests/20260801000100_add_recovery_operation_claims.js";
import { KnexConversationParticipantStateDao } from "../../../src/core/infrastructure/persistence/dao/knex/KnexConversationParticipantStateDao.js";
import { KnexNotificationPushEndpointDao } from "../../../src/modules/notifications/infrastructure/persistence/dao/knex/KnexNotificationPushEndpointDao.js";
import { up as createNotificationPushEndpoints } from "../../../src/modules/notifications/infrastructure/persistence/db/knex/migrations/notifications/20260417060000_create_notification_push_endpoints_table.js";
import { KnexWorkspaceRunDao } from "../../../src/modules/workspaces/infrastructure/persistence/dao/knex/KnexWorkspaceRunDao.js";
import { up as createWorkspaceRuns } from "../../../src/modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260221025678_create_workspace_runs_table.js";
import type { ConfigService } from "@gaia-framework/config";
import { KnexTaskDefinitionDao } from "../../../src/core/infrastructure/persistence/dao/knex/KnexTaskDefinitionDao.js";
import { KnexTaskExecutionDao } from "../../../src/core/infrastructure/persistence/dao/knex/KnexTaskExecutionDao.js";
import { up as createScheduledTasks } from "../../../src/core/infrastructure/persistence/db/knex/migrations/scheduled_tasks/20260325000100_create_scheduled_task_tables.js";
import { up as addScheduledTaskVersions } from "../../../src/core/infrastructure/persistence/db/knex/migrations/scheduled_tasks/20260802000200_add_task_versions.js";
import { KnexApiKeyDao } from "../../../src/modules/auth/infrastructure/persistence/dao/knex/KnexApiKeyDao.js";
import { up as createApiKeys } from "../../../src/modules/auth/infrastructure/persistence/db/knex/migrations/api_keys/20250623004803_create_api_keys_table.js";
import { KnexRunDao } from "../../../src/core/infrastructure/persistence/dao/knex/KnexRunDao.js";
import { KnexNotificationDao } from "../../../src/modules/notifications/infrastructure/persistence/dao/knex/KnexNotificationDao.js";
import type { Run } from "../../../src/core/domain/models/runs/Run.js";
import type { MediaReferenceRecorder } from "../../../src/core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js";

const ownerSignInCapabilities: OwnerSignInCapabilities = {
  email: true,
  msentra: true,
  apple: true,
  google: true,
  passkey: { enabled: true, allowedAaguids: null },
};

const microsoftIdentityGateway: MicrosoftIdentityGateway = {
  policy: {
    enabled: true,
    appClientId: "postgres-test-client",
    appRegistrationTenantId: "10000000-0000-4000-8000-000000000001",
    organizationTenantPolicy: { mode: "single", allowedTenantIds: [] },
    enablePersonalAccounts: false,
    requiredDelegatedScopes: ["api.access"],
    authority: "https://login.microsoftonline.com/10000000-0000-4000-8000-000000000001",
  },
  verifyHumanCredential: async () => ({
    ok: false,
    status: 401,
    code: "msentra_invalid_credential",
  }),
  isSessionAllowed: () => true,
};

const runPostgresTests =
  process.env.GAIA_RUN_POSTGRES_MULTI_INSTANCE_TESTS === "true";
const describePostgres = runPostgresTests ? describe : describe.skip;

describePostgres("multi-instance PostgreSQL reliability", function () {
  this.timeout(30_000);

  let admin: Knex;
  let first: Knex;
  let second: Knex;
  let schemaName: string;

  beforeEach(async () => {
    schemaName = `multi_instance_${randomUUID().replaceAll("-", "")}`;
    admin = createPostgresClient();
    await admin.raw("CREATE SCHEMA ??", [schemaName]);
    first = createPostgresClient(schemaName);
    second = createPostgresClient(schemaName);
    await createUsers(first);
    await addUserStateVersion(first);
    await createOwnerBootstrap(first);
    await createApiKeys(first);
    await createUserIdentities(first);
    await createUserAuthenticators(first);
    await addTotpSupport(first);
    await createAuthTokens(first);
    await createRefreshTokens(first);
    await createOAuthTempStates(first);
    await createOAuthTokens(first);
    await addOAuthRefreshCoordination(first);
    await createAccountRecovery(first);
    await addAccountRecoveryClaims(first);
    await createNotificationPushEndpoints(first);
    await createWorkspaceRuns(first);
    await createAdditionalConcurrencyTables(first);
    await createExecutionRuns(first);
    await addExecutionRunIdempotency(first);
    await createWebhookDeliveries(first);
    await addWebhookProcessingAuthority(first);
    await createUserEvents(first);
    await addUserEventDeliveryLeases(first);
    await createConnectedDevices(first);
    await addConnectedDeviceEvaluationQueue(first);
    await addConnectedDeviceAuthority(first);
    await orderAdmittedDeviceEvents(first);
    await createScheduledTasks(first);
    await addScheduledTaskVersions(first);
  });

  afterEach(async () => {
    await first?.destroy();
    await second?.destroy();
    if (admin && schemaName) {
      await admin.raw("DROP SCHEMA IF EXISTS ?? CASCADE", [schemaName]);
    }
    await admin?.destroy();
  });

  it("deduplicates execution runs and external users across connections", async () => {
    const idempotencyKey = "webhook-delivery:delivery-1";
    const now = new Date();
    const [firstRun, secondRun] = await Promise.all([
      new KnexExecutionRunDao(first).createOrGetRun({
        id: randomUUID(),
        idempotencyKey,
        type: "webhook.process",
        status: "queued",
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      }),
      new KnexExecutionRunDao(second).createOrGetRun({
        id: randomUUID(),
        idempotencyKey,
        type: "webhook.process",
        status: "queued",
        attempts: 0,
        createdAt: now,
        updatedAt: now,
      }),
    ]);
    expect(firstRun.run.id).to.equal(secondRun.run.id);
    expect([firstRun.created, secondRun.created].filter(Boolean)).to.have.length(1);

    const [firstUser, secondUser] = await Promise.all([
      new KnexUserDao(first, ownerSignInCapabilities).resolveExternalUser(
        "discord",
        "external-user-1",
        "First",
      ),
      new KnexUserDao(second, ownerSignInCapabilities).resolveExternalUser(
        "discord",
        "external-user-1",
        "Second",
      ),
    ]);
    expect(firstUser.id).to.equal(secondUser.id);
    expect(await first("users").count<{ count: string }>("id as count").first())
      .to.include({ count: "1" });
    expect(
      await first("user_identities")
        .count<{ count: string }>("id as count")
        .first(),
    ).to.include({ count: "1" });
  });

  it("expires orphaned pending device reservations and repairs presence", async () => {
    const userId = randomUUID();
    const deviceId = randomUUID();
    const sessionId = randomUUID();
    const createdAt = new Date("2026-09-02T12:00:00.000Z");
    const sweptAt = new Date("2026-09-02T12:05:00.000Z");
    await first("connected_devices").insert({
      id: deviceId,
      userId,
      runtimeKind: "local_agent",
      status: "online",
      firstSeenAt: createdAt,
      createdAt,
      updatedAt: createdAt,
    });
    await createConnectedDeviceDao(first).createConnection({
      id: randomUUID(),
      userId,
      deviceId,
      sessionId,
      ownerGeneration: 0,
      runtimeKind: "local_agent",
      transport: "local_agent_websocket",
      status: "pending",
      expiresAt: new Date("2026-09-02T12:01:00.000Z"),
      allowedRoots: [],
      permissions: { read: true, write: true, shell: false, gui: false },
      createdAt,
      updatedAt: createdAt,
    });

    const disconnected = await createConnectedDeviceDao(second)
      .markStaleConnectedConnectionsDisconnected(
        new Date("2026-09-02T12:03:30.000Z"),
        sweptAt,
      );

    expect(disconnected).to.be.empty;
    expect((await first("connected_device_connections").where({ sessionId }).first()).status)
      .to.equal("expired");
    expect((await first("connected_devices").where({ id: deviceId }).first()).status)
      .to.equal("offline");
  });

  it("allocates consecutive user-event sequences across connections and rolls back failed appends", async () => {
    await first('users').insert([{ id: 'sequence-user' }, { id: 'other-sequence-user' }]);
    const stores = [new KnexUserEventStoreDao(logger, first), new KnexUserEventStoreDao(logger, second)];
    const event = (id: string, userId = 'sequence-user') => ({
      id, userId, family: 'conversation' as const, type: 'conversation.deleted' as const,
      aggregateType: 'conversation', aggregateId: 'conversation-1', payloadVersion: 1,
      payload: { conversationId: 'conversation-1', reason: 'deleted' as const },
      occurredAt: new Date(), createdAt: new Date(),
    });
    const saved = await Promise.all(Array.from({ length: 20 }, (_, index) =>
      stores[index % 2].append(event('sequence-event-' + index))));
    expect(saved.map(item => item.sequence).sort((a, b) => a - b))
      .to.deep.equal(Array.from({ length: 20 }, (_, index) => index + 1));
    expect((await stores[0].append(event('other-event', 'other-sequence-user'))).sequence).to.equal(1);

    let failure: unknown;
    try {
      await stores[1].append(event('sequence-event-0'));
    } catch (error) {
      failure = error;
    }
    expect(failure).to.be.instanceOf(Error);
    expect((await stores[0].append(event('sequence-after-failure'))).sequence).to.equal(21);
    expect(await stores[1].listAfter('sequence-user', 0, 30)).to.have.length(21);
  });

  it("claims user events and device evaluations disjointly", async () => {
    const userId = randomUUID();
    await first("users").insert({
      id: userId,
      status: "active",
      role: "user",
      type: "user",
    });
    const firstEvents = new KnexUserEventStoreDao(logger, first);
    const secondEvents = new KnexUserEventStoreDao(logger, second);
    for (const index of [1, 2]) {
      await firstEvents.append({
        id: `user-event-${index}`,
        userId,
        family: "conversation",
        type: "conversation.metadata.updated",
        aggregateType: "conversation",
        aggregateId: `conversation-${index}`,
        payloadVersion: 1,
        payload: { conversationId: `conversation-${index}`, reason: "updated" },
        occurredAt: new Date(),
        createdAt: new Date(),
      });
    }
    const now = new Date();
    const [firstClaim, secondClaim] = await Promise.all([
      firstEvents.claimPending({
        ownerId: "worker-1",
        limit: 1,
        now,
        leaseDurationMs: 30_000,
      }),
      secondEvents.claimPending({
        ownerId: "worker-2",
        limit: 1,
        now,
        leaseDurationMs: 30_000,
      }),
    ]);
    expect(firstClaim.events.length + secondClaim.events.length).to.equal(1);
    const winningClaim = firstClaim.events.length === 1
      ? firstClaim
      : secondClaim;
    expect(winningClaim.events[0]?.id).to.equal("user-event-1");
    expect(await firstEvents.completeDelivery(
      ["user-event-1"],
      winningClaim.leaseToken,
      now,
    )).to.equal(1);
    expect((await secondEvents.claimPending({
      ownerId: "worker-3",
      limit: 1,
      now,
      leaseDurationMs: 30_000,
    })).events.map(event => event.id)).to.deep.equal(["user-event-2"]);

    const deviceDao = createConnectedDeviceDao(first);
    const deviceId = randomUUID();
    await first("connected_devices").insert({
      id: deviceId,
      userId,
      runtimeKind: "local_agent",
      status: "connected",
      firstSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
    const event = createDeviceEvent(userId, deviceId);
    await deviceDao.createEventWithEvaluation(event);
    const [deviceClaimOne, deviceClaimTwo] = await Promise.all([
      createConnectedDeviceDao(first).claimEventEvaluationById({
        eventId: event.id,
        ownerId: "worker-1",
        now,
        leaseDurationMs: 30_000,
      }),
      createConnectedDeviceDao(second).claimEventEvaluationById({
        eventId: event.id,
        ownerId: "worker-2",
        now,
        leaseDurationMs: 30_000,
      }),
    ]);
    expect(deviceClaimOne.items.length + deviceClaimTwo.items.length).to.equal(1);
  });

  it("filters device media references written by a different connection", async () => {
    const userId = randomUUID();
    const deviceId = randomUUID();
    const now = new Date();
    await first("connected_devices").insert({
      id: deviceId, userId, runtimeKind: "local_agent", status: "connected",
      firstSeenAt: now, createdAt: now, updatedAt: now,
    });

    const writer = createConnectedDeviceDao(first);
    const reader = createConnectedDeviceDao(second);
    const withMedia = [
      { mediaId: randomUUID() },
      { mediaIds: ["", randomUUID()] },
      { nested: { mediaId: randomUUID() } },
    ];
    const withoutMedia = [undefined, { mediaIds: [] }, { mediaId: " \u00a0 ", mediaIds: ["\t\u2003\ufeff"] }, { note: "mediaId" }];
    const events = [...withMedia, ...withoutMedia].map(payload => ({ ...createDeviceEvent(userId, deviceId), payload }));
    for (const event of events) await writer.createEvent(event);

    const attached = await reader.listEvents(userId, deviceId, { hasMedia: true });
    const plain = await reader.listUserEvents(userId, { hasMedia: false });
    expect(attached.map(event => event.id)).to.have.members(events.slice(0, withMedia.length).map(event => event.id));
    expect(plain.map(event => event.id)).to.have.members(events.slice(withMedia.length).map(event => event.id));
  });

  it("deduplicates watcher and effect claims across connections", async () => {
    const userId = randomUUID();
    const deviceId = randomUUID();
    const watcherId = randomUUID();
    const event = createDeviceEvent(userId, deviceId);
    const now = new Date();
    await first("connected_devices").insert({
      id: deviceId,
      userId,
      runtimeKind: "local_agent",
      status: "connected",
      firstSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await first("connected_device_events").insert({
      ...event,
      payload: null,
      connectionId: null,
    });
    await first("connected_device_event_watchers").insert({
      id: watcherId,
      userId,
      name: "Watcher",
      enabled: true,
      eventType: event.eventType,
      effects: JSON.stringify([]),
      createdAt: now,
      updatedAt: now,
    });

    const firstExecution = createWatcherExecution(
      userId,
      deviceId,
      watcherId,
      event.id,
    );
    const secondExecution = {
      ...firstExecution,
      id: randomUUID(),
    };
    const [persistedOne, persistedTwo] = await Promise.all([
      createConnectedDeviceDao(first)
        .createOrGetEventWatcherExecution(firstExecution),
      createConnectedDeviceDao(second)
        .createOrGetEventWatcherExecution(secondExecution),
    ]);
    expect(persistedOne.id).to.equal(persistedTwo.id);

    const effect = createEffectExecution(persistedOne);
    const [effectClaimOne, effectClaimTwo] = await Promise.all([
      createConnectedDeviceDao(first)
        .claimEventWatcherEffectExecution(effect),
      createConnectedDeviceDao(second)
        .claimEventWatcherEffectExecution({
          ...effect,
          id: randomUUID(),
        }),
    ]);
    expect([effectClaimOne.claimed, effectClaimTwo.claimed].filter(Boolean))
      .to.have.length(1);
    expect(effectClaimOne.execution.id).to.equal(effectClaimTwo.execution.id);
  });

  it("deduplicates a durable device event across API connections", async () => {
    const userId = randomUUID();
    const deviceId = randomUUID();
    const now = new Date();
    await first("connected_devices").insert({
      id: deviceId,
      userId,
      runtimeKind: "local_agent",
      status: "connected",
      firstSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });

    const sourceEventId = randomUUID();
    const sourceEventHash = "a".repeat(64);
    const baseEvent = {
      userId,
      deviceId,
      sessionId: `session-${randomUUID()}`,
      eventType: "device.motion",
      sourceEventId,
      sourceEventHash,
      deliveryMode: "durable_event" as const,
      ingressTransport: "local_agent_websocket" as const,
      severity: "info" as const,
      occurredAt: now,
      receivedAt: now,
    };

    const results = await Promise.all([
      createConnectedDeviceDao(first).ingestEventWithEvaluation({
        id: randomUUID(),
        ...baseEvent,
      }),
      createConnectedDeviceDao(second).ingestEventWithEvaluation({
        id: randomUUID(),
        ...baseEvent,
      }),
    ]);

    expect(results.map(result => result.status).sort())
      .to.deep.equal(["accepted", "duplicate"]);
    expect(Number((await first("connected_device_events").count({ count: "*" }).first())?.count))
      .to.equal(1);
    expect(Number((await first("connected_device_event_evaluations").count({ count: "*" }).first())?.count))
      .to.equal(1);
  });

  it("atomically creates one first-party user and identity across connections", async () => {
    const now = new Date();
    const createUser = (id: string) => ({
      id,
      email: "first-party@example.com",
      name: "First Party",
      status: "active" as const,
      createdAt: now,
      updatedAt: now,
      role: "user" as const,
      type: "user" as const,
    });
    const createIdentity = (userId: string, id: string) => ({
      id,
      userId,
      provider: "msentra",
      providerNamespace: "entra-org:10000000-0000-4000-8000-000000000001" as const,
      providerUserId: "provider-user-1",
      providerUsername: "First Party",
      providerDisplayName: "First Party",
      email: "first-party@example.com",
      verifiedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    const firstUser = createUser(randomUUID());
    const secondUser = createUser(randomUUID());

    const [firstResult, secondResult] = await Promise.all([
      new KnexUserDao(first, ownerSignInCapabilities).registerFirstPartyUser(
        firstUser,
        createIdentity(firstUser.id, randomUUID()),
      ),
      new KnexUserDao(second, ownerSignInCapabilities).registerFirstPartyUser(
        secondUser,
        createIdentity(secondUser.id, randomUUID()),
      ),
    ]);

    expect([firstResult.status, secondResult.status].sort()).to.deep.equal([
      "created",
      "existing_identity",
    ]);
    expect(await first("users").count<{ count: string }>("id as count").first())
      .to.include({ count: "1" });
    expect(
      await first("user_identities")
        .count<{ count: string }>("id as count")
        .first(),
    ).to.include({ count: "1" });
  });

  it("consumes one-time security artifacts and enrollment claims once across connections", async () => {
    const userId = randomUUID();
    const now = new Date();
    await first("users").insert({ id: userId, status: "active", role: "user", type: "user" });
    await first("auth_tokens").insert({
      id: randomUUID(),
      userId,
      tokenHash: Buffer.from("challenge"),
      type: "passkey_login_challenge",
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
    });
    const authTokenId = (await first("auth_tokens").first("id")).id;
    const authClaims = await Promise.all([
      new KnexAuthTokenDao(first).markUsed(authTokenId),
      new KnexAuthTokenDao(second).markUsed(authTokenId),
    ]);
    expect(authClaims.filter(Boolean)).to.have.length(1);

    await first("totp_recovery_codes").insert({
      id: randomUUID(), userId, codeHash: "hash", createdAt: now,
    });
    const recoveryCodeId = (await first("totp_recovery_codes").first("id")).id;
    const codeClaims = await Promise.all([
      new KnexTotpRecoveryCodeDao(first).markUsed(recoveryCodeId),
      new KnexTotpRecoveryCodeDao(second).markUsed(recoveryCodeId),
    ]);
    expect(codeClaims.filter(Boolean)).to.have.length(1);

    const oauthState = new KnexOAuthTempStateDao(first);
    const continuation = { kind: "github_app_installation_link", installationId: "42" };
    await oauthState.createTempState(userId, "state-1", {
      expiresAt: Date.now() + 60_000,
      continuation,
    });
    const stateClaims = await Promise.all([
      oauthState.consumeTempState("state-1"),
      new KnexOAuthTempStateDao(second).consumeTempState("state-1"),
    ]);
    expect(stateClaims.filter(Boolean)).to.have.length(1);
    expect(stateClaims.find(Boolean)?.continuation).to.deep.equal(continuation);

    const sessionId = randomUUID();
    const refreshId = randomUUID();
    const refreshRepository = new KnexAuthorizationSessionRepository(
      first,
      microsoftIdentityGateway,
    );
    await refreshRepository.create({
      id: sessionId,
      userId,
      clientId: "gaia-cli",
      scopes: ["openid", "offline_access"],
      assuranceLevel: "baseline",
      authenticationMethods: ["pwd"],
      authenticatedAt: now,
      authSessionVersion: 0,
      idleExpiresAt: new Date(now.getTime() + 60_000),
      absoluteExpiresAt: new Date(now.getTime() + 120_000),
      lastRefreshedAt: now,
      lastUsedAt: now,
      createdAt: now,
      updatedAt: now,
    }, {
      id: refreshId,
      sessionId,
      selector: "refresh-selector",
      secretHash: "11".repeat(32),
      generation: 0,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    });
    const rotationRepositories = [
      refreshRepository,
      new KnexAuthorizationSessionRepository(second, microsoftIdentityGateway),
    ];
    const rotations = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        rotationRepositories[index % rotationRepositories.length].rotate(
          refreshRotation(`attempt-${index}`, sessionId, now),
        )),
    );
    expect(rotations.filter(result => result.status === "rotated")).to.have.length(1);
    expect(rotations.filter(result => result.status === "replayed")).to.have.length(19);
    expect(await refreshRepository.findActive(sessionId, userId, 0, new Date())).to.be.null;

    const connectedDao = createConnectedDeviceDao(first);
    const enrollmentId = randomUUID();
    await connectedDao.createEnrollment({
      id: enrollmentId,
      userId,
      status: "pending",
      runtimeKind: "local_agent",
      requestedTransport: "local_agent_websocket",
      userCodeHash: "hash",
      userCodeLookupHash: "lookup",
      redeemAttemptCount: 0,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    });
    const enrollmentClaims = await Promise.all([
      connectedDao.claimPendingEnrollment(enrollmentId, { status: "consumed", consumedAt: now, updatedAt: now }),
      createConnectedDeviceDao(second).claimPendingEnrollment(enrollmentId, { status: "consumed", consumedAt: now, updatedAt: now }),
    ]);
    expect(enrollmentClaims.filter(Boolean)).to.have.length(1);
  });

  it("coordinates provider refresh and recovery transitions across connections", async () => {
    const userId = randomUUID();
    const now = new Date();
    await first("users").insert({ id: userId, email: "user@example.com", status: "active", role: "user", type: "user" });
    const oauthFirst = new KnexOAuthTokenDao(oauthConfig, first);
    const credential = await oauthFirst.storeTokens({
      userId,
      provider: "github",
      providerAccountId: "account-1",
      providerAccountUsername: "octocat",
      accessToken: "access",
      refreshToken: "refresh",
      authType: "oauth",
      metadata: {},
    });
    const credentialVersion = credential.credentialVersion ?? 0;
    const refreshClaims = await Promise.all([
      oauthFirst.claimRefresh(credential.id, credentialVersion, "lease-1", new Date(now.getTime() + 15_000), now),
      new KnexOAuthTokenDao(oauthConfig, second).claimRefresh(credential.id, credentialVersion, "lease-2", new Date(now.getTime() + 15_000), now),
    ]);
    expect(refreshClaims.filter(Boolean)).to.have.length(1);

    const recoveryFirst = new KnexAccountAccessRecoveryRequestDao(first, ownerSignInCapabilities);
    const request = await recoveryFirst.create(createRecoveryRequest(userId));
    const transitionResults = await Promise.all([
      recoveryFirst.saveIfVersion({ ...request, approvedAt: now }, 0, [{
        id: `${request.id}:1:approved_security`, requestId: request.id, kind: "approved_security", context: {},
      }]),
      new KnexAccountAccessRecoveryRequestDao(second, ownerSignInCapabilities).saveIfVersion({ ...request, rejectedAt: now }, 0, [{
        id: `${request.id}:1:rejected_security`, requestId: request.id, kind: "rejected_security", context: {},
      }]),
    ]);
    expect(transitionResults.filter(Boolean)).to.have.length(1);
    expect(await first("account_access_recovery_effects")).to.have.length(1);

    const effectRequestInput = createRecoveryRequest(userId);
    await recoveryFirst.create(effectRequestInput, [
      { id: randomUUID(), requestId: effectRequestInput.id, kind: "approved_security", context: {} },
      { id: randomUUID(), requestId: effectRequestInput.id, kind: "approved_notification", context: {} },
    ]);
    const claimedEffects = await Promise.all([
      recoveryFirst.claimNextEffect(new Date(), "effect-lease-1", new Date(Date.now() + 15_000)),
      new KnexAccountAccessRecoveryRequestDao(second, ownerSignInCapabilities).claimNextEffect(new Date(), "effect-lease-2", new Date(Date.now() + 15_000)),
    ]);
    expect(claimedEffects.filter(Boolean)).to.have.length(2);
    expect(new Set(claimedEffects.map(effect => effect?.id)).size).to.equal(2);
  });

  it("prevents a stale provider refresh from overwriting lifecycle metadata", async () => {
    const userId = randomUUID();
    const now = new Date();
    await first("users").insert({
      id: userId,
      email: "lifecycle@example.com",
      status: "active",
      role: "user",
      type: "user",
    });
    const firstDao = new KnexOAuthTokenDao(oauthConfig, first);
    const secondDao = new KnexOAuthTokenDao(oauthConfig, second);
    const credential = await firstDao.storeTokens({
      userId,
      provider: "github",
      providerAccountId: "installation-lifecycle",
      providerAccountUsername: "shared-org",
      accessToken: "access",
      refreshToken: "refresh",
      authType: "app_installation",
      metadata: { accountType: "Organization" },
    });
    const version = credential.credentialVersion ?? 0;
    expect(await firstDao.claimRefresh(
      credential.id,
      version,
      "stale-lease",
      new Date(now.getTime() + 60_000),
      now,
    )).to.not.be.null;

    await secondDao.updateMetadataByProviderAccountId("github", "installation-lifecycle", {
      suspended: true,
    });

    expect(await firstDao.completeRefresh(
      credential.id,
      version,
      "stale-lease",
      { accessToken: "stale-access", metadata: { accountType: "Organization" } },
      new Date(),
    )).to.be.null;
    const updated = await secondDao.findById(credential.id);
    expect(updated?.metadata).to.deep.equal({ accountType: "Organization", suspended: true });
    expect(updated?.credentialVersion).to.equal(version + 1);
    expect(updated?.refreshLeaseToken).to.be.null;
  });

  it("keeps cursors, push endpoints, and workspace terminal state monotonic across connections", async () => {
    const userId = randomUUID();
    await first("users").insert({ id: userId, status: "active", role: "user", type: "user" });
    const older = new Date("2026-08-01T12:00:00.000Z");
    const newer = new Date("2026-08-01T12:01:00.000Z");
    await Promise.all([
      new KnexConversationParticipantStateDao(logger, first).advanceReadCursor("conversation-1", userId, 10, older),
      new KnexConversationParticipantStateDao(logger, second).advanceReadCursor("conversation-1", userId, 5, newer),
    ]);
    const cursor = await first("conversation_participant_state").where({ conversationId: "conversation-1", userId }).first();
    expect(Number(cursor.lastReadMessageSequence)).to.equal(10);
    expect(new Date(cursor.lastReadAt).getTime()).to.equal(newer.getTime());

    const endpointInput = {
      userId,
      provider: "web_push" as const,
      deviceType: "browser" as const,
      deviceId: "device-1",
      address: "https://push.example/endpoint",
      subscription: { keys: {} },
    };
    const endpoints = await Promise.all([
      new KnexNotificationPushEndpointDao(first).upsert(endpointInput),
      new KnexNotificationPushEndpointDao(second).upsert(endpointInput),
    ]);
    expect(endpoints[0].id).to.equal(endpoints[1].id);
    await Promise.all([
      new KnexNotificationPushEndpointDao(first).markDeliveryFailure(endpoints[0].id, newer, "failure", 2),
      new KnexNotificationPushEndpointDao(second).markDeliveryFailure(endpoints[0].id, newer, "failure", 2),
    ]);
    const endpoint = await first("notification_push_endpoints").where({ id: endpoints[0].id }).first();
    expect(Number(endpoint.failureCount)).to.equal(2);
    expect(endpoint.status).to.equal("disabled");

    const workspaceFirst = new KnexWorkspaceRunDao(first, noOpMediaReferenceRecorder);
    const workspaceRunId = randomUUID();
    const parentRunId = randomUUID();
    await workspaceFirst.create({
      id: workspaceRunId,
      userId,
      parentRunId,
      status: "running",
      runnerImage: "runner:immutable",
      runnerProvider: "docker",
    });
    expect(await first.schema.hasColumn("workspace_runs", "parentRunId")).to.equal(true);
    expect((await workspaceFirst.findByParentRunId(parentRunId, userId)).map(run => run.id))
      .to.deep.equal([workspaceRunId]);
    const terminal = await Promise.all([
      workspaceFirst.transitionStatus(workspaceRunId, ["running"], "completed", { outputs: { artifacts: [] }, finishedAt: newer }),
      new KnexWorkspaceRunDao(second, noOpMediaReferenceRecorder).transitionStatus(workspaceRunId, ["running"], "failed", { lastError: "failed", finishedAt: newer }),
    ]);
    expect(terminal.filter(Boolean)).to.have.length(1);

    const placeholderUserId = randomUUID();
    const firstTargetUserId = randomUUID();
    const secondTargetUserId = randomUUID();
    await first("users").insert([
      { id: placeholderUserId, status: "active", role: "user", type: "user" },
      { id: firstTargetUserId, status: "active", role: "user", type: "user" },
      { id: secondTargetUserId, status: "active", role: "user", type: "user" },
    ]);
    const identityDao = new KnexUserIdentityDao(first, ownerSignInCapabilities);
    const identityId = randomUUID();
    const identity = {
      id: identityId,
      userId: placeholderUserId,
      provider: "discord" as const,
      providerNamespace: "global" as const,
      providerUserId: `discord-${randomUUID()}`,
      createdAt: older,
      updatedAt: older,
    };
    await identityDao.save(identity);
    const identityTransfers = await Promise.all([
      identityDao.transferOwnership({ ...identity, userId: firstTargetUserId, updatedAt: newer }, placeholderUserId),
      new KnexUserIdentityDao(second, ownerSignInCapabilities).transferOwnership({ ...identity, userId: secondTargetUserId, updatedAt: newer }, placeholderUserId),
    ]);
    expect(identityTransfers.filter(Boolean)).to.have.length(1);

    const authenticatorId = randomUUID();
    const authenticatorDao = new KnexUserAuthenticatorDao(first, ownerSignInCapabilities);
    const authenticator = {
      id: authenticatorId,
      userId,
      type: "webauthn" as const,
      credentialId: `credential-${randomUUID()}`,
      signCount: 0,
      createdAt: older,
      updatedAt: older,
    };
    await authenticatorDao.save(authenticator);
    await Promise.all([
      authenticatorDao.recordPasskeyUse(authenticatorId, { signCount: 10, usedAt: newer }),
      new KnexUserAuthenticatorDao(second, ownerSignInCapabilities).recordPasskeyUse(authenticatorId, { signCount: 5, usedAt: older }),
    ]);
    expect((await authenticatorDao.findById(authenticatorId))?.signCount).to.equal(10);

    await new KnexUserAuthenticatorDao(second, ownerSignInCapabilities).save({
      ...authenticator,
      nickname: "Concurrent metadata update",
      updatedAt: new Date(newer.getTime() + 1_000),
    });
    const updatedAuthenticator = await authenticatorDao.findById(authenticatorId);
    expect(updatedAuthenticator?.nickname).to.equal("Concurrent metadata update");
    expect(updatedAuthenticator?.signCount).to.equal(10);
  });

  it("preserves connection, webhook, task, watcher, and usage authority across connections", async () => {
    const userId = randomUUID();
    const deviceId = randomUUID();
    const sessionId = randomUUID();
    const now = new Date("2026-08-02T12:00:00.000Z");
    const later = new Date(now.getTime() + 60_000);
    await first("users").insert({ id: userId, status: "active", role: "user", type: "user" });
    await first("connected_devices").insert({
      id: deviceId,
      userId,
      runtimeKind: "local_agent",
      status: "connected",
      firstSeenAt: now,
      createdAt: now,
      updatedAt: now,
    });
    const connection = {
      id: randomUUID(),
      userId,
      deviceId,
      sessionId,
      runtimeKind: "local_agent" as const,
      transport: "local_agent_websocket" as const,
      status: "connected" as const,
      connectedAt: now,
      lastHeartbeatAt: now,
      allowedRoots: [],
      permissions: { read: true, write: true, shell: false, gui: false },
      createdAt: now,
      updatedAt: now,
    };
    const firstDevices = createConnectedDeviceDao(first);
    const secondDevices = createConnectedDeviceDao(second);
    expect(await firstDevices.activateLocalAgentConnection({
      ...connection,
      ownerGeneration: 1,
    })).to.not.be.null;
    expect(await secondDevices.activateLocalAgentConnection({
      ...connection,
      ownerGeneration: 2,
      connectedAt: later,
      lastHeartbeatAt: later,
      updatedAt: later,
    })).to.not.be.null;
    const staleConnectionWrites = await Promise.all([
      firstDevices.touchLocalAgentConnection(sessionId, 1, new Date(later.getTime() + 1_000)),
      secondDevices.disconnectLocalAgentConnection(sessionId, 1, new Date(later.getTime() + 2_000)),
    ]);
    expect(staleConnectionWrites).to.deep.equal([false, false]);
    expect(await first("connected_device_connections").where({ sessionId }).first())
      .to.deep.include({ status: "connected", ownerGeneration: "2" });
    expect((await first("connected_devices").where({ id: deviceId }).first()).status)
      .to.equal("online");

    const runId = randomUUID();
    const deliveryId = randomUUID();
    await first("execution_runs").insert({
      id: runId,
      type: "webhook.process",
      status: "queued",
      triggerKind: "webhook_delivery",
      triggerId: deliveryId,
      attempts: 0,
      createdAt: now,
      updatedAt: now,
    });
    await first("webhook_deliveries").insert({
      id: deliveryId,
      provider: "github",
      externalId: `delivery-${deliveryId}`,
      event: "push",
      status: "queued",
      attempts: 0,
      receivedAt: now,
      payload: {},
    });
    const firstWebhooks = new KnexWebhookDeliveryDao(first);
    const secondWebhooks = new KnexWebhookDeliveryDao(second);
    const firstToken = randomUUID();
    const secondToken = randomUUID();
    expect(await firstWebhooks.claimProcessing({
      runId,
      deliveryId,
      attempts: 1,
      token: firstToken,
      ownerId: "worker-1",
      now,
      leaseExpiresAt: new Date(now.getTime() + 1_000),
    })).to.equal(true);
    expect(await secondWebhooks.claimProcessing({
      runId,
      deliveryId,
      attempts: 2,
      token: secondToken,
      ownerId: "worker-2",
      now: new Date(now.getTime() + 2_000),
      leaseExpiresAt: new Date(now.getTime() + 62_000),
    })).to.equal(true);
    const terminalWrites = await Promise.all([
      firstWebhooks.completeProcessing({
        runId,
        deliveryId,
        token: firstToken,
        now: new Date(now.getTime() + 3_000),
        runStatus: "failed",
        deliveryStatus: "failed",
        attempts: 1,
      }),
      secondWebhooks.completeProcessing({
        runId,
        deliveryId,
        token: secondToken,
        now: new Date(now.getTime() + 3_000),
        runStatus: "succeeded",
        deliveryStatus: "processed",
        attempts: 2,
      }),
    ]);
    expect(terminalWrites).to.deep.equal([false, true]);

    const taskId = randomUUID();
    const executionId = randomUUID();
    const definitions = new KnexTaskDefinitionDao(logger, first);
    const otherDefinitions = new KnexTaskDefinitionDao(logger, second);
    await definitions.save({
      id: taskId,
      userId,
      triggerType: "schedule",
      executionMode: "message",
      status: "active",
      conversationRoutingPolicy: "dedicated_conversation",
      deliveryChannels: ["conversation"],
      schedule: { dueAt: now, timezone: "UTC" },
      payload: { kind: "message", content: [{ type: "text", text: "test" }] },
      nextTriggerAt: now,
      createdAt: now,
      updatedAt: now,
    });
    const staleTask = await definitions.getById(taskId);
    await otherDefinitions.pause(taskId, later);
    staleTask!.status = "completed";
    expect(await definitions.tryUpdate(staleTask!)).to.be.null;
    expect((await definitions.getById(taskId))?.status).to.equal("paused");

    const executions = new KnexTaskExecutionDao(logger, first);
    const otherExecutions = new KnexTaskExecutionDao(logger, second);
    await executions.create({
      id: executionId,
      taskDefinitionId: taskId,
      userId,
      executionMode: "message",
      status: "running",
      scheduledFor: now,
      startedAt: now,
      deliveryChannels: ["conversation"],
      createdAt: now,
      updatedAt: now,
    });
    const firstExecution = await executions.getById(executionId);
    const secondExecution = await otherExecutions.getById(executionId);
    firstExecution!.status = "completed";
    secondExecution!.status = "failed";
    const executionResults = await Promise.all([
      executions.tryUpdate(firstExecution!),
      otherExecutions.tryUpdate(secondExecution!),
    ]);
    expect(executionResults.filter(Boolean)).to.have.length(1);

    const watcherId = randomUUID();
    const firstEvent = createDeviceEvent(userId, deviceId);
    const secondEvent = createDeviceEvent(userId, deviceId);
    await first("connected_device_events").insert([
      { ...firstEvent, payload: null, connectionId: null },
      { ...secondEvent, payload: null, connectionId: null },
    ]);
    await first("connected_device_event_watchers").insert({
      id: watcherId,
      userId,
      name: "Admission watcher",
      enabled: true,
      eventType: firstEvent.eventType,
      cooldownSeconds: 300,
      hourlyAttemptLimit: 12,
      effects: JSON.stringify([]),
      createdAt: now,
      updatedAt: now,
    });
    const watcher = (await firstDevices.listEventWatchers(userId))[0]!;
    const admissionResults = await Promise.all([
      firstDevices.reserveEventWatcherExecution({
        watcher,
        execution: createWatcherExecution(userId, deviceId, watcherId, firstEvent.id),
        admittedAt: now,
      }),
      secondDevices.reserveEventWatcherExecution({
        watcher,
        execution: createWatcherExecution(userId, deviceId, watcherId, secondEvent.id),
        admittedAt: now,
      }),
    ]);
    expect(admissionResults.filter(result => result.claimed)).to.have.length(1);
    expect(admissionResults.filter(result => !result.claimed).map(result => result.reason))
      .to.deep.equal(["cooldown"]);

    const apiKeyId = randomUUID();
    await first("api_keys").insert({
      id: apiKeyId,
      userId,
      name: "test",
      hashedSecret: "hash",
      createdBy: userId,
      createdAt: now,
      updatedAt: now,
    });
    await Promise.all([
      new KnexApiKeyDao(first).touchLastUsedAt(apiKeyId, later),
      new KnexApiKeyDao(second).touchLastUsedAt(apiKeyId, now),
    ]);
    const apiKey = await first("api_keys").where({ id: apiKeyId }).first();
    expect(new Date(apiKey.lastUsedAt).getTime()).to.equal(later.getTime());
    expect(new Date(apiKey.updatedAt).getTime()).to.equal(later.getTime());
  });

  it("treats malformed and missing Run IDs alike on PostgreSQL", async () => {
    await first.raw("ALTER TABLE runs ALTER COLUMN id TYPE uuid USING id::uuid");
    const runs = new KnexRunDao(logger, first, noOpMediaReferenceRecorder);
    expect(await runs.getById("missing")).to.be.null;
    expect(await runs.getById(randomUUID())).to.be.null;
  });

  it("prevents Run lifecycle regression and preserves independent notification state", async () => {
    const now = new Date("2026-08-03T12:00:00.000Z");
    const run: Run = {
      id: randomUUID(),
      conversationId: randomUUID(),
      triggerMessageId: randomUUID(),
      userId: randomUUID(),
      status: "queued",
      engineType: "native",
      createdAt: now,
      updatedAt: now,
    };
    const firstRuns = new KnexRunDao(logger, first, noOpMediaReferenceRecorder);
    const secondRuns = new KnexRunDao(logger, second, noOpMediaReferenceRecorder);
    await firstRuns.save(run);
    const workerSnapshot = await firstRuns.getById(run.id) as Run;
    const dispatchSnapshot = await secondRuns.getById(run.id) as Run;
    workerSnapshot.status = "running";
    workerSnapshot.updatedAt = new Date(now.getTime() + 1_000);
    await firstRuns.update(workerSnapshot);
    dispatchSnapshot.engineExecutionId = `bullmq:${run.id}`;
    dispatchSnapshot.updatedAt = new Date(now.getTime() + 2_000);
    const authoritativeRun = await secondRuns.update(dispatchSnapshot);
    expect(authoritativeRun.status).to.equal("running");
    expect(authoritativeRun.engineExecutionId).to.equal(`bullmq:${run.id}`);

    const cancellation = await firstRuns.getById(run.id) as Run;
    const staleWorker = await secondRuns.getById(run.id) as Run;
    cancellation.cancelRequestedAt = new Date(now.getTime() + 3_000);
    cancellation.statusDetail = "cancelling";
    cancellation.updatedAt = cancellation.cancelRequestedAt;
    await firstRuns.update(cancellation);
    staleWorker.status = "completed";
    staleWorker.completedAt = new Date(now.getTime() + 4_000);
    staleWorker.updatedAt = staleWorker.completedAt;
    const cancelledAuthority = await secondRuns.update(staleWorker);
    expect(cancelledAuthority.status).to.equal("running");
    expect(cancelledAuthority.statusDetail).to.equal("cancelling");

    const firstNotifications = new KnexNotificationDao(first);
    const secondNotifications = new KnexNotificationDao(second);
    const notification = await firstNotifications.create({
      userId: run.userId,
      type: "test",
      title: "Title",
      preview: "Preview",
    });
    await Promise.all([
      firstNotifications.setReadState(run.userId, notification.id, true),
      secondNotifications.setArchivedState(run.userId, notification.id, true),
    ]);
    const authoritativeNotification = await firstNotifications.getByIdForUser(run.userId, notification.id);
    expect(authoritativeNotification?.read).to.equal(true);
    expect(authoritativeNotification?.archived).to.equal(true);
  });
});

const logger: LoggerService = {
  debug() {},
  error() {},
  info() {},
  warn() {},
};

const oauthConfig = {
  getString(key: string): string {
    if (key !== "integrations.oauthTokenEncryptionKey") throw new Error(`Unexpected configuration key: ${key}`);
    return "00".repeat(32);
  },
} as ConfigService;

function refreshRotation(suffix: string, sessionId: string, now: Date) {
  return {
    selector: "refresh-selector",
    secretHash: "11".repeat(32),
    expectedClientId: "gaia-cli",
    idleLifetimeMs: 60_000,
    now,
    replacement: {
      id: randomUUID(),
      sessionId,
      selector: `replacement-${suffix}-${randomUUID()}`,
      secretHash: "22".repeat(32),
      generation: 1,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    },
  };
}

function createRecoveryRequest(userId: string) {
  return {
    id: randomUUID(),
    userId,
    email: "user@example.com",
    recoveryType: "lost_all_factors" as const,
    requiresAdminApproval: true,
    requestedIp: "127.0.0.1",
    requestedUserAgent: "postgres-test",
    availableAt: new Date("2026-08-01T12:00:00.000Z"),
    expiresAt: new Date("2026-08-02T12:00:00.000Z"),
    emailVerifiedAt: new Date("2026-08-01T12:00:00.000Z"),
    approvedAt: null,
    approvedByUserId: null,
    rejectedAt: null,
    rejectedByUserId: null,
    rejectionReason: null,
    canceledAt: null,
    canceledByUserId: null,
    lockedAt: null,
    lockedUntil: null,
    lockReason: null,
    completedAt: null,
    completedByIp: null,
    completedUserAgent: null,
    stateVersion: 0,
    operationToken: null,
    operationExpiresAt: null,
  };
}

async function createAdditionalConcurrencyTables(knex: Knex): Promise<void> {
  await knex.schema.createTable("conversation_participant_state", table => {
    table.string("conversationId").notNullable();
    table.string("userId").notNullable();
    table.integer("summaryVersion").notNullable().defaultTo(0);
    table.bigInteger("lastReadMessageSequence").nullable();
    table.timestamp("lastReadAt", { useTz: true }).nullable();
    table.timestamp("createdAt", { useTz: true }).notNullable();
    table.timestamp("updatedAt", { useTz: true }).notNullable();
    table.primary(["conversationId", "userId"]);
  });
  await knex.schema.createTable("runs", table => {
    table.string("id").primary();
    table.string("conversationId").notNullable();
    table.string("triggerMessageId").notNullable();
    table.string("userId").notNullable();
    table.string("origin").nullable();
    table.string("taskDefinitionId").nullable();
    table.string("taskExecutionId").nullable();
    table.string("deviceEventWatcherId").nullable();
    table.string("deviceEventId").nullable();
    table.string("status").notNullable();
    table.string("statusDetail").nullable();
    table.timestamp("cancelRequestedAt", { useTz: true }).nullable();
    table.string("engineType").notNullable();
    table.string("engineExecutionId").nullable();
    table.string("resultMessageId").nullable();
    table.text("errorMessage").nullable();
    table.string("errorCode").nullable();
    table.boolean("errorRetryable").nullable();
    table.timestamp("createdAt", { useTz: true }).notNullable();
    table.timestamp("updatedAt", { useTz: true }).notNullable();
    table.timestamp("completedAt", { useTz: true }).nullable();
  });
  await knex.schema.createTable("notifications", table => {
    table.string("id").primary();
    table.string("userId").notNullable();
    table.string("type").notNullable();
    table.string("title").notNullable();
    table.string("preview").notNullable();
    table.text("body").nullable();
    table.boolean("read").notNullable();
    table.boolean("archived").notNullable();
    table.string("priority").notNullable();
    table.text("action").nullable();
    table.string("sourceType").nullable();
    table.string("sourceId").nullable();
    table.text("metadata").nullable();
    table.timestamp("createdAt", { useTz: true }).notNullable();
    table.timestamp("updatedAt", { useTz: true }).notNullable();
    table.timestamp("readAt", { useTz: true }).nullable();
    table.timestamp("archivedAt", { useTz: true }).nullable();
  });
}

const noOpMediaReferenceRecorder: MediaReferenceRecorder = {
  addReferences: async () => undefined,
  replaceReferences: async () => undefined,
  deleteReferences: async () => undefined,
  deleteReferencesForOwners: async () => undefined,
};

function createConnectedDeviceDao(knex: Knex): KnexConnectedDeviceDao {
  return new KnexConnectedDeviceDao(knex, noOpMediaReferenceRecorder);
}

function createDeviceEvent(
  userId: string,
  deviceId: string,
): ConnectedDeviceEvent {
  const now = new Date();
  return {
    id: randomUUID(),
    userId,
    deviceId,
    sessionId: `session-${randomUUID()}`,
    eventType: "device.motion",
    ingressTransport: "local_agent_websocket",
    severity: "info",
    occurredAt: now,
    receivedAt: now,
  };
}

function createWatcherExecution(
  userId: string,
  deviceId: string,
  watcherId: string,
  eventId: string,
): ConnectedDeviceEventWatcherExecution {
  return {
    id: randomUUID(),
    userId,
    watcherId,
    eventId,
    deviceId,
    status: "pending",
    createdAt: new Date(),
  };
}

function createEffectExecution(
  parent: ConnectedDeviceEventWatcherExecution,
): ConnectedDeviceEventWatcherEffectExecution {
  return {
    id: randomUUID(),
    userId: parent.userId,
    executionId: parent.id,
    watcherId: parent.watcherId,
    eventId: parent.eventId,
    deviceId: parent.deviceId,
    effectId: "effect-1",
    effectType: "notify",
    status: "pending",
    startedAt: new Date(),
  };
}

function createPostgresClient(searchPath?: string): Knex {
  const databaseHostOrUrl = process.env.POSTGRES_DATABASE_URL;
  const databaseUrl = databaseHostOrUrl
    && /^postgres(?:ql)?:\/\//i.test(databaseHostOrUrl)
    ? databaseHostOrUrl
    : undefined;
  const ssl = process.env.POSTGRES_DATABASE_SSL_ENABLED === "true"
    ? {
        rejectUnauthorized:
          process.env.POSTGRES_DATABASE_SSL_REJECT_UNAUTHORIZED !== "false",
      }
    : undefined;
  return createKnex({
    client: "pg",
    connection: databaseUrl
      ? { connectionString: databaseUrl, ssl }
      : {
          host: databaseHostOrUrl ?? "localhost",
          port: Number(process.env.POSTGRES_PORT ?? 5432),
          database: process.env.POSTGRES_DATABASE_NAME ?? "gaia",
          user: process.env.POSTGRES_USER,
          password: process.env.POSTGRES_PASSWORD,
          ssl,
        },
    ...(searchPath ? { searchPath: [searchPath] } : {}),
    pool: { min: 0, max: 2 },
  });
}
