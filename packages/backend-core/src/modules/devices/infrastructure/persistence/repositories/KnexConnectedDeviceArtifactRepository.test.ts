import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import type { ConnectedDeviceArtifactTransfer } from "../../../domain/entities/ConnectedDeviceArtifact.js";
import {
  down,
  up,
} from "../db/knex/migrations/connected_devices/20260526000100_create_connected_devices_tables.js";
import { KnexConnectedDeviceArtifactRepository } from "./KnexConnectedDeviceArtifactRepository.js";

const DEVICE_ID = "13a3dd0d-9915-4aad-9b93-ed61d96c3a18";
const TRANSFER_ID = "transfer-1";

describe("KnexConnectedDeviceArtifactRepository", () => {
  let database: Knex;
  let repository: KnexConnectedDeviceArtifactRepository;

  beforeEach(async () => {
    database = createKnex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
    await up(database);
    await database("connected_devices").insert({
      id: DEVICE_ID,
      userId: "user-1",
      runtimeKind: "pi",
      transport: "mqtt",
      identityMode: "standalone",
      status: "online",
      trusted: true,
      capabilitySnapshotVersion: 0,
      firstSeenAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    repository = new KnexConnectedDeviceArtifactRepository(database);
  });

  afterEach(async () => {
    await down(database);
    await database.destroy();
  });

  it("accepts one ordered chunk and distinguishes duplicate, conflict, and resume cases", async () => {
    const transfer = createTransfer();
    expect((await repository.createOrGetTransfer(transfer)).state).to.equal("created");
    expect((await repository.createOrGetTransfer(transfer)).state).to.equal("existing");

    const accepted = await repository.recordChunk(chunkInput());
    expect(accepted.state).to.equal("accepted");
    expect(accepted.transfer.nextSequence).to.equal(1);
    expect(accepted.transfer.receivedBytes).to.equal(4);

    const duplicate = await repository.recordChunk(chunkInput());
    expect(duplicate.state).to.equal("duplicate");

    const conflict = await repository.recordChunk({ ...chunkInput(), sha256: "b".repeat(64) });
    expect(conflict.state).to.equal("conflict");

    const outOfOrder = await repository.recordChunk({
      ...chunkInput(),
      sequence: 2,
      offset: 8,
      storageKey: "chunks/2",
    });
    expect(outOfOrder.state).to.equal("out_of_order");
  });

  it("keeps terminal chunk metadata discoverable until staging cleanup succeeds", async () => {
    await repository.createOrGetTransfer(createTransfer());
    await repository.recordChunk(chunkInput());
    await repository.markTerminal(TRANSFER_ID, "expired", null, new Date());

    expect((await repository.listCleanupCandidates(10)).map(item => item.id)).to.deep.equal([TRANSFER_ID]);
    expect(await repository.deleteChunks(TRANSFER_ID)).to.equal(1);
    expect(await repository.listCleanupCandidates(10)).to.deep.equal([]);
  });

  it("summarizes only active unexpired artifact data for the owning user", async () => {
    await repository.createOrGetTransfer(createTransfer());
    await repository.recordChunk(chunkInput());

    const health = await repository.summarizeActiveTransfers(
      "user-1",
      [DEVICE_ID],
      new Date("2026-08-26T12:01:00.000Z"),
    );
    expect(health.get(DEVICE_ID)).to.deep.equal({
      pendingCount: 1,
      pendingBytes: 4,
      oldestCreatedAt: new Date("2026-08-26T12:00:00.000Z"),
    });
    expect(await repository.summarizeActiveTransfers("other-user", [DEVICE_ID], new Date())).to.deep.equal(new Map());
  });

  it("does not commit staged Media after cancellation wins the parent-command fence", async () => {
    const transfer = createTransfer();
    await database("connected_device_commands").insert({
      id: transfer.parentId,
      userId: transfer.userId,
      deviceId: transfer.deviceId,
      action: "camera_capture",
      requiredPermission: "write",
      transport: "mqtt",
      commandHash: "c".repeat(64),
      status: "received",
      outcomeCertainty: "known",
      expiresAt: new Date("2026-08-26T12:10:00.000Z"),
      attemptCount: 1,
      createdAt: transfer.createdAt,
      updatedAt: transfer.createdAt,
    });
    await repository.createOrGetTransfer(transfer);
    await repository.recordChunk(chunkInput());
    expect(await repository.claimCompletion(TRANSFER_ID, new Date("2026-08-26T12:00:02.000Z"))).to.deep.include({
      status: "committing",
    });
    expect(await repository.recordStagedMedia(
      TRANSFER_ID,
      "media-1",
      new Date("2026-08-26T12:00:03.000Z"),
    )).to.deep.include({ stagedMediaId: "media-1" });

    await database("connected_device_commands")
      .where({ id: transfer.parentId })
      .update({
        status: "canceled",
        cancellationRequestedAt: new Date("2026-08-26T12:00:04.000Z"),
        completedAt: new Date("2026-08-26T12:00:04.000Z"),
        updatedAt: new Date("2026-08-26T12:00:04.000Z"),
      });

    expect(await repository.markCommitted(
      TRANSFER_ID,
      "media-1",
      new Date("2026-08-26T12:00:05.000Z"),
    )).to.be.null;
    expect(await repository.markTerminal(
      TRANSFER_ID,
      "canceled",
      "Parent command canceled.",
      new Date("2026-08-26T12:00:06.000Z"),
    )).to.deep.include({ status: "canceled", stagedMediaId: "media-1", mediaId: null });
    expect(await repository.clearStagedMedia(
      TRANSFER_ID,
      "media-1",
      new Date("2026-08-26T12:00:07.000Z"),
    )).to.equal(true);
    expect(await repository.findTransfer(TRANSFER_ID)).to.deep.include({ stagedMediaId: null });
  });
});

function createTransfer(): ConnectedDeviceArtifactTransfer {
  const now = new Date("2026-08-26T12:00:00.000Z");
  return {
    id: TRANSFER_ID,
    userId: "user-1",
    deviceId: DEVICE_ID,
    connectionId: null,
    transport: "mqtt",
    purpose: "camera_snapshot",
    contentType: "image/jpeg",
    size: 4,
    sha256: "a".repeat(64),
    status: "receiving",
    parentType: "command",
    parentId: "command-1",
    nextSequence: 0,
    receivedBytes: 0,
    stagingPrefix: "users/user-1/staging/transfer-1",
    mediaId: null,
    lastError: null,
    expiresAt: new Date(now.getTime() + 600_000),
    completedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function chunkInput() {
  return {
    transferId: TRANSFER_ID,
    sequence: 0,
    offset: 0,
    byteCount: 4,
    sha256: "a".repeat(64),
    storageBucket: "private",
    storageKey: "chunks/0",
    now: new Date("2026-08-26T12:00:01.000Z"),
  };
}
