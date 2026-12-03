import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GUI_CONTROL_NOT_ADMITTED, GUI_ACTIVITY_FRESH_ADMISSION } from '../../shared/runtime/workspaces/WorkspaceGuiInvocationAdmission.js';
import { up as workspaceRouting } from '../../modules/workspaces/infrastructure/persistence/db/knex/migrations/workspace_runs/20260726000100_add_workspace_routed_invocations.js';
import { expect } from "chai";
import knex, { Knex } from "knex";
import { up as createTable } from "../../modules/devices/infrastructure/persistence/db/knex/migrations/connected_devices/20260726000200_add_connected_device_routed_invocations.js";
import { KnexRoutedInvocationMetadataStore } from "./KnexRoutedInvocationMetadataStore.js";

describe("KnexRoutedInvocationMetadataStore", () => {
  let knexClient: Knex;

  beforeEach(async () => {
    knexClient = knex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
    await createTable(knexClient);
  });

  afterEach(async () => {
    await knexClient.destroy();
  });

  it('seals only exact fresh never-entered activity admissions and never upgrades legacy or entered history', async () => {
    await workspaceRouting(knexClient);
    const store = new KnexRoutedInvocationMetadataStore(knexClient, 'workspace_routed_invocations');
    const identity = { invocationId: 'fresh', targetId: 'workspace', action: 'write_file', requestHash: 'a'.repeat(64) };
    const input = { ...identity, idempotencyKey: identity.invocationId, ownerGeneration: 1, deadlineAt: new Date(Date.now() + 60_000), freshGuiActivity: true as const };
    await store.begin(input);
    const before = await knexClient('workspace_routed_invocations').where({ invocationId: 'fresh' }).first();
    for (const wrong of [{ ...identity, requestHash: 'b'.repeat(64) }, { ...identity, action: 'exec' }, { ...identity, targetId: 'foreign' }]) {
      assert.equal(await store.refuseOriginalGuiActivity(wrong), false);
    }
    assert.equal(await store.refuseOriginalGuiActivity(identity), true);
    assert.equal(await store.enterGuiActivityDispatch(identity), false);
    await store.update({ invocationId: 'fresh', status: 'dispatched' });
    const after = await knexClient('workspace_routed_invocations').where({ invocationId: 'fresh' }).first();
    assert.equal(after.status, 'failed'); assert.equal(after.sanitizedErrorCode, GUI_CONTROL_NOT_ADMITTED); assert.equal(after.resultHash, null);
    for (const key of ['invocationId', 'targetId', 'action', 'idempotencyKey', 'requestHash', 'ownerGeneration', 'deadlineAt', 'createdAt']) assert.deepEqual(after[key], before[key]);
    const entered = { ...identity, invocationId: 'entered' };
    await store.begin({ ...input, ...entered, idempotencyKey: entered.invocationId });
    assert.equal(await store.enterGuiActivityDispatch(entered), true);
    assert.equal(await store.refuseOriginalGuiActivity(entered), false);
    const legacy = { ...identity, invocationId: 'legacy' };
    await store.begin({ ...input, ...legacy, idempotencyKey: legacy.invocationId, freshGuiActivity: undefined });
    const existing = await store.begin({ ...input, ...legacy, idempotencyKey: legacy.invocationId });
    assert.equal(existing.created, false); assert.notEqual(existing.sanitizedErrorCode, GUI_ACTIVITY_FRESH_ADMISSION);
    assert.equal(await store.refuseOriginalGuiActivity(legacy), false);
    await store.update({ invocationId: 'legacy', status: 'outcome_unknown' });
    assert.equal(await store.enterGuiActivityDispatch(legacy), false);
    assert.equal(await store.refuseOriginalGuiActivity(legacy), false);
  });

  it('serializes send versus refusal across two actual SQLite connections using the original metadata row', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'gaia-gui-admission-cas-'));
    const filename = join(directory, 'metadata.sqlite');
    const first = knex({ client: 'better-sqlite3', connection: { filename }, useNullAsDefault: true });
    const second = knex({ client: 'better-sqlite3', connection: { filename }, useNullAsDefault: true });
    try {
      await workspaceRouting(first);
      const a = new KnexRoutedInvocationMetadataStore(first, 'workspace_routed_invocations');
      const b = new KnexRoutedInvocationMetadataStore(second, 'workspace_routed_invocations');
      for (const reverse of [false, true]) {
        const identity = { invocationId: 'race-' + reverse, targetId: 'workspace', action: 'git_fetch', requestHash: 'a'.repeat(64) };
        await a.begin({ ...identity, idempotencyKey: identity.invocationId, ownerGeneration: 1,
          deadlineAt: new Date(Date.now() + 60_000), freshGuiActivity: true });
        const results = reverse ? await Promise.all([b.enterGuiActivityDispatch(identity), a.refuseOriginalGuiActivity(identity)])
          : await Promise.all([a.refuseOriginalGuiActivity(identity), b.enterGuiActivityDispatch(identity)]);
        assert.equal(results.filter(Boolean).length, 1);
        const row = await first('workspace_routed_invocations').where({ invocationId: identity.invocationId }).first();
        assert(['failed', 'dispatched'].includes(row.status));
        assert.equal(await a.refuseOriginalGuiActivity(identity), false);
        if (row.status === 'failed') assert.equal(await b.enterGuiActivityDispatch(identity), false);
      }
    } finally { await Promise.all([first.destroy(), second.destroy()]); }
  });

  it("persists metadata and hashes without routed payloads or results", async () => {
    const store = new KnexRoutedInvocationMetadataStore(
      knexClient,
      "connected_device_routed_invocations",
    );
    const created = await store.begin({
      invocationId: "invocation-1",
      targetId: "session-1",
      action: "delete_file",
      idempotencyKey: "request-1",
      requestHash: "a".repeat(64),
      ownerGeneration: 3,
      deadlineAt: new Date("2026-07-26T12:00:00.000Z"),
    });
    expect(created.created).to.equal(true);
    await store.update({
      invocationId: "invocation-1",
      status: "succeeded",
      resultHash: "b".repeat(64),
      completedAt: new Date("2026-07-26T11:59:00.000Z"),
    });

    const row = await knexClient("connected_device_routed_invocations")
      .where({ invocationId: "invocation-1" })
      .first();
    expect(row.status).to.equal("succeeded");
    expect(row.requestHash).to.equal("a".repeat(64));
    expect(row.resultHash).to.equal("b".repeat(64));
    expect(row).not.to.have.property("payload");
    expect(row).not.to.have.property("result");
  });

  it("returns the durable invocation instead of reopening an idempotency key", async () => {
    const store = new KnexRoutedInvocationMetadataStore(
      knexClient,
      "connected_device_routed_invocations",
    );
    const input = {
      invocationId: "invocation-1",
      targetId: "session-1",
      action: "delete_file",
      idempotencyKey: "request-1",
      requestHash: "a".repeat(64),
      ownerGeneration: 3,
      deadlineAt: new Date("2026-07-26T12:00:00.000Z"),
    };
    await store.begin(input);
    await store.update({
      invocationId: input.invocationId,
      status: "outcome_unknown",
      sanitizedErrorCode: "outcome_unknown",
      completedAt: new Date("2026-07-26T12:00:01.000Z"),
    });

    const duplicate = await store.begin({
      ...input,
      invocationId: "invocation-2",
      ownerGeneration: 4,
      deadlineAt: new Date("2026-07-26T12:01:00.000Z"),
    });

    expect(duplicate).to.deep.include({
      created: false,
      invocationId: input.invocationId,
      requestHash: input.requestHash,
      status: "outcome_unknown",
    });
    expect(duplicate.deadlineAt.toISOString()).to.equal(
      input.deadlineAt.toISOString(),
    );
    expect(await knexClient("connected_device_routed_invocations").count({
      count: "*",
    }).first()).to.deep.include({ count: 1 });
  });
});
