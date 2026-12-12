import { randomUUID } from "node:crypto";
import { compareOrdinalStrings } from "@gaia-framework/workspace-machine-protocol/ordinal";
import type { Knex } from "knex";
import type { Watcher, WatcherEventInput } from "../../domain/Watcher.js";
import { advanceSchedule, LEASE_MS, readyAt, WINDOW_LATENESS_MS } from "../../domain/WatcherPolicy.js";
import type { CheckClaim, CheckSettlement, DeliveryClaim, WatcherRepository } from "../../domain/WatcherRepository.js";
import { WatcherEventInputs } from "./WatcherEventInputs.js";
import { recordWatcherMatch } from "./WatcherMatchFacts.js";
import { readEvidence, storeEvidence } from "./WatcherEvidence.js";
import { definitionOf, fromRow, historyColumns, sourceColumns, type CheckRow, type InputRow, type WatcherRow } from "./WatcherRows.js";

const MAX_ATTEMPTS = 5;

function retryTime(now: Date, attempt: number): string {
  return new Date(now.getTime() + Math.min(300_000, 1000 * 2 ** Math.min(attempt, 8))).toISOString();
}

export class KnexWatcherRepository implements WatcherRepository {
  private readonly events: WatcherEventInputs;

  constructor(private readonly db: Knex) {
    this.events = new WatcherEventInputs(db);
  }

  async create(watcher: Watcher): Promise<void> {
    await this.db<WatcherRow>("watchers").insert({
      id: watcher.id,
      userId: watcher.userId,
      conversationId: watcher.conversationId,
      definition: JSON.stringify(definitionOf(watcher)),
      ...sourceColumns(watcher.observe),
      revision: watcher.revision,
      status: watcher.status,
      nextCheckAt: watcher.nextCheckAt,
      readyAt: readyAt(watcher, watcher.nextCheckAt),
      closedThrough: watcher.createdAt,
      createdAt: watcher.createdAt,
      updatedAt: watcher.updatedAt,
    });
  }

  async get(userId: string, id: string) {
    const row = await this.db<WatcherRow>("watchers").where({ userId, id }).first();
    return row && fromRow(row);
  }

  async list(userId: string): Promise<Watcher[]> {
    const rows = await this.db<WatcherRow>("watchers").where({ userId }).orderBy("updatedAt", "desc").orderBy("id");
    return rows.map(fromRow);
  }

  async replace(watcher: Watcher, previous: Watcher, preserveCheckpoint: boolean, protectFinalDelivery = false): Promise<boolean> {
    const previousRevision = previous.revision;
    const keepInputs = preserveCheckpoint && watcher.status === "active" && previous.status === "active";
    return this.db.transaction(async trx => {
      const target = trx<WatcherRow>("watchers").where({
        id: watcher.id, userId: watcher.userId, revision: previousRevision, status: previous.status,
        lastGoodCheckId: previous.lastGoodCheckId, nextCheckAt: previous.nextCheckAt,
      });
      // A one-shot watcher completes before its final notification or Run is dispatched.
      if (protectFinalDelivery) {
        target.whereNotExists(trx<CheckRow>("watcher_checks").select("id")
          .where({ watcherId: watcher.id, revision: previousRevision })
          .whereIn("deliveryStatus", ["pending", "dispatching"]));
      }
      const changed = await target.update({
          definition: JSON.stringify(definitionOf(watcher)), ...sourceColumns(watcher.observe),
          revision: watcher.revision, status: watcher.status, updatedAt: watcher.updatedAt,
          nextCheckAt: watcher.nextCheckAt, readyAt: readyAt(watcher, watcher.nextCheckAt),
          ...(!keepInputs ? { closedThrough: watcher.updatedAt } : {}),
          lastGoodCheckId: watcher.lastGoodCheckId,
          ...(!preserveCheckpoint ? { lastMatched: false, lastAlertAt: null } : {}),
          lastError: watcher.lastError, leaseToken: null, leaseUntil: null,
        });

      if (!changed) return false;

      await trx<CheckRow>("watcher_checks").where({ watcherId: watcher.id, revision: previousRevision, status: "processing" })
        .update({ status: "cancelled", completedAt: watcher.updatedAt });
      await trx<CheckRow>("watcher_checks").where({ watcherId: watcher.id, revision: previousRevision, deliveryStatus: "pending" })
        .update({ deliveryStatus: "cancelled", deliveryReadyAt: null });
      const inputs = trx<InputRow>("watcher_event_inputs").where({ watcherId: watcher.id, revision: previousRevision });
      if (keepInputs) {
        const cancelled = trx("watcher_checks").select("id").where({ watcherId: watcher.id, revision: previousRevision, status: "cancelled" });
        await inputs.where(q => q.whereNull("checkId").orWhereIn("checkId", cancelled)).update({
          revision: watcher.revision, checkId: null,
        });
      } else {
        await inputs.whereNull("checkId").del();
      }
      return true;
    });
  }

  async remove(userId: string, id: string): Promise<boolean> {
    return (await this.db("watchers").where({ id, userId }).del()) > 0;
  }

  async retryFailedDelivery(watcher: Watcher, now: Date): Promise<Watcher | undefined> {
    return this.db.transaction(async trx => {
      const owned = await trx<WatcherRow>("watchers").where({
        id: watcher.id, userId: watcher.userId, revision: watcher.revision, status: "needs_attention",
      }).update({ revision: watcher.revision });
      if (!owned) return undefined;

      const failures = trx<CheckRow>("watcher_checks").where({
        watcherId: watcher.id, revision: watcher.revision, deliveryStatus: "failed",
      });
      const admitted = await failures.update({
        deliveryStatus: "pending", deliveryAttempts: 0, deliveryReadyAt: now.toISOString(), deliveryToken: null,
      });
      if (!admitted) return undefined;

      // Retrying a delivery must use the original effect identity even if its first dispatch succeeded.
      const status = watcher.repeat === "once" ? "completed" : "active";
      await trx<WatcherRow>("watchers").where({ id: watcher.id }).update({
        status, updatedAt: now.toISOString(), lastError: null, leaseToken: null, leaseUntil: null,
        readyAt: status === "active" ? readyAt(watcher, watcher.nextCheckAt) : null,
      });
      return { ...watcher, status, lastError: null, updatedAt: now.toISOString() };
    });
  }

  async history(userId: string, id: string, checkId?: string) {
    const query = this.db<CheckRow>("watcher_checks").select(historyColumns)
      .where("watcherId", id)
      .whereExists(this.db("watchers").where({ userId, id }).select("id"));

    if (checkId !== undefined) query.andWhere("id", checkId);
    return query.orderBy("scheduledAt", "desc").orderBy("id").limit(100);
  }

  ingestEvent(event: WatcherEventInput, now: Date) {
    return this.events.ingest(event, now);
  }

  async nextWakeAt(): Promise<string | null> {
    const available = this.db<WatcherRow>("watchers").where({ status: "active" }).whereNotNull("readyAt");
    const [check, recovery, delivery] = await Promise.all([
      available.clone().whereNull("leaseToken").orderBy("readyAt").first("readyAt"),
      available.clone().whereNotNull("leaseToken").orderBy("leaseUntil").first("leaseUntil"),
      this.db<CheckRow>("watcher_checks").whereIn("deliveryStatus", ["pending", "dispatching"])
        .whereNotNull("deliveryReadyAt").orderBy("deliveryReadyAt").first("deliveryReadyAt"),
    ]);

    const instants = [check?.readyAt, recovery?.leaseUntil, delivery?.deliveryReadyAt];
    return instants.filter((instant): instant is string => Boolean(instant)).sort(compareOrdinalStrings)[0] ?? null;
  }

  async claimCheck(now: Date): Promise<CheckClaim | undefined> {
    const stamp = now.toISOString();
    const due = (connection: Knex) => connection<WatcherRow>("watchers")
      .where({ status: "active" })
      .where("readyAt", "<=", stamp)
      .where(q => q.whereNull("leaseUntil").orWhere("leaseUntil", "<=", stamp));

    const candidates = await due(this.db).select("id", "revision").orderBy("readyAt").orderBy("id").limit(8);

    for (const { id, revision } of candidates) {
      const claim = await this.db.transaction(async trx => {
        const token = randomUUID();
        // An atomic conditional write is the lock on both database dialects.
        const changed = await due(trx).where({ id, revision })
          .update({ leaseToken: token, leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString() });

        if (!changed) return undefined;

        const row = await trx<WatcherRow>("watchers").where({ id }).first();
        if (!row?.nextCheckAt) throw new Error("Due watcher has no scheduled instant");

        const watcher = fromRow(row);
        const check = await this.takeOrCreateCheck(trx, watcher, row, now);
        const prior = row.lastGoodCheckId
          ? await trx<CheckRow>("watcher_checks").where({ watcherId: id, id: row.lastGoodCheckId })
            .first("candidate", "candidateGzip", "observedAt")
          : undefined;

        return {
          watcher, checkId: check.id, token, attempts: check.attempts + 1, scheduledAt: check.scheduledAt,
          priorMatched: Boolean(row.lastMatched), previousEvidence: await readEvidence(prior),
          candidate: await readEvidence(check), eventWindowUnavailable: Boolean(check.eventWindowUnavailable),
          observedAt: check.observedAt ?? undefined, previousAt: prior?.observedAt ?? undefined,
          expiresAt: check.expiresAt ?? undefined,
          lastAlertAt: row.lastAlertAt ?? undefined,
        };
      });

      if (claim) return claim;
    }
  }

  private async takeOrCreateCheck(trx: Knex.Transaction, watcher: Watcher, state: WatcherRow, now: Date): Promise<CheckRow> {
    const scheduledAt = state.nextCheckAt!;
    const owner = { watcherId: watcher.id, revision: watcher.revision };
    const active = await trx<CheckRow>("watcher_checks").where({ ...owner, status: "processing" }).first();

    if (active) {
      await trx("watcher_checks").where({ id: active.id }).increment("attempts");
      return active;
    }

    const id = randomUUID();
    const source = watcher.observe.kind === "device_event" ? await this.events.capture(trx, watcher, id, scheduledAt) : undefined;
    const missedPoll = watcher.observe.kind === "tool" && watcher.schedule
      && advanceSchedule(watcher.schedule, new Date(scheduledAt)) <= now;
    const unavailable = source?.unavailable || Boolean(source?.expiresAt && source.expiresAt <= now.toISOString());
    const row: CheckRow = {
      ...owner, id, scheduledAt,
      occurrenceKey: !watcher.schedule && source?.eventId ? source.eventId : scheduledAt,
      priorCheckId: watcher.lastGoodCheckId,
      ...await storeEvidence(source?.candidate ?? null), eventWindowUnavailable: source?.unavailable ?? false,
      observedAt: source?.observedAt ?? null, expiresAt: source?.expiresAt ?? null,
      gapStartedAt: unavailable ? state.closedThrough : missedPoll ? scheduledAt : null,
      gapEndedAt: unavailable ? scheduledAt : missedPoll ? now.toISOString() : null,
      status: "processing", attempts: 1, decision: null, summary: null, completedAt: null,
      deliveryStatus: null, deliveryAttempts: 0, deliveryId: null, deliveryToken: null, deliveryReadyAt: null,
    };

    await trx<CheckRow>("watcher_checks").insert(row);
    return { ...row, attempts: 0 };
  }

  renewCheck(claim: CheckClaim, expiresAt: Date): Promise<number> {
    return this.db<WatcherRow>("watchers")
      .where({ id: claim.watcher.id, revision: claim.watcher.revision, leaseToken: claim.token, status: "active" })
      .where("leaseUntil", ">", new Date(expiresAt.getTime() - LEASE_MS).toISOString())
      .update({ leaseUntil: expiresAt.toISOString() });
  }

  private async lockClaim(trx: Knex.Transaction, claim: CheckClaim, now: Date): Promise<boolean> {
    const owned = await trx<WatcherRow>("watchers")
      .where({ id: claim.watcher.id, revision: claim.watcher.revision, leaseToken: claim.token, status: "active" })
      .where("leaseUntil", ">", now.toISOString())
      .update({ leaseToken: claim.token });

    return owned === 1;
  }

  async saveCandidate(claim: CheckClaim, candidate: string, now: Date): Promise<boolean> {
    const stored = await storeEvidence(candidate);
    return this.db.transaction(async trx => {
      if (!await this.lockClaim(trx, claim, now)) return false;

      return (await trx<CheckRow>("watcher_checks").where({ id: claim.checkId, status: "processing" })
        .whereNull("candidate").whereNull("candidateGzip").update({ ...stored, observedAt: now.toISOString() })) === 1;
    });
  }

  private async scheduleAfter(trx: Knex.Transaction, claim: CheckClaim, now: Date): Promise<string | null> {
    const schedule = claim.watcher.schedule;
    const anchor = new Date(claim.scheduledAt);
    if (schedule && claim.watcher.observe.kind === "tool") {
      return advanceSchedule(schedule, now, anchor).toISOString();
    }

    const pending = await trx<InputRow>("watcher_event_inputs")
      .where({ watcherId: claim.watcher.id, revision: claim.watcher.revision })
      .whereNull("checkId").orderBy("occurredAt").first("occurredAt");

    if (schedule) {
      // Visit each buffered event's own window after downtime. Coalesce empty windows.
      const watermark = Math.max(anchor.getTime(), now.getTime() - WINDOW_LATENESS_MS);
      const from = pending ? Math.min(Date.parse(pending.occurredAt), watermark) : watermark;
      return advanceSchedule(schedule, new Date(from), anchor).toISOString();
    }

    return pending ? now.toISOString() : null;
  }

  async settle(claim: CheckClaim, outcome: CheckSettlement, now: Date): Promise<void> {
    await this.db.transaction(async trx => {
      if (!await this.lockClaim(trx, claim, now)) return;

      const stamp = now.toISOString();
      const expired = Boolean(claim.expiresAt && claim.expiresAt <= stamp);
      const decision = expired
        ? { decision: "insufficient_evidence" as const, summary: "The device evidence expired before this check completed." }
        : outcome.decision;
      const advanceBaseline = outcome.advanceBaseline && !expired;
      const notify = decision.decision === "notify";
      await recordWatcherMatch(trx, claim, decision, stamp);
      const completed = notify && claim.watcher.repeat === "once";
      const next = completed ? null : await this.scheduleAfter(trx, claim, now);

      await trx<CheckRow>("watcher_checks").where({ id: claim.checkId }).update({
        status: "completed", decision: decision.decision, summary: decision.summary.slice(0, 4000), completedAt: stamp,
        deliveryStatus: notify ? "pending" : null, deliveryReadyAt: notify ? stamp : null,
        ...(expired ? { gapStartedAt: claim.observedAt ?? claim.scheduledAt, gapEndedAt: stamp } : {}),
      });

      if (claim.watcher.observe.kind === "device_event") {
        await trx<InputRow>("watcher_event_inputs").where({ watcherId: claim.watcher.id, checkId: claim.checkId })
          .update({ evidence: "null" });
      }

      await trx<WatcherRow>("watchers").where({ id: claim.watcher.id }).update({
        status: completed ? "completed" : "active", updatedAt: stamp, leaseToken: null, leaseUntil: null,
        nextCheckAt: next, readyAt: readyAt(claim.watcher, next),
        lastError: advanceBaseline ? null : decision.summary.slice(0, 240),
        ...(notify ? { lastAlertAt: stamp } : {}),
        ...(advanceBaseline ? { lastGoodCheckId: claim.checkId, lastMatched: outcome.matched } : {}),
        ...(claim.watcher.observe.kind === "device_event" && claim.watcher.schedule ? { closedThrough: claim.scheduledAt } : {}),
      });
    });
  }

  async deferEvaluation(claim: CheckClaim, now: Date): Promise<void> {
    await this.db.transaction(async trx => {
      if (!await this.lockClaim(trx, claim, now)) return;

      await trx("watcher_checks").where({ id: claim.checkId }).decrement("attempts");
      await trx<WatcherRow>("watchers").where({ id: claim.watcher.id }).update({
        leaseToken: null, leaseUntil: null, readyAt: new Date(now.getTime() + 5000).toISOString(),
      });
    });
  }

  async failCheck(claim: CheckClaim, reason: string, needsAttention: boolean, now: Date): Promise<void> {
    await this.db.transaction(async trx => {
      if (!await this.lockClaim(trx, claim, now)) return;

      const terminal = needsAttention || claim.attempts >= MAX_ATTEMPTS;
      const next = !terminal ? claim.scheduledAt : needsAttention ? null : await this.scheduleAfter(trx, claim, now);

      if (terminal) {
        await trx<CheckRow>("watcher_checks").where({ id: claim.checkId }).update({
          status: "failed", summary: reason, completedAt: now.toISOString(),
        });
        if (claim.watcher.observe.kind === "device_event") {
          await trx<InputRow>("watcher_event_inputs").where({ watcherId: claim.watcher.id, checkId: claim.checkId })
            .update({ evidence: "null" });
        }
      }

      await trx<WatcherRow>("watchers").where({ id: claim.watcher.id }).update({
        status: needsAttention ? "needs_attention" : "active",
        lastError: reason, updatedAt: now.toISOString(), nextCheckAt: next, leaseToken: null, leaseUntil: null,
        readyAt: terminal ? readyAt(claim.watcher, next) : retryTime(now, claim.attempts),
        ...(terminal && claim.watcher.observe.kind === "device_event" && claim.watcher.schedule ? { closedThrough: claim.scheduledAt } : {}),
      });
    });
  }

  async claimDelivery(now: Date): Promise<DeliveryClaim | undefined> {
    const due = (connection: Knex) => connection<CheckRow>("watcher_checks")
      .whereIn("deliveryStatus", ["pending", "dispatching"]).where("deliveryReadyAt", "<=", now.toISOString());

    const candidates = await due(this.db).select("id", "watcherId", "revision").orderBy("deliveryReadyAt").limit(8);

    for (const check of candidates) {
      const claim = await this.db.transaction(async trx => {
        const owner = await trx<WatcherRow>("watchers").where({ id: check.watcherId, revision: check.revision })
          .whereIn("status", ["active", "completed"]).update({ revision: check.revision });

        if (!owner) {
          await due(trx).where({ id: check.id }).update({ deliveryStatus: "cancelled", deliveryReadyAt: null, deliveryToken: null });
          return undefined;
        }

        const expired = await due(trx).where({ id: check.id })
          .where("expiresAt", "<=", now.toISOString())
          .update({ deliveryStatus: "cancelled", deliveryReadyAt: null, deliveryToken: null });

        if (expired) return undefined;

        const token = randomUUID();
        const claimed = await due(trx).where({ id: check.id }).update({
          deliveryStatus: "dispatching", deliveryToken: token, deliveryReadyAt: new Date(now.getTime() + LEASE_MS).toISOString(),
          deliveryAttempts: trx.raw("?? + 1", ["deliveryAttempts"]),
        });

        if (!claimed) return undefined;

        const watcher = await trx<WatcherRow>("watchers").where({ id: check.watcherId }).first();
        const row = await trx<CheckRow>("watcher_checks").where({ id: check.id }).first();
        if (!row || !watcher) throw new Error("Watcher delivery claim lost");

        return { watcher: fromRow(watcher), checkId: row.id, token, attempts: row.deliveryAttempts, summary: row.summary ?? "" };
      });

      if (claim) return claim;
    }
  }

  renewDelivery(claim: DeliveryClaim, expiresAt: Date): Promise<number> {
    return this.db<CheckRow>("watcher_checks")
      .where({ id: claim.checkId, deliveryStatus: "dispatching", deliveryToken: claim.token })
      .where("deliveryReadyAt", ">", new Date(expiresAt.getTime() - LEASE_MS).toISOString())
      .update({ deliveryReadyAt: expiresAt.toISOString() });
  }

  async finishDelivery(claim: DeliveryClaim, id: string, now: Date): Promise<void> {
    await this.db<CheckRow>("watcher_checks")
      .where({ id: claim.checkId, deliveryToken: claim.token })
      .where("deliveryReadyAt", ">", now.toISOString())
      .update({ deliveryStatus: "delivered", deliveryId: id, deliveryReadyAt: null, deliveryToken: null });
  }

  async failDelivery(claim: DeliveryClaim, reason: string, needsAttention: boolean, now: Date): Promise<void> {
    const terminal = needsAttention || claim.attempts >= MAX_ATTEMPTS;

    await this.db.transaction(async trx => {
      // Same lock order as claims and administrative edits: watcher followed by check.
      const locked = await trx<WatcherRow>("watchers").where({ id: claim.watcher.id, revision: claim.watcher.revision })
        .update({ revision: claim.watcher.revision });
      const changed = await trx<CheckRow>("watcher_checks")
        .where({ id: claim.checkId, deliveryToken: claim.token }).where("deliveryReadyAt", ">", now.toISOString())
        .update({
          deliveryStatus: terminal || !locked ? "failed" : "pending", deliveryToken: null,
          deliveryReadyAt: terminal || !locked ? null : retryTime(now, claim.attempts),
        });

      if (locked && changed && terminal) {
        await trx<WatcherRow>("watchers").where({ id: claim.watcher.id }).update({
          status: "needs_attention", lastError: reason, readyAt: null, updatedAt: now.toISOString(),
        });
      }
    });
  }

  async prune(before: Date, limit: number, evidenceBefore = before): Promise<boolean> {
    const stamp = before.toISOString();
    const finished = this.db<CheckRow>("watcher_checks")
      .where(q => q.whereNull("deliveryStatus").orWhereIn("deliveryStatus", ["delivered", "cancelled", "failed"]))
      .whereNotIn("id", this.db("watchers").select("lastGoodCheckId").whereNotNull("lastGoodCheckId"));
    const expired = await finished.clone().select("id").where("completedAt", "<", stamp).orderBy("completedAt").limit(limit);

    if (expired.length) {
      await finished.clone().whereIn("id", expired.map(row => row.id)).del();
    }

    const evidence = await finished.clone().select("id")
      .where("completedAt", "<", evidenceBefore.toISOString())
      .where(q => q.whereNotNull("candidate").orWhereNotNull("candidateGzip"))
      .orderBy("completedAt").limit(limit);

    if (evidence.length) {
      await finished.clone().whereIn("id", evidence.map(row => row.id)).update({ candidate: null, candidateGzip: null });
    }

    const events = await this.db<InputRow>("watcher_event_inputs")
      .select("watcherId", "revision", "eventId")
      .where("receivedAt", "<", stamp)
      .whereNotNull("checkId").limit(limit);

    if (events.length) {
      await this.db("watcher_event_inputs")
        .whereIn(["watcherId", "revision", "eventId"], events.map(row => [row.watcherId, row.revision, row.eventId])).del();
    }

    return [expired, evidence, events].some(rows => rows.length === limit);
  }
}
