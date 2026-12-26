// Script IDs are local to a Chromium execution context. A page can replace
// many contexts while the same debugger stays attached.
class ScriptRegistry {
  #urls = new Map();
  #contexts = new Map();

  receive(method, params) {
    if (method === 'Debugger.scriptParsed' && params.url) {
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
      for (const script of this.#contexts.get(id) ?? []) this.#urls.delete(script);
      this.#contexts.delete(id);
    } else if (method === 'Runtime.executionContextsCleared') {
      this.#contexts.clear();
      this.#urls.clear();
    }
  }

  get(scriptId) {
    return this.#urls.get(scriptId);
  }
}

// DAP references are valid for one pause. Reopening the same scope must
// not create a new set of Chromium object handles for every expansion.
class PauseReferences {
  #objects = [];
  #references = new Map();
  #children = new Map();

  reference(objectId) {
    if (!objectId) return 0;
    if (!this.#references.has(objectId)) {
      this.#references.set(objectId, this.#objects.push(objectId));
    }
    return this.#references.get(objectId);
  }

  async variables(reference, remote) {
    const objectId = this.#objects[reference - 1];
    if (!objectId) throw Error('Unknown variable reference');
    if (this.#children.has(reference)) return this.#children.get(reference);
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

module.exports = { ScriptRegistry, PauseReferences };
