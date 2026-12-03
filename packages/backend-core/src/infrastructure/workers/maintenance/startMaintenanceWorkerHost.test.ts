import { expect } from "chai";
import { resolveMaintenanceHostMode } from "./startMaintenanceWorkerHost.js";

describe("resolveMaintenanceHostMode", () => {
  it("defaults maintenance host mode to inline", () => {
    const configService = {
      getOptional: () => undefined,
    } as any;

    expect(resolveMaintenanceHostMode(configService)).to.equal("inline");
  });

  it("returns an explicit inline maintenance host mode", () => {
    const configService = {
      getOptional: () => "inline",
    } as any;

    expect(resolveMaintenanceHostMode(configService)).to.equal("inline");
  });

  it("returns an explicit dedicated maintenance host mode", () => {
    const configService = {
      getOptional: () => "dedicated-worker",
    } as any;

    expect(resolveMaintenanceHostMode(configService)).to.equal("dedicated-worker");
  });
});