import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorkloadRuntime, type WorkloadRuntimeFactory } from './WorkloadRuntime.js';
import { WorkloadActionServer } from './WorkloadActionServer.js';
import { WorkloadActionClient } from '../transport/WorkloadActionClient.js';
import { createWorkloadActions } from './createWorkloadActions.js';
import { PrivateGuiProcesses } from './display/PrivateGuiProcesses.js';
import { ControlledGuiClock, ControlledGuiLauncher, controlledDisplayEnvironment } from './display/testing/PrivateGuiProcessFixture.js';
import { WorkspaceCommandDispatcher } from '../../runtime/WorkspaceCommandDispatcher.js';
import { CommandJournal } from '../../runtime/CommandJournal.js';

// Real Unix framing/server/client/runtime drain, controlled child events and synthetic display/browser.
// No Firefox, Xvfb, OS child, authenticated WSS or VM qualification is supplied by this test.
test('unconfirmed GUI exit closes real Unix delivery and drains runtime without terminal receipt or self-deadlock',
  { skip: process.platform !== 'linux', timeout: 10_000 }, async context => {
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'gaia-gui-close-')));
    const socket = path.join(root, 'action.sock'), binding = { workspaceId: '9c8a6402-5ff8-4821-b772-554815f28023', generation: 1 };
    const launcher = new ControlledGuiLauncher(), clock = new ControlledGuiClock(), events: string[] = [];
    let terminalResponses = 0, markedFailed = 0;
    const factory: WorkloadRuntimeFactory = {
      create(actualBinding, gui, browser, unavailable) {
        assert.deepEqual(actualBinding, binding);
        assert.equal(gui, true);
        assert.equal(browser, true);
        const actions = createWorkloadActions(gui, unavailable, new PrivateGuiProcesses(launcher.launch, clock, controlledDisplayEnvironment));
        const server = new WorkloadActionServer(socket, binding, root, {
          async handleMessage(request, action) {
            await actions.handleMessage(request, {
              env: action.env, sendResp: response => {
                terminalResponses++;
                action.sendResp(response);
              }
            });
          }
        }, gui);

        return {
          server: {
            start: () => server.start(), async stop() {
              events.push('server:drain');
              await server.stop();
              events.push('server:drained');
            }
          },
          display: { async start() { return {}; }, async stop() { events.push('display:stop'); } },
          browser: { async start() { }, async stop() { events.push('browser:stop'); } }
        };
      },
      markFailed() {
        markedFailed++;
        events.push('runtime:failed');
      },
    };
    const runtime = new WorkloadRuntime(binding, true, true, factory);
    const client = new WorkloadActionClient(socket, binding);
    context.after(async () => {
      launcher.dispose();
      client.close();
      await runtime.stop();
      await rm(root, { recursive: true, force: true });
    });
    await runtime.start();
    const journal = new CommandJournal(path.join(root, 'commands'));
    const dispatcher = new WorkspaceCommandDispatcher(client, { rootDir: root }, journal);
    const request = { id: 'original-uncertain-drag', action: 'gui_drag', payload: { path: [{ x: 1, y: 2 }, { x: 3, y: 4 }] } };
    const running = dispatcher.execute(request), rejected = assert.rejects(running, /outcome is unknown/);
    (await launcher.waitForChild(0)).finish();
    const down = await launcher.waitForChild(1);
    dispatcher.abortAll();
    await down.waitForTermination();
    down.reportError();
    assert.equal((await journal.inspect(request.id)).status, 'running');
    assert.equal(terminalResponses, 0);
    assert.equal(events.length, 0);
    clock.fire(500);
    clock.fire(500);
    await rejected;
    await runtime.stop();
    assert.equal(down.closed, false);
    assert.equal(terminalResponses, 0);
    assert.equal(markedFailed, 1);
    assert.deepEqual(events, ['runtime:failed', 'server:drain', 'server:drained', 'browser:stop', 'display:stop']);
    assert.equal(launcher.children.length, 2);
    assert.equal((await journal.inspect(request.id)).status, 'outcome_unknown');
    const replacement = new WorkspaceCommandDispatcher(client, { rootDir: root }, new CommandJournal(path.join(root, 'commands')));
    assert.equal((await replacement.execute(request)).error, 'command_outcome_unknown');
    assert.equal(launcher.children.length, 2);
    // Late close cannot rewrite the original claim or restart input.
    down.finish(null, 'SIGKILL');
    assert.equal((await journal.inspect(request.id)).status, 'outcome_unknown');
  });
