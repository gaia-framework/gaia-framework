import { CronDate, CronExpression, CronExpressionParser } from "cron-parser";
import moment from "moment-timezone";
import { WatcherDefinitionError } from "./WatcherDefinitionError.js";
import type { Watcher, WatcherInput, WatcherSchedule } from "./Watcher.js";

export const MAX_EVIDENCE_BYTES = 16 * 1024 * 1024;
export const MAX_EVENT_BYTES = 256 * 1024;
export const LEASE_MS = 90_000;
export const MAX_EVENT_BATCH = 512;
export const WINDOW_LATENESS_MS = 10_000;
export const WATCHER_HISTORY_MS = 30 * 86_400_000;

export class WatcherEvidenceUnavailable extends Error {}

function invalid(message: string): never {
  throw new WatcherDefinitionError(400, message, { code: "invalid_watcher" });
}

export function boundedEvidence(value: unknown, limit = MAX_EVIDENCE_BYTES): string {
  const json = JSON.stringify(value);

  if (json === undefined || Buffer.byteLength(json, "utf8") > limit) {
    throw new WatcherEvidenceUnavailable("The observation is missing or exceeds the evidence limit.");
  }

  return json;
}

export function advanceSchedule(schedule: WatcherSchedule, now: Date, anchor = now): Date {
  if ("intervalSeconds" in schedule) {
    if (!Number.isSafeInteger(schedule.intervalSeconds) || schedule.intervalSeconds < 1 || schedule.intervalSeconds > 31_536_000) {
      return invalid("Watcher intervals must be between one second and one year");
    }

    const interval = schedule.intervalSeconds * 1000;
    const elapsed = Math.max(now.getTime() - anchor.getTime(), 0);
    return new Date(anchor.getTime() + (Math.floor(elapsed / interval) + 1) * interval);
  }

  try {
    const expression = CronExpressionParser.parse(schedule.recurrenceRule, {
      currentDate: now,
      tz: schedule.timezone,
      strict: true,
    });
    const { hour, minute, second } = expression.fields;
    const fixedTime = hour.values.length === 1 && minute.values.length === 1 && second.values.length === 1;
    if (fixedTime && moment.tz.zone(schedule.timezone)) {
      // Cron selects the calendar date. Resolve its wall time once, including gaps
      // and folds shorter than an hour. An ambiguous time uses its first occurrence.
      const dayStart = moment.tz(now, schedule.timezone).utc(true).startOf("day");
      const calendar = CronExpression.fieldsToExpression(expression.fields, {
        currentDate: dayStart.subtract(1, "millisecond").toDate(),
        tz: "UTC",
      });
      const nextWallTime = () => moment.tz(moment.utc(calendar.next().toDate()).toArray(), schedule.timezone);
      const todayOrLater = nextWallTime();
      return todayOrLater.isAfter(now) ? todayOrLater.toDate() : nextWallTime().toDate();
    }

    if (hour.values.length < 24) {
      // A worker may restart partway through the repeated or skipped local hour.
      const local = new CronDate(now, schedule.timezone);
      const elapsedInHour = (local.getMinutes() * 60 + local.getSeconds()) * 1000 + local.getMilliseconds();
      const beforeHour = new CronDate(now.getTime() - elapsedInHour - 1, schedule.timezone);
      if (beforeHour.getUTCOffset() !== local.getUTCOffset()) expression.reset(beforeHour);
    }

    let next = expression.next();
    while (next.getTime() <= now.getTime()) next = expression.next();
    return next.toDate();
  } catch {
    return invalid("Invalid watcher recurrence rule or time zone");
  }
}

export function normalizeDefinition(input: WatcherInput, now: Date): WatcherInput & Pick<Watcher, "name" | "repeat" | "onMatch" | "matchBehavior" | "firstCheck"> {
  if (!input.instruction?.trim() || input.instruction.length > 4000) {
    return invalid("Watcher instructions must contain between 1 and 4000 characters");
  }

  if (input.observe.kind === "tool" && (!input.observe.function.trim() || !input.schedule)) {
    return invalid("A tool watcher requires a function and a schedule");
  }

  if (input.observe.kind === "device_event" && (!input.observe.deviceId.trim() || !input.observe.eventType.trim())) {
    return invalid("A device watcher requires an owned device and event type");
  }

  if (input.schedule) advanceSchedule(input.schedule, now);

  if (input.cooldownSeconds !== undefined
    && (!Number.isInteger(input.cooldownSeconds) || input.cooldownSeconds < 0 || input.cooldownSeconds > 86_400)) {
    return invalid("Watcher cooldown must be between zero and 86400 seconds");
  }

  for (const functions of [input.lookupTools, input.actionTools]) {
    if (functions && (functions.length > 24 || functions.some(name => !name.trim() || name.length > 128))) {
      return invalid("Watcher tool selection must contain at most 24 registered function names");
    }
  }

  if (input.comparison && (!input.comparison.field.trim()
    || (input.comparison.operator !== "equals" && typeof input.comparison.value !== "number"))) {
    return invalid("A numerical watcher condition requires a field and a numerical threshold");
  }

  const matchBehavior = input.matchBehavior ?? "condition";

  return {
    ...input,
    instruction: input.instruction.trim(),
    name: input.name?.trim().slice(0, 180) || input.instruction.trim().slice(0, 120),
    repeat: input.repeat ?? "ongoing",
    onMatch: input.onMatch ?? "notify",
    firstCheck: input.firstCheck ?? (matchBehavior === "condition" ? "evaluate" : "baseline"),
    matchBehavior,
  };
}

export function initialCheckAt(input: WatcherInput, now: Date): string | null {
  if (input.observe.kind === "tool") return now.toISOString();

  return input.schedule ? advanceSchedule(input.schedule, now).toISOString() : null;
}

export function readyAt(input: WatcherInput, scheduledAt: string | null): string | null {
  if (!scheduledAt || input.observe.kind !== "device_event" || !input.schedule) return scheduledAt;

  return new Date(Date.parse(scheduledAt) + WINDOW_LATENESS_MS).toISOString();
}
