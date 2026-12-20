import { createContext, useEffect, useEffectEvent, useState, useSyncExternalStore } from 'react';
import { carryChoices, readChoices, writeChoices, type Selections } from './answerChoices';
import type { Entry, Part, Storage } from './AnswerHistory';
import type { Inputs } from './composition';

export type Status = 'local' | 'loading' | 'saving' | 'ready' | 'saved' | 'error' | 'conflict';

export const ChecklistContext = createContext<{
  inputs: Inputs;
  change: (id: string, value: string) => void;
} | undefined>(undefined);

function savedParts(parts?: Part[]) {
  return parts?.filter(part => part.message && part.controls.length) ?? [];
}

function savedValue(values: Selections) {
  return JSON.stringify(Object.entries(values).sort(([a], [b]) => a.localeCompare(b)));
}

type Snapshot = { inputs: Inputs; status: Status };
type Remote = { part: Part; revision: number; value: string };

// Each mounted answer owns a serialized write queue. A pending save observes
// newer edits on completion, never replacing local controls with its response.
class SelectionStore {
  private readonly listeners = new Set<() => void>();
  private state: Snapshot = { inputs: new Map(), status: 'local' };
  private pending?: ReturnType<typeof setTimeout>;
  private remote: Remote[] = [];
  private loadId = 0;
  private active = false;
  private loading?: AbortController;
  private writing = false;
  private storage?: Storage;
  private entry?: Entry;

  snapshot = () => this.state;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private notify(status: Status, inputs = this.state.inputs) {
    this.state = { inputs, status };
    for (const listener of this.listeners) listener();
  }

  connect(storage?: Storage, entry?: Entry) {
    this.active = true;
    this.storage = storage;
    this.entry = entry;
    if (storage && savedParts(entry?.parts).length) void this.load();
    return () => {
      if (this.pending) void this.flush();
      this.loading?.abort();
      this.active = false;
      this.loadId++;
    };
  }

  private async load() {
    this.remote = [];
    const storage = this.storage;
    const entry = this.entry;
    if (!storage || !entry) return;

    const id = ++this.loadId;
    this.loading?.abort();
    const controller = new AbortController();
    this.loading = controller;
    this.notify('loading');

    const read = async (part: Part) => {
      const { revision, values } = await storage.api.getInteractiveState(
        storage.conversation, part.message, part.invocation, { signal: controller.signal });
      return { part, revision, value: savedValue(values), inputs: readChoices(part.controls, values) };
    };

    try {
      const current = await Promise.all(savedParts(entry.parts).map(read));
      if (id !== this.loadId) return;
      const previous = current.some(part => !part.revision)
        ? await Promise.all(savedParts(entry.previous?.parts).map(read)) : [];
      if (id !== this.loadId) return;

      // Revisions inherit only validated choices from the preceding answer.
      const before = previous.flatMap(row => row.part.controls);
      const prior = new Map(previous.flatMap(row => [...row.inputs]));
      const restored = new Map(current.flatMap(row => [
        ...(row.revision ? row.inputs : carryChoices(before, row.part.controls, prior)),
      ]));
      this.remote = current;
      // Controls may already have been edited during streaming or hydration.
      this.notify('ready', new Map([...restored, ...this.state.inputs]));
      await this.flush();
    } catch {
      if (id === this.loadId) this.notify('error');
    }
  }

  change = (key: string, value: string) => {
    const inputs = new Map(this.state.inputs).set(key, value.slice(0, 180));
    this.notify(this.state.status, inputs);
    if (this.remote.some(item => item.part.controls.some(control => control.id === key))) this.schedule();
  };

  reset = () => {
    const inputs = new Map(this.state.inputs);
    for (const row of this.remote) {
      for (const control of row.part.controls) inputs.delete(control.id);
    }
    this.notify(this.state.status, inputs);
    this.schedule();
  };

  retry = () => {
    // Retry a failed write with its original revision. A fresh GET followed by
    // an automatic PUT could overwrite another tab's more recent changes.
    if (this.state.status === 'error' && this.remote.length) {
      void this.flush();
      return;
    }
    if (this.state.status === 'conflict') {
      const inputs = new Map(this.state.inputs);
      for (const remote of this.remote) {
        for (const control of remote.part.controls) inputs.delete(control.id);
      }
      this.notify('loading', inputs);
    }
    void this.load();
  };

  private schedule() {
    if (!this.remote.length || ['loading', 'conflict', 'error'].includes(this.state.status)) return;
    this.notify('saving');
    clearTimeout(this.pending);
    this.pending = setTimeout(() => void this.flush(), 200);
  }

  private async flush() {
    clearTimeout(this.pending);
    this.pending = undefined;
    if (this.writing || !this.storage || !this.remote.length) return;
    this.writing = true;
    const id = this.loadId;
    try {
      for (const remote of this.remote) {
        const { invocation, message, controls } = remote.part;
        const values = writeChoices(controls, this.state.inputs);
        if (remote.value === savedValue(values)) continue;
        this.notify('saving');
        const saved = await this.storage.api.putInteractiveState(
          this.storage.conversation, message, invocation, { revision: remote.revision, values });
        if (id !== this.loadId) return;
        remote.revision = saved.revision;
        remote.value = savedValue(saved.values);
      }
      if (id !== this.loadId) return;
      if (this.remote.some(row => row.value !== savedValue(writeChoices(row.part.controls, this.state.inputs)))) {
        this.schedule();
      } else {
        this.notify(this.remote.some(row => row.revision) ? 'saved' : 'ready');
      }
    } catch (error) {
      if (id === this.loadId) {
        clearTimeout(this.pending);
        this.pending = undefined;
        this.notify((error as { status?: number })?.status === 409 ? 'conflict' : 'error');
      }
    } finally {
      this.writing = false;
      if (this.active && id !== this.loadId && this.state.status === 'ready') this.schedule();
    }
  }
}

export function useAnswerChoices(storage?: Storage, entry?: Entry) {
  const [store] = useState(() => new SelectionStore());
  const state = useSyncExternalStore(store.subscribe, store.snapshot);
  const target = entry && JSON.stringify([entry.parts, entry.previous?.parts]);

  const currentEntry = useEffectEvent(() => entry);

  // Streamed messages are replaced on every delta. Reconnect only when the
  // actual control set changes or the transcript receives a durable ID.
  useEffect(() => store.connect(storage, target ? currentEntry() : undefined), [store, storage, target]);

  return { ...state, change: store.change, reset: store.reset, retry: store.retry };
}
