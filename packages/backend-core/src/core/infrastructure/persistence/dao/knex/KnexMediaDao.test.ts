import { expect } from "chai";
import createKnex, { type Knex } from "knex";
import { up as createUsers } from "../../../../../modules/user/infrastructure/persistence/db/knex/migrations/users/20250623001214_create_users_table.js";
import { up as createMedia } from "../../db/knex/migrations/media/20250623010922_create_media_table.js";
import { up as createMediaReferences } from "../../db/knex/migrations/media/20260809000100_create_media_references_table.js";
import { MediaInUseError } from "../../../../domain/ports/repositories/media/MediaRepository.js";
import { KnexMediaDao } from "./KnexMediaDao.js";
import type { Media } from "../../../../domain/models/media/Media.js";

describe("KnexMediaDao orphan deletion claims", () => {
  let database: Knex;
  let dao: KnexMediaDao;
  const old = new Date("2026-08-01T00:00:00.000Z");
  const cutoff = new Date("2026-08-02T00:00:00.000Z");

  beforeEach(async () => {
    database = createKnex({
      client: "better-sqlite3",
      connection: { filename: ":memory:" },
      useNullAsDefault: true,
    });
    await database.raw("PRAGMA foreign_keys = ON");
    await createUsers(database);
    await createMedia(database);
    await createMediaReferences(database);
    await database("users").insert({ id: "user-1" });
    dao = new KnexMediaDao(database);
  });

  afterEach(async () => database.destroy());

  it("matches partial filenames literally within the user's listed media", async () => {
    const listed = "11111111-1111-4111-8111-111111111111";
    const hidden = "22222222-2222-4222-8222-222222222222";
    const other = "33333333-3333-4333-8333-333333333333";
    await seed(listed, "uploaded", "independent", old);
    await seed(hidden, "uploaded", "independent", null);
    await seed(other, "uploaded", "independent", old);
    await database("users").insert({ id: "user-2" });
    await database("media").where({ id: other }).update({ userId: "user-2" });
    await database("media").update({ fileName: "Design_50%.PNG" });
    const search = (query: string) => dao.listMedia({ userId: "user-1", sort: "newest", limit: 10, query });
    expect((await search(" SIGN_50% ")).items.map(item => item.id)).to.deep.equal([listed]);
    expect((await search("design%png")).items).to.be.empty;
  });

  it("finds media by the origin label on its card or the stored identifier", async () => {
    const id = "11111111-1111-4111-8111-111111111111";
    await seed(id, "connected_device", "independent", old);
    for (const query of ["Connected device", "connected_device"]) {
      const result = await dao.listMedia({ userId: "user-1", sort: "newest", limit: 10, query });
      expect(result.items.map(item => item.id)).to.deep.equal([id]);
    }
  });

  it("claims only old pending and detached internal media", async () => {
    await Promise.all([
      seed("11111111-1111-4111-8111-111111111111", "uploaded", "pending_reference", null),
      seed("22222222-2222-4222-8222-222222222222", "tool_output", "referenced", null),
      seed("33333333-3333-4333-8333-333333333333", "realtime_audio", "referenced", old),
      seed("44444444-4444-4444-8444-444444444444", "generated", "independent", null),
      seed("55555555-5555-4555-8555-555555555555", "connected_device", "independent", null),
      seed("66666666-6666-4666-8666-666666666666", "uploaded", "referenced", null),
    ]);

    const claimed = await dao.claimOrphanMediaDeletions(cutoff, 20);

    expect(claimed.map(claim => claim.media.id)).to.have.members([
      "11111111-1111-4111-8111-111111111111",
      "22222222-2222-4222-8222-222222222222",
    ]);
    expect(claimed.every(claim => claim.media.status === "deletion_pending")).to.equal(true);
  });

  it("does not claim media that acquired a canonical reference", async () => {
    const mediaId = "11111111-1111-4111-8111-111111111111";
    await seed(mediaId, "tool_output", "referenced", null);
    await database("media_references").insert({
      mediaId,
      ownerType: "message",
      ownerId: "message-1",
      contentPath: "$[0]",
      contentPathHash: "a".repeat(64),
    });

    expect(await dao.claimOrphanMediaDeletions(cutoff, 20)).to.be.empty;
    expect((await dao.getMedia(mediaId))?.status).to.equal("ready");
  });

  it("atomically rejects explicit deletion while a canonical reference exists", async () => {
    const mediaId = "88888888-8888-4888-8888-888888888888";
    await seed(mediaId, "uploaded", "referenced", null);
    await database("media_references").insert({
      mediaId,
      ownerType: "message",
      ownerId: "message-1",
      contentPath: "$[0]",
      contentPathHash: "b".repeat(64),
    });

    let error: unknown;
    try {
      await dao.claimMediaDeletion(mediaId, "user-1");
    } catch (caught) {
      error = caught;
    }
    expect(error).to.be.instanceOf(MediaInUseError);
    expect((await dao.getMedia(mediaId))?.status).to.equal("ready");
  });

  it("returns an existing deletion claim so storage deletion can be retried", async () => {
    const mediaId = "99999999-9999-4999-8999-999999999999";
    await seed(mediaId, "uploaded", "independent", null);
    await database("media").where({ id: mediaId }).update({ status: "deletion_pending" });

    expect((await dao.claimMediaDeletion(mediaId, "user-1"))?.status)
      .to.equal("deletion_pending");
  });

  it("normalizes SQLite default timestamp formatting when applying the grace cutoff", async () => {
    const mediaId = "77777777-7777-4777-8777-777777777777";
    await seed(mediaId, "tool_output", "pending_reference", null);
    await database("media").where({ id: mediaId }).update({
      createdAt: "2026-08-01 00:00:00",
      updatedAt: "2026-08-01 00:00:00",
    });

    const claimed = await dao.claimOrphanMediaDeletions(cutoff, 20);

    expect(claimed.map(claim => claim.media.id)).to.deep.equal([mediaId]);
  });

  it("creates one upload intent and returns concurrent callers as busy", async () => {
    const intent = uploadIntent();
    const first = await dao.createOrClaimMediaUpload({
      media: intent,
      leaseToken: "lease-1",
      now: old,
      leaseDurationMs: 60_000,
    });
    const second = await dao.createOrClaimMediaUpload({
      media: { ...intent, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
      leaseToken: "lease-2",
      now: new Date(old.getTime() + 1_000),
      leaseDurationMs: 60_000,
    });

    expect(first.state).to.equal("claimed");
    expect(second.state).to.equal("busy");
    expect(second.media.id).to.equal(intent.id);
    expect(second.media.uploadAttempts).to.equal(1);
    expect(await database("media").count<{ count: number }>({ count: "*" }).first())
      .to.deep.include({ count: 1 });
  });

  it("reclaims an expired upload lease and rejects stale terminal writes", async () => {
    const intent = uploadIntent();
    await dao.createOrClaimMediaUpload({
      media: intent,
      leaseToken: "lease-1",
      now: old,
      leaseDurationMs: 1_000,
    });
    const reclaimed = await dao.createOrClaimMediaUpload({
      media: { ...intent, id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb" },
      leaseToken: "lease-2",
      now: new Date(old.getTime() + 2_000),
      leaseDurationMs: 60_000,
    });

    expect(reclaimed.state).to.equal("claimed");
    expect(reclaimed.media.uploadAttempts).to.equal(2);
    expect(await dao.completeMediaUpload(intent.id, "lease-1")).to.be.null;
    expect(await dao.recordMediaUploadFailure(intent.id, "lease-1", "storage_unavailable"))
      .to.equal(false);
    expect((await dao.completeMediaUpload(intent.id, "lease-2"))?.status).to.equal("ready");
  });

  it("enriches generated details only after an upload is ready", async () => {
    const readyId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    await seed(readyId, "generated", "independent", old);
    const pending = uploadIntent();
    await dao.createOrClaimMediaUpload({
      media: pending,
      leaseToken: "pending-lease",
      now: old,
      leaseDurationMs: 60_000,
    });

    const updated = await dao.updateMediaGenerationDetails(readyId, {
      prompt: "A safe generated image",
      generationModel: "image-model",
    });
    await expect(dao.updateMediaGenerationDetails(pending.id, {
      prompt: "must not apply",
      generationModel: "must-not-apply",
    })).to.be.rejectedWith("Ready media");

    expect(updated).to.include({
      prompt: "A safe generated image",
      generationModel: "image-model",
      status: "ready",
    });
    expect(await dao.getMedia(pending.id)).to.include({
      prompt: null,
      generationModel: null,
      status: "upload_pending",
    });
  });

  it("cleans only expired abandoned upload intents after the grace cutoff", async () => {
    const expired = uploadIntent();
    const active = uploadIntent({
      id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
      key: "active.png",
    });
    await dao.createOrClaimMediaUpload({
      media: expired,
      leaseToken: "expired-lease",
      now: old,
      leaseDurationMs: 1_000,
    });
    await dao.createOrClaimMediaUpload({
      media: active,
      leaseToken: "active-lease",
      now: new Date(),
      leaseDurationMs: 10 * 24 * 60 * 60 * 1_000,
    });
    await database("media").where({ id: expired.id }).update({ updatedAt: old });
    await database("media").where({ id: active.id }).update({ updatedAt: old });

    const claims = await dao.claimOrphanMediaDeletions(cutoff, 20);

    expect(claims.map(claim => claim.media.id)).to.deep.equal([expired.id]);
    expect(claims[0]?.reason).to.equal("abandoned_upload");
    expect((await dao.getMedia(active.id))?.status).to.equal("upload_pending");
  });

  async function seed(
    id: string,
    origin: "uploaded" | "generated" | "connected_device" | "tool_output" | "realtime_audio",
    referenceState: "independent" | "pending_reference" | "referenced",
    listedAt: Date | null,
  ): Promise<void> {
    await database("media").insert({
      id,
      userId: "user-1",
      type: "image",
      mimeType: "image/png",
      fileName: `${id}.png`,
      bucket: "private",
      key: `${id}.png`,
      contentHash: id.replaceAll("-", "").padEnd(64, "0").slice(0, 64),
      fileSize: 1,
      origin,
      listedAt,
      status: "ready",
      referenceState,
      createdAt: old,
      updatedAt: old,
    });
  }

  function uploadIntent(overrides: Partial<Media> = {}): Media {
    const now = new Date("2026-08-01T00:00:00.000Z");
    return {
      id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      userId: "user-1",
      type: "image",
      mimeType: "image/png",
      fileName: "upload.png",
      bucket: "private",
      key: "upload.png",
      contentHash: "a".repeat(64),
      fileSize: 5,
      origin: "conversation_attachment",
      metadata: null,
      duration: null,
      resolution: null,
      prompt: null,
      generationModel: null,
      listedAt: now,
      status: "upload_pending",
      referenceState: "pending_reference",
      uploadLeaseToken: null,
      uploadLeaseExpiresAt: null,
      uploadAttempts: 0,
      lastUploadError: null,
      createdAt: now,
      updatedAt: now,
      ...overrides,
    };
  }
});
