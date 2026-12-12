import { expect } from "chai";
import { randomUUID } from "node:crypto";
import createKnex, { type Knex } from "knex";
import sinon from "sinon";
import type { Watcher, WatcherDecision, WatcherEventInput, WatcherInput } from "../../domain/Watcher.js";
import { LEASE_MS, MAX_EVENT_BATCH, MAX_EVIDENCE_BYTES, WINDOW_LATENESS_MS } from "../../domain/WatcherPolicy.js";
import { WatcherAttentionRequired, WatcherEvaluationPending, type WatcherRuntime } from "../../application/WatcherRuntime.js";
import { WatcherService } from "../../application/WatcherService.js";
import { up } from "./db/knex/migrations/watchers/20261206000100_create_watchers.js";
import { up as addMatchFacts } from "./db/knex/migrations/watchers/20261206000200_create_watcher_match_facts.js";
import { KnexWatcherRepository } from "./KnexWatcherRepository.js";

const owner = "owner";
const start = Date.parse("2026-12-06T08:00:00Z");
const weather: WatcherInput = {
  instruction: "Notify me when Buffalo is below 50°F",
  observe: { kind: "tool", function: "weather_now", arguments: { location: "Buffalo" } },
  schedule: { intervalSeconds: 300 },
  comparison: { field: "temperature", operator: "below", value: 50, unit: "fahrenheit" },
};

const dialects = ["sqlite", ...(process.env.GAIA_WATCHERS_TEST_POSTGRES_URL ? ["postgres"] : [])];

for (const dialect of dialects) describe("Watcher lifecycle using migrated " + dialect + " storage", () => {
  let db: Knex;
  let fixtureSchema: string | undefined;
  let repository: KnexWatcherRepository;
  let service: WatcherService;
  let now: number;
  let temperature: number;
  let reads: number;
  let sent: string[];
  let runtime: WatcherRuntime;

  function date(): Date { return new Date(now); }
  function minutes(value: number) { now += value * 60_000; }

  async function listChecks(watcher: Watcher) {
    return service.history(owner, watcher.id);
  }

  beforeEach(async () => {
    if (dialect === "postgres") {
      const url = new URL(process.env.GAIA_WATCHERS_TEST_POSTGRES_URL!);
      if (!["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) throw new Error("Use a disposable local database");
      fixtureSchema = "watcher_test_" + randomUUID().replaceAll("-", "");
      db = createKnex({ client: "pg", connection: url.href, searchPath: [fixtureSchema] });
      await db.schema.createSchema(fixtureSchema);
    } else {
      db = createKnex({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
      await db.raw("PRAGMA foreign_keys=ON");
    }
    await db.schema.createTable("users", table => table.string("id").primary());
    await db("users").insert([{ id: owner }, { id: "other" }]);
    await up(db);
    await addMatchFacts(db);

    now = start;
    temperature = 55;
    reads = 0;
    sent = [];
    runtime = {
      prepare: async (_userId, input) => input,
      observe: async () => {
        reads++;
        return { temperature, unit: "fahrenheit" };
      },
      evaluate: async (_watcher, _previous, candidate): Promise<WatcherDecision> => ({
        decision: (candidate as { temperature: number }).temperature < 50 ? "notify" : "quiet",
        summary: "Temperature evaluated",
      }),
      deliver: async (_watcher, checkId) => {
        if (!sent.includes(checkId)) sent.push(checkId);
        return "notification-" + checkId;
      },
    };

    repository = new KnexWatcherRepository(db);
    service = new WatcherService(repository, runtime, date);
  });

  afterEach(async () => {
    sinon.restore();
    if (fixtureSchema) await db.schema.dropSchemaIfExists(fixtureSchema, true);
    await db.destroy();
  });

  it("reads an older retained check by owner and watcher independently of recent history", async () => {
    const watcher = await service.create(owner, weather);
    await service.runCycle();
    const [original] = await listChecks(watcher);
    expect(original).to.exist;
    const row = await db("watcher_checks").where({ id: original.id }).first();
    for (let index = 1; index <= 100; index++) {
      await db("watcher_checks").insert({
        ...row,
        id: randomUUID(),
        occurrenceKey: "later-" + index,
        scheduledAt: new Date(start + index * 60_000).toISOString(),
      });
    }

    expect((await listChecks(watcher)).some(item => item.id === original.id)).to.equal(false);
    expect(await repository.history(owner, watcher.id, original.id)).to.deep.equal([original]);
    expect(await repository.history("other", watcher.id, original.id)).to.deep.equal([]);
    expect(await repository.history(owner, randomUUID(), original.id)).to.deep.equal([]);
  });

  it("delivers a once-only match even after the definition closes", async () => {
    const watcher = await service.create(owner, { ...weather, repeat: "once" });
    await service.runCycle();
    expect(sent).to.deep.equal([]);

    minutes(5);
    temperature = 49;
    await service.runCycle();

    const saved = await service.get(owner, watcher.id);
    const checks = await listChecks(watcher);
    expect(saved.status).to.equal("completed");
    expect(checks.map(row => row.decision)).to.deep.equal(["notify", "quiet"]);
    expect(checks[0].deliveryId).to.equal("notification-" + saved.lastGoodCheckId);
    const facts = await db("watcher_match_facts").where({ userId: owner, watcherId: watcher.id });
    expect(facts).to.have.length(1);
    expect(facts[0]).to.include({ sequence: 1, checkId: checks[0].id });
    expect(JSON.parse(facts[0].payloadJson)).to.include({ checkId: checks[0].id, summary: checks[0].summary });

    minutes(120);
    await service.runCycle();
    expect(sent).to.deep.equal([checks[0].id]);
    expect(reads).to.equal(2);
    expect(await db("watchers").where({ id: watcher.id }).first("matchSequence")).to.deep.equal({ matchSequence: 1 });
  });

  it("keeps the daily time across spring-forward and returns to the requested hour the following day", async () => {
    now = Date.parse("2026-03-07T07:30:00Z");
    const watcher = await service.create(owner, {
      ...weather, schedule: { recurrenceRule: "0 30 2 * * *", timezone: "America/New_York" },
    });
    await service.runCycle();
    expect((await service.get(owner, watcher.id)).nextCheckAt).to.equal("2026-03-08T07:30:00.000Z");

    now = Date.parse("2026-03-08T07:30:00Z");
    await service.runCycle();
    expect((await service.get(owner, watcher.id)).nextCheckAt).to.equal("2026-03-09T06:30:00.000Z");
    expect(reads).to.equal(2);
  });

  it("runs at the first valid 2:30 a.m. when clocks advance by half an hour", async () => {
    now = Date.parse("2026-10-03T15:10:00Z");
    const watcher = await service.create(owner, {
      ...weather, schedule: { recurrenceRule: "0 30 2 * * *", timezone: "Australia/Lord_Howe" },
    });
    await service.runCycle();
    expect((await service.get(owner, watcher.id)).nextCheckAt).to.equal("2026-10-03T15:30:00.000Z");

    now = Date.parse("2026-10-03T15:30:00Z");
    await service.runCycle();
    expect((await service.get(owner, watcher.id)).nextCheckAt).to.equal("2026-10-04T15:30:00.000Z");
    expect(reads).to.equal(2);
  });

  it("skips the second 1 a.m. window after downtime with a multi-slot calendar schedule", async () => {
    now = Date.parse("2026-10-30T05:00:00Z");
    const watcher = await service.create(owner, {
      ...weather, schedule: { recurrenceRule: "0 */15 1 * * *", timezone: "America/New_York" },
    });
    await service.runCycle();
    now = Date.parse("2026-11-01T06:12:00Z");
    await service.runCycle();
    expect((await service.get(owner, watcher.id)).nextCheckAt).to.equal("2026-11-02T06:00:00.000Z");
    expect(reads).to.equal(2);
  });

  it("retains a weekly calendar check across a half-hour fall-back", async () => {
    now = Date.parse("2026-04-03T14:00:00Z");
    const watcher = await service.create(owner, {
      ...weather, schedule: { recurrenceRule: "0 0 1 * * SUN", timezone: "Australia/Lord_Howe" },
    });
    await service.runCycle();
    expect((await service.get(owner, watcher.id)).nextCheckAt).to.equal("2026-04-04T14:00:00.000Z");

    now = Date.parse("2026-04-04T15:20:00Z");
    await service.runCycle();
    expect((await service.get(owner, watcher.id)).nextCheckAt).to.equal("2026-04-11T14:30:00.000Z");
    expect(reads).to.equal(2);
  });

  it("does not repeat a daily check when a late worker settles it during the repeated fall-back hour", async () => {
    now = Date.parse("2026-10-31T05:30:00Z");
    const watcher = await service.create(owner, {
      ...weather, schedule: { recurrenceRule: "0 30 1 * * *", timezone: "America/New_York" },
    });
    await service.runCycle();
    expect((await service.get(owner, watcher.id)).nextCheckAt).to.equal("2026-11-01T05:30:00.000Z");

    // The worker recovers at the second 1:20 a.m. and processes the first 1:30 a.m. occurrence.
    now = Date.parse("2026-11-01T06:20:00Z");
    temperature = 49;
    await service.runCycle();
    now = Date.parse("2026-11-01T06:30:00Z");
    await service.runCycle();
    expect(reads).to.equal(2);
    expect(sent).to.have.length(1);
    expect((await service.get(owner, watcher.id)).nextCheckAt).to.equal("2026-11-02T06:30:00.000Z");
  });

  it("remembers transition truth across process reconstruction and only re-arms after clearing", async () => {
    const watcher = await service.create(owner, { ...weather, matchBehavior: "transition" });
    for (const sample of [48, 46, 52, 49, 47, 51, 45]) {
      temperature = sample;
      service = new WatcherService(new KnexWatcherRepository(db), runtime, date);

      await service.runCycle();
      minutes(5);
    }

    expect(sent).to.have.length(2);
    expect((await listChecks(watcher)).map(row => row.decision).reverse())
      .to.deep.equal(["quiet", "quiet", "quiet", "notify", "quiet", "quiet", "notify"]);
  });

  it("keeps the last complete checkpoint on partial evidence and coalesces missed polls", async () => {
    const watcher = await service.create(owner, { ...weather, matchBehavior: "new_match" });
    await service.runCycle();
    const initial = (await service.get(owner, watcher.id)).lastGoodCheckId;

    minutes(125);
    sinon.stub(runtime, "evaluate").resolves({ decision: "insufficient_evidence", summary: "Partial playlist" });
    await service.runCycle();

    const saved = await service.get(owner, watcher.id);
    expect(saved.lastGoodCheckId).to.equal(initial);
    expect(saved.nextCheckAt).to.equal(new Date(now + 300_000).toISOString());
    const checks = await listChecks(watcher);
    expect(checks).to.have.length(2);
    expect(checks[0].gapStartedAt).to.equal(new Date(start + 300_000).toISOString());
    expect(checks[0].gapEndedAt).to.equal(date().toISOString());
    expect(checks[0].observedAt).to.equal(date().toISOString());
  });

  it("compresses a 2,000-item snapshot privately, restores it exactly, and retains the last good checkpoint", async () => {
    const playlist = Array.from({ length: 2000 }, (_, index) => ({
      id: "track-" + index,
      title: "Private track metadata " + "x".repeat(600),
    }));
    const reader = sinon.stub(runtime, "observe").resolves(playlist);
    const evaluator = sinon.stub(runtime, "evaluate").resolves({ decision: "quiet", summary: "Unchanged" });
    const watcher = await service.create(owner, { ...weather, matchBehavior: "new_match" });
    await service.runCycle();

    const first = (await service.get(owner, watcher.id)).lastGoodCheckId;
    const stored = await db("watcher_checks").where({ id: first }).first();
    expect(stored.candidate).to.equal(null);
    expect(Buffer.from(stored.candidateGzip).byteLength).to.be.lessThan(64 * 1024);
    expect(JSON.stringify(await listChecks(watcher))).not.to.contain("Private track metadata");

    minutes(5);
    service = new WatcherService(new KnexWatcherRepository(db), runtime, date);
    await service.runCycle();
    expect(evaluator.firstCall.args[1]).to.deep.equal(playlist);
    expect(evaluator.firstCall.args[5]).to.deep.equal({ previousAt: new Date(start).toISOString(), observedAt: date().toISOString() });

    const latest = (await service.get(owner, watcher.id)).lastGoodCheckId;
    await repository.prune(new Date(start - 1), 100, new Date(now + 1));
    const oldHistory = await db("watcher_checks").where({ id: first }).first();
    expect(oldHistory.decision).to.equal("quiet");
    expect(oldHistory.candidateGzip).to.equal(null);
    expect((await db("watcher_checks").where({ id: latest }).first()).candidateGzip).not.to.equal(null);

    reader.resolves("x".repeat(MAX_EVIDENCE_BYTES));
    minutes(5);
    await service.runCycle();
    expect((await listChecks(watcher))[0].decision).to.equal("insufficient_evidence");
    expect((await service.get(owner, watcher.id)).lastGoodCheckId).to.equal(latest);

    await repository.prune(new Date(now + 1), 100);
    expect((await db("watcher_checks").select("id")).map(row => row.id)).to.deep.equal([latest]);
    await service.remove(owner, watcher.id);
    expect(await db("watcher_checks")).to.have.length(0);
  });

  it("keeps cooldown and last good state across a rename and advances checkpoints while quiet", async () => {
    temperature = 45;
    const watcher = await service.create(owner, { ...weather, cooldownSeconds: 600 });
    await service.runCycle();
    const first = (await service.get(owner, watcher.id)).lastGoodCheckId;
    const renamed = await service.update(owner, watcher.id, { name: "Renamed" });
    expect(renamed.lastGoodCheckId).to.equal(first);

    minutes(5);
    await service.runCycle();
    const second = (await service.get(owner, watcher.id)).lastGoodCheckId;
    expect(second).not.to.equal(first);
    expect((await listChecks(watcher))[0].summary).to.contain("cooldown");
    expect(sent).to.have.length(1);

    minutes(5);
    await service.runCycle();
    expect(sent).to.have.length(2);
  });

  it("reports the next wake for admission, lease recovery and delivery, including cancellation of a closed once-only alert", async () => {
    expect(await repository.nextWakeAt()).to.equal(null);
    const watcher = await service.create(owner, { ...weather, repeat: "once" });
    expect(await repository.nextWakeAt()).to.equal(date().toISOString());
    const claim = await repository.claimCheck(date());
    if (!claim) throw new Error("Expected check");
    expect(await repository.nextWakeAt()).to.equal(new Date(now + LEASE_MS).toISOString());

    await repository.saveCandidate(claim, "45", date());
    await repository.settle(claim, { decision: { decision: "notify", summary: "Match" }, matched: true, advanceBaseline: true }, date());
    expect(await repository.nextWakeAt()).to.equal(date().toISOString());
    expect((await service.pause(owner, watcher.id)).status).to.equal("completed");
    expect((await listChecks(watcher))[0].deliveryStatus).to.equal("cancelled");
    expect(await repository.nextWakeAt()).to.equal(null);
  });

  it("wakes for a pending lease before a later scheduled check", async () => {
    await service.create(owner, weather);
    const claim = await repository.claimCheck(date());
    if (!claim) throw new Error("Expected check");
    const leaseExpiry = now + LEASE_MS;
    now = leaseExpiry + 1;
    await service.create(owner, { ...weather, instruction: "Check another forecast" });

    expect(await repository.nextWakeAt()).to.equal(new Date(leaseExpiry).toISOString());
  });

  it("reuses the candidate and occurrence after crashes, reclaims expired leases, and fences old writes", async () => {
    await service.create(owner, weather);
    const [first, rival] = await Promise.all([repository.claimCheck(date()), repository.claimCheck(date())]);
    const claimed = first ?? rival;
    expect([first, rival].filter(Boolean)).to.have.length(1);
    if (!claimed) throw new Error("Expected a claim");

    await repository.saveCandidate(claimed, JSON.stringify({ temperature: 48 }), date());
    now += LEASE_MS + 1;
    const recovered = await repository.claimCheck(date());
    if (!recovered) throw new Error("Expected recovery");

    expect(recovered.checkId).to.equal(claimed.checkId);
    expect(recovered.candidate).to.equal(claimed.candidate ?? JSON.stringify({ temperature: 48 }));
    await repository.settle(claimed, { decision: { decision: "quiet", summary: "stale" }, matched: false, advanceBaseline: true }, date());

    expect((await db("watcher_checks").first("status")).status).to.equal("processing");
    await repository.settle(recovered, { decision: { decision: "notify", summary: "recovered" }, matched: true, advanceBaseline: true }, date());

    const delivery = await repository.claimDelivery(date());
    if (!delivery) throw new Error("Expected notification");
    await runtime.deliver(delivery.watcher, delivery.checkId, delivery.summary);

    now += LEASE_MS + 1;
    const replacement = await repository.claimDelivery(date());
    if (!replacement) throw new Error("Expected delivery recovery");

    expect(replacement.checkId).to.equal(delivery.checkId);
    await repository.finishDelivery(delivery, "stale-receipt", date());
    const id = await runtime.deliver(replacement.watcher, replacement.checkId, replacement.summary);
    await repository.finishDelivery(replacement, id, date());

    expect(sent).to.deep.equal([delivery.checkId]);
    expect((await db("watcher_checks").first("deliveryId")).deliveryId).to.equal(id);
  });

  it("waits for a scoped evaluation Run without consuming retry attempts or repeating the read", async () => {
    const watcher = await service.create(owner, weather);
    const evaluate = sinon.stub(runtime, "evaluate").rejects(new WatcherEvaluationPending());
    for (let i = 0; i < 7; i++) {
      await service.runCycle();
      now += 5000;
    }

    evaluate.resolves({ decision: "notify", summary: "Run completed" });
    await service.runCycle();

    const checks = await listChecks(watcher);
    expect(checks).to.have.length(1);
    expect(reads).to.equal(1);
    expect(sent).to.deep.equal([checks[0].id]);
  });

  it("retries an interrupted once-only effect against its original check when resumed", async () => {
    temperature = 45;
    const watcher = await service.create(owner, { ...weather, repeat: "once" });
    const original = runtime.deliver;
    const delivery = sinon.stub(runtime, "deliver").callsFake(async (...args) => {
      await original(...args);
      throw new WatcherAttentionRequired("Delivery access changed.");
    });
    await service.runCycle();
    expect((await service.get(owner, watcher.id)).status).to.equal("needs_attention");
    const id = sent[0];

    delivery.restore();
    await service.resume(owner, watcher.id);
    await service.runCycle();
    expect((await service.get(owner, watcher.id)).status).to.equal("completed");
    expect((await listChecks(watcher)).map(item => item.id)).to.deep.equal([id]);
    expect((await listChecks(watcher))[0].deliveryStatus).to.equal("delivered");
    expect(sent).to.deep.equal([id]);
  });

  it("stops on lost authority, isolates users, and retains the history when paused", async () => {
    const watcher = await service.create(owner, weather);
    sinon.stub(runtime, "observe").rejects(new WatcherAttentionRequired("Reconnect the selected account"));
    await service.runCycle();

    expect((await service.get(owner, watcher.id)).status).to.equal("needs_attention");
    expect(await service.list("other")).to.deep.equal([]);
    expect(await repository.get("other", watcher.id)).to.equal(undefined);
    expect(await repository.history("other", watcher.id)).to.deep.equal([]);
    expect(await repository.remove("other", watcher.id)).to.equal(false);

    await service.pause(owner, watcher.id);
    expect((await listChecks(watcher))[0].status).to.equal("failed");
    await service.remove(owner, watcher.id);
    expect(await db("watcher_checks").where({ watcherId: watcher.id })).to.have.length(0);
  });

  it("preserves a completed watcher's final delivery and permits edits after it settles", async () => {
    const watcher = await service.create(owner, { ...weather, repeat: "once" });
    const claim = await repository.claimCheck(date());
    if (!claim) throw new Error("Expected check");

    await repository.saveCandidate(claim, "42", date());
    await repository.settle(claim, { decision: { decision: "notify", summary: "match" }, matched: true, advanceBaseline: true }, date());

    const patch = { name: "Final weather receipt" };
    const pending = await service.update(owner, watcher.id, patch).catch(error => error);
    expect(pending.statusCode).to.equal(409);
    expect(pending.message).to.include("final delivery");

    const inFlight = await repository.claimDelivery(date());
    if (!inFlight) throw new Error("Expected final delivery");
    const dispatching = await service.update(owner, watcher.id, patch).catch(error => error);
    expect(dispatching.statusCode).to.equal(409);
    expect((await listChecks(watcher))[0].deliveryStatus).to.equal("dispatching");

    now += LEASE_MS + 1;
    await service.runCycle();

    const revised = await service.update(owner, watcher.id, patch);
    expect(revised.name).to.equal(patch.name);
    expect(revised.status).to.equal("completed");
    expect(revised.nextCheckAt).to.equal(null);
    minutes(120);
    await service.runCycle();
    expect(sent).to.deep.equal([claim.checkId]);
    expect((await listChecks(watcher))[0].deliveryStatus).to.equal("delivered");
  });

  it("suppresses pending delivery after pause and rejects work claimed before the edit", async () => {
    const watcher = await service.create(owner, weather);
    const claim = await repository.claimCheck(date());
    if (!claim) throw new Error("Expected claim");

    await repository.saveCandidate(claim, "42", date());
    await repository.settle(claim, { decision: { decision: "notify", summary: "match" }, matched: true, advanceBaseline: true }, date());

    await service.pause(owner, watcher.id);
    expect(await repository.claimDelivery(date())).to.equal(undefined);
    expect((await listChecks(watcher))[0].deliveryStatus).to.equal("cancelled");

    await service.resume(owner, watcher.id);
    const active = await repository.claimCheck(date());
    if (!active) throw new Error("Expected resumed claim");

    await service.update(owner, watcher.id, { instruction: "New criterion" });
    expect(await repository.saveCandidate(active, "1337", date())).to.equal(false);
    expect((await service.get(owner, watcher.id)).lastGoodCheckId).to.equal(null);
  });

  function event(id: string, overrides: Partial<WatcherEventInput> = {}): WatcherEventInput {
    return {
      id, userId: owner, deviceId: "pi", eventType: "temperature", streamKey: "bench",
      occurredAt: date(), receivedAt: date(), payload: { celsius: 20 }, ...overrides,
    };
  }

  const device: WatcherInput = {
    observe: { kind: "device_event", deviceId: "pi", eventType: "temperature", streamKey: "bench" },
    instruction: "Notify me about this bench reading",
  };

  it("matches events by owner, device and sensor, and deduplicates replay across restarts", async () => {
    const watcher = await service.create(owner, device);
    const evaluate = sinon.stub(runtime, "evaluate").resolves({ decision: "notify", summary: "Bench reading" });
    const input = event("accepted");

    for (const observation of [
      event("old", { occurredAt: new Date(start - 1) }), event("other", { userId: "other" }),
      event("wrong", { streamKey: "ambient" }), input, input,
    ]) await service.ingestEvent(observation);

    await service.runCycle();
    await service.update(owner, watcher.id, { name: "Same sensor" });
    await service.ingestEvent(input);
    await service.runCycle();

    expect(reads).to.equal(0);
    expect(evaluate.callCount).to.equal(1);
    expect(evaluate.firstCall.args[2]).to.include({ id: "accepted" });
    expect(await listChecks(watcher)).to.have.length(1);
  });

  it("reports whether intake matched, and skips evaluation and delivery of expired readings", async () => {
    const watcher = await service.create(owner, device);
    const evaluate = sinon.stub(runtime, "evaluate").resolves({ decision: "notify", summary: "Bench" });
    const reading = event("expires", { expiresAt: new Date(now + 5000) });

    expect(await service.ingestEvent(event("unrelated", { deviceId: "other" }))).to.equal(false);
    expect(await service.ingestEvent(reading)).to.equal(true);
    expect(await service.ingestEvent(reading)).to.equal(false);
    now += 5000;
    await service.runCycle();

    expect(evaluate.callCount).to.equal(0);
    expect((await listChecks(watcher))[0].decision).to.equal("insufficient_evidence");
    expect(sent).to.have.length(0);
    expect((await service.get(owner, watcher.id)).lastGoodCheckId).to.equal(null);
  });

  it("records one gap when a matching reading expires before intake", async () => {
    const watcher = await service.create(owner, device);
    const evaluate = sinon.spy(runtime, "evaluate");
    const reading = event("already-expired", { expiresAt: date(), sourceEventId: "reading-from-pi" });
    now += 5000;

    expect(await service.ingestEvent(reading)).to.equal(true);
    await service.runCycle();
    expect(await service.ingestEvent(reading)).to.equal(false);
    await service.runCycle();

    expect(await service.ingestEvent({ ...reading, id: "canonical-retry" })).to.equal(false);
    const row = await db("watcher_event_inputs").where({ watcherId: watcher.id }).first();
    expect(row.evidence).to.equal("null");
    const checks = await listChecks(watcher);
    expect(checks).to.have.length(1);
    expect(checks[0]).to.include({
      decision: "insufficient_evidence",
      gapStartedAt: reading.occurredAt.toISOString(),
      gapEndedAt: date().toISOString(),
    });
    expect((await service.get(owner, watcher.id)).lastGoodCheckId).to.equal(null);
    expect(evaluate.called).to.equal(false);
    expect(sent).to.have.length(0);
  });

  it("records one gap for an overflowing window and resumes from the last complete batch", async () => {
    const watcher = await service.create(owner, { ...device, schedule: { intervalSeconds: 60 } });
    const evaluate = sinon.stub(runtime, "evaluate").resolves({ decision: "quiet", summary: "Stable" });

    async function closeWindow(index: number, count: number) {
      now = start + index * 60_000 + WINDOW_LATENESS_MS + 1;
      for (let i = 0; i < count; i++) {
        await service.ingestEvent(event(`window-${index}-reading-${i}`));
      }
      now = start + (index + 1) * 60_000 + WINDOW_LATENESS_MS;
      await service.runCycle();
    }

    await closeWindow(0, MAX_EVENT_BATCH);
    expect(evaluate.firstCall.args[2]).to.have.length(MAX_EVENT_BATCH);
    const baseline = (await service.get(owner, watcher.id)).lastGoodCheckId;

    await closeWindow(1, MAX_EVENT_BATCH + 1);
    const [gap] = await listChecks(watcher);
    expect(gap).to.include({
      decision: "insufficient_evidence",
      gapStartedAt: new Date(start + 60_000).toISOString(),
      gapEndedAt: new Date(start + 120_000).toISOString(),
    });
    expect((await service.get(owner, watcher.id)).lastGoodCheckId).to.equal(baseline);
    expect(evaluate.callCount).to.equal(1);
    expect(sent).to.have.length(0);

    await closeWindow(2, 1);
    expect(evaluate.secondCall.args[1]).to.have.length(MAX_EVENT_BATCH);
    expect(evaluate.secondCall.args[2]).to.have.length(1);
    expect((await listChecks(watcher)).map(row => row.decision))
      .to.deep.equal(["quiet", "insufficient_evidence", "quiet"]);
  });

  it("orders a closed event window by occurrence, ignores late closed inputs and identifies missing readings", async () => {
    const watcher = await service.create(owner, { ...device, schedule: { intervalSeconds: 60 } });
    const evaluate = sinon.stub(runtime, "evaluate").resolves({ decision: "quiet", summary: "Stable" });

    now += 40_000;
    await service.ingestEvent(event("second"));
    await service.ingestEvent(event("first", { occurredAt: new Date(start + 1) }));
    now = start + 60_000 + WINDOW_LATENESS_MS;
    expect(await service.ingestEvent(event("outside-grace", {
      occurredAt: new Date(start + 100), receivedAt: new Date(now + 1),
    }))).to.equal(false);
    await service.runCycle();
    expect((evaluate.firstCall.args[2] as Array<{ id: string }>).map(item => item.id)).to.deep.equal(["first", "second"]);
    expect((await service.get(owner, watcher.id)).nextCheckAt).to.equal(new Date(start + 120_000).toISOString());

    const baseline = (await service.get(owner, watcher.id)).lastGoodCheckId;
    await service.ingestEvent(event("late", { occurredAt: new Date(start + 2) }));
    now += 60_000 + WINDOW_LATENESS_MS;
    await service.runCycle();

    expect((await listChecks(watcher))[0].decision).to.equal("insufficient_evidence");
    expect((await service.get(owner, watcher.id)).lastGoodCheckId).to.equal(baseline);
    expect(evaluate.callCount).to.equal(1);
  });
});
