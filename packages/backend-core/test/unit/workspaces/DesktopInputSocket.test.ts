import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { setImmediate } from 'node:timers/promises';
import WebSocket from 'ws';
import { serveDesktopInput } from '../../../src/modules/workspaces/infrastructure/api/desktop/DesktopInputSocket.js';
import type { WorkspaceGuiHumanService } from '../../../src/modules/workspaces/application/services/gui/WorkspaceGuiHumanService.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

class Peer extends EventEmitter {
  readyState: number = WebSocket.OPEN;
  replies: Array<{ type: string; id?: string; error?: string }> = [];

  send(value: string) { this.replies.push(JSON.parse(value)); }

  close() {
    this.readyState = WebSocket.CLOSED;
    this.emit('close');
  }

  receive(data: object) { this.emit('message', Buffer.from(JSON.stringify(data)), false); }
}
const bind = { type: 'bind', workspaceId: randomUUID(), view: { viewId: randomUUID(), parentRunId: randomUUID(), generation: 1 }, epoch: 3 };
const session = { userId: randomUUID(), sessionId: randomUUID(), authSessionVersion: 2, accessExpiresAt: 0 };
describe('Persistent desktop input', () => {
  for (const [name, controller, epoch] of [
    ['another human view', { kind: 'human', sessionId: 'other' }, 3],
    ['Run control', { kind: 'run', runId: 'run' }, 3],
    ['stale takeover', { kind: 'human', sessionId: 'owner-view' }, 2],
  ] as const) it('refuses ' + name + ' before dispatch', async () => {
    const peer = new Peer();
    const gui = { inspect: async () => ({ controllerId: 'owner-view', control: { controller, epoch } }) };
    serveDesktopInput(peer as unknown as WebSocket, gui as unknown as WorkspaceGuiHumanService,
      { ...session, accessExpiresAt: Date.now() + 60_000 });
    peer.receive(bind);
    await setImmediate();
    assert.equal(peer.readyState, WebSocket.CLOSED);
    assert.deepEqual(peer.replies, []);
  });

  for (const held of [false, true]) it('continues only its admitted ' + (held ? 'button press' : 'hover'), async () => {
    for (const admitted of [true, false]) {
      const peer = new Peer();
      let start!: (forward: () => Promise<{ accepted: boolean }>) => void, finish!: () => void, samples = 0;
      const pending = new Promise<void>(resolve => { finish = resolve; });
      const gui = {
        inspect: async () => ({ controllerId: 'view', control: { controller: { kind: 'human', sessionId: 'view' }, epoch: 3 } }),
        input: async (...args: unknown[]) => {
          start = args[7] as typeof start;
          await pending;
          throw Error('ended');
        },
        dragSample: async () => { throw Error('A matched gesture must use its admitted continuation'); },
      };
      const operationId = randomUUID(), point = { x: 4, y: 8 };
      serveDesktopInput(peer as unknown as WebSocket, gui as unknown as WorkspaceGuiHumanService, { ...session, accessExpiresAt: Date.now() + 60000 });
      try {
        peer.receive(bind);
        await setImmediate();
        peer.receive({
          type: 'input', id: randomUUID(), body: {
            operationId, expectedRevision: 4,
            input: { action: 'gui_drag', payload: { path: [point, point], buttonEdges: held ? [point] : [], interactive: true } }
          }
        });
        peer.receive({ type: 'drag', id: randomUUID(), body: { operationId, sequence: 1, ...point, buttonEdges: held ? [point, point] : [point], release: false } });
        await setImmediate();
        assert.equal(samples, 0);
        if (admitted) start(async () => {
          samples++;
          return { accepted: true };
        }); else finish();
        await setImmediate();
        assert.equal(samples, admitted ? 1 : 0);
      } finally {
        finish();
        peer.close();
      }
    }
  });

  it('passes the bound epoch to admission and never retries an uncertain command', async () => {
    const peer = new Peer();
    const login = { ...session, accessExpiresAt: Date.now() + 60_000 };
    const inputs: unknown[][] = [];
    const gui = {
      inspect: async () => ({
        controllerId: 'owner-view',
        control: { controller: { kind: 'human', sessionId: 'owner-view' }, epoch: 3 }
      }),
      input: async (...args: unknown[]) => {
        inputs.push(args);
        throw Error('lost response');
      }
    };
    serveDesktopInput(peer as unknown as WebSocket, gui as unknown as WorkspaceGuiHumanService, login);
    try {
      peer.receive(bind);
      await setImmediate();
      assert.deepEqual([...peer.replies], [{ type: 'desktop.ready', wheelSuccessor: true }]);
      const id = randomUUID(), operationId = randomUUID();
      peer.receive({
        type: 'input', id, body: {
          operationId, expectedRevision: 5,
          input: { action: 'gui_click', payload: { x: 10, y: 20, button: 1 } }
        }
      });
      await setImmediate();
      assert.equal(inputs.length, 1);
      assert.deepEqual(inputs[0]?.slice(0, 4), [bind.workspaceId, login, bind.view, 5]);
      assert.equal(inputs[0]?.[6], 3);
      assert.equal(peer.replies.at(-1)?.id, id);
      assert.equal(peer.replies.at(-1)?.error, 'desktop_input_unconfirmed');
    } finally { peer.close(); }
  });

  describe('a keyboard input following a wheel', () => {
    const point = { x: 4, y: 8, scroll_x: 0, scroll_y: 50 };
    const wheel = () => ({
      type: 'input', id: randomUUID(), body: {
        operationId: randomUUID(), expectedRevision: 4,
        input: { action: 'gui_scroll', payload: point }
      }
    });
    const key = (afterOperationId: string) => ({
      type: 'afterWheel', id: randomUUID(), body: {
        afterOperationId,
        operationId: randomUUID(), input: { action: 'gui_type', payload: { text: 'x' } }
      }
    });
    async function opened(checkKey: () => void = () => { }, dragSample?: () => Promise<{ accepted: boolean }>) {
      const peer = new Peer();
      const login = { ...session, accessExpiresAt: Date.now() + 60000 };
      const calls: Parameters<WorkspaceGuiHumanService['input']>[] = [];
      const receipt = deferred<{ id: string; action: string; success: boolean; controlRevision?: number }>();
      const gui = {
        dragSample,
        inspect: async () => ({ controllerId: 'view', control: { controller: { kind: 'human', sessionId: 'view' }, epoch: bind.epoch } }),
        input: async (...args: Parameters<WorkspaceGuiHumanService['input']>) => {
          calls.push(args);
          if (args[4].action === 'gui_scroll') return receipt.promise;
          checkKey();
          return { id: 'key-command', action: args[4].action, success: true, controlRevision: 11 };
        },
      };
      serveDesktopInput(peer as unknown as WebSocket, gui as unknown as WorkspaceGuiHumanService, login);
      peer.receive(bind);
      await setImmediate();

      return { peer, login, calls, receipt };
    }

    it('admits the key once with the original committed revision, bound session, epoch, and view', async () => {
      const { peer, login, calls, receipt } = await opened();
      try {
        const first = wheel(), next = key(first.body.operationId);
        peer.receive(first);
        peer.receive(next);
        peer.receive({ ...next, id: randomUUID() });
        await setImmediate();
        assert.equal(calls.length, 1);
        receipt.resolve({ id: 'wheel-command', action: 'gui_scroll', success: true, controlRevision: 9 });
        await setImmediate();
        assert.equal(calls.length, 2);
        assert.deepEqual(calls[1]?.slice(0, 5), [bind.workspaceId, login, bind.view, 9,
        { operationId: next.body.operationId, ...next.body.input }]);
        assert.equal(calls[1]?.[6], bind.epoch);
        assert.equal(peer.replies.at(-1)?.id, next.id);
        peer.receive({ ...next, id: randomUUID() });
        await setImmediate();
        assert.equal(calls.length, 2);
      } finally { peer.close(); }
    });

    for (const outcome of ['negative', 'unknown', 'missing revision', 'closed'] as const) {
      it('does not execute a queued key after ' + outcome, async () => {
        const { peer, calls, receipt } = await opened();
        try {
          const first = wheel(), next = key(first.body.operationId);
          peer.receive(first);
          peer.receive(next);
          if (outcome === 'closed') peer.close();
          if (outcome === 'unknown') receipt.reject(new Error('lost original receipt'));
          else receipt.resolve({
            id: 'wheel-command', action: 'gui_scroll', success: outcome !== 'negative',
            controlRevision: outcome === 'missing revision' ? undefined : 8
          });
          await setImmediate();
          assert.equal(calls.length, 1);
          if (outcome !== 'closed') assert.equal((peer.replies.find(r => r.id === next.id) as { skipped?: boolean })?.skipped, true);
        } finally { peer.close(); }
      });
    }

    for (const following of ['key', 'wheel'] as const) {
      it('reserves the final socket slot for a matching key with three late pointer replies: ' + following, async () => {
        const progress = deferred<{ accepted: boolean }>();
        const { peer, calls, receipt } = await opened(undefined, () => progress.promise);
        try {
          const first = wheel();
          for (let sequence = 1; sequence <= 3; sequence++) {
            peer.receive({
              type: 'drag', id: randomUUID(), body: {
                operationId: first.body.operationId,
                sequence, x: 4, y: 8, release: false
              }
            });
          }
          peer.receive(first);
          peer.receive(following === 'key' ? key(first.body.operationId) : wheel());
          receipt.resolve({ id: 'wheel-command', action: 'gui_scroll', success: true, controlRevision: 9 });
          await setImmediate();
          assert.equal(peer.readyState, following === 'key' ? WebSocket.OPEN : WebSocket.CLOSED);
          assert.deepEqual(calls.map(args => args[4].action), following === 'key' ? ['gui_scroll', 'gui_type'] : ['gui_scroll']);
        } finally {
          progress.resolve({ accepted: false });
          peer.close();
        }
      });
    }

    it('does not reuse a wheel on a reconnected socket or replay a key refused at admission', async () => {
      let admittedKeys = 0, revoked = false;
      const original = await opened(() => {
        if (revoked) throw new Error('session revoked');
        admittedKeys++;
      });
      const other = await opened();
      try {
        const first = wheel(), next = key(first.body.operationId);
        original.peer.receive(first);
        original.peer.receive(next);
        other.peer.receive(next);
        revoked = true;
        original.receipt.resolve({ id: 'wheel-command', action: 'gui_scroll', success: true, controlRevision: 8 });
        await setImmediate();
        assert.equal(original.calls.length, 2);
        assert.equal(admittedKeys, 0);
        assert.equal(other.calls.length, 0);
        assert.equal(original.peer.replies.at(-1)?.error, 'desktop_input_unconfirmed');
        revoked = false;
        original.peer.receive({ ...next, id: randomUUID() });
        await setImmediate();
        assert.equal(admittedKeys, 0);
        assert.equal(original.calls.length, 2);
      } finally {
        original.peer.close();
        other.peer.close();
      }
    });

    it('rejects an unrelated predecessor, supplied revision or non-key successor', async () => {
      const { peer, calls, receipt } = await opened();
      try {
        const first = wheel(), next = key(first.body.operationId);
        peer.receive(first);
        peer.receive(key(randomUUID()));
        peer.receive({ ...next, body: { ...next.body, expectedRevision: 4 } });
        peer.receive({ ...next, body: { ...next.body, input: first.body.input } });
        await setImmediate();
        receipt.resolve({ id: 'wheel-command', action: 'gui_scroll', success: true, controlRevision: 8 });
        await setImmediate();
        assert.equal(calls.length, 1);
        assert.equal(peer.replies.filter(reply => reply.error).length, 3);
      } finally { peer.close(); }
    });
  });
});
