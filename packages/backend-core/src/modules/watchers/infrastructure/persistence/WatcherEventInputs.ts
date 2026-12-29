import { v5 as uuidv5 } from "uuid";
import type { Knex } from "knex";
import type { Watcher, WatcherEventInput } from "../../domain/Watcher.js";
import { advanceSchedule, MAX_EVENT_BATCH, MAX_EVENT_BYTES, MAX_EVIDENCE_BYTES, WATCHER_HISTORY_MS, WINDOW_LATENESS_MS } from "../../domain/WatcherPolicy.js";
import type { InputRow, WatcherRow } from "./WatcherRows.js";

export class WatcherEventInputs {
  constructor(private readonly db: Knex) {}

  async ingest(event: WatcherEventInput, now: Date): Promise<boolean> {
    if (event.receivedAt.getTime() < now.getTime() - WATCHER_HISTORY_MS) return false;

    const matches = await this.db<WatcherRow>("watchers")
      .select("id")
      .where({
        userId: event.userId,
        status: "active",
        sourceDeviceId: event.deviceId,
        sourceEventType: event.eventType,
      })
      .where(builder => {
        builder.whereNull("sourceStreamKey");
        if (event.streamKey) builder.orWhere("sourceStreamKey", event.streamKey);
      });

    let accepted = false;
    for (const watcher of matches) {
      if (await this.persist(watcher.id, event, now)) accepted = true;
    }

    return accepted;
  }

  private async persist(watcherId: string, event: WatcherEventInput, now: Date) {
    const occurredAt = event.occurredAt.toISOString();

    return await this.db.transaction(async trx => {
      // The same row lock governs event admission, edits and closing a window.
      const locked = await trx("watchers")
        .where({ id: watcherId, userId: event.userId, status: "active",
          sourceDeviceId: event.deviceId, sourceEventType: event.eventType })
        .where(q => {
          q.whereNull("sourceStreamKey");
          if (event.streamKey) q.orWhere("sourceStreamKey", event.streamKey);
        })
        .where("closedThrough", "<=", occurredAt)
        .update({ revision: trx.ref("revision") });

      if (!locked) return false;

      const row = await trx<WatcherRow>("watchers").where({ id: watcherId }).first();
      if (!row) return false;

      const revision = row.revision;
      // Both a late device replay and a queued canonical evaluation can represent the same source reading.
      const eventId = event.sourceEventId
        ? uuidv5(JSON.stringify([event.deviceId, event.sourceEventId]), "e4bee8eb-49bd-431c-baa0-4565bfa53423")
        : event.id;
      const previous = await trx<InputRow>("watcher_event_inputs").where({ watcherId })
        .whereIn("eventId", [eventId, event.id]).first("eventId");
      if (previous) return false;

      const definition: Watcher = JSON.parse(row.definition);
      if (definition.schedule && row.nextCheckAt) {
        const schedule = definition.schedule;
        const anchor = Date.parse(row.nextCheckAt);
        const interval = "intervalSeconds" in schedule ? schedule.intervalSeconds * 1000 : undefined;
        const end = interval
          ? anchor + (Math.floor((event.occurredAt.getTime() - anchor) / interval) + 1) * interval
          : advanceSchedule(schedule, event.occurredAt).getTime();

        if (event.receivedAt.getTime() > end + WINDOW_LATENESS_MS) return false;
      }

      // Once claimed, a window's candidate is immutable, even if another event arrives late.
      if (definition.schedule && row.nextCheckAt && occurredAt < row.nextCheckAt) {
        const claimed = await trx("watcher_checks")
          .where({ watcherId, revision, scheduledAt: row.nextCheckAt }).first("id");
        if (claimed) return false;
      }

      const evidence = event.expiresAt && event.expiresAt <= now ? "null" : JSON.stringify({
        id: event.id, deviceId: event.deviceId, eventType: event.eventType,
        streamKey: event.streamKey ?? null, occurredAt, payload: event.payload ?? null,
      });
      const evidenceBytes = Buffer.byteLength(evidence);

      const inserted = await trx<InputRow>("watcher_event_inputs").insert({
        watcherId, revision, eventId, occurredAt, receivedAt: event.receivedAt.toISOString(),
        evidence: evidenceBytes > MAX_EVENT_BYTES ? "null" : evidence,
        evidenceBytes, expiresAt: event.expiresAt?.toISOString() ?? null, checkId: null,
      }).onConflict(["watcherId", "revision", "eventId"]).ignore().returning("eventId");

      if (inserted.length && !definition.schedule && !row.nextCheckAt) {
        await trx("watchers").where({ id: watcherId }).update({
          nextCheckAt: now.toISOString(), readyAt: now.toISOString(),
        });
      }

      return inserted.length > 0;
    });
  }

  async capture(trx: Knex.Transaction, watcher: Watcher, checkId: string, end: string) {
    const pending = trx<InputRow>("watcher_event_inputs")
      .where({ watcherId: watcher.id, revision: watcher.revision })
      .whereNull("checkId");

    if (watcher.schedule) pending.where("occurredAt", "<", end);

    const meta = await pending.clone().select("eventId", "evidenceBytes", "expiresAt", "occurredAt")
      .orderBy("occurredAt").orderBy("eventId").limit(watcher.schedule ? MAX_EVENT_BATCH + 1 : 1);

    if (!meta.length) return { candidate: null, unavailable: true, eventId: null };

    if (!watcher.schedule) pending.where("eventId", meta[0].eventId);

    const tooLarge = meta.length > MAX_EVENT_BATCH
      || meta.some(item => item.evidenceBytes > MAX_EVENT_BYTES)
      || meta.reduce((size, item) => size + item.evidenceBytes + 1, 2) > MAX_EVIDENCE_BYTES;
    const expiresAt = meta.reduce<string | null>((first, item) =>
      item.expiresAt && (!first || item.expiresAt < first) ? item.expiresAt : first, null);

    let candidate: string | null = null;
    if (!tooLarge) {
      const events = await pending.clone().select("evidence").orderBy("occurredAt").orderBy("eventId");
      candidate = watcher.schedule ? "[" + events.map(item => item.evidence).join(",") + "]" : events[0].evidence;
    }

    await pending.update({ checkId });
    return {
      candidate, unavailable: tooLarge, eventId: meta[0].eventId,
      observedAt: watcher.schedule ? end : meta[0].occurredAt, expiresAt,
    };
  }
}
