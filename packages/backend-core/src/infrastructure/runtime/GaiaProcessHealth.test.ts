import { expect } from "chai";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { gaiaProcessHealth } from "./GaiaProcessHealth.js";

describe("GaiaProcessHealth", () => {
  afterEach(() => {
    gaiaProcessHealth.reset();
  });

  it("requires initialization and dependencies before reporting ready", async () => {
    gaiaProcessHealth.configure({
      runtimeProfile: createProfile(),
      drainFilePath: join(tmpdir(), `gaia-drain-${randomUUID()}`),
      dependencyChecks: [
        { name: "database", check: async () => true },
        { name: "redis", check: async () => false },
      ],
    });

    gaiaProcessHealth.markInitialized();
    const snapshot = await gaiaProcessHealth.getReadiness();

    expect(snapshot.ready).to.equal(false);
    expect(snapshot.dependencies).to.deep.equal({
      database: "ready",
      redis: "unavailable",
    });
  });

  it("clears a stale marker at startup and becomes unready while draining", async () => {
    const drainFilePath = join(tmpdir(), `gaia-drain-${randomUUID()}`);
    writeFileSync(drainFilePath, "");
    gaiaProcessHealth.configure({
      runtimeProfile: createProfile(),
      drainFilePath,
      dependencyChecks: [],
    });
    gaiaProcessHealth.markInitialized();

    expect(existsSync(drainFilePath)).to.equal(false);
    expect((await gaiaProcessHealth.getReadiness()).ready).to.equal(true);

    gaiaProcessHealth.beginDrain();
    const draining = await gaiaProcessHealth.getReadiness();
    expect(draining.ready).to.equal(false);
    expect(draining.draining).to.equal(true);
  });

  it("recovers readiness when object storage becomes available again", async () => {
    let objectStorageReady = false;
    gaiaProcessHealth.configure({
      runtimeProfile: createProfile(),
      drainFilePath: join(tmpdir(), `gaia-drain-${randomUUID()}`),
      dependencyChecks: [
        {
          name: "object-storage",
          check: async () => objectStorageReady,
        },
      ],
    });
    gaiaProcessHealth.markInitialized();

    expect((await gaiaProcessHealth.getReadiness()).dependencies).to.deep.equal({
      "object-storage": "unavailable",
    });
    expect((await gaiaProcessHealth.getReadiness()).ready).to.equal(false);

    objectStorageReady = true;
    const recovered = await gaiaProcessHealth.getReadiness();
    expect(recovered.ready).to.equal(true);
    expect(recovered.dependencies).to.deep.equal({
      "object-storage": "ready",
    });
  });

  function createProfile() {
    return {
      deploymentMode: "distributed" as const,
      processRole: "api" as const,
      instanceId: "api-a",
      distributed: true,
      hostsApi: true,
      hostsWorkers: false,
    };
  }
});
