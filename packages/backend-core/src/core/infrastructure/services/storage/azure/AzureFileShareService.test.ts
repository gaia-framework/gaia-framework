import { ShareServiceClient } from "@azure/storage-file-share";
import { expect } from "chai";
import sinon from "sinon";
import { ConfigService } from "@gaia-framework/config";
import type { LoggerService } from "../../../../domain/ports/services/LoggerService.js";
import { AzureFileShareService } from "./AzureFileShareService.js";

describe("AzureFileShareService credentials", () => {
  let sandbox: sinon.SinonSandbox;
  let configService: sinon.SinonStubbedInstance<ConfigService>;
  let loggerService: sinon.SinonStubbedInstance<LoggerService>;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    configService = sandbox.createStubInstance(ConfigService);
    loggerService = {
      info: sandbox.stub(),
      warn: sandbox.stub(),
      error: sandbox.stub(),
      debug: sandbox.stub(),
    } as sinon.SinonStubbedInstance<LoggerService>;
    configService.getString
      .withArgs("compute.azure.aci.fileShare.accountName")
      .returns("gaiafiles");
    configService.getString
      .withArgs("compute.azure.aci.fileShare.accountKey")
      .returns(Buffer.alloc(32, 7).toString("base64"));
  });

  afterEach(() => sandbox.restore());

  it("uses the configured connection string when one is present", () => {
    const connectionString = [
      "DefaultEndpointsProtocol=https",
      "AccountName=gaiafiles",
      `AccountKey=${Buffer.alloc(32, 9).toString("base64")}`,
      "EndpointSuffix=core.windows.net",
    ].join(";");
    configService.getString
      .withArgs("compute.azure.aci.fileShare.connectionString")
      .returns(connectionString);
    const expectedClient = {} as ShareServiceClient;
    const fromConnectionString = sandbox
      .stub(ShareServiceClient, "fromConnectionString")
      .returns(expectedClient);
    const service = new AzureFileShareService(loggerService, configService);

    expect(getShareServiceClient(service)).to.equal(expectedClient);
    sinon.assert.calledOnceWithExactly(fromConnectionString, connectionString);
  });

  it("uses account credentials when the shared connection string is absent", () => {
    configService.getString
      .withArgs("compute.azure.aci.fileShare.connectionString")
      .returns("");
    configService.getString
      .withArgs("compute.azure.aci.fileShare.accountName")
      .returns("  gaiafiles  ");
    configService.getString
      .withArgs("compute.azure.aci.fileShare.accountKey")
      .returns(`  ${Buffer.alloc(32, 7).toString("base64")}  `);
    const service = new AzureFileShareService(loggerService, configService);

    expect(getShareServiceClient(service).url)
      .to.equal("https://gaiafiles.file.core.windows.net/");
  });
});

function getShareServiceClient(service: AzureFileShareService): ShareServiceClient {
  return Reflect.apply(
    Reflect.get(service, "getShareServiceClient") as () => ShareServiceClient,
    service,
    [],
  );
}
