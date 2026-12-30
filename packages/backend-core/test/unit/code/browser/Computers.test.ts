import 'reflect-metadata';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import nodeMocksHttp from 'node-mocks-http';
import sharp from 'sharp';
import sinon from 'sinon';
import { BrowserHub } from '../../../../src/infrastructure/code/browser/BrowserHub.js';
import { Computers } from '../../../../src/infrastructure/code/browser/targets/Computers.js';
import { targets, type Access } from '../../../../src/infrastructure/code/browser/targets/Targets.js';
import { LocalSocketInvocationRouter } from '../../../../src/infrastructure/routing/LocalSocketInvocationRouter.js';
import { HumanAuthorizationSessionLookupImpl } from '../../../../src/modules/auth/infrastructure/services/HumanAuthorizationSessionLookupImpl.js';
import { digest, Journal } from '../../../../src/modules/code/infrastructure/persistence/Journal.js';
import { Repository } from '../../../../src/modules/code/infrastructure/repository/Repository.js';
import { WorkspaceRunAppServiceImpl } from '../../../../src/modules/workspaces/application/services/WorkspaceRunAppServiceImpl.js';
import { WorkspaceGuiControlService } from '../../../../src/modules/workspaces/application/services/gui/WorkspaceGuiControlService.js';
import { WorkspaceGuiHumanService } from '../../../../src/modules/workspaces/application/services/gui/WorkspaceGuiHumanService.js';
import { WorkspaceGuiInputDispatcher } from '../../../../src/modules/workspaces/application/services/gui/WorkspaceGuiInputDispatcher.js';
import {
  initialGuiControl,
  type WorkspaceGuiControl,
} from '../../../../src/modules/workspaces/domain/models/WorkspaceGuiControl.js';
import { WorkspaceExecutionProfileRegistry } from '../../../../src/modules/workspaces/domain/policies/WorkspaceExecutionProfileRegistry.js';
import { workspaceGuiInputActionSchema } from '../../../../src/modules/workspaces/infrastructure/api/requests/WorkspaceGuiRequestSchemas.js';
import { RoutedWorkspaceGuiTerminalReceiptReader } from '../../../../src/modules/workspaces/infrastructure/runners/RoutedWorkspaceGuiTerminalReceiptReader.js';
import type { WorkspaceGuiDeliveryRequest } from '../../../../src/shared/application/services/workspaces/desktop/WorkspaceGuiDeliveryAuthorization.js';
import type { WorkspaceExecutionProfile } from '../../../../src/shared/domain/models/workspaces/WorkspaceExecutionPlacement.js';
import type { WorkspaceRun } from '../../../../src/shared/domain/models/workspaces/WorkspaceRun.js';
import { copyWorkspaceGuiInvocation } from '../../../../src/shared/runtime/workspaces/workspaceGuiDelivery.js';
import type { AuthenticatedRequest } from '../../../../src/shared/types/authTypes.js';
import { workspaceCommandHash } from '../../../../src/shared/utils/workspaceCommandIdentity.js';

const owner = 'fixture-owner';
const computerId = 'fixture-desktop';
const sessionId = 'assistant-session';
const binding = {
  userId: owner,
  workspaceId: 'desktop-workspace',
  parentRunId: 'assistant-run',
  generation: 3,
};
const runController = { kind: 'run', runId: binding.parentRunId } as const;
const targetId = 'computer-desktop-workspace-3';
const profile: WorkspaceExecutionProfile = {
  id: 'private-gui',
  revision: 'fixture',
  provider: 'docker',
  enabled: true,
  capabilities: {
    gui: true,
    durableStorage: true,
    symbolicLinks: true,
    storageKind: 'machine-ext4',
    isolation: 'dedicated-machine',
  },
  machine: {
    guiProfile: 'gui-v1',
    guiActivityVersion: 1,
    architecture: 'linux/amd64',
    supervisorImage: 'fixture',
    workloadImage: 'fixture',
    cpuMillis: 1000,
    memoryBytes: 536_870_912,
  },
};

function human(change: Partial<AuthenticatedRequest> = {}) {
  return Object.assign(
    nodeMocksHttp.createRequest<AuthenticatedRequest>(),
    {
      authType: 'bearer',
      userId: owner,
      userType: 'user',
      sessionId,
      user: { authSessionVersion: 2 },
      accessExpiresAt: new Date(Date.now() + 60_000),
    },
    change,
  );
}

class ControlStore {
  current: WorkspaceGuiControl | null = null;

  async find() {
    return structuredClone(this.current);
  }

  async compareAndSwap(expected: WorkspaceGuiControl | null, next: WorkspaceGuiControl) {
    if (!isDeepStrictEqual(this.current, expected)) return false;
    this.current = structuredClone(next);
    return true;
  }
}

// Keep the real human, dispatcher, controller and receipt services. Only the
// external runner and its command journal are simulated at the socket boundary.
function runner(sandbox: sinon.SinonSandbox, image: string) {
  const router = sandbox.createStubInstance(LocalSocketInvocationRouter);
  const sent: WorkspaceGuiDeliveryRequest[] = [];
  const settings = { image, fail: '', activity: 'settled' };
  let receipt: unknown;
  router.isConnected.resolves(true);
  router.invoke.callsFake(async (request) => {
    if (request.action === 'workspace_gui_effect_status') return { version: 1, activity: settings.activity };
    if (request.action === 'command_status') return receipt;
    const delivery = copyWorkspaceGuiInvocation(request, 'workspace-runner').workspaceGuiDelivery!;
    sent.push(delivery);
    const { action, payload, commandId } = delivery;
    receipt = {
      status: 'completed',
      requestHash: workspaceCommandHash(action, payload),
      response: {
        id: commandId,
        action,
        success: settings.fail !== action,
        payload: { image: settings.image, diagnostic: 'runner detail' },
      },
    };
    return { success: false }; // Only the matched journal receipt determines success.
  });

  return { router, sent, settings };
}

function fixture(sandbox: sinon.SinonSandbox, signal: AbortSignal, image: string) {
  const workspace: WorkspaceRun = {
    ...binding,
    id: binding.workspaceId,
    computerId,
    durable: true,
    gui: true,
    conversationId: 'conversation',
    status: 'running',
    runnerImage: 'fixture',
    runnerProvider: profile.provider,
    createdAt: new Date(),
    placement: { provider: profile.provider, profileId: profile.id, profileRevision: profile.revision },
  };
  const runs = sandbox.createStubInstance(WorkspaceRunAppServiceImpl);
  runs.listActiveRuns.resolves([workspace]);
  runs.requireActiveRun.resolves(workspace);
  runs.inspectOwnedRun.resolves(workspace);
  const parent = { status: 'running', conversationId: 'conversation' };
  const lifecycle = { getRunState: async () => parent };
  const account = { version: 2, active: true };
  const sessions = new HumanAuthorizationSessionLookupImpl(
    {
      findByUserId: async () => ({
        id: owner,
        type: 'user',
        role: 'user',
        status: 'active',
        authSessionVersion: account.version,
        createdAt: new Date(),
        updatedAt: new Date(),
      }),
    },
    { validateActive: async (id, user) => account.active && id === sessionId && user === owner },
  );

  const { router, sent, settings } = runner(sandbox, image);
  const store = new ControlStore();
  const receipts = new RoutedWorkspaceGuiTerminalReceiptReader(runs, lifecycle, router);
  const controls = new WorkspaceGuiControlService(runs, lifecycle, store, receipts, sessions);
  const dispatcher = new WorkspaceGuiInputDispatcher(controls, router, receipts);
  const profiles = new WorkspaceExecutionProfileRegistry([profile], profile.id);
  const gui = new WorkspaceGuiHumanService(runs, sessions, controls, dispatcher, profiles);
  const computers = new Computers(signal, () => ({ runs, gui }), async (user, id) => {
    return user === owner && id === computerId ? 'Studio desktop' : '';
  });
  const hub = new BrowserHub(signal);
  const access: Access = {
    key: digest('paired-device'),
    computers,
    repository: sandbox.createStubInstance(Repository),
    grant: {
      id: 'project',
      name: 'Project',
      branch: 'main',
      users: [owner],
      test: 'check',
      interactive: true,
      agentDebug: true,
      browser: { computers: [computerId], workers: true },
    },
    task: {
      id: 'task',
      owner,
      targetId: 'project',
      title: 'Review',
      repository: 'fixture',
      branch: 'main',
      host: 'managed',
      model: 'fixture',
      state: 'review',
      policy: 'fixture',
      updatedAt: new Date().toISOString(),
      version: 1,
      comments: [],
      checkpoints: [],
      history: [],
      message: '',
    },
    verify: async () => {},
  };

  function pair() {
    const approval = computers.authorize(human(), computerId, [computerId]);
    computers.offer('pair-code', approval, new Date(Date.now() + 5000).toISOString());
    computers.bind('pair-code', 'paired-device');
  }

  async function open() {
    pair();
    const result = await hub.request(access, { op: 'open', targetId });
    assert.ok('kind' in result);
    return result;
  }

  return { computers, hub, access, pair, open, sent, settings, runs, workspace, parent, store, account };
}

describe('Code paired private computers', () => {
  let sandbox: sinon.SinonSandbox;
  let lifetime: AbortController;
  let test: ReturnType<typeof fixture>;
  let image: string;

  before(async () => {
    const png = await sharp({ create: { width: 128, height: 80, channels: 3, background: '#317da7' } })
      .png()
      .toBuffer();
    image = png.toString('base64');
  });

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    lifetime = new AbortController();
    test = fixture(sandbox, lifetime.signal, image);
  });

  afterEach(async () => {
    await test.hub.disconnect(test.access.key);
    lifetime.abort();
    sandbox.restore();
  });

  it('requires explicit computer consent and a current human Assistant bearer session', () => {
    const { computers } = test;
    const invalid: Partial<AuthenticatedRequest>[] = [
      { authType: 'apiKey' },
      { userType: 'service' },
      { actorServiceUserId: 'delegate' },
      { userId: undefined },
      { sessionId: undefined },
      { accessExpiresAt: undefined },
      { user: { authSessionVersion: -1 } },
      { user: { authSessionVersion: 0.5 } },
    ];
    for (const change of invalid) {
      assert.throws(() => computers.authorize(human(change), computerId, [computerId]), { status: 403 });
    }
    assert.throws(() => computers.authorize(human(), computerId, ['other']), { status: 403 });
    const expired = human({ accessExpiresAt: new Date(Date.now() - 1) });
    assert.throws(() => computers.authorize(expired, computerId, [computerId]), { status: 401 });
  });

  it('uses the Code exchange and device-disconnect keys and hands back the original run exactly once', async () => {
    const { computers, access, hub, store } = test;
    const dir = mkdtempSync(join(tmpdir(), 'code-computer-'));
    const journal = new Journal(dir);
    try {
      assert.deepEqual(await targets(access), []);
      const { token: code, expiresAt } = journal.issue(owner, 'pair', 'authority', sessionId);
      computers.offer(code, computers.authorize(human(), computerId, [computerId]), expiresAt);
      journal.checkPair(code);
      const pair = journal.credential(code, 'pair');
      const { token } = journal.issue(pair.owner, 'access', pair.authority, pair.session);
      computers.bind(code, token);
      access.key = digest(token);
      access.verify = async () => {
        assert.equal(journal.activeDevice(access.key).owner, owner);
      };
      assert.throws(() => journal.checkPair(code), { status: 401 });
      computers.bind(code, 'second-device');
      assert.deepEqual(await targets({ ...access, key: digest('second-device') }), []);

      store.current = initialGuiControl(binding, runController);
      const opened = await hub.request(access, { op: 'open', targetId });
      assert.ok('kind' in opened);
      assert.equal(store.current.controller.kind, 'human');
      const device = journal.disconnect(owner, journal.devices(owner)[0].id);
      assert.equal(device, access.key);
      computers.revoke(device);
      await hub.disconnect(device);
      await hub.disconnect(device);
      assert.deepEqual(store.current, {
        ...initialGuiControl(binding, runController),
        revision: 3,
        epoch: 3,
      });
      assert.deepEqual(await targets(access), []);
    } finally {
      journal.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caps unclaimed offers at pairing expiry and bound devices at the original Assistant expiry', async () => {
    const clock = sandbox.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const { computers, access } = test;
    const approval = computers.authorize(human(), computerId, [computerId]);
    computers.offer('old', approval, new Date(Date.now() + 1000).toISOString());
    clock.tick(1000);
    computers.bind('old', 'paired-device');
    assert.deepEqual(await targets(access), []);

    test.pair();
    clock.tick(5_001);
    const [destination] = await targets(access);
    assert.ok(destination);
    clock.tick(54_999);
    assert.deepEqual(await targets(access), []);
    await assert.rejects(destination.open({ op: 'open' }), { status: 401 });
    sinon.assert.calledOnce(test.runs.listActiveRuns);
  });

  it('limits discovery to eligible interactive tasks, paired owners, devices and approved computers', async () => {
    const { access, runs } = test;
    test.pair();
    const { grant, task } = access;
    const routine = { id: 'nightly', name: 'Nightly', kind: 'checks' as const, revision: 'one' };
    for (const variant of [
      { key: digest('other') },
      { task: { ...task, owner: 'other' } },
      { task: { ...task, routine } },
      { grant: { ...grant, interactive: false } },
      { grant: { ...grant, browser: { computers: ['other'] } } },
    ])
      assert.deepEqual(await targets({ ...access, ...variant }), []);
    sinon.assert.notCalled(runs.listActiveRuns);
    const [destination] = await targets(access);
    assert.equal(destination.target.id, targetId);
    assert.equal(destination.target.label, 'Computer · Studio desktop');
    assert.equal(destination.agent, false);
    sinon.assert.calledOnceWithExactly(runs.listActiveRuns, owner);
    test.computers.revoke(access.key);
    await assert.rejects(destination.open({ op: 'open' }), { status: 401 });
    assert.equal(test.store.current, null);
  });

  it('skips stopped, stale, unowned, GUI-less and inaccessible runs without hiding a valid desktop', async () => {
    const { access, workspace, runs } = test;
    test.pair();
    const changes: Partial<WorkspaceRun>[] = [
      { userId: 'other' },
      { computerId: 'other' },
      { gui: false },
      { status: 'retained' },
      { generation: undefined },
      { parentRunId: undefined },
      { generation: 4 },
    ];
    runs.listActiveRuns.resolves([...changes.map((change) => ({ ...workspace, ...change })), workspace]);
    assert.deepEqual(
      (await targets(access)).map((option) => option.target.id),
      [targetId],
    );
    test.workspace.vncHostPort = '5900';
    assert.deepEqual(await targets(access), []);
    runs.listActiveRuns.rejects(new Error('Unavailable'));
    assert.deepEqual(await targets(access), []);
  });

  it('requires active parent, user account and session with the original version', async () => {
    test.pair();
    test.account.version++;
    assert.deepEqual(await targets(test.access), []);
    test.account.version--;
    test.account.active = false;
    assert.deepEqual(await targets(test.access), []);
    test.account.active = true;
    test.parent.status = 'completed';
    assert.deepEqual(await targets(test.access), []);
    assert.equal(test.sent.length, 0);
  });

  it('does not claim an active human view or an executor with unfinished activity', async () => {
    const { access, hub, store } = test;
    test.pair();
    const [option] = await targets(access);
    store.current = initialGuiControl(binding, { kind: 'human', sessionId: 'existing-view' });
    assert.deepEqual(await targets(access), []);
    await assert.rejects(option.open({ op: 'open' }), { code: 'control_conflict' });
    store.current = null;
    test.settings.activity = 'activity_unresolved';
    await assert.rejects(hub.request(access, { op: 'open', targetId }), { code: 'activity_unresolved' });
    assert.equal(store.current, null);
    assert.equal(test.sent.length, 0);
  });

  it('converts only the authorized screenshot to JPEG and rejects model, worker and other device access', async () => {
    const { access, hub, sent } = test;
    const frame = await test.open();
    assert.equal(frame.kind, 'computer');
    assert.equal(frame.events[0].title, 'Opened desktop');
    assert.equal(frame.address, 'Private desktop');
    assert.equal(frame.agentAllowed, false);
    assert.deepEqual(frame.actions, ['click', 'scroll', 'key', 'text', 'close']);
    assert.doesNotMatch(JSON.stringify(frame), /runner detail|assistant-session/);
    const metadata = await sharp(Buffer.from(frame.jpeg!, 'base64')).metadata();
    assert.equal(metadata.format, 'jpeg');
    assert.deepEqual([frame.width, frame.height, metadata.width, metadata.height], [128, 80, 128, 80]);
    const session = hub.active(access.task.id, access.key)!;
    await assert.rejects(session.agent({ op: 'read' }), { status: 409 });
    await assert.rejects(session.screenshot(), { status: 409 });
    await assert.rejects(session.human({ op: 'release' }, frame.version), { status: 403 });
    await assert.rejects(hub.worker(session, 'worker', { op: 'read' }, lifetime.signal), { status: 403 });
    await assert.rejects(hub.request({ ...access, key: 'other' }, { op: 'read', id: frame.id }), {
      status: 410,
    });
    assert.deepEqual(
      sent.map((input) => input.action),
      ['gui_screenshot'],
    );
  });

  it('routes bounded input through one human view, tracks revisions and masks typed content in history', async () => {
    const { hub, access, sent, store } = test;
    const { id, version } = await test.open();
    const commands = [
      { op: 'click', x: 127, y: 79 },
      { op: 'text', text: 'synthetic text' },
      { op: 'scroll', x: 10, y: 20, deltaX: -120, deltaY: 1200 },
      { op: 'scroll', x: 15, y: 10, deltaY: -1 },
    ];
    await Promise.all(commands.map((command) => hub.request(access, { id, version, ...command })));
    const inputs = sent.filter((input) => input.action !== 'gui_screenshot');
    assert.deepEqual(
      inputs.map(({ action, payload }) => workspaceGuiInputActionSchema.parse({ action, payload })),
      [
        { action: 'gui_click', payload: { x: 127, y: 79, button: 1 } },
        { action: 'gui_type', payload: { text: 'synthetic text' } },
        { action: 'gui_scroll', payload: { x: 10, y: 20, scroll_x: -50, scroll_y: 100 } },
        { action: 'gui_scroll', payload: { x: 15, y: 10, scroll_x: 0, scroll_y: -50 } },
      ],
    );
    assert.equal(sent.length, 1 + commands.length * 2);
    const views = new Set<string>();
    const operations = new Set<string>();
    for (const { actor, binding: observed } of sent) {
      assert.deepEqual(observed, binding);
      assert.equal(actor.kind, 'human');
      assert.equal(actor.session.sessionId, sessionId);
      assert.equal(actor.session.authSessionVersion, 2);
      views.add(actor.viewId);
      operations.add(actor.operationId);
    }
    assert.equal(views.size, 1);
    assert.equal(operations.size, sent.length);
    const snapshot = await hub.request(access, { id, op: 'read' });
    assert.ok('events' in snapshot);
    assert.equal(snapshot.events[1].title, 'Clicked the desktop');
    assert.doesNotMatch(JSON.stringify(snapshot), /synthetic text/);
    assert.equal(store.current?.revision, 9);
    assert.deepEqual(await hub.request(access, { op: 'close', id }), { closed: true });
    assert.deepEqual(store.current?.controller, runController);
  });

  it('maps browser keys to private desktop keysyms', async () => {
    const { hub, access, sent } = test;
    const { id, version } = await test.open();
    const keys = {
      Enter: ['Return'],
      Tab: ['Tab'],
      'Shift+Tab': ['shift', 'Tab'],
      Backspace: ['BackSpace'],
      Escape: ['Escape'],
      PageUp: ['Prior'],
      PageDown: ['Next'],
      Space: ['space'],
      ArrowUp: ['Up'],
      ArrowDown: ['Down'],
      ArrowLeft: ['Left'],
      ArrowRight: ['Right'],
      Delete: ['Delete'],
      Home: ['Home'],
      End: ['End'],
    };
    for (const [key, expected] of Object.entries(keys)) {
      await hub.request(access, { op: 'key', id, version, key });
      assert.equal(sent.at(-2)?.action, 'gui_keypress');
      assert.deepEqual(sent.at(-2)?.payload, { keys: expected });
    }
  });

  it('validates the viewport, supported actions, key names and control version before dispatch', async () => {
    const { hub, access } = test;
    const { id, version } = await test.open();
    for (const command of [
      { op: 'click', x: 128, y: 0 },
      { op: 'key', key: 'F1' },
      { op: 'text', text: 'line\n' },
      { op: 'scroll', x: 1, y: 2, deltaY: -1201 },
    ])
      await assert.rejects(hub.request(access, { ...command, id, version }), { status: 400 });

    await assert.rejects(hub.request(access, { op: 'reload', id, version }), { status: 409 });
    await assert.rejects(hub.request(access, { op: 'text', id, version: 0, text: 'test' }), { status: 409 });
    assert.equal(test.sent.length, 1);
  });

  it('drops a stale view without dispatching input or taking over the new controller', async () => {
    const { hub, access, store } = test;
    const { id, version } = await test.open();
    const controller = { kind: 'human' as const, sessionId: 'other-view' };
    store.current = { ...store.current!, controller, revision: 2, epoch: 2 };
    await assert.rejects(hub.request(access, { op: 'click', x: 1, y: 1, id, version }), { status: 410 });
    assert.equal(test.sent.length, 1);
    assert.equal(hub.active(access.task.id, access.key), undefined);
    assert.deepEqual(store.current.controller, controller);
  });

  it('ends the browser when Assistant authorization changes before the next input', async () => {
    const { hub, access } = test;
    const { id, version } = await test.open();
    test.account.active = false;
    await assert.rejects(hub.request(access, { op: 'text', text: 'test', id, version }), { status: 410 });
    assert.equal(test.sent.length, 1);
    assert.equal(hub.active(access.task.id, access.key), undefined);
  });

  it('releases control after screenshot failure or malformed image data', async () => {
    const { access, hub, settings, store } = test;
    test.pair();
    for (const failure of [
      { fail: 'gui_screenshot', image },
      { fail: '', image: 'YmFk' },
    ]) {
      Object.assign(settings, failure);
      await assert.rejects(hub.request(access, { op: 'open', targetId }), { status: 410 });
      assert.equal(hub.active(access.task.id, access.key), undefined);
      assert.deepEqual(store.current?.controller, runController);
    }
  });

  it('withholds a disconnected view and never replays an in-flight click during receipt reconciliation', async () => {
    const { hub, access, store } = test;
    const { id, version } = await test.open();
    const original = store.compareAndSwap.bind(store);
    let admitted!: () => void;
    let release!: () => void;
    const started = new Promise<void>((done) => {
      admitted = done;
    });
    const resume = new Promise<void>((done) => {
      release = done;
    });
    store.compareAndSwap = async (expected, next) => {
      if (expected?.pendingInput && !next.pendingInput) {
        admitted();
        await resume;
      }
      return original(expected, next);
    };

    const click = assert.rejects(hub.request(access, { op: 'click', x: 1, y: 2, id, version }), {
      status: 410,
    });
    await started;
    const closing = hub.disconnect(access.key);
    await new Promise<void>((done) => setImmediate(done));
    release();
    await Promise.all([closing, click]);
    assert.equal(hub.active(access.task.id, access.key), undefined);
    assert.equal(test.sent.filter((input) => input.action === 'gui_click').length, 1);
    assert.equal(store.current?.pendingInput, undefined);
    assert.deepEqual(store.current?.controller, runController);
  });

  it('never retries a failed input and hands the settled revision back to the run', async () => {
    const { hub, access, settings, store } = test;
    const { id, version } = await test.open();
    settings.fail = 'gui_click';
    await assert.rejects(hub.request(access, { op: 'click', x: 1, y: 2, id, version }), { status: 410 });
    assert.deepEqual(
      test.sent.map((input) => input.action),
      ['gui_screenshot', 'gui_click'],
    );
    assert.equal(hub.active(access.task.id, access.key), undefined);
    assert.deepEqual(store.current?.controller, runController);
  });
});
