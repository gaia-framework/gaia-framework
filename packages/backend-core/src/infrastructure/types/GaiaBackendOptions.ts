import type { GaiaOpenApiOptions } from '../api/openapi/createGaiaOpenApiDocument.js';
import { McpServersConfig } from "../../core/domain/models/mcp/index.js";
import { ImageGenerationProvider } from "../../core/domain/ports/ai/images/ImageGenerationProvider.js";
import { LLMProvider } from "../../core/domain/ports/ai/llm/LLMProvider.js";
import { LLMProviderFactoryRegistration } from "../../core/domain/ports/ai/llm/LLMProviderFactory.js";
import { SpeechToTextProvider } from "../../core/domain/ports/speech/SpeechToTextProvider.js";
import { TextToSpeechProvider } from "../../core/domain/ports/speech/TextToSpeechProvider.js";
import { Tool } from "../../core/infrastructure/ai/tools/base/Tool.js";
import type { MusicGenerationProvider } from "../../main.js";
import { EmbeddingModelProvider, LoggerService, SpeechCloningProvider, ToolSpec, VideoGenerationProvider } from "../../main.js";
import express from "express";
import type { Server as HttpServer } from "node:http";
import type { Server as HttpsServer } from "node:https";
import { ConfigService } from "@gaia-framework/config";
import { DatabaseClient } from "../persistence/client/DatabaseClient.js";
import { ConnectedDeviceRuntime } from "../../shared/application/services/devices/ConnectedDeviceRuntimeCatalogService.js";
import { WorkerHostHandle } from "../../shared/runtime/workers/WorkerHostHandle.js";
import { GaiaPromptOverrides } from "../../core/domain/models/prompts/GaiaPromptTemplates.js";
import type { ConnectedDeviceMqttGatewayFactory } from "../../modules/devices/application/ports/services/ConnectedDeviceMqttGateway.js";
import type { MqttCredentialProvisionerFactory } from "../../modules/devices/application/ports/services/MqttCredentialProvisioner.js";
import type { RealtimeMediaProviderFactory, RealtimeMediaStagingStoreFactory } from "../../modules/realtime-media/application/ports/RealtimeMediaFactories.js";

/**
 * A valid tool for Gaia backend registration.
 * Can be either a class-based Tool (advanced) or a plain-object ToolSpec.
 */
export type GaiaTool = Tool | ToolSpec;

/**
 * Options for configuring the Gaia backend.
 */
export interface GaiaBackendOptions {
  /** Metadata shared with offline OpenAPI generation. Hosting still requires openapi.enabled. */
  openapi?: Pick<GaiaOpenApiOptions, 'info' | 'servers'>;
  /** Optional native media process. Omit for deployments using external voice workers or Realtime only. */
  voiceMedia?: { workerEntrypoint?: URL };
  /** Optional application-owned replacements for GAIA's bundled framework prompts. */
  promptOverrides?: GaiaPromptOverrides;
  /** Tools to register with the backend. */
  tools?: GaiaTool[];
  /** MCP server configuration. */
  mcpServers?: McpServersConfig;
  /** Additional LLM providers to register with the backend (in addition to the defaults). */
  llmProviders?: LLMProvider[];
  /** Approval-aware LLM provider factories instantiated after Core services are ready. */
  llmProviderFactories?: LLMProviderFactoryRegistration[];
  /** Additional embedding model providers to register with the backend (in addition to the defaults). */
  embeddingModelProviders?: EmbeddingModelProvider[];
  /** Additional video generation providers to register with the backend (in addition to the defaults). */
  videoGenerationProviders?: VideoGenerationProvider[];
  musicGenerationProviders?: MusicGenerationProvider[];
  /** Additional image generation providers to register with the backend (in addition to the defaults). */
  imageGenerationProviders?: ImageGenerationProvider[];
  /** Additional speech-to-text providers to register with the backend (in addition to the defaults). */
  speechToTextProviders?: SpeechToTextProvider[];
  /** Additional text-to-speech providers to register with the backend (in addition to the defaults). */
  textToSpeechProviders?: TextToSpeechProvider[];
  /** Additional speech cloning providers to register with the backend (in addition to the defaults). */
  speechCloningProviders?: SpeechCloningProvider[];
  /** Optional device runtime metadata used by enrollment clients. */
  deviceRuntimes?: ConnectedDeviceRuntime[];
  /** Optional MQTT connected-device transport extensions with scoped authority. */
  connectedDeviceTransports?: {
    mqtt?: {
      gatewayFactory?: ConnectedDeviceMqttGatewayFactory;
      credentialProvisionerFactory?: MqttCredentialProvisionerFactory;
    };
  };
  /** Optional realtime-media adapter replacements with scoped, validated configuration. */
  realtimeMedia?: {
    providerFactory?: RealtimeMediaProviderFactory;
    stagingStoreFactory?: RealtimeMediaStagingStoreFactory;
  };
}

/**
 * Context provided by the Gaia backend after initialization.
 */
export interface GaiaBackendContext {
  app: express.Express;
  loggerService: LoggerService;
  configService: ConfigService;
  databaseClient: DatabaseClient;
  workerHosts?: WorkerHostHandle[];
}

/**
 * Backend handle that owns lifecycle concerns for a backend instance.
 *
 * `context` is the passive runtime/service view.
 */
export interface GaiaBackendHandle {
  context: GaiaBackendContext;
  shutdown(): Promise<void>;
}

/**
 * Started/listening server handle layered on top of a prepared backend.
 */
export interface GaiaServerHandle {
  backend: GaiaBackendHandle;
  server: HttpServer | HttpsServer;
  shutdown(): Promise<void>;
}
