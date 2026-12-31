// Script IDs are local to a Chromium execution context. A page can replace
// many contexts while the same debugger stays attached.
import type { Remote } from './protocol.js';

interface ScriptEvent {
  executionContextId?: number;
  scriptId?: string;
  url?: string;
}

interface Variable {
  name: string;
  value: string;
  variablesReference: number;
}

export class ScriptRegistry {
  readonly #urls = new Map<string, string>();
  readonly #contexts = new Map<number, Set<string>>();

  receive(method: string, params: ScriptEvent) {
    if (
      method === 'Debugger.scriptParsed' &&
      params.url &&
      params.scriptId &&
      params.executionContextId !== undefined
    ) {
      const { executionContextId, scriptId, url } = params;
      let ids = this.#contexts.get(executionContextId);
      if (!ids) {
        ids = new Set();
        this.#contexts.set(executionContextId, ids);
      }
      ids.add(scriptId);
      this.#urls.set(scriptId, url);
    } else if (method === 'Runtime.executionContextDestroyed') {
      const id = params.executionContextId;
      if (id === undefined) return;
      for (const script of this.#contexts.get(id) ?? []) this.#urls.delete(script);
      this.#contexts.delete(id);
    } else if (method === 'Runtime.executionContextsCleared') {
      this.#contexts.clear();
      this.#urls.clear();
    }
  }

  get(scriptId: string) {
    return this.#urls.get(scriptId);
  }
}

// DAP references are valid for one pause. Reopening the same scope must
// not create a new set of Chromium object handles for every expansion.
export class PauseReferences {
  readonly #objects: string[] = [];
  readonly #references = new Map<string, number>();
  readonly #children = new Map<number, Variable[]>();

  reference(objectId?: string) {
    if (!objectId) return 0;
    const existing = this.#references.get(objectId);
    if (existing) return existing;
    const id = this.#objects.push(objectId);
    this.#references.set(objectId, id);
    return id;
  }

  async variables(reference: number, remote: Remote) {
    const objectId = this.#objects[reference - 1];
    if (!objectId) throw new Error('Unknown variable reference');
    const cached = this.#children.get(reference);
    if (cached) return cached;
    const { result } = await remote('Runtime.getProperties', {
      objectId,
      ownProperties: true,
      generatePreview: false,
    });
    const variables = result.slice(0, 64).map((p) => ({
      name: p.name,
      value:
        p.value?.type === 'function'
          ? '[Function]'
          : String(p.value?.value ?? p.value?.description ?? p.value?.type ?? '(accessor)').slice(0, 512),
      variablesReference: this.reference(p.value?.objectId),
    }));
    this.#children.set(reference, variables);
    return variables;
  }
}
