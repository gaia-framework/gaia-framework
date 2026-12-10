import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { AppError } from "../../../shared/types/errorTypes.js";
import type { Watcher, WatcherCheck, WatcherEventInput, WatcherInput, WatcherPatch } from "../domain/Watcher.js";
import { initialCheckAt, normalizeDefinition } from "../domain/WatcherPolicy.js";
import type { WatcherRepository } from "../domain/WatcherRepository.js";
import type { WatcherRuntime } from "./WatcherRuntime.js";
import { WatcherWorker } from "./WatcherWorker.js";

export class WatcherService {
  private readonly worker: WatcherWorker;

  constructor(
    private readonly repository: WatcherRepository,
    private readonly runtime: WatcherRuntime,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.worker = new WatcherWorker(repository, runtime, now);
  }

  async create(
    userId: string,
    input: WatcherInput,
    conversationId?: string,
    selectedFunctionNames?: readonly string[],
    reservedId?: string,
  ): Promise<Watcher> {
    const now = this.now();
    const definition = normalizeDefinition(input, now);
    const prepared = await this.runtime.prepare(userId, definition, conversationId, selectedFunctionNames);
    const watcher: Watcher = {
      ...normalizeDefinition(prepared, now),
      id: reservedId ?? randomUUID(),
      userId,
      conversationId: conversationId ?? null,
      revision: 1,
      status: "active",
      nextCheckAt: initialCheckAt(prepared, now),
      lastGoodCheckId: null,
      lastError: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };

    await this.repository.create(watcher);
    return watcher;
  }

  list(userId: string): Promise<Watcher[]> {
    return this.repository.list(userId);
  }

  async get(userId: string, id: string): Promise<Watcher> {
    const watcher = await this.repository.get(userId, id);

    if (!watcher) throw new AppError(404, "Watcher not found");
    return watcher;
  }

  async update(
    userId: string,
    id: string,
    patch: WatcherPatch,
    selectedFunctionNames?: readonly string[],
  ): Promise<Watcher> {
    const watcher = await this.get(userId, id);
    const now = this.now();
    const changedKind = patch.observe !== undefined && patch.observe.kind !== watcher.observe.kind;
    const schedule = patch.schedule === undefined && !changedKind ? watcher.schedule : patch.schedule ?? undefined;
    const comparison = patch.comparison === undefined ? watcher.comparison : patch.comparison ?? undefined;
    const definition = normalizeDefinition({ ...watcher, ...patch, comparison, schedule }, now);
    const prepared = await this.runtime.prepare(userId, definition, watcher.conversationId ?? undefined, selectedFunctionNames);
    const preserveCheckpoint = isDeepStrictEqual(watcher.observe, prepared.observe)
      && isDeepStrictEqual(watcher.contextScope, prepared.contextScope)
      && isDeepStrictEqual(watcher.comparison, prepared.comparison)
      && watcher.instruction === prepared.instruction && watcher.matchBehavior === prepared.matchBehavior;
    const preserveTiming = preserveCheckpoint && isDeepStrictEqual(watcher.schedule, prepared.schedule);
    const revised = {
      ...watcher,
      ...normalizeDefinition(prepared, now),
      revision: watcher.revision + 1,
      updatedAt: now.toISOString(),
      lastError: null,
      lastGoodCheckId: preserveCheckpoint ? watcher.lastGoodCheckId : null,
      nextCheckAt: preserveTiming ? watcher.nextCheckAt : watcher.status === "active" ? initialCheckAt(prepared, now) : null,
    };

    return this.replace(revised, watcher, preserveCheckpoint, watcher.status === "completed");
  }

  async pause(userId: string, id: string): Promise<Watcher> {
    const watcher = await this.get(userId, id);
    if (watcher.status === "paused") return watcher;

    const now = this.now().toISOString();
    return this.replace({
      ...watcher, status: watcher.status === "completed" ? "completed" : "paused",
      nextCheckAt: null, updatedAt: now, revision: watcher.revision + 1,
    }, watcher, true);
  }

  async resume(userId: string, id: string, selectedFunctionNames?: readonly string[]): Promise<Watcher> {
    const watcher = await this.get(userId, id);
    if (watcher.status === "active") return watcher;

    if (watcher.status === "completed") {
      throw new AppError(409, "A completed watcher cannot be resumed");
    }

    const now = this.now();
    const prepared = await this.runtime.prepare(userId, watcher, watcher.conversationId ?? undefined, selectedFunctionNames);
    if (watcher.status === "needs_attention") {
      const retry = await this.repository.retryFailedDelivery(watcher, now);
      if (retry) return retry;
    }

    return this.replace({
      ...watcher,
      ...normalizeDefinition(prepared, now),
      revision: watcher.revision + 1,
      status: "active",
      lastGoodCheckId: watcher.lastGoodCheckId,
      lastError: null,
      updatedAt: now.toISOString(),
      nextCheckAt: initialCheckAt(prepared, now),
    }, watcher, true);
  }

  async remove(userId: string, id: string): Promise<void> {
    if (!await this.repository.remove(userId, id)) throw new AppError(404, "Watcher not found");
  }

  async history(userId: string, id: string, checkId?: string): Promise<WatcherCheck[]> {
    await this.get(userId, id);
    return this.repository.history(userId, id, checkId);
  }

  async ingestEvent(event: WatcherEventInput, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted();
    return this.repository.ingestEvent(event, this.now());
  }

  runCycle(signal?: AbortSignal): Promise<number> {
    return this.worker.runCycle(signal);
  }

  private async replace(watcher: Watcher, previous: Watcher, preserveCheckpoint: boolean, protectFinalDelivery = false): Promise<Watcher> {
    if (!await this.repository.replace(watcher, previous, preserveCheckpoint, protectFinalDelivery)) {
      throw new AppError(409, protectFinalDelivery
        ? "The watcher changed or its final delivery is still in progress. Refresh and try again."
        : "Watcher changed while this request was in progress");
    }

    return watcher;
  }
}
