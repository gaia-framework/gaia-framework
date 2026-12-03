import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { ConfigService } from "@gaia-framework/config";

export const GAIA_DEPLOYMENT_MODES = ["standalone", "distributed"] as const;
export type GaiaDeploymentMode = typeof GAIA_DEPLOYMENT_MODES[number];

export const GAIA_PROCESS_ROLES = ["combined", "api", "worker"] as const;
export type GaiaProcessRole = typeof GAIA_PROCESS_ROLES[number];

export interface GaiaRuntimeProfile {
  readonly deploymentMode: GaiaDeploymentMode;
  readonly processRole: GaiaProcessRole;
  readonly instanceId: string;
  readonly distributed: boolean;
  readonly hostsApi: boolean;
  readonly hostsWorkers: boolean;
}

function createGeneratedInstanceId(): string {
  return `${hostname()}-${randomUUID().slice(0, 8)}`;
}

const processGeneratedInstanceId = createGeneratedInstanceId();

export function resolveGaiaRuntimeProfile(
  configService: ConfigService,
  generatedInstanceId: () => string = () => processGeneratedInstanceId,
): GaiaRuntimeProfile {
  const deploymentMode = configService.getString(
    "runtime.deploymentMode",
  ) as GaiaDeploymentMode;
  const processRole = configService.getString(
    "runtime.processRole",
  ) as GaiaProcessRole;
  const configuredInstanceId = configService.getOptionalString("runtime.instanceId")?.trim();
  const instanceId = configuredInstanceId || process.env.POD_UID?.trim() || generatedInstanceId();

  return Object.freeze({
    deploymentMode,
    processRole,
    instanceId,
    distributed: deploymentMode === "distributed",
    hostsApi: processRole === "combined" || processRole === "api",
    hostsWorkers: processRole === "combined" || processRole === "worker",
  });
}
