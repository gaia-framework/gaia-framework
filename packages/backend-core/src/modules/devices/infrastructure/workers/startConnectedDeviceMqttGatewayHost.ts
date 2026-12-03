import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import CoreTypes from "../../../../core/infrastructure/di/types.js";
import type { LoggerService } from "../../../../core/domain/ports/services/LoggerService.js";
import type { ConfigService } from "@gaia-framework/config";
import type { MetricsService } from "../../../../core/domain/ports/metrics/MetricsService.js";
import { getActiveContainer } from "../../../../infrastructure/runtime/runtimeContext.js";
import type { WorkerHostHandle } from "../../../../shared/runtime/workers/WorkerHostHandle.js";
import {
  ConnectedDeviceMqttGatewayFactoryRegistry,
  type ConnectedDeviceMqttGateway,
} from "../../application/ports/services/ConnectedDeviceMqttGateway.js";
import { MqttCredentialProvisionerRegistry } from "../../application/ports/services/MqttCredentialProvisioner.js";
import type { ConnectedDeviceMqttGatewayService } from "../../application/services/ConnectedDeviceMqttGatewayService.js";
import type { ConnectedDeviceAppService } from "../../application/services/ConnectedDeviceAppService.js";
import { DeviceTypes } from "../di/types.js";
import { MqttConnectedDeviceGatewayHost } from "../services/MqttConnectedDeviceGatewayHost.js";
import { AzureEventGridMqttGateway } from "../services/AzureEventGridMqttGateway.js";
import { createAzureEventGridTokenCredential } from "../services/createAzureEventGridTokenCredential.js";

export interface ConnectedDeviceMqttGatewayHostDependencies {
  getConfigService(): ConfigService;
  getLoggerService(): LoggerService;
  getGatewayService(): ConnectedDeviceMqttGatewayService;
  getDeviceAppService(): ConnectedDeviceAppService;
  getFactoryRegistry(): ConnectedDeviceMqttGatewayFactoryRegistry;
  getCredentialProvisionerRegistry(): MqttCredentialProvisionerRegistry;
  getMetricsService?(): MetricsService;
}

const defaultDependencies: ConnectedDeviceMqttGatewayHostDependencies = {
  getConfigService: () => getActiveContainer().get<ConfigService>(CoreTypes.ConfigService),
  getLoggerService: () => getActiveContainer().get<LoggerService>(CoreTypes.LoggerService),
  getGatewayService: () => getActiveContainer().get<ConnectedDeviceMqttGatewayService>(DeviceTypes.ConnectedDeviceMqttGatewayService),
  getDeviceAppService: () => getActiveContainer().get<ConnectedDeviceAppService>(DeviceTypes.ConnectedDeviceAppService),
  getFactoryRegistry: () => getActiveContainer().get<ConnectedDeviceMqttGatewayFactoryRegistry>(DeviceTypes.ConnectedDeviceMqttGatewayFactoryRegistry),
  getCredentialProvisionerRegistry: () => getActiveContainer().get<MqttCredentialProvisionerRegistry>(DeviceTypes.MqttCredentialProvisionerRegistry),
  getMetricsService: () => getActiveContainer().get<MetricsService>(CoreTypes.MetricsService),
};

export function buildConnectedDeviceMqttGatewayClientId(
  clientIdPrefix: string,
  instanceId: string,
  processId = process.pid,
): string {
  return `${clientIdPrefix}-${instanceId}-${processId}`;
}

export function createConnectedDeviceMqttGatewayHostStarter(
  dependencies: ConnectedDeviceMqttGatewayHostDependencies = defaultDependencies,
  retryDelayMs = 5_000,
): () => Promise<WorkerHostHandle | null> {
  return async function startConnectedDeviceMqttGatewayHost(): Promise<WorkerHostHandle | null> {
    const config = dependencies.getConfigService();
    if (!(config.getOptionalBoolean("connectedDevices.mqtt.enabled") ?? false)) return null;

    const logger = dependencies.getLoggerService();
    const gatewayService = dependencies.getGatewayService();
    const clientIdPrefix = config.getString("connectedDevices.mqtt.gateway.clientId");
    const username = config.getString("connectedDevices.mqtt.gateway.username");
    const password = config.getString("connectedDevices.mqtt.gateway.password");
    const gatewayClientId = buildConnectedDeviceMqttGatewayClientId(
      clientIdPrefix,
      randomUUID().slice(0, 8),
    );
    const configuration = {
      internalBrokerUrl: config.getString("connectedDevices.mqtt.provider") === "azure_event_grid"
        ? config.getString("connectedDevices.mqtt.azureEventGrid.endpoint")
        : config.getString("connectedDevices.mqtt.internalBrokerUrl"),
      topicRoot: config.getString("connectedDevices.mqtt.topicRoot"),
      subscriptionGroup: config.getString("connectedDevices.mqtt.gateway.subscriptionGroup"),
      keepAliveSeconds: config.getNumber("connectedDevices.mqtt.keepAliveSeconds"),
      sessionExpirySeconds: config.getNumber("connectedDevices.mqtt.sessionExpirySeconds"),
      maximumPacketBytes: config.getNumber("connectedDevices.mqtt.maximumPacketBytes"),
      artifactChunkBytes: config.getNumber("connectedDevices.artifacts.chunkBytes"),
    } as const;
    const factory = dependencies.getFactoryRegistry().get();
    const ca = config.getOptionalString("connectedDevices.mqtt.tlsCaPath")
      ? readFileSync(config.getString("connectedDevices.mqtt.tlsCaPath"), "utf8")
      : undefined;
    let stopped = false;
    let gateway: ConnectedDeviceMqttGateway | undefined;
    let retryTimer: NodeJS.Timeout | undefined;
    let attemptPromise: Promise<void> | undefined;

    const createGateway = async (): Promise<ConnectedDeviceMqttGateway> => factory
      ? factory({ configuration, gateway: gatewayService })
      : config.getString("connectedDevices.mqtt.provider") === "azure_event_grid"
        ? new AzureEventGridMqttGateway({
          brokerUrl: configuration.internalBrokerUrl,
          topicRoot: configuration.topicRoot,
          subscriptionGroup: configuration.subscriptionGroup,
          clientId: gatewayClientId,
          keepAliveSeconds: configuration.keepAliveSeconds,
          sessionExpirySeconds: configuration.sessionExpirySeconds,
          maximumPacketBytes: configuration.maximumPacketBytes,
          artifactChunkBytes: configuration.artifactChunkBytes,
          credential: createAzureEventGridTokenCredential(
            config.getOptionalString("connectedDevices.mqtt.azureEventGrid.gatewayManagedIdentityClientId") || undefined,
          ),
          services: gatewayService,
          logger,
          metrics: dependencies.getMetricsService?.(),
        })
        : new MqttConnectedDeviceGatewayHost({
          brokerUrl: configuration.internalBrokerUrl,
          topicRoot: configuration.topicRoot,
          subscriptionGroup: configuration.subscriptionGroup,
          clientId: gatewayClientId,
          username,
          password,
          keepAliveSeconds: configuration.keepAliveSeconds,
          sessionExpirySeconds: configuration.sessionExpirySeconds,
          maximumPacketBytes: configuration.maximumPacketBytes,
          artifactChunkBytes: configuration.artifactChunkBytes,
          ...(ca ? { ca } : {}),
          services: gatewayService,
          logger,
          metrics: dependencies.getMetricsService?.(),
        });

    const scheduleAttempt = (delayMs: number): void => {
      if (stopped || retryTimer) return;
      retryTimer = setTimeout(() => {
        retryTimer = undefined;
        attemptPromise = attempt().finally(() => { attemptPromise = undefined; });
      }, delayMs);
      retryTimer.unref?.();
    };

    const attempt = async (): Promise<void> => {
      let candidate: ConnectedDeviceMqttGateway | undefined;
      try {
        await dependencies.getCredentialProvisionerRegistry().getRequired().prepareGateway({
          clientIdPrefix,
          subscriptionGroup: configuration.subscriptionGroup,
          username,
          password,
        });
        for (let batch = 0; batch < 10; batch += 1) {
          const reconciled = await dependencies.getDeviceAppService().reconcileMqttBrokerCredentials(100);
          if (reconciled < 100) break;
        }
        if (stopped) return;
        candidate = await createGateway();
        await candidate.start();
        if (stopped) {
          await candidate.stop();
          return;
        }
        gateway = candidate;
        logger.info("[ConnectedDevices] MQTT gateway started", {
          provider: config.getString("connectedDevices.mqtt.provider"),
          topicRoot: configuration.topicRoot,
        });
      } catch (error) {
        if (candidate) await candidate.stop().catch(() => undefined);
        if (stopped) return;
        logger.warn("[ConnectedDevices] MQTT gateway is unavailable; retrying independently", {
          category: "mqtt_gateway_unavailable",
          reason: error instanceof Error ? error.name : "UnknownError",
        });
        scheduleAttempt(retryDelayMs);
      }
    };

    scheduleAttempt(0);
    return {
      async stop() {
        stopped = true;
        if (retryTimer) clearTimeout(retryTimer);
        retryTimer = undefined;
        await attemptPromise;
        await gateway?.stop();
        logger.info("[ConnectedDevices] MQTT gateway stopped");
      },
    };
  };
}

export const startConnectedDeviceMqttGatewayHost = createConnectedDeviceMqttGatewayHostStarter();
