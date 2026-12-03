import { expect } from "chai";
import sinon from "sinon";
import type { AccessToken, TokenCredential } from "@azure/core-auth";
import type { ConnectedDeviceMqttGateway } from "../../application/ports/services/ConnectedDeviceMqttGateway.js";
import { AzureEventGridMqttGateway } from "./AzureEventGridMqttGateway.js";

class SequencedCredential implements TokenCredential {
  readonly getToken = sinon.stub<[string | string[]], Promise<AccessToken | null>>();
}

describe("AzureEventGridMqttGateway", () => {
  let clock: sinon.SinonFakeTimers;

  beforeEach(() => {
    clock = sinon.useFakeTimers(new Date("2026-08-28T12:00:00.000Z"));
  });

  afterEach(() => {
    clock.restore();
  });

  it("refreshes the Entra credential before expiry and replaces the gateway host", async () => {
    const credential = new SequencedCredential();
    credential.getToken
      .onFirstCall().resolves(token("first-token", Date.now() + 301_000))
      .onSecondCall().resolves(token("second-token", Date.now() + 3_600_000));
    const hosts = [fakeHost(), fakeHost()];
    const hostFactory = sinon.stub();
    hostFactory.onFirstCall().returns(hosts[0]);
    hostFactory.onSecondCall().returns(hosts[1]);

    const gateway = new AzureEventGridMqttGateway({
      brokerUrl: "mqtts://example.eastus2-1.ts.eventgrid.azure.net:8883",
      topicRoot: "gaia/v1",
      subscriptionGroup: "gaia-event-grid-tests",
      clientId: "gaia-gateway",
      keepAliveSeconds: 30,
      sessionExpirySeconds: 3_600,
      maximumPacketBytes: 524_288,
      artifactChunkBytes: 131_072,
      credential,
      services: {} as never,
      logger: { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() } as never,
      hostFactory,
    });

    await gateway.start();
    expect(gateway.readiness()).to.deep.equal({ ready: true });
    sinon.assert.calledOnce(hosts[0]!.start as sinon.SinonStub);

    await clock.tickAsync(1_000);

    sinon.assert.calledTwice(credential.getToken);
    sinon.assert.calledOnce(hosts[1]!.start as sinon.SinonStub);
    sinon.assert.calledOnce(hosts[0]!.stop as sinon.SinonStub);
    const firstOptions = hostFactory.firstCall.args[0] as {
      cleanStart: boolean;
      subscriptionGroup: string;
      sessionExpirySeconds: number;
      connectProperties: { authenticationData: Buffer };
    };
    const secondOptions = hostFactory.secondCall.args[0] as { connectProperties: { authenticationData: Buffer } };
    expect(firstOptions.connectProperties.authenticationData.toString("utf8")).to.equal("first-token");
    expect(secondOptions.connectProperties.authenticationData.toString("utf8")).to.equal("second-token");
    expect(firstOptions.cleanStart).to.equal(true);
    expect(firstOptions.subscriptionGroup).to.equal("gaia-event-grid-tests");
    expect(firstOptions.sessionExpirySeconds).to.equal(0);

    await gateway.stop();
    sinon.assert.calledOnce(hosts[1]!.stop as sinon.SinonStub);
  });

  it("closes a candidate host whose initial connection fails", async () => {
    const credential = new SequencedCredential();
    credential.getToken.resolves(token("failed-token", Date.now() + 3_600_000));
    const host = fakeHost();
    (host.start as sinon.SinonStub).rejects(new Error("subscription rejected"));
    const gateway = new AzureEventGridMqttGateway({
      brokerUrl: "mqtts://example.eastus2-1.ts.eventgrid.azure.net:8883",
      topicRoot: "gaia/v1",
      subscriptionGroup: "gaia-event-grid-tests",
      clientId: "gaia-gateway",
      keepAliveSeconds: 30,
      sessionExpirySeconds: 3_600,
      maximumPacketBytes: 524_288,
      artifactChunkBytes: 131_072,
      credential,
      services: {} as never,
      logger: { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() } as never,
      hostFactory: sinon.stub().returns(host),
    });

    await gateway.start();

    sinon.assert.calledOnce(host.stop as sinon.SinonStub);
    expect(gateway.readiness()).to.deep.equal({
      ready: false,
      reason: "event_grid_authentication_unavailable",
    });
    await gateway.stop();
  });

  it("logs a bounded MQTT reason when Event Grid rejects the subscription", async () => {
    const credential = new SequencedCredential();
    credential.getToken.resolves(token("failed-token", Date.now() + 3_600_000));
    const host = fakeHost();
    const failure = Object.assign(new Error("sensitive broker detail"), {
      packet: { granted: [0x87] },
    });
    (host.start as sinon.SinonStub).rejects(failure);
    const logger = {
      info: sinon.stub(),
      warn: sinon.stub(),
      error: sinon.stub(),
      debug: sinon.stub(),
    };
    const gateway = new AzureEventGridMqttGateway({
      brokerUrl: "mqtts://example.eastus2-1.ts.eventgrid.azure.net:8883",
      topicRoot: "gaia/v1",
      subscriptionGroup: "gaia-event-grid-tests",
      clientId: "gaia-gateway",
      keepAliveSeconds: 30,
      sessionExpirySeconds: 3_600,
      maximumPacketBytes: 524_288,
      artifactChunkBytes: 131_072,
      credential,
      services: {} as never,
      logger: logger as never,
      hostFactory: sinon.stub().returns(host),
    });

    await gateway.start();

    sinon.assert.calledWithMatch(logger.warn, sinon.match.string, {
      category: "event_grid_gateway_authentication_failed",
      reason: "mqtt_suback_not_authorized",
    });
    expect(JSON.stringify(logger.warn.firstCall.args)).not.to.contain("sensitive broker detail");
    await gateway.stop();
  });

  it("does not create a host when stopped during token acquisition", async () => {
    const credential = new SequencedCredential();
    let resolveToken!: (value: AccessToken) => void;
    credential.getToken.callsFake(() => new Promise<AccessToken>(resolve => {
      resolveToken = resolve;
    }));
    const hostFactory = sinon.stub().returns(fakeHost());
    const gateway = createGateway({ credential, hostFactory });

    const starting = gateway.start();
    await Promise.resolve();
    const stopping = gateway.stop();
    resolveToken(token("late-token", Date.now() + 3_600_000));
    await Promise.all([starting, stopping]);

    sinon.assert.notCalled(hostFactory);
    expect(gateway.readiness()).to.deep.equal({ ready: false, reason: "stopped" });
    await clock.tickAsync(60_000);
    sinon.assert.calledOnce(credential.getToken);
  });

  it("stops a candidate and leaves no live host when stopped during host startup", async () => {
    const credential = new SequencedCredential();
    credential.getToken.resolves(token("candidate-token", Date.now() + 3_600_000));
    const host = fakeHost();
    let resolveStart!: () => void;
    (host.start as sinon.SinonStub).callsFake(() => new Promise<void>(resolve => {
      resolveStart = resolve;
    }));
    const gateway = createGateway({
      credential,
      hostFactory: sinon.stub().returns(host),
    });

    const starting = gateway.start();
    await Promise.resolve();
    await Promise.resolve();
    sinon.assert.calledOnce(host.start as sinon.SinonStub);
    const stopping = gateway.stop();
    resolveStart();
    await Promise.all([starting, stopping]);

    sinon.assert.calledOnce(host.stop as sinon.SinonStub);
    expect(gateway.readiness()).to.deep.equal({ ready: false, reason: "stopped" });
    await clock.tickAsync(60_000);
    sinon.assert.calledOnce(credential.getToken);
  });
});

function createGateway(options: {
  credential: TokenCredential;
  hostFactory: NonNullable<ConstructorParameters<typeof AzureEventGridMqttGateway>[0]["hostFactory"]>;
}): AzureEventGridMqttGateway {
  return new AzureEventGridMqttGateway({
    brokerUrl: "mqtts://example.eastus2-1.ts.eventgrid.azure.net:8883",
    topicRoot: "gaia/v1",
    subscriptionGroup: "gaia-event-grid-tests",
    clientId: "gaia-gateway",
    keepAliveSeconds: 30,
    sessionExpirySeconds: 3_600,
    maximumPacketBytes: 524_288,
    artifactChunkBytes: 131_072,
    credential: options.credential,
    services: {} as never,
    logger: { info: sinon.stub(), warn: sinon.stub(), error: sinon.stub(), debug: sinon.stub() } as never,
    hostFactory: options.hostFactory,
  });
}

function token(value: string, expiresOnTimestamp: number): AccessToken {
  return { token: value, expiresOnTimestamp };
}

function fakeHost(): ConnectedDeviceMqttGateway {
  return {
    start: sinon.stub().resolves(),
    stop: sinon.stub().resolves(),
    readiness: sinon.stub().returns({ ready: true }),
  };
}
