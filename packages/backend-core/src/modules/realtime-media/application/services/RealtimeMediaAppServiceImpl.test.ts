import { expect, use } from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import type { RealtimeMediaAnalysis, RealtimeMediaRecording, RealtimeMediaSession, RealtimeMediaSnapshotReceipt } from "../../domain/entities/RealtimeMedia.js";
import type { RealtimeMediaRepository } from "../../domain/ports/RealtimeMediaRepository.js";
import { AppError } from "../../../../shared/types/errorTypes.js";
import { RealtimeMediaAppServiceImpl } from "./RealtimeMediaAppServiceImpl.js";

use(chaiAsPromised);

describe("RealtimeMediaAppServiceImpl", () => {
  describe("user Stop lease race", () => {
    const now = new Date("2026-09-08T00:16:18.953Z");
    let clock: sinon.SinonFakeTimers;

    beforeEach(() => { clock = sinon.useFakeTimers({ now, toFake: ["Date"] }); });
    afterEach(() => { clock.restore(); });

    for (const acknowledgmentOrder of ["before", "after"] as const) {
      it(`keeps a user Stop stopped when its acknowledgment arrives ${acknowledgmentOrder} the next maintenance sweep`, async () => {
        const { service, repository, stop, deleteSession } = stopLeaseFixture(now);
        const originalDeadline = repository.session!.leaseExpiresAt;
        const stopping = await service.stopSession("user-1", repository.session!.id);
        expect(stopping.leaseExpiresAt).to.deep.equal(originalDeadline);
        sinon.assert.calledOnceWithExactly(deleteSession, { roomId: "room-1", ingressId: "ingress-1" });
        const acknowledge = () => service.accept(uplink("realtime_media_stop_ack", stopping.id, stopping.controlRevision, { status: "accepted" }));

        if (acknowledgmentOrder === "before") await acknowledge();
        const expired = await service.expireSessions(new Date(now.getTime() + 187));
        if (acknowledgmentOrder === "after") await acknowledge();

        expect(repository.session!.state).to.equal("stopped");
        expect(repository.session!.controlRevision).to.equal(stopping.controlRevision);
        expect(expired).to.equal(0);
        sinon.assert.calledOnceWithExactly(stop, {
          userId: "user-1", deviceId: "device-1", sessionId: stopping.id,
          revision: stopping.controlRevision, reason: "user",
        });
      });
    }

    it("still expires an unacknowledged user Stop at the original publisher lease deadline", async () => {
      const { service, repository, stop } = stopLeaseFixture(now);
      const originalDeadline = repository.session!.leaseExpiresAt;
      const stopping = await service.stopSession("user-1", repository.session!.id);

      expect(await service.expireSessions(new Date(originalDeadline.getTime() - 1))).to.equal(0);
      expect(repository.session!.state).to.equal("stopping");
      expect(await service.expireSessions(originalDeadline)).to.equal(1);
      expect(repository.session!.state).to.equal("expired");
      expect(repository.session!.failureCode).to.equal("lease_expired");
      expect(repository.session!.activeSourceKey).to.be.null;
      sinon.assert.calledWithExactly(stop, {
        userId: "user-1", deviceId: "device-1", sessionId: stopping.id,
        revision: stopping.controlRevision + 1, reason: "lease_expired",
      });
    });

    it("does not repeat Stop or provider deletion after acknowledgment", async () => {
      const { service, repository, stop, deleteSession } = stopLeaseFixture(now);
      const stopping = await service.stopSession("user-1", repository.session!.id);
      await service.accept(uplink("realtime_media_stop_ack", stopping.id, stopping.controlRevision, { status: "accepted" }));
      const stopped = structuredClone(repository.session!);

      expect(await service.stopSession("user-1", stopping.id)).to.deep.equal(stopped);
      expect(await service.stopSession("user-1", stopping.id)).to.deep.equal(stopped);
      expect(repository.session).to.deep.equal(stopped);
      sinon.assert.calledOnce(stop);
      sinon.assert.calledOnce(deleteSession);
    });

    for (const state of ["failed", "expired"] as const) {
      it(`preserves an already ${state} session when Stop is repeated`, async () => {
        const { service, repository, stop, deleteSession } = stopLeaseFixture(now);
        repository.session = { ...repository.session!, state, activeSourceKey: null };
        const terminal = structuredClone(repository.session);

        expect(await service.stopSession("user-1", terminal.id)).to.deep.equal(terminal);
        expect(await service.stopSession("user-1", terminal.id)).to.deep.equal(terminal);
        expect(repository.session).to.deep.equal(terminal);
        sinon.assert.notCalled(stop);
        sinon.assert.notCalled(deleteSession);
      });
    }
  });

  it("keeps protocol control revisions stable across repeated device state updates", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const provider = {
      readiness: sinon.stub().resolves({ ready: true }),
      provisionSession: sinon.stub().resolves({
        roomId: "room-1", ingressId: "ingress-1", publisherParticipantId: "publisher-1",
        whipUrl: "https://media.example.test/whip", whipToken: "secret", grantExpiresAt: new Date(Date.now() + 60_000),
      }),
      deleteSession: sinon.stub().resolves(),
      createViewerGrant: sinon.stub(),
      startRecording: sinon.stub(), stopRecording: sinon.stub(), stopEgress: sinon.stub(),
      captureFrame: sinon.stub(),
      reconcileSession: sinon.stub().resolves({ publisherConnected: true }), verifyWebhook: sinon.stub(),
    };
    const deviceControl = { start: sinon.stub().resolves(), renewLease: sinon.stub().resolves(), stop: sinon.stub().resolves() };
    const devices = { getDevice: sinon.stub().resolves({
      id: "device-1", status: "online", transport: "mqtt",
      latestConnection: { status: "connected" },
      realtimeMediaSources: [{
        sourceId: "camera", kinds: ["video"], publisherModes: ["whip"],
        profiles: [{ id: "720p15", kind: "video", codec: "h264", width: 1280, height: 720, framesPerSecond: 15 }],
      }],
    }) };
    const config = {
      getOptionalBoolean: sinon.stub().callsFake((key: string) => key === "realtimeMedia.enabled"),
      getOptionalNumber: sinon.stub().callsFake((key: string) => ({
        "realtimeMedia.sessionLeaseSeconds": 60,
        "realtimeMedia.maximumSessionSeconds": 1800,
      })[key]),
    };
    const metrics = {
      incrementCounter: sinon.stub(),
      recordHistogram: sinon.stub(),
      addUpDownCounter: sinon.stub(),
      setGauge: sinon.stub(),
    };
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      provider as never,
      deviceControl,
      devices as never,
      config as never,
      { finalizePending: sinon.stub().resolves(0) } as never,
      { downloadToFile: sinon.stub(), delete: sinon.stub() } as never,
      { stageConnectedDeviceMediaFile: sinon.stub(), publishStagedConnectedDeviceMedia: sinon.stub() } as never,
      { start: sinon.stub(), status: sinon.stub() } as never,
      metrics as never,
    );

    const created = await service.createSession("user-1", {
      deviceId: "device-1", sourceId: "camera", profileId: "720p15", idempotencyKey: "request-123",
    });
    expect(created.controlRevision).to.equal(2);
    sinon.assert.calledWith(deviceControl.start, sinon.match({ revision: 2 }));
    sinon.assert.calledWith(metrics.incrementCounter, "realtime_media_sessions_total", 1, {
      outcome: "starting",
      transport: "mqtt",
    });

    await service.accept(uplink("realtime_media_state", created.id, 2, { state: "live" }));
    await service.accept(uplink("realtime_media_state", created.id, 2, { state: "reconnecting", reason: "network" }));
    expect((await repository.findSessionForUser(created.id, "user-1"))?.state).to.equal("reconnecting");
    expect((await repository.findSessionForUser(created.id, "user-1"))?.revision).to.equal(4);
    expect((await repository.findSessionForUser(created.id, "user-1"))?.controlRevision).to.equal(2);

    const stopping = await service.stopSession("user-1", created.id);
    expect(stopping.state).to.equal("stopping");
    expect(stopping.controlRevision).to.equal(3);
    sinon.assert.calledWith(deviceControl.stop, sinon.match({ revision: 3 }));
    await service.accept(uplink("realtime_media_stop_ack", created.id, 3, { status: "accepted" }));
    expect((await repository.findSessionForUser(created.id, "user-1"))?.state).to.equal("stopped");
    await service.accept(uplink("realtime_media_state", created.id, 3, { state: "live" }));
    expect((await repository.findSessionForUser(created.id, "user-1"))?.state).to.equal("stopped");
    sinon.assert.neverCalledWithMatch(metrics.incrementCounter, sinon.match.any, sinon.match.any, sinon.match.has("sessionId"));
  });

  it("shows reconnecting and renews without restarting when provider reconciliation is inconclusive", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    const session: RealtimeMediaSession = {
      id: "session-reconcile-unknown", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "live", revision: 4, controlRevision: 2, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "reconcile-unknown",
      leaseExpiresAt: new Date(now.getTime() + 10_000), maximumEndsAt: new Date(now.getTime() + 600_000),
      createdAt: now, updatedAt: now,
    };
    repository.session = session;
    const renewLease = sinon.stub().resolves();
    const metrics = {
      incrementCounter: sinon.stub(), recordHistogram: sinon.stub(), addUpDownCounter: sinon.stub(), setGauge: sinon.stub(),
    };
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { reconcileSession: sinon.stub().rejects(new Error("provider temporarily unavailable")) } as never,
      { renewLease } as never,
      onlineDevices() as never,
      {
        getOptionalBoolean: sinon.stub().withArgs("realtimeMedia.enabled").returns(true),
        getOptionalNumber: sinon.stub().withArgs("realtimeMedia.sessionLeaseSeconds").returns(60),
      } as never,
      { finalizePending: sinon.stub().resolves(0), cleanupProviderJobs: sinon.stub().resolves(0) } as never,
      {} as never,
      {} as never,
      {} as never,
      metrics as never,
    );

    const result = await service.maintainSessions(now);

    expect(result.renewed).to.equal(1);
    expect(repository.session.state).to.equal("reconnecting");
    expect(repository.session.failureCode).to.equal("provider_reconciliation_unknown");
    sinon.assert.calledOnceWithExactly(renewLease, sinon.match({
      sessionId: repository.session.id,
      restartPublisher: false,
    }));
    sinon.assert.calledWithExactly(metrics.incrementCounter, "realtime_media_provider_reconciliation_total", 1, { outcome: "unknown" });
  });

  it("fences stale provider recovery until the restarted publisher reports live", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = {
      id: "session-provider-recovery", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "reconnecting", revision: 5, controlRevision: 2, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "provider-recovery",
      leaseExpiresAt: new Date(now.getTime() + 10_000), maximumEndsAt: new Date(now.getTime() + 600_000),
      failureCode: "provider_reconciliation_unknown", createdAt: now, updatedAt: now,
    };
    const renewLease = sinon.stub().resolves();
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { reconcileSession: sinon.stub().resolves({ publisherConnected: true }) } as never,
      { renewLease } as never,
      onlineDevices() as never,
      {
        getOptionalBoolean: sinon.stub().withArgs("realtimeMedia.enabled").returns(true),
        getOptionalNumber: sinon.stub().withArgs("realtimeMedia.sessionLeaseSeconds").returns(60),
      } as never,
      { finalizePending: sinon.stub().resolves(0), cleanupProviderJobs: sinon.stub().resolves(0) } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const originalLeaseExpiresAt = repository.session.leaseExpiresAt;
    expect(await service.maintainSessionLeases(now)).to.deep.equal({ renewed: 0, expired: 0 });
    expect(repository.session.state).to.equal("reconnecting");
    expect(repository.session.failureCode).to.equal("provider_recovery_pending");
    expect(repository.session.leaseExpiresAt).to.deep.equal(originalLeaseExpiresAt);
    sinon.assert.calledOnceWithExactly(renewLease, sinon.match({
      sessionId: repository.session.id,
      restartPublisher: true,
      leaseExpiresAt: originalLeaseExpiresAt,
    }));

    await service.accept(uplink("realtime_media_state", repository.session.id, 2, {
      state: "reconnecting",
      reason: "provider_reconciliation",
    }));
    expect(repository.session.state).to.equal("reconnecting");
    expect(repository.session.failureCode).to.equal("provider_reconciliation");

    await service.accept(uplink("realtime_media_state", repository.session.id, 2, { state: "live" }));
    expect(repository.session.state).to.equal("live");
    expect(repository.session.failureCode).to.be.null;
  });

  it("never renews a session after its lease has expired", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = {
      id: "session-expired", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "live", revision: 4, controlRevision: 2, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "expired",
      leaseExpiresAt: new Date(now.getTime() - 1), maximumEndsAt: new Date(now.getTime() + 600_000),
      createdAt: now, updatedAt: now,
    };
    const reconcileSession = sinon.stub().resolves({ publisherConnected: true });
    const renewLease = sinon.stub().resolves();
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { reconcileSession, deleteSession: sinon.stub().resolves() } as never,
      { renewLease, stop: sinon.stub().resolves() } as never,
      {} as never,
      {
        getOptionalBoolean: sinon.stub().withArgs("realtimeMedia.enabled").returns(true),
        getOptionalNumber: sinon.stub().withArgs("realtimeMedia.sessionLeaseSeconds").returns(60),
      } as never,
      { finalizePending: sinon.stub().resolves(0), cleanupProviderJobs: sinon.stub().resolves(0) } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const result = await service.maintainSessionLeases(now);

    expect(result).to.deep.equal({ renewed: 0, expired: 1 });
    expect(repository.session.state).to.equal("expired");
    expect(repository.session.failureCode).to.equal("lease_expired");
    sinon.assert.notCalled(reconcileSession);
    sinon.assert.notCalled(renewLease);
  });

  it("does not extend authority when lease delivery to an online device fails", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = maintainableSession(now, "delivery-failed");
    const original = structuredClone(repository.session);
    const renewLease = sinon.stub().rejects(new Error("socket closed"));
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { reconcileSession: sinon.stub().resolves({ publisherConnected: true }) } as never,
      { renewLease } as never,
      onlineDevices() as never,
      enabledLeaseConfig() as never,
      {} as never, {} as never, {} as never, {} as never,
    );

    expect(await service.maintainSessionLeases(now)).to.deep.equal({ renewed: 0, expired: 0 });
    expect(repository.session).to.deep.equal(original);
    sinon.assert.calledOnce(renewLease);
  });

  it("does not attempt lease delivery while the connected device is offline", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = maintainableSession(now, "device-offline");
    const original = structuredClone(repository.session);
    const reconcileSession = sinon.stub();
    const renewLease = sinon.stub();
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { reconcileSession } as never,
      { renewLease } as never,
      { getDevice: sinon.stub().resolves({ status: "offline", latestConnection: { status: "disconnected" } }) } as never,
      enabledLeaseConfig() as never,
      {} as never, {} as never, {} as never, {} as never,
    );

    expect(await service.maintainSessionLeases(now)).to.deep.equal({ renewed: 0, expired: 0 });
    expect(repository.session).to.deep.equal(original);
    sinon.assert.notCalled(reconcileSession);
    sinon.assert.notCalled(renewLease);
  });

  it("records maximum duration as the terminal expiry cause", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = {
      ...maintainableSession(now, "maximum-duration"),
      leaseExpiresAt: new Date(now.getTime() + 10_000),
      maximumEndsAt: new Date(now.getTime() - 1),
    };
    const stop = sinon.stub().resolves();
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { deleteSession: sinon.stub().resolves() } as never,
      { stop } as never,
      {} as never,
      enabledLeaseConfig() as never,
      {} as never, {} as never, {} as never, {} as never,
    );

    expect(await service.maintainSessionLeases(now)).to.deep.equal({ renewed: 0, expired: 1 });
    expect(repository.session.failureCode).to.equal("maximum_duration");
    sinon.assert.calledOnceWithExactly(stop, sinon.match({ reason: "maximum_duration" }));
  });

  it("records an abnormal egress webhook that arrives after finalization was requested", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.recording = {
      id: "recording-1",
      userId: "user-1",
      sessionId: "session-1",
      state: "finalizing",
      revision: 2,
      providerEgressId: "egress-1",
      providerCleanupPending: true,
      stagingObjectKey: "realtime/recordings/recording-1.mp4",
      activeSessionKey: "session-1",
      interrupted: false,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    };
    const provider = {
      readiness: sinon.stub().resolves({ ready: true }),
      verifyWebhook: sinon.stub().resolves({
        id: "event-1",
        type: "egress_ended",
        occurredAt: now,
        egressId: "egress-1",
        status: "aborted",
      }),
    };
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      provider as never,
      {} as never,
      {} as never,
      { getOptionalBoolean: sinon.stub().returns(true) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.acceptWebhook("{}", "Bearer webhook");

    expect(repository.recording.state).to.equal("finalizing");
    expect(repository.recording.providerCleanupPending).to.equal(false);
    expect(repository.recording.interrupted).to.equal(true);
    expect(repository.recording.failureCode).to.equal("provider_egress_aborted");
    expect(repository.recording.revision).to.equal(3);
  });

  it("does not expose an active provider recording to the cleanup worker", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = {
      id: "session-recording", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "live", revision: 1, controlRevision: 1, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "recording-test", leaseExpiresAt: new Date(now.getTime() + 60_000),
      maximumEndsAt: new Date(now.getTime() + 600_000), createdAt: now, updatedAt: now,
    };
    const requestProviderStop = sinon.stub().resolves(true);
    const startRecording = sinon.stub().resolves({ egressId: "egress-1" });
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { startRecording } as never,
      {} as never,
      recordingDevices() as never,
      { getOptionalNumber: sinon.stub().callsFake((key: string) => key === "realtimeMedia.recordingMaximumSeconds" ? 60 : 120) } as never,
      { requestProviderStop } as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const active = await service.startRecording("user-1", repository.session.id);
    expect(active.state).to.equal("recording");
    expect(active.providerCleanupPending).to.equal(false);
    sinon.assert.calledOnceWithExactly(startRecording, sinon.match({
      sourceWidth: 1_280,
      sourceHeight: 720,
      framesPerSecond: 15,
      bitrateBps: 2_000_000,
    }));
    sinon.assert.notCalled(requestProviderStop);

    const finalizing = await service.stopRecording("user-1", active.id);
    expect(finalizing.state).to.equal("finalizing");
    expect(finalizing.providerCleanupPending).to.equal(true);
    expect(finalizing.expiresAt.getTime()).to.be.greaterThan(active.expiresAt.getTime());
    sinon.assert.calledOnceWithExactly(requestProviderStop, active.id, "egress-1");
  });

  it("replays a bounded recording receipt without starting provider egress twice", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    const session: RealtimeMediaSession = {
      id: "session-recording-replay", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "live", revision: 1, controlRevision: 1, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "recording-replay-session", leaseExpiresAt: new Date(now.getTime() + 60_000),
      maximumEndsAt: new Date(now.getTime() + 40_000), createdAt: now, updatedAt: now,
    };
    repository.session = session;
    const startRecording = sinon.stub().resolves({ egressId: "egress-1" });
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { startRecording } as never,
      {} as never,
      recordingDevices() as never,
      { getOptionalNumber: sinon.stub().callsFake((key: string) => key === "realtimeMedia.recordingMaximumSeconds" ? 120 : undefined) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const first = await service.startRecording("user-1", session.id, {
      durationSeconds: 60,
      idempotencyKey: "tool:recording-1",
    });
    const replay = await service.startRecording("user-1", session.id, {
      durationSeconds: 60,
      idempotencyKey: "tool:recording-1",
    });

    expect(replay.id).to.equal(first.id);
    expect(first.requestedDurationSeconds).to.equal(60);
    expect(first.expiresAt.getTime() - first.createdAt.getTime()).to.be.within(39_000, 40_000);
    sinon.assert.calledOnce(startRecording);
  });

  it("creates the analysis conversation at acceptance and replays the same durable analysis", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const session = maintainableSession(new Date(), "analysis-session");
    repository.session = session;
    const prepare = sinon.stub().resolves({ conversationId: "conversation-1" });
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      {} as never,
      {} as never,
      {} as never,
      { getOptionalBoolean: sinon.stub().withArgs("realtimeMedia.visionEnabled").returns(true) } as never,
      {} as never,
      {} as never,
      {} as never,
      { prepare } as never,
    );

    const first = await service.requestAnalysis("user-1", session.id, {
      prompt: "Describe important activity",
      frameCount: 3,
      retainEvidence: false,
      idempotencyKey: "tool:analysis-1",
    });
    const replay = await service.requestAnalysis("user-1", session.id, {
      prompt: "Describe important activity",
      frameCount: 3,
      retainEvidence: false,
      idempotencyKey: "tool:analysis-1",
    });

    expect(first).to.include({ state: "queued", conversationId: "conversation-1" });
    expect(first.runId).to.be.undefined;
    expect(replay.id).to.equal(first.id);
    sinon.assert.calledOnce(prepare);
    expect(prepare.firstCall.args[0]).to.deep.equal({
      userId: "user-1",
      sessionId: session.id,
      analysisId: first.id,
    });
  });

  it("does not prepare a second conversation for a concurrent duplicate analysis", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const session = maintainableSession(new Date(), "analysis-session");
    repository.session = session;
    const prepare = sinon.stub();
    sinon.stub(repository, "createAnalysis").callsFake(async analysis => {
      repository.analysis = structuredClone(analysis);
      throw Object.assign(new Error("duplicate"), { code: "SQLITE_CONSTRAINT_UNIQUE" });
    });
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      {} as never,
      {} as never,
      {} as never,
      { getOptionalBoolean: sinon.stub().withArgs("realtimeMedia.visionEnabled").returns(true) } as never,
      {} as never,
      {} as never,
      {} as never,
      { prepare } as never,
    );

    await expect(service.requestAnalysis("user-1", session.id, {
      prompt: "Describe important activity",
      frameCount: 3,
      retainEvidence: false,
      idempotencyKey: "tool:analysis-race",
    })).to.be.rejectedWith("Realtime media operation is still in progress");
    sinon.assert.notCalled(prepare);
  });

  it("does not repeat a snapshot whose durable outcome is uncertain", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const session = maintainableSession(new Date(), "snapshot-session");
    repository.session = session;
    repository.snapshotReceipt = {
      id: "snapshot-receipt-1",
      userId: "user-1",
      sessionId: session.id,
      idempotencyKey: "tool:snapshot-1",
      state: "failed",
      failureCode: "operation_outcome_unknown",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const captureFrame = sinon.stub();
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { captureFrame } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const failure = await service.captureSnapshot("user-1", session.id, {
      idempotencyKey: "tool:snapshot-1",
    }).catch(error => error);

    expect(failure).to.be.instanceOf(AppError);
    expect(failure.code).to.equal("realtime_media_operation_outcome_unknown");
    sinon.assert.notCalled(captureFrame);
  });

  it("classifies transient recording startup failures without exposing provider details", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = {
      id: "session-recording-unavailable", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "live", revision: 1, controlRevision: 1, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "recording-unavailable", leaseExpiresAt: new Date(now.getTime() + 60_000),
      maximumEndsAt: new Date(now.getTime() + 600_000), createdAt: now, updatedAt: now,
    };
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { startRecording: sinon.stub().rejects(new Error("sensitive provider failure")) } as never,
      {} as never,
      recordingDevices() as never,
      { getOptionalNumber: sinon.stub().returns(1_800) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    let failure: unknown;
    try {
      await service.startRecording("user-1", repository.session.id);
    } catch (error) {
      failure = error;
    }

    expect(failure).to.be.instanceOf(AppError);
    expect((failure as AppError).statusCode).to.equal(503);
    expect((failure as AppError).code).to.equal("realtime_media_provider_unavailable");
    expect((failure as AppError).message).not.to.contain("sensitive provider failure");
    expect(repository.recording?.state).to.equal("failed");
    expect(repository.recording?.failureCode).to.equal("egress_start_failed");
    expect(repository.recording?.activeSessionKey).to.be.null;
  });

  it("reserves viewer capacity transactionally and bounds valid grant issuance", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = {
      id: "session-viewer-limit", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "live", revision: 1, controlRevision: 1, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "viewer-limit", leaseExpiresAt: new Date(now.getTime() + 60_000),
      maximumEndsAt: new Date(now.getTime() + 600_000), createdAt: now, updatedAt: now,
    };
    const createViewerGrant = sinon.stub().resolves({ websocketUrl: "wss://media.example.test", token: "grant", expiresAt: new Date(now.getTime() + 120_000) });
    const reconcileSession = sinon.stub().resolves({ publisherConnected: true });
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { createViewerGrant, reconcileSession } as never,
      {} as never,
      {} as never,
      { getOptionalNumber: sinon.stub().callsFake((key: string) => key === "realtimeMedia.maximumViewersPerSession" ? 1 : 120) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await service.createViewerGrant("user-1", repository.session.id);
    await expect(service.createViewerGrant("user-1", repository.session.id)).to.be.rejectedWith("Realtime media viewer limit reached");
    sinon.assert.calledOnce(createViewerGrant);
    sinon.assert.calledOnce(reconcileSession);
  });

  it("does not issue a viewer grant while the publisher is reconnecting", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = {
      id: "session-viewer-reconnecting", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "live", revision: 1, controlRevision: 1, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "viewer-reconnecting", leaseExpiresAt: new Date(now.getTime() + 60_000),
      maximumEndsAt: new Date(now.getTime() + 600_000), createdAt: now, updatedAt: now,
    };
    const createViewerGrant = sinon.stub();
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { reconcileSession: sinon.stub().resolves({ publisherConnected: false }), createViewerGrant } as never,
      {} as never,
      {} as never,
      { getOptionalNumber: sinon.stub().returns(120) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const result = service.createViewerGrant("user-1", repository.session.id);
    await expect(result).to.be.rejectedWith("device video publisher is reconnecting");
    expect(repository.session.state).to.equal("reconnecting");
    expect(repository.accessAudits).to.be.empty;
    sinon.assert.notCalled(createViewerGrant);
  });

  it("bounds provider failures while checking whether a viewer can subscribe", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = {
      id: "session-viewer-provider-check", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "live", revision: 1, controlRevision: 1, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "viewer-provider-check", leaseExpiresAt: new Date(now.getTime() + 60_000),
      maximumEndsAt: new Date(now.getTime() + 600_000), createdAt: now, updatedAt: now,
    };
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { reconcileSession: sinon.stub().rejects(new Error("sensitive provider failure")), createViewerGrant: sinon.stub() } as never,
      {} as never,
      {} as never,
      { getOptionalNumber: sinon.stub().returns(120) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const result = service.createViewerGrant("user-1", repository.session.id);
    await expect(result).to.be.rejectedWith("Realtime media provider is unavailable");
    expect(repository.session.state).to.equal("reconnecting");
    expect(repository.accessAudits).to.be.empty;
  });

  it("releases viewer capacity when the provider cannot issue a grant", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = {
      id: "session-viewer-provider-failure", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "live", revision: 1, controlRevision: 1, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "viewer-provider-failure", leaseExpiresAt: new Date(now.getTime() + 60_000),
      maximumEndsAt: new Date(now.getTime() + 600_000), createdAt: now, updatedAt: now,
    };
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { reconcileSession: sinon.stub().resolves({ publisherConnected: true }), createViewerGrant: sinon.stub().rejects(new Error("provider unavailable")) } as never,
      {} as never,
      {} as never,
      { getOptionalNumber: sinon.stub().returns(120) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(service.createViewerGrant("user-1", repository.session.id)).to.be.rejectedWith("provider unavailable");
    expect(repository.accessAudits).to.be.empty;
    expect(repository.session.state).to.equal("reconnecting");
  });

  it("preserves the provider failure when viewer-capacity cleanup also fails", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.session = {
      id: "session-viewer-cleanup-failure", userId: "user-1", deviceId: "device-1", sourceId: "camera", profileId: "720p15",
      transport: "mqtt", state: "live", revision: 1, controlRevision: 1, provider: "livekit",
      providerRoomId: "room-1", providerIngressId: "ingress-1", providerParticipantId: "publisher-1",
      activeSourceKey: "device-1:camera", idempotencyKey: "viewer-cleanup-failure", leaseExpiresAt: new Date(now.getTime() + 60_000),
      maximumEndsAt: new Date(now.getTime() + 600_000), createdAt: now, updatedAt: now,
    };
    sinon.stub(repository, "deleteAccessAudit").rejects(new Error("cleanup unavailable"));
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      { reconcileSession: sinon.stub().resolves({ publisherConnected: true }), createViewerGrant: sinon.stub().rejects(new Error("provider unavailable")) } as never,
      {} as never,
      {} as never,
      { getOptionalNumber: sinon.stub().returns(120) } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(service.createViewerGrant("user-1", repository.session.id)).to.be.rejectedWith("provider unavailable");
  });

  it("removes persisted ephemeral frames after a recovered analysis finishes", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.analysis = {
      id: "analysis-1", userId: "user-1", sessionId: "session-1", state: "running",
      prompt: "Describe the frame", frameCount: 1, retainEvidence: false,
      ephemeralMediaIds: ["media-1"], runId: "run-1", activeSessionKey: "session-1",
      createdAt: now, updatedAt: now,
    };
    const deleteMedia = sinon.stub().resolves();
    const releaseInputMedia = sinon.stub().resolves(["working-copy"]);
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { deleteMedia } as never,
      { status: sinon.stub().resolves("completed"), cancel: sinon.stub(), releaseInputMedia } as never,
    );

    const result = await service.processAnalyses();

    expect(result).to.deep.equal({ started: 0, completed: 1, failed: 0 });
    expect(repository.analysis.state).to.equal("completed");
    expect(repository.analysis.ephemeralMediaIds).to.deep.equal([]);
    sinon.assert.calledOnceWithExactly(releaseInputMedia, "user-1", "run-1", ["media-1"]);
    sinon.assert.calledTwice(deleteMedia);
    sinon.assert.calledWithExactly(deleteMedia, "media-1", "user-1", { unlistedOnly: true });
    sinon.assert.calledWithExactly(deleteMedia, "working-copy", "user-1", { unlistedOnly: true });
  });

  it("preserves saved evidence and its recovery state when an analysis finishes", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.analysis = {
      id: "analysis-1", userId: "user-1", sessionId: "session-1", state: "running",
      prompt: "Describe the frame", frameCount: 1, retainEvidence: true,
      ephemeralMediaIds: [], runId: "run-1", activeSessionKey: "session-1",
      createdAt: now, updatedAt: now,
    };
    const deleteMedia = sinon.stub();
    const releaseInputMedia = sinon.stub();
    const service = new RealtimeMediaAppServiceImpl(
      repository, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
      { deleteMedia } as never,
      { status: sinon.stub().resolves("completed"), releaseInputMedia } as never,
    );

    expect((await service.processAnalyses()).completed).to.equal(1);
    sinon.assert.notCalled(releaseInputMedia);
    sinon.assert.notCalled(deleteMedia);
  });

  it("retries interrupted cleanup without swallowing media conflicts or unrelated 404s", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.analysis = {
      id: "analysis-1", userId: "user-1", sessionId: "session-1", state: "running",
      prompt: "Describe the frame", frameCount: 1, retainEvidence: false,
      ephemeralMediaIds: ["input"], runId: "run-1", activeSessionKey: "session-1",
      createdAt: now, updatedAt: now,
    };
    const deleteMedia = sinon.stub();
    deleteMedia.withArgs("copy", "user-1").resolves();
    const source = deleteMedia.withArgs("input", "user-1");
    source.onFirstCall().rejects(new AppError(409, "Still referenced", { code: "media_in_use" }));
    source.onSecondCall().rejects(new AppError(404, "Unavailable", { code: "other" }));
    source.onThirdCall().rejects(new AppError(404, "Already deleted", { code: "media_not_found" }));
    const releaseInputMedia = sinon.stub().resolves([]);
    releaseInputMedia.onFirstCall().resolves(["copy"]);
    const service = new RealtimeMediaAppServiceImpl(
      repository, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never,
      { deleteMedia } as never,
      { status: sinon.stub().resolves("completed"), releaseInputMedia } as never,
    );

    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await service.processAnalyses()).completed).to.equal(0);
      expect(repository.analysis.state).to.equal("running");
      expect(repository.analysis.ephemeralMediaIds).to.deep.equal(["input"]);
    }
    expect((await service.processAnalyses()).completed).to.equal(1);
    expect(repository.analysis.ephemeralMediaIds).to.deep.equal([]);
    sinon.assert.calledOnce(deleteMedia.withArgs("copy", "user-1"));
  });

  it("cancels a bounded vision run and removes ephemeral frames after its deadline", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.analysis = {
      id: "analysis-timeout", userId: "user-1", sessionId: "session-1", state: "running",
      prompt: "Describe the frame", frameCount: 1, retainEvidence: false,
      ephemeralMediaIds: ["media-timeout"], runId: "run-timeout", activeSessionKey: "session-1",
      createdAt: new Date(now.getTime() - 60_000), updatedAt: new Date(now.getTime() - 31_000),
    };
    const deleteMedia = sinon.stub().resolves();
    const cancel = sinon.stub().resolves();
    const releaseInputMedia = sinon.stub().resolves([]);
    const status = sinon.stub();
    status.onFirstCall().resolves("running");
    status.onSecondCall().resolves("canceled");
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      {} as never,
      {} as never,
      {} as never,
      { getOptionalNumber: sinon.stub().withArgs("realtimeMedia.analysisMaximumSeconds").returns(30) } as never,
      {} as never,
      {} as never,
      { deleteMedia } as never,
      { status, cancel, releaseInputMedia } as never,
    );

    const canceling = await service.processAnalyses();

    expect(canceling).to.deep.equal({ started: 0, completed: 0, failed: 0 });
    expect(repository.analysis.state).to.equal("running");
    expect(repository.analysis.failureCode).to.equal("run_timeout_canceling");
    sinon.assert.calledOnceWithExactly(cancel, "user-1", "run-timeout");
    sinon.assert.notCalled(deleteMedia);

    const result = await service.processAnalyses();

    expect(result).to.deep.equal({ started: 0, completed: 0, failed: 1 });
    expect(repository.analysis.state).to.equal("failed");
    expect(repository.analysis.failureCode).to.equal("run_timeout");
    expect(repository.analysis.ephemeralMediaIds).to.deep.equal([]);
    sinon.assert.calledOnceWithExactly(releaseInputMedia, "user-1", "run-timeout", ["media-timeout"]);
    sinon.assert.calledOnceWithExactly(deleteMedia, "media-timeout", "user-1", { unlistedOnly: true });
  });

  it("reissues an interrupted timeout cancellation while the run remains active", async () => {
    const repository = new InMemoryRealtimeMediaRepository();
    const now = new Date();
    repository.analysis = {
      id: "analysis-canceling", userId: "user-1", sessionId: "session-1", state: "running",
      prompt: "Describe the frame", frameCount: 1, retainEvidence: false,
      ephemeralMediaIds: ["media-canceling"], runId: "run-canceling", activeSessionKey: "session-1",
      failureCode: "run_timeout_canceling", createdAt: new Date(now.getTime() - 60_000), updatedAt: now,
    };
    const cancel = sinon.stub().resolves();
    const service = new RealtimeMediaAppServiceImpl(
      repository,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { deleteMedia: sinon.stub() } as never,
      { status: sinon.stub().resolves("running"), cancel, releaseInputMedia: sinon.stub() } as never,
    );

    expect(await service.processAnalyses()).to.deep.equal({ started: 0, completed: 0, failed: 0 });
    sinon.assert.calledOnceWithExactly(cancel, "user-1", "run-canceling");
    expect(repository.analysis.state).to.equal("running");
    expect(repository.analysis.failureCode).to.equal("run_timeout_canceling");
  });
});

function recordingDevices() {
  return {
    getDevice: sinon.stub().resolves({
      realtimeMediaSources: [{
        sourceId: "camera",
        profiles: [{
          id: "720p15",
          width: 1_280,
          height: 720,
          framesPerSecond: 15,
          bitrateBps: 2_000_000,
        }],
      }],
    }),
  };
}

function stopLeaseFixture(now: Date) {
  const repository = new InMemoryRealtimeMediaRepository();
  repository.session = { ...maintainableSession(now, "user-stop-race"), transport: "mqtt" };
  const stop = sinon.stub().resolves();
  const deleteSession = sinon.stub().resolves();
  const service = new RealtimeMediaAppServiceImpl(
    repository,
    { deleteSession } as never,
    { stop } as never,
    {} as never,
    enabledLeaseConfig() as never,
    {} as never, {} as never, {} as never, {} as never,
  );
  return { service, repository, stop, deleteSession };
}

function onlineDevices() {
  return {
    getDevice: sinon.stub().resolves({
      status: "online",
      latestConnection: { status: "connected" },
    }),
  };
}

function enabledLeaseConfig() {
  return {
    getOptionalBoolean: sinon.stub().withArgs("realtimeMedia.enabled").returns(true),
    getOptionalNumber: sinon.stub().withArgs("realtimeMedia.sessionLeaseSeconds").returns(60),
  };
}

function maintainableSession(now: Date, idempotencyKey: string): RealtimeMediaSession {
  return {
    id: `session-${idempotencyKey}`,
    userId: "user-1",
    deviceId: "device-1",
    sourceId: "camera",
    profileId: "720p15",
    transport: "local_agent_websocket",
    state: "live",
    revision: 4,
    controlRevision: 2,
    provider: "livekit",
    providerRoomId: "room-1",
    providerIngressId: "ingress-1",
    providerParticipantId: "publisher-1",
    activeSourceKey: "device-1:camera",
    idempotencyKey,
    leaseExpiresAt: new Date(now.getTime() + 10_000),
    maximumEndsAt: new Date(now.getTime() + 600_000),
    createdAt: now,
    updatedAt: now,
  };
}

function uplink(type: "realtime_media_state" | "realtime_media_stop_ack", sessionId: string, revision: number, extra: Record<string, unknown>) {
  return {
    userId: "user-1", deviceId: "device-1", sessionId: "connection-1", transport: "mqtt" as const,
    message: {
      type,
      messageId: crypto.randomUUID(),
      sentAt: new Date().toISOString(),
      payload: { sessionId, revision, ...extra },
    },
  } as never;
}

class InMemoryRealtimeMediaRepository implements RealtimeMediaRepository {
  session?: RealtimeMediaSession;
  recording?: RealtimeMediaRecording;
  analysis?: RealtimeMediaAnalysis;
  snapshotReceipt?: RealtimeMediaSnapshotReceipt;
  accessAudits: Array<{ id: string; userId: string; sessionId: string; action: string; occurredAt: Date }> = [];
  knex(): never { throw new Error("not used"); }
  async transaction<T>(work: (repository: RealtimeMediaRepository) => Promise<T>): Promise<T> { return await work(this); }
  async createSession(session: RealtimeMediaSession) { this.session = structuredClone(session); return session; }
  async findSessionForUser(id: string, userId: string) { return this.session?.id === id && this.session.userId === userId ? structuredClone(this.session) : null; }
  async findSessionByIdempotency(userId: string, key: string) { return this.session?.userId === userId && this.session.idempotencyKey === key ? structuredClone(this.session) : null; }
  async findSessionByProviderIdentity() { return null; }
  async listSessions() { return this.session ? [structuredClone(this.session)] : []; }
  async countActiveSessionsForUser() {
    return this.session && !["stopped", "failed", "expired"].includes(this.session.state) ? 1 : 0;
  }
  async updateSession(session: RealtimeMediaSession, expectedRevision: number) {
    if (this.session?.revision !== expectedRevision) return false;
    this.session = structuredClone(session);
    return true;
  }
  async createRecording(recording: RealtimeMediaRecording) { this.recording = structuredClone(recording); return recording; }
  async findRecordingForUser(id: string, userId: string) {
    return this.recording?.id === id && this.recording.userId === userId ? structuredClone(this.recording) : null;
  }
  async findRecordingByIdempotency(userId: string, key: string) {
    return this.recording?.userId === userId && this.recording.idempotencyKey === key ? structuredClone(this.recording) : null;
  }
  async findRecordingByProviderEgressId(providerEgressId: string) { return this.recording?.providerEgressId === providerEgressId ? structuredClone(this.recording) : null; }
  async findRecordingById() { return this.recording ? structuredClone(this.recording) : null; }
  async listRecordingsForSession() { return []; }
  async listActiveRecordingsForSession() { return []; }
  async listExpiredRecordings() { return []; }
  async listFinalizingRecordings() { return []; }
  async listRecordingsPendingProviderCleanup() { return []; }
  async updateRecording(recording: RealtimeMediaRecording, expectedRevision: number) {
    if (this.recording?.revision !== expectedRevision) return false;
    this.recording = structuredClone(recording);
    return true;
  }
  async createAnalysis(analysis: RealtimeMediaAnalysis) { this.analysis = structuredClone(analysis); return analysis; }
  async findAnalysisById(id: string) { return this.analysis?.id === id ? structuredClone(this.analysis) : null; }
  async findAnalysisForUser(id: string, userId: string) { return this.analysis?.id === id && this.analysis.userId === userId ? structuredClone(this.analysis) : null; }
  async findAnalysisByIdempotency(userId: string, key: string) {
    return this.analysis?.userId === userId && this.analysis.idempotencyKey === key ? structuredClone(this.analysis) : null;
  }
  async listAnalysesForSession(sessionId: string) { return this.analysis?.sessionId === sessionId ? [structuredClone(this.analysis)] : []; }
  async listRunnableAnalyses() { return this.analysis ? [structuredClone(this.analysis)] : []; }
  async updateAnalysis(analysis: RealtimeMediaAnalysis, expectedState: RealtimeMediaAnalysis["state"]) {
    if (this.analysis?.state !== expectedState) return false;
    this.analysis = structuredClone(analysis);
    return true;
  }
  async createSnapshotReceipt(receipt: RealtimeMediaSnapshotReceipt) { this.snapshotReceipt = structuredClone(receipt); return receipt; }
  async findSnapshotReceiptByIdempotency(userId: string, key: string) {
    return this.snapshotReceipt?.userId === userId && this.snapshotReceipt.idempotencyKey === key
      ? structuredClone(this.snapshotReceipt)
      : null;
  }
  async updateSnapshotReceipt(receipt: RealtimeMediaSnapshotReceipt, expectedState: RealtimeMediaSnapshotReceipt["state"]) {
    if (this.snapshotReceipt?.state !== expectedState) return false;
    this.snapshotReceipt = structuredClone(receipt);
    return true;
  }
  async recordProviderEvent() { return true; }
  async recordAccessAudit(input: { id: string; userId: string; sessionId: string; action: string; occurredAt: Date }) { this.accessAudits.push(input); }
  async deleteAccessAudit(id: string) { this.accessAudits = this.accessAudits.filter(audit => audit.id !== id); }
  async countRecentAccessAudits(sessionId: string, action: string, since: Date) {
    return this.accessAudits.filter(audit => audit.sessionId === sessionId && audit.action === action && audit.occurredAt > since).length;
  }
  async claimExpiredSessions(now: Date) {
    return this.session
      && !["stopped", "failed", "expired"].includes(this.session.state)
      && (this.session.leaseExpiresAt <= now || this.session.maximumEndsAt <= now)
      ? [structuredClone(this.session)]
      : [];
  }
  async listMaintainableSessions(after: Date, before: Date) {
    return this.session
      && !["stopped", "failed", "expired"].includes(this.session.state)
      && this.session.leaseExpiresAt > after
      && this.session.leaseExpiresAt <= before
      && this.session.maximumEndsAt > after
      ? [structuredClone(this.session)]
      : [];
  }
}
