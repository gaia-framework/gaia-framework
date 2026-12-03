import { expect } from "chai";
import assert from 'node:assert/strict';
import createKnex, { type Knex } from "knex";
import { KnexWorkspaceRunDao } from "./KnexWorkspaceRunDao.js";
import { KnexMediaReferenceRecorder } from "../../../../../../core/infrastructure/persistence/repositories/media/KnexMediaReferenceRecorder.js";
import { WorkspaceRunArtifactAttachmentProvider } from '../../../../application/services/WorkspaceRunArtifactAttachmentProvider.js';

describe("KnexWorkspaceRunDao", () => {
  let knex: Knex;
  let dao: KnexWorkspaceRunDao;

  beforeEach(async () => {
    knex = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
    await knex.schema.createTable("workspace_runs", table => {
      table.string("id").primary();
      table.string("userId").notNullable();
      table.string("status").notNullable();
      table.string("runnerImage").notNullable();
      table.string("runnerProvider").notNullable();
      table.string("runnerId").nullable();
      table.string('parentRunId').nullable();
      table.boolean('durable').nullable();
      table.timestamp("createdAt").notNullable();
      table.timestamp("startedAt").nullable();
      table.timestamp("finishedAt").nullable();
      table.text("lastError").nullable();
      table.json("outputs").nullable();
      table.json('placement').nullable();
    });
    await knex.schema.createTable("media", table => {
      table.string("id").primary();
      table.string("status").notNullable();
      table.string("referenceState").notNullable();
      table.string("origin").notNullable();
      table.timestamp("updatedAt").notNullable();
    });
    await knex.schema.createTable("media_references", table => {
      table.string("mediaId").notNullable();
      table.string("ownerType").notNullable();
      table.string("ownerId").notNullable();
      table.text("contentPath").notNullable();
      table.string("contentPathHash").notNullable();
      table.unique(["mediaId", "ownerType", "ownerId", "contentPathHash"]);
    });
    dao = new KnexWorkspaceRunDao(knex, new KnexMediaReferenceRecorder());
    await dao.create({
      id: "run-1",
      userId: "user-1",
      status: "running",
      runnerImage: "runner:immutable",
      runnerProvider: "docker",
    });
  });

  afterEach(async () => {
    await knex.destroy();
  });

  it("allows exactly one conflicting terminal transition", async () => {
    const now = new Date();
    const [completed, failed] = await Promise.all([
      dao.transitionStatus("run-1", ["running"], "completed", { outputs: { artifacts: [] }, finishedAt: now }),
      dao.transitionStatus("run-1", ["running"], "failed", { lastError: "failed", finishedAt: now }),
    ]);

    expect([completed, failed].filter(Boolean)).to.have.length(1);
    const winner = await dao.findById("run-1");
    expect(["completed", "failed"]).to.include(winner?.status);
    expect(await dao.transitionStatus("run-1", ["running"], "cancelled", { finishedAt: new Date() })).to.be.null;
  });

  it('retains placement through persistence and lifecycle transitions', async () => {
    const placement = { profileId: 'original', profileRevision: 'revision-1', provider: 'docker' as const };
    await dao.create({ id: 'placed', userId: 'user-1', status: 'running', runnerImage: 'runner:immutable', runnerProvider: 'docker', placement });
    assert.deepEqual((await dao.findById('placed'))?.placement, placement);
    await dao.transitionStatus('placed', ['running'], 'retained');
    assert.deepEqual((await dao.findById('placed'))?.placement, placement);
    assert.equal((await dao.findById('run-1'))?.placement, undefined);
  });

  it("rejects attempts to transition a terminal state", async () => {
    await expect(dao.transitionStatus("run-1", ["completed"], "failed", {
      finishedAt: new Date(),
    })).to.be.rejectedWith("Invalid workspace run transition");
  });

  it("appends artifacts and media references atomically and idempotently", async () => {
    await knex("media").insert({
      id: "media-1",
      status: "ready",
      referenceState: "pending_reference",
      origin: "workspace_artifact",
      updatedAt: new Date(),
    });
    const artifact = {
      mediaId: "media-1",
      path: "artifacts/project.zip",
      fileName: "project.zip",
      mimeType: "application/zip",
      fileSize: 4,
      contentHash: "a".repeat(64),
      publishedAt: new Date(),
    };

    await dao.addArtifact("run-1", "user-1", artifact, { maxFiles: 20, maxTotalBytes: 100 });
    await dao.addArtifact("run-1", "user-1", artifact, { maxFiles: 20, maxTotalBytes: 100 });

    const run = await dao.findById("run-1");
    expect(run?.outputs?.artifacts).to.have.length(1);
    expect(await knex("media_references").where({ ownerType: "workspace_run", ownerId: "run-1" })).to.have.length(1);
    expect((await knex("media").where({ id: "media-1" }).first()).referenceState).to.equal("referenced");
  });

  it('refreshes only the publication Run on an explicit retry and rejects late prior-Run uploads without mutation', async () => {
    await knex('workspace_runs').where({ id: 'run-1' }).update({ durable: true, parentRunId: 'first-run' });
    await knex('media').insert({ id: 'media-1', status: 'ready', referenceState: 'pending_reference',
      origin: 'workspace_artifact', updatedAt: new Date() });
    const original = { mediaId: 'media-1', path: 'artifacts/report.json', fileName: 'report.json',
      mimeType: 'application/json', fileSize: 4, contentHash: 'a'.repeat(64), publishedAt: new Date('2026-10-20T15:00:00Z'),
      lastPublishedForRunId: 'first-run' };
    const limits = { maxFiles: 1, maxTotalBytes: 4 };
    await dao.addArtifact('run-1', 'user-1', original, limits);
    await knex('workspace_runs').where({ id: 'run-1' }).update({ parentRunId: 'later-run' });
    const before = await knex('workspace_runs').where({ id: 'run-1' }).first();
    await assert.rejects(dao.addArtifact('run-1', 'user-1', original, limits), /publication authority changed/);
    expect(await knex('workspace_runs').where({ id: 'run-1' }).first()).to.deep.equal(before);
    const references = await knex('media_references');
    const media = await knex('media').where({ id: 'media-1' }).first();
    const refreshed = await dao.addArtifact('run-1', 'user-1', { ...original, lastPublishedForRunId: 'later-run' }, limits);
    expect(JSON.parse(JSON.stringify(refreshed.outputs?.artifacts))).to.deep.equal([
      { ...original, publishedAt: original.publishedAt.toISOString(), lastPublishedForRunId: 'later-run' },
    ]);
    expect(await knex('media_references')).to.deep.equal(references);
    expect(await knex('media').where({ id: 'media-1' }).first()).to.deep.equal(media);
    const after = await knex('workspace_runs').where({ id: 'run-1' }).first();
    await assert.rejects(dao.addArtifact('run-1', 'user-1', { ...original, mediaId: 'stale-media', path: 'artifacts/stale.json' }, limits),
      /publication authority changed/);
    expect(await knex('workspace_runs').where({ id: 'run-1' }).first()).to.deep.equal(after);
  });

  it('projects only the later publication after attaching retained files, while preserving explicit re-publication', async () => {
    const attachments = new WorkspaceRunArtifactAttachmentProvider(dao);
    const limits = { maxFiles: 20, maxTotalBytes: 100 };
    await knex('workspace_runs').where({ id: 'run-1' }).update({ durable: true, parentRunId: 'first-run' });
    await knex('media').insert(['first-media', 'later-media'].map(id => ({ id, status: 'ready',
      referenceState: 'pending_reference', origin: 'workspace_artifact', updatedAt: new Date() })));
    const first = { mediaId: 'first-media', path: 'artifacts/results.json', fileName: 'results.json',
      mimeType: 'application/json', fileSize: 4, contentHash: 'a'.repeat(64), publishedAt: new Date(),
      lastPublishedForRunId: 'first-run' };
    await dao.addArtifact('run-1', 'user-1', first, limits);
    expect(await attachments.getPublishedAttachments('first-run', 'user-1')).to.deep.equal([{ type: 'file', mediaId: 'first-media' }]);
    await knex('workspace_runs').where({ id: 'run-1' }).update({ parentRunId: 'later-run' });
    await dao.addArtifact('run-1', 'user-1', { ...first, mediaId: 'later-media', path: 'artifacts/notebook.json',
      contentHash: 'b'.repeat(64), lastPublishedForRunId: 'later-run' }, limits);
    expect(await attachments.getPublishedAttachments('later-run', 'user-1')).to.deep.equal([{ type: 'file', mediaId: 'later-media' }]);
    expect((await dao.findById('run-1'))?.outputs?.artifacts).to.have.length(2);
    await dao.addArtifact('run-1', 'user-1', { ...first, lastPublishedForRunId: 'later-run' }, limits);
    expect(await attachments.getPublishedAttachments('later-run', 'user-1')).to.deep.equal([
      { type: 'file', mediaId: 'first-media' }, { type: 'file', mediaId: 'later-media' },
    ]);
    expect((await dao.findById('run-1'))?.outputs?.artifacts).to.have.length(2);
    expect(await knex('media_references')).to.have.length(2);
  });
});
