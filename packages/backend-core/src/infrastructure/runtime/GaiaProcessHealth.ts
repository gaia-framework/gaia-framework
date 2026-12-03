import { existsSync, unlinkSync } from "node:fs";
import { GaiaRuntimeProfile } from "./GaiaRuntimeProfile.js";

export interface GaiaDependencyHealthCheck {
  readonly name: string;
  check(): Promise<boolean>;
}

export interface GaiaReadinessSnapshot {
  readonly ready: boolean;
  readonly initialized: boolean;
  readonly draining: boolean;
  readonly instanceId?: string;
  readonly processRole?: string;
  readonly dependencies: Readonly<Record<string, "ready" | "unavailable">>;
}

class GaiaProcessHealth {
  private initialized = false;
  private draining = false;
  private runtimeProfile?: GaiaRuntimeProfile;
  private drainFilePath?: string;
  private dependencyChecks: readonly GaiaDependencyHealthCheck[] = [];

  configure(options: {
    runtimeProfile: GaiaRuntimeProfile;
    drainFilePath: string;
    dependencyChecks: readonly GaiaDependencyHealthCheck[];
  }): void {
    this.runtimeProfile = options.runtimeProfile;
    this.drainFilePath = options.drainFilePath;
    this.dependencyChecks = options.dependencyChecks;
    this.initialized = false;
    this.draining = false;
    try {
      if (existsSync(options.drainFilePath)) unlinkSync(options.drainFilePath);
    } catch {
      // Readiness will remain false if a stale drain marker cannot be cleared.
    }
  }

  markInitialized(): void {
    this.initialized = true;
  }

  beginDrain(): void {
    this.draining = true;
  }

  reset(): void {
    this.initialized = false;
    this.draining = false;
    this.runtimeProfile = undefined;
    this.drainFilePath = undefined;
    this.dependencyChecks = [];
  }

  isLive(): boolean {
    return true;
  }

  async getReadiness(): Promise<GaiaReadinessSnapshot> {
    const drainFilePresent = this.drainFilePath
      ? existsSync(this.drainFilePath)
      : false;
    const dependencies: Record<string, "ready" | "unavailable"> = {};

    await Promise.all(this.dependencyChecks.map(async dependency => {
      try {
        dependencies[dependency.name] = await dependency.check()
          ? "ready"
          : "unavailable";
      } catch {
        dependencies[dependency.name] = "unavailable";
      }
    }));

    const dependenciesReady = Object.values(dependencies).every(
      status => status === "ready",
    );
    const draining = this.draining || drainFilePresent;

    return Object.freeze({
      ready: this.initialized && !draining && dependenciesReady,
      initialized: this.initialized,
      draining,
      instanceId: this.runtimeProfile?.instanceId,
      processRole: this.runtimeProfile?.processRole,
      dependencies: Object.freeze(dependencies),
    });
  }
}

export const gaiaProcessHealth = new GaiaProcessHealth();
