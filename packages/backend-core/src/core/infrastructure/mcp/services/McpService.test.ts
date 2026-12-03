import { expect } from "chai";
import sinon from "sinon";
import type { Client } from "@modelcontextprotocol/client";
import type { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../domain/ports/services/LoggerService.js";
import type { McpClient } from "../client/McpClient.js";
import { McpService } from "./McpService.js";

describe("McpService lifecycle", () => {
  const logger = {
    debug: sinon.stub(),
    info: sinon.stub(),
    warn: sinon.stub(),
    error: sinon.stub(),
  } as unknown as LoggerService;
  const config = {
    getBoolean: sinon.stub().returns(true),
  } as unknown as ConfigService;

  afterEach(() => sinon.restore());

  it("clears its refresh timer and closes clients idempotently", async () => {
    const client = {} as Client;
    const mcpClient = {
      connect: sinon.stub().resolves(client),
      listTools: sinon.stub().resolves({ tools: [] }),
      close: sinon.stub().resolves(),
    } as unknown as McpClient;
    const service = new McpService(logger, mcpClient, config);

    await service.connectToAllServers({
      servers: {
        local: { enabled: true, type: "stdio", command: "example", args: [] },
      },
    });
    await service.shutdownClients();
    await service.shutdownClients();

    expect((mcpClient.close as sinon.SinonStub).callCount).to.equal(1);
    expect(service.getCachedTools()).to.deep.equal([]);
  });

  it("skips an old HTTP+SSE configuration before opening a connection", async () => {
    const connect = sinon.stub();
    const service = new McpService(logger, { connect } as unknown as McpClient, config);
    try {
      const legacy = JSON.parse('{"enabled":true,"type":"sse","url":"https://docs.example/events"}');
      await service.connectToAllServers({ servers: { legacy } });
      expect(connect.called).to.equal(false);
    } finally {
      await service.shutdownClients();
    }
  });

  it("retains tools from healthy servers when another refresh fails", async () => {
    const healthy = {} as Client;
    const unavailable = {} as Client;
    const mcpClient = {
      connect: sinon.stub().onFirstCall().resolves(healthy).onSecondCall().resolves(unavailable),
      listTools: sinon.stub()
        .onFirstCall().resolves({ tools: [{ name: "lookup" }] })
        .onSecondCall().rejects(new Error("unavailable")),
      close: sinon.stub().resolves(),
    } as unknown as McpClient;
    const service = new McpService(logger, mcpClient, config);

    await service.connectToAllServers({
      servers: {
        healthy: { enabled: true, type: "stdio", command: "one", args: [] },
        unavailable: { enabled: true, type: "stdio", command: "two", args: [] },
      },
    });

    expect(service.getCachedTools().map(tool => tool.functionName)).to.deep.equal(["mcp_healthy__lookup"]);
    await service.shutdownClients();
  });
});
