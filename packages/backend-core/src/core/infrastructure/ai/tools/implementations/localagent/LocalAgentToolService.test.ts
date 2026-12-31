import * as chai from "chai";
import chaiAsPromised from "chai-as-promised";
import sinon from "sinon";
import { LocalAgentToolService } from "./LocalAgentToolService.js";
import { toModelVisibleToolFailure } from "../../executors/ToolExecutionFailure.js";
import type {
  ConnectedDeviceInvocationSession,
  ConnectedDeviceSessionAuthority,
} from "../../../../../../shared/application/services/devices/ConnectedDeviceSessionAuthority.js";
import type { ConnectedDeviceCommandRouter } from "../../../../../../shared/application/services/routing/RoutedSocketInvocationRouter.js";

chai.use(chaiAsPromised);
const { expect } = chai;

describe("LocalAgentToolService", () => {
  let sandbox: sinon.SinonSandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  it("carries the built-in permission into the targeted device queue", async () => {
    const invoke = sandbox.stub().resolves({ cwd: ".", files: [], content: "Calendar" });
    const service = new LocalAgentToolService({} as never, { info: sandbox.stub() } as never,
      undefined, undefined, undefined, { invoke });
    const file = { deviceId: "pc", path: "README.md" };
    await service.getCurrentWorkingDirectory("user", "pc");
    await service.listFiles(file, "user");
    await service.readFile(file, "user");
    await service.writeFile({ ...file, content: "updated" }, "user");
    await service.executeShellCommand({ deviceId: "pc", command: "pwd" }, "user");
    await service.typeText({ deviceId: "pc", text: "test" }, "user");
    expect(invoke.getCalls().map(call => call.args[1].requiredPermission))
      .to.deep.equal(["read", "read", "read", "write", "shell", "gui"]);
  });

  it("sends local actions with invocation ids and waits for results", async () => {
    sandbox.useFakeTimers({ toFake: ["Date"] });
    const coordinator = {
      waitFor: sandbox.stub().resolves({ result: "File written successfully" }),
    };
    const logger = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    };
    const service = new LocalAgentToolService(coordinator as any, logger as any);
    const sentMessages: any[] = [];

    const sessionId = await service.init("user-1", "conversation-1");
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId,
      send: (message: string) => { sentMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(sessionId, {
      deviceId: "device-1",
      supportedActions: ["local_agent_write_file"],
    }, "device-1");

    const result = await service.writeFile({ path: "hello.txt", content: "hello", deviceId: "device-1" }, "user-1");

    expect(JSON.parse(result)).to.deep.equal({ result: "File written successfully" });
    expect(sentMessages).to.have.length(1);
    expect(sentMessages[0].id).to.be.a("string");
    expect(sentMessages[0].action).to.equal("local_agent_write_file");
    expect(sentMessages[0].payload).to.deep.equal({ path: "hello.txt", content: "hello" });
    expect(coordinator.waitFor.calledOnceWith(sentMessages[0].id, 30000)).to.equal(true);
  });

  it("routes keyboard actions to an explicit device without leaking deviceId into the payload", async () => {
    const coordinator = {
      waitFor: sandbox.stub().resolves({ accepted: true }),
    };
    const service = new LocalAgentToolService(coordinator as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const sentMessages: any[] = [];
    const session = await service.createSession("user-1");
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId: session.sessionId,
      send: (message: string) => { sentMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(session.sessionId, {
      deviceId: "device-1",
      permissions: { gui: true },
      supportedActions: ["local_agent_type_text", "local_agent_keypress"],
    }, "device-1");

    await service.typeText({ text: "hello", deviceId: "device-1" }, "user-1");
    await service.keypress({ keys: ["CTRL", "L"], deviceId: "device-1" }, "user-1");

    expect(sentMessages.map(message => ({ action: message.action, payload: message.payload }))).to.deep.equal([
      { action: "local_agent_type_text", payload: { text: "hello" } },
      { action: "local_agent_keypress", payload: { keys: ["CTRL", "L"] } },
    ]);
  });

  it("requires deviceId when multiple connected devices support an action", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);

    for (const suffix of ["1", "2"]) {
      const session = await service.createSession("user-1");
      await service.registerWebSocketConnection({
        connectionId: `connection-${suffix}`,
        route: "local-agent",
        userId: "user-1",
        sessionId: session.sessionId,
        send: sandbox.stub(),
        on: sandbox.stub() as any,
        close: sandbox.stub(),
      });
      service.updateSessionHello(session.sessionId, {
        deviceId: `device-${suffix}`,
        supportedActions: ["local_agent_read_file"],
      }, `device-${suffix}`);
    }

    await expect(service.readFile({ path: "README.md" }, "user-1"))
      .to.be.rejectedWith(/Multiple connected devices support action local_agent_read_file; specify deviceId/);
  });

  it("rejects a reconnect that changes the runtime execution identity", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const session = await service.createSession("user-1");
    const runtime = {
      name: "linux" as const,
      instance: "kali-pi",
      executionIdentity: "desktop_user" as const,
      effectiveUserClass: "non_root" as const,
      displayBackend: "x11" as const,
    };
    service.updateSessionHello(session.sessionId, { runtime });

    expect(() => service.updateSessionHello(session.sessionId, {
      runtime: {
        ...runtime,
        executionIdentity: "privileged",
        effectiveUserClass: "root",
      },
    })).to.throw(/runtime binding does not match/);
  });

  it("stores hello metadata and marks disconnected after socket removal", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);

    const record = await service.createSession("user-1", { label: "Desktop" });
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId: record.sessionId,
      send: sandbox.stub(),
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });

    const connected = service.updateSessionHello(record.sessionId, {
      deviceName: "devbox",
      platform: "win32",
      allowedRoots: ["C:/repo"],
      workingDirectory: "C:/repo",
      permissions: { shell: false },
    });

    expect(connected.status).to.equal("connected");
    expect(connected.metadata?.deviceName).to.equal("devbox");
    expect(connected.metadata?.permissions?.shell).to.equal(false);

    await service.removeWebSocketConnection(record.sessionId);

    const disconnected = await service.getSession("user-1", record.sessionId);
    expect(disconnected.status).to.equal("disconnected");
    expect(disconnected.metadata?.deviceName).to.equal("devbox");
  });

  it("does not let a stale socket disconnect its replacement", async () => {
    const commandRouter = {
      register: sandbox.stub().resolves(),
      unregister: sandbox.stub().resolves(true),
      isConnected: sandbox.stub().resolves(true),
      invoke: sandbox.stub(),
      close: sandbox.stub().resolves(),
      stop: sandbox.stub().resolves(),
    } satisfies ConnectedDeviceCommandRouter;
    const service = new LocalAgentToolService(
      { waitFor: sandbox.stub() } as any,
      {
        info: sandbox.stub(),
        warn: sandbox.stub(),
        error: sandbox.stub(),
      } as any,
      undefined,
      commandRouter,
    );
    const record = await service.createSession("user-1");
    const oldSocket = createLocalAgentSocket(record.sessionId, "connection-old");
    const newSocket = createLocalAgentSocket(record.sessionId, "connection-new");

    await service.registerWebSocketConnection(oldSocket);
    await service.registerWebSocketConnection(newSocket);

    expect(await service.removeWebSocketConnection(record.sessionId, oldSocket))
      .to.equal(false);
    sinon.assert.notCalled(commandRouter.unregister);
    expect((await service.getSession("user-1", record.sessionId)).status)
      .to.equal("connecting");
    expect(await service.removeWebSocketConnection(record.sessionId, newSocket))
      .to.equal(true);
    sinon.assert.calledOnceWithExactly(
      commandRouter.unregister,
      record.sessionId,
      newSocket,
    );
  });

  it("rolls back local registration state when routed ownership fails", async () => {
    const commandRouter = {
      register: sandbox.stub().rejects(new Error("redis unavailable")),
      unregister: sandbox.stub(),
      isConnected: sandbox.stub(),
      invoke: sandbox.stub(),
      close: sandbox.stub(),
      stop: sandbox.stub(),
    } satisfies ConnectedDeviceCommandRouter;
    const service = new LocalAgentToolService(
      { waitFor: sandbox.stub() } as any,
      {
        info: sandbox.stub(),
        warn: sandbox.stub(),
        error: sandbox.stub(),
      } as any,
      undefined,
      commandRouter,
    );
    const record = await service.createSession("user-1");

    await expect(
      service.registerWebSocketConnection(
        createLocalAgentSocket(record.sessionId, "connection-1"),
      ),
    ).to.be.rejectedWith("redis unavailable");

    expect((await service.getSession("user-1", record.sessionId)).status)
      .to.equal("pending");
  });

  it("closes sessions with a normal user disconnect code", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const close = sandbox.stub();

    const record = await service.createSession("user-1", { label: "Desktop" });
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId: record.sessionId,
      send: sandbox.stub(),
      on: sandbox.stub() as any,
      close,
    });

    await service.disconnectSession("user-1", record.sessionId);

    expect(close.calledOnceWith(1000, "user_disconnect")).to.equal(true);
  });

  it("updates durable session authority before routing a remote disconnect", async () => {
    let durableRecord: ConnectedDeviceInvocationSession | undefined;
    const commandRouter = {
      register: sandbox.stub().resolves(),
      unregister: sandbox.stub().resolves(),
      isConnected: sandbox.stub().resolves(true),
      invoke: sandbox.stub(),
      close: sandbox.stub().resolves(),
      stop: sandbox.stub().resolves(),
    } satisfies ConnectedDeviceCommandRouter;
    const sessionAuthority = {
      createPendingInvocationSession: sandbox.stub().resolves(),
      getInvocationSession: sandbox.stub().callsFake(async () => durableRecord ?? null),
      listInvocationSessions: sandbox.stub().resolves([]),
      disconnectInvocationSession: sandbox.stub().resolves(),
      deleteInvocationSession: sandbox.stub().resolves(),
      resolveInvocationSession: sandbox.stub().resolves(null),
    } as unknown as sinon.SinonStubbedInstance<ConnectedDeviceSessionAuthority>;
    const service = new LocalAgentToolService(
      { waitFor: sandbox.stub() } as never,
      {
        info: sandbox.stub(),
        warn: sandbox.stub(),
        error: sandbox.stub(),
      } as never,
      undefined,
      commandRouter,
      sessionAuthority,
    );
    const record = await service.createSession("user-1", {
      label: "Desktop",
    });
    durableRecord = {
      sessionId: record.sessionId,
      userId: record.userId,
      label: record.label,
      status: record.status,
      createdAt: new Date(record.createdAt),
      updatedAt: new Date(record.updatedAt),
      expiresAt: new Date(record.expiresAt),
      permissions: { read: true, write: true, shell: true, gui: true },
    };

    await service.disconnectSession("user-1", record.sessionId);

    sinon.assert.callOrder(
      sessionAuthority.disconnectInvocationSession,
      commandRouter.close,
    );
    sinon.assert.calledOnceWithExactly(
      commandRouter.close,
      {
        targetId: record.sessionId,
        code: 1000,
        reason: "user_disconnect",
        timeoutMs: 10_000,
      },
    );
  });

  it("omits userId from public session views", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);

    const record = await service.createSession("user-1", { label: "Desktop" });

    const list = await service.listSessionViews("user-1");
    const single = await service.getSessionView("user-1", record.sessionId);

    expect(list).to.have.length(1);
    expect(list[0]).to.deep.include({ sessionId: record.sessionId, label: "Desktop" });
    expect(list[0]).to.not.have.property("userId");
    expect(single).to.deep.include({ sessionId: record.sessionId, label: "Desktop" });
    expect(single).to.not.have.property("userId");
  });

  it("checks backend-side permissions before sending actions", async () => {
    const coordinator = {
      waitFor: sandbox.stub().resolves({ stdout: "", stderr: "", exitCode: 0 }),
    };
    const service = new LocalAgentToolService(coordinator as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const sentMessages: any[] = [];

    const record = await service.createSession("user-1");
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId: record.sessionId,
      send: (message: string) => { sentMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(record.sessionId, { permissions: { shell: false } });

    await expect(service.executeShellCommand({ command: "echo no" }, "user-1")).to.be.rejectedWith(
      /does not allow the permission required/
    );
    expect(sentMessages).to.have.length(0);
  });

  it("sends local display info action and waits for results", async () => {
    sandbox.useFakeTimers({ toFake: ["Date"] });
    const coordinator = {
      waitFor: sandbox.stub().resolves({ width: 1920, height: 1080, stdout: "", stderr: "", exitCode: 0 }),
    };
    const service = new LocalAgentToolService(coordinator as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const sentMessages: any[] = [];

    const sessionId = await service.init("user-1", "conversation-1");

    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId,
      send: (message: string) => { sentMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(sessionId, {});

    const result = await service.getDisplayInfo("user-1");

    expect(result).to.deep.equal({ width: 1920, height: 1080, stdout: "", stderr: "", exitCode: 0 });
    expect(sentMessages).to.have.length(1);
    expect(sentMessages[0].action).to.equal("local_agent_get_display_info");
    expect(sentMessages[0].payload).to.deep.equal({});
    expect(coordinator.waitFor.calledOnceWith(sentMessages[0].id, 5000)).to.equal(true);
  });

  it("returns structured list files and directory tree payloads", async () => {
    const coordinator = {
      waitFor: sandbox.stub(),
    };
    coordinator.waitFor.onFirstCall().resolves({ files: ["a.txt", "src"] });
    coordinator.waitFor.onSecondCall().resolves({
      tree: [{ name: "src", type: "directory", children: [{ name: "index.ts", type: "file" }] }],
    });
    const service = new LocalAgentToolService(coordinator as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const sentMessages: any[] = [];

    const sessionId = await service.init("user-1", "conversation-1");
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId,
      send: (message: string) => { sentMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(sessionId, {});

    const files = await service.listFiles({ path: "." }, "user-1");
    const tree = await service.getDirectoryTree({ path: "." }, "user-1");

    expect(files).to.deep.equal(["a.txt", "src"]);
    expect(tree).to.deep.equal([{ name: "src", type: "directory", children: [{ name: "index.ts", type: "file" }] }]);
    expect(sentMessages[0]).to.deep.include({ action: "local_agent_list_files" });
    expect(sentMessages[1]).to.deep.include({ action: "local_agent_get_directory_tree" });
  });

  it("formats multi-display screenshots with display-local coordinate context", async () => {
    const coordinator = {
      waitFor: sandbox.stub().resolves({
        screenshots: [
          {
            displayId: "display-1",
            deviceName: "\\\\.\\DISPLAY1",
            primary: true,
            bounds: { x: 0, y: 0, width: 1920, height: 1080 },
            width: 1920,
            height: 1080,
            image: "primary-image",
          },
          {
            displayId: "display-2",
            deviceName: "\\\\.\\DISPLAY2",
            primary: false,
            bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
            width: 1920,
            height: 1080,
            image: "secondary-image",
          },
        ],
      }),
    };
    const service = new LocalAgentToolService(coordinator as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const sentMessages: any[] = [];

    const sessionId = await service.init("user-1", "conversation-1");
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId,
      send: (message: string) => { sentMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(sessionId, {});

    const result = await service.takeScreenshot({ mode: "all_displays" }, "user-1");

    expect(sentMessages[0].action).to.equal("local_agent_take_screenshot");
    expect(sentMessages[0].payload).to.deep.equal({ mode: "all_displays" });
    expect(result).to.deep.equal([
      {
        type: "input_text",
        text: "Screenshot 1 of 2. displayId=display-1. deviceName=\\\\.\\DISPLAY1. primary=true. Global bounds: x=0, y=0, width=1920, height=1080. Use local screenshot coordinates x=0..1919, y=0..1079; for mouse tools, pass displayId with local x/y and the local agent will apply the global offset automatically.",
      },
      {
        type: "input_image",
        detail: "high",
        image_url: "data:image/png;base64,primary-image",
      },
      {
        type: "input_text",
        text: "Screenshot 2 of 2. displayId=display-2. deviceName=\\\\.\\DISPLAY2. primary=false. Global bounds: x=1920, y=0, width=1920, height=1080. Use local screenshot coordinates x=0..1919, y=0..1079; for mouse tools, pass displayId with local x/y and the local agent will apply the global offset automatically.",
      },
      {
        type: "input_image",
        detail: "high",
        image_url: "data:image/png;base64,secondary-image",
      },
    ]);
  });

  it("blocks display info when GUI permission is denied", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const sentMessages: any[] = [];

    const record = await service.createSession("user-1");
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId: record.sessionId,
      send: (message: string) => { sentMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(record.sessionId, { permissions: { gui: false } });

    await expect(service.getDisplayInfo("user-1")).to.be.rejectedWith(/does not allow the permission required/);
    expect(sentMessages).to.have.length(0);
  });

  it("invokes custom connected-device actions through the active local-agent session", async () => {
    sandbox.useFakeTimers({ toFake: ["Date"] });
    const coordinator = {
      waitFor: sandbox.stub().resolves({ zone: "office", on: true }),
    };
    const service = new LocalAgentToolService(coordinator as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const sentMessages: any[] = [];

    const sessionId = await service.init("user-1", "conversation-1");

    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId,
      send: (message: string) => { sentMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(sessionId, { deviceId: "device-1", permissions: { write: true } }, "device-1");

    const result = await service.invoke("user-1", {
      action: "lights_turn_on",
      payload: { zone: "office" },
      requiredPermission: "write",
      timeoutMs: 7000,
    });

    expect(result).to.deep.equal({ zone: "office", on: true });
    expect(sentMessages).to.have.length(1);
    expect(sentMessages[0]).to.deep.include({ action: "lights_turn_on" });
    expect(sentMessages[0].payload).to.deep.equal({ zone: "office" });
    expect(coordinator.waitFor.calledOnceWith(sentMessages[0].id, 7000)).to.equal(true);
  });

  it("routes untargeted custom actions to a connected device advertising that action", async () => {
    const coordinator = {
      waitFor: sandbox.stub().resolves({ zone: "bench", on: true }),
    };
    const service = new LocalAgentToolService(coordinator as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const desktopMessages: any[] = [];
    const piMessages: any[] = [];

    const pi = await service.createSession("user-1", { label: "pi" });
    service.registerWebSocketConnection({
      connectionId: "connection-pi",
      route: "local-agent",
      userId: "user-1",
      sessionId: pi.sessionId,
      send: (message: string) => { piMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(pi.sessionId, {
      deviceId: "pi-device",
      permissions: { write: true },
      supportedActions: ["lights_turn_on"],
    }, "pi-device");

    const desktop = await service.createSession("user-1", { label: "desktop" });
    service.registerWebSocketConnection({
      connectionId: "connection-desktop",
      route: "local-agent",
      userId: "user-1",
      sessionId: desktop.sessionId,
      send: (message: string) => { desktopMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(desktop.sessionId, {
      deviceId: "desktop-device",
      permissions: { write: true },
      supportedActions: ["local_agent_read_file"],
    }, "desktop-device");

    await service.invoke("user-1", {
      action: "lights_turn_on",
      payload: { zone: "bench" },
      requiredPermission: "write",
    });

    expect(desktopMessages).to.have.length(0);
    expect(piMessages).to.have.length(1);
    expect(piMessages[0].action).to.equal("lights_turn_on");
  });

  it("invokes custom actions by explicit session id", async () => {
    const coordinator = {
      waitFor: sandbox.stub().resolves({ ok: true }),
    };
    const service = new LocalAgentToolService(coordinator as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const firstMessages: any[] = [];
    const secondMessages: any[] = [];

    const first = await service.createSession("user-1", { label: "first" });
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId: first.sessionId,
      send: (message: string) => { firstMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(first.sessionId, { deviceId: "device-1" }, "device-1");

    const second = await service.createSession("user-1", { label: "second" });
    service.registerWebSocketConnection({
      connectionId: "connection-2",
      route: "local-agent",
      userId: "user-1",
      sessionId: second.sessionId,
      send: (message: string) => { secondMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(second.sessionId, { deviceId: "device-2" }, "device-2");

    await service.invoke("user-1", {
      sessionId: first.sessionId,
      action: "lights_turn_off",
      payload: { zone: "office" },
      requiredPermission: "write",
    });

    expect(firstMessages).to.have.length(1);
    expect(firstMessages[0].action).to.equal("lights_turn_off");
    expect(secondMessages).to.have.length(0);
  });

  it("invokes custom actions by connected device id", async () => {
    const coordinator = {
      waitFor: sandbox.stub().resolves({ brightness: 55 }),
    };
    const service = new LocalAgentToolService(coordinator as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const deviceOneMessages: any[] = [];
    const deviceTwoMessages: any[] = [];

    const first = await service.createSession("user-1");
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId: first.sessionId,
      send: (message: string) => { deviceOneMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(first.sessionId, { deviceId: "device-1" }, "device-1");

    const second = await service.createSession("user-1");
    service.registerWebSocketConnection({
      connectionId: "connection-2",
      route: "local-agent",
      userId: "user-1",
      sessionId: second.sessionId,
      send: (message: string) => { deviceTwoMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(second.sessionId, { deviceId: "device-2" }, "device-2");

    await service.invoke("user-1", {
      deviceId: "device-2",
      action: "lights_set_brightness",
      payload: { zone: "office", brightness: 55 },
      requiredPermission: "write",
    });

    expect(deviceOneMessages).to.have.length(0);
    expect(deviceTwoMessages).to.have.length(1);
    expect(deviceTwoMessages[0].action).to.equal("lights_set_brightness");
  });

  it("rejects custom actions for disconnected or wrong-owner targets", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);

    const disconnected = await service.createSession("user-1");
    const otherUser = await service.createSession("user-2");
    service.registerWebSocketConnection({
      connectionId: "connection-2",
      route: "local-agent",
      userId: "user-2",
      sessionId: otherUser.sessionId,
      send: sandbox.stub(),
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(otherUser.sessionId, { deviceId: "other-device" }, "other-device");

    await expect(service.invoke("user-1", {
      sessionId: disconnected.sessionId,
      action: "lights_turn_on",
    })).to.be.rejectedWith(/is not connected/);
    await expect(service.invoke("user-1", {
      deviceId: "other-device",
      action: "lights_turn_on",
    })).to.be.rejectedWith(/No connected local agent device/);
  });

  it("blocks custom actions when the requested permission is denied", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const sentMessages: any[] = [];

    const session = await service.createSession("user-1");
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId: session.sessionId,
      send: (message: string) => { sentMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(session.sessionId, { permissions: { write: false } });

    await expect(service.invoke("user-1", {
      action: "lights_turn_on",
      payload: { zone: "office" },
      requiredPermission: "write",
    })).to.be.rejectedWith(/does not allow the permission required/);
    expect(sentMessages).to.have.length(0);
  });

  it("blocks custom actions when a connected device advertises unsupported actions", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);
    const sentMessages: any[] = [];

    const session = await service.createSession("user-1");
    service.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId: session.sessionId,
      send: (message: string) => { sentMessages.push(JSON.parse(message)); },
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    service.updateSessionHello(session.sessionId, {
      deviceId: "device-1",
      supportedActions: ["lights_turn_on"],
    }, "device-1");

    await expect(service.invoke("user-1", {
      action: "servo_set_angle",
      payload: { angle: 90 },
      requiredPermission: "write",
    })).to.be.rejectedWith(/No connected local agent device supports action: servo_set_angle/);
    expect(sentMessages).to.have.length(0);
  });

  it("requires hello device id to match a device-bound session", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);

    const session = await service.createSession("user-1", { deviceId: "device-1" });

    expect(() => service.updateSessionHello(session.sessionId, { deviceId: "device-2" }, "device-2")).to.throw(
      /bound to device device-1/,
    );
  });

  it("allows a device-bound session hello to omit device id when registration resolves it", async () => {
    const service = new LocalAgentToolService({ waitFor: sandbox.stub() } as any, {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    } as any);

    const session = await service.createSession("user-1", { deviceId: "device-1" });
    const connected = service.updateSessionHello(session.sessionId, { permissions: { read: true } }, "device-1");

    expect(connected.deviceId).to.equal("device-1");
    expect(connected.status).to.equal("connected");
  });

  it("hydrates a pending session created by another API instance", async () => {
    const sessions = new Map<string, ConnectedDeviceInvocationSession>();
    const authority: ConnectedDeviceSessionAuthority = {
      async createPendingInvocationSession(input) {
        const now = new Date();
        const session: ConnectedDeviceInvocationSession = {
          ...input,
          status: "pending",
          createdAt: now,
          updatedAt: now,
          permissions: { read: true, write: true, shell: true, gui: true },
        };
        sessions.set(input.sessionId, session);
        return session;
      },
      async getInvocationSession(sessionId) {
        return sessions.get(sessionId) ?? null;
      },
      async listInvocationSessions(userId) {
        return [...sessions.values()].filter(session => session.userId === userId);
      },
      async disconnectInvocationSession(sessionId, disconnectedAt) {
        const session = sessions.get(sessionId);
        if (session) {
          sessions.set(sessionId, {
            ...session,
            status: "disconnected",
            updatedAt: disconnectedAt,
          });
        }
      },
      async deleteInvocationSession(sessionId) {
        sessions.delete(sessionId);
      },
      async resolveInvocationSession() {
        return null;
      },
    };
    const logger = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
    };
    const creator = new LocalAgentToolService(
      { waitFor: sandbox.stub() } as any,
      logger as any,
      undefined,
      undefined,
      authority,
    );
    const socketOwner = new LocalAgentToolService(
      { waitFor: sandbox.stub() } as any,
      logger as any,
      undefined,
      undefined,
      authority,
    );

    const created = await creator.createSession("user-1", {
      conversationId: "conversation-1",
      label: "Desktop",
    });
    expect(await socketOwner.verifySession(created.sessionId)).to.equal("user-1");

    await socketOwner.registerWebSocketConnection({
      connectionId: "connection-1",
      route: "local-agent",
      userId: "user-1",
      sessionId: created.sessionId,
      send: sandbox.stub(),
      on: sandbox.stub() as any,
      close: sandbox.stub(),
    });
    expect(await socketOwner.getConversationId(created.sessionId))
      .to.equal("conversation-1");
  });

  it("uses durable session state instead of a stale per-instance cache", async () => {
    let durableSession: ConnectedDeviceInvocationSession | undefined;
    const authority: ConnectedDeviceSessionAuthority = {
      async createPendingInvocationSession(input) {
        const now = new Date();
        durableSession = {
          ...input,
          status: "pending",
          createdAt: now,
          updatedAt: now,
          permissions: { read: true, write: true, shell: true, gui: true },
        };
        return durableSession;
      },
      async getInvocationSession() {
        return durableSession ?? null;
      },
      async listInvocationSessions() {
        return durableSession ? [durableSession] : [];
      },
      async disconnectInvocationSession() {},
      async deleteInvocationSession() {
        durableSession = undefined;
      },
      async resolveInvocationSession() {
        return durableSession ?? null;
      },
    };
    const service = new LocalAgentToolService(
      { waitFor: sandbox.stub() } as any,
      {
        info: sandbox.stub(),
        warn: sandbox.stub(),
        error: sandbox.stub(),
      } as any,
      undefined,
      undefined,
      authority,
    );

    const created = await service.createSession("user-1");
    service.updateSessionHello(created.sessionId, {
      supportedActions: ["lights_turn_on"],
    });
    durableSession = {
      ...durableSession!,
      status: "disconnected",
      updatedAt: new Date(),
    };

    expect((await service.getSession("user-1", created.sessionId)).status)
      .to.equal("disconnected");
    expect((await service.listSessions("user-1"))[0].status)
      .to.equal("disconnected");

    durableSession = undefined;
    await expect(service.getSession("user-1", created.sessionId))
      .to.be.rejectedWith(/No local agent session found/);
    expect(service.getSessionById(created.sessionId)).to.be.undefined;
  });

  it("enforces durable action availability before routed invocation", async () => {
    const session: ConnectedDeviceInvocationSession = {
      sessionId: "session-1",
      userId: "user-1",
      deviceId: "device-1",
      status: "connected",
      createdAt: new Date(),
      updatedAt: new Date(),
      expiresAt: new Date(Date.now() + 60_000),
      permissions: { read: true, write: true, shell: true, gui: true },
      supportedActions: ["lights_turn_on"],
      actionAvailability: [{
        action: "lights_turn_on",
        status: "unavailable",
        reason: "component offline",
        updatedAt: new Date().toISOString(),
      }],
    };
    const authority: ConnectedDeviceSessionAuthority = {
      async createPendingInvocationSession() {
        return session;
      },
      async getInvocationSession() {
        return session;
      },
      async listInvocationSessions() {
        return [session];
      },
      async disconnectInvocationSession() {},
      async deleteInvocationSession() {},
      async resolveInvocationSession() {
        return session;
      },
    };
    const router = {
      register: sandbox.stub().resolves(),
      unregister: sandbox.stub().resolves(),
      isConnected: sandbox.stub().resolves(true),
      invoke: sandbox.stub().resolves(),
      close: sandbox.stub().resolves(),
      stop: sandbox.stub().resolves(),
    } as sinon.SinonStubbedInstance<ConnectedDeviceCommandRouter>;
    const service = new LocalAgentToolService(
      { waitFor: sandbox.stub() } as any,
      {
        info: sandbox.stub(),
        warn: sandbox.stub(),
        error: sandbox.stub(),
      } as any,
      undefined,
      router,
      authority,
    );

    await service.invoke("user-1", {
      sessionId: "session-1",
      action: "lights_turn_on",
    }).then(() => expect.fail("Expected unavailable action to reject"), (error: unknown) => {
      const failure = toModelVisibleToolFailure(error);

      expect(failure.error).to.include({
        code: "connected_device_action_unavailable",
        retryable: false,
        outcome: "not_executed",
      });
      expect(failure.error.message).to.contain("unavailable");
      expect(JSON.stringify(failure)).not.to.contain("component offline");
    });

    sinon.assert.notCalled(router.invoke);
  });

  it("routes targeted actions through the transport-aware action service", async () => {
    const invoke = sandbox.stub().resolves({ stdout: "mqtt result" });
    const service = new LocalAgentToolService(
      { waitFor: sandbox.stub() } as any,
      {
        info: sandbox.stub(),
        warn: sandbox.stub(),
        error: sandbox.stub(),
      } as any,
      undefined,
      undefined,
      undefined,
      { invoke } as any,
    );

    expect(await service.invoke("user-1", {
      deviceId: "device-1",
      action: "local_agent_execute_shell_command",
      payload: { command: "printf mqtt" },
    })).to.deep.equal({ stdout: "mqtt result" });
    sinon.assert.calledOnceWithExactly(invoke, "user-1", {
      deviceId: "device-1",
      action: "local_agent_execute_shell_command",
      payload: { command: "printf mqtt" },
    });
  });

  it("forwards caller cancellation to the routed WebSocket invocation", async () => {
    const router = {
      register: sandbox.stub().resolves(1),
      unregister: sandbox.stub().resolves(true),
      isConnected: sandbox.stub().resolves(true),
      invoke: sandbox.stub().resolves({ content: "ok" }),
      close: sandbox.stub().resolves(),
      stop: sandbox.stub().resolves(),
    } satisfies ConnectedDeviceCommandRouter;
    const service = new LocalAgentToolService(
      { waitFor: sandbox.stub() } as any,
      {
        info: sandbox.stub(),
        warn: sandbox.stub(),
        error: sandbox.stub(),
      } as any,
      undefined,
      router,
    );
    const session = await service.createSession("user-1");
    await service.registerWebSocketConnection(createLocalAgentSocket(
      session.sessionId,
      "connection-1",
    ));
    service.updateSessionHello(session.sessionId, {
      deviceId: "device-1",
      supportedActions: ["local_agent_read_file"],
    }, "device-1");
    const controller = new AbortController();

    await service.invoke("user-1", {
      deviceId: "device-1",
      action: "local_agent_read_file",
      payload: { path: "README.md" },
      signal: controller.signal,
    });

    sinon.assert.calledOnceWithMatch(router.invoke, {
      targetId: session.sessionId,
      action: "local_agent_read_file",
      abortSignal: controller.signal,
    });
  });
});

function createLocalAgentSocket(
  sessionId: string,
  connectionId: string,
) {
  return {
    connectionId,
    route: "local-agent" as const,
    userId: "user-1",
    sessionId,
    send: sinon.stub(),
    on: sinon.stub() as any,
    close: sinon.stub(),
  };
}
