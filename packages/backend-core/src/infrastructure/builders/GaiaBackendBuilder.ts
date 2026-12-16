import { McpServersConfig } from "../../core/domain/models/mcp/index.js";
import { LLMProvider } from "../../core/domain/ports/ai/llm/LLMProvider.js";
import { LLMProviderFactoryRegistration } from "../../core/domain/ports/ai/llm/LLMProviderFactory.js";
import type { MusicGenerationProvider } from "../../main.js";
import { EmbeddingModelProvider, GaiaBackendOptions, GaiaTool, LoggerService, Plugin, VideoGenerationProvider } from "../../main.js";
import { prepareGaiaBackendHandle } from "../bootstrap/bootstrapGaiaBackend.js";
import { startGaiaServer } from "../bootstrap/gaiaBackendLifecycle.js";
import express from "express";
import { createErrorHandler } from "../../core/infrastructure/api/v1/middleware/errorMiddleware.js";
import { ImageGenerationProvider } from "../../core/domain/ports/services/index.js";
import { SpeechToTextProvider } from "../../core/domain/ports/speech/SpeechToTextProvider.js";
import { SpeechCloningProvider, TextToSpeechProvider } from "../../core/domain/ports/speech/index.js";
import { Services } from "../../services.js";
import { DatabaseClient } from "../persistence/client/DatabaseClient.js";
import { GaiaBackendHandle, GaiaServerHandle } from "../types/GaiaBackendOptions.js";
import { ConnectedDeviceRuntime } from "../../shared/application/services/devices/ConnectedDeviceRuntimeCatalogService.js";
import { WorkerHostHandle } from "../../shared/runtime/workers/WorkerHostHandle.js";
import { GaiaPromptOverrides } from "../../core/domain/models/prompts/GaiaPromptTemplates.js";
import type { HttpRouterDocumentation } from '../../shared/http/openapi/HttpApiContract.js';
import { registerOpenApiExtension } from '../api/openapi/OpenApiDocumentation.js';

/**
 * Builder for configuring and starting a Gaia backend instance.
 */
export class GaiaBackendBuilder {
  private openapi: GaiaBackendOptions['openapi'];
  private voiceMedia?: GaiaBackendOptions['voiceMedia'];
  private promptOverrides?: GaiaPromptOverrides;
  private tools: GaiaTool[] = [];
  private mcpServers?: McpServersConfig;
  private llmProviders: LLMProvider[] = [];
  private llmProviderFactories: LLMProviderFactoryRegistration[] = [];
  private embeddingModelProviders: EmbeddingModelProvider[] = [];
  private videoGenerationProviders: VideoGenerationProvider[] = [];
  private musicGenerationProviders: MusicGenerationProvider[] = [];
  private imageGenerationProviders: ImageGenerationProvider[] = [];
  private speechToTextProviders: SpeechToTextProvider[] = [];
  private textToSpeechProviders: TextToSpeechProvider[] = [];
  private speechCloningProviders: SpeechCloningProvider[] = [];
  private deviceRuntimes: ConnectedDeviceRuntime[] = [];
  private app?: express.Express;
  private loggerService?: LoggerService;
  private apiBasePath?: string;
  private databaseClient?: DatabaseClient;
  private workerHosts: WorkerHostHandle[] = [];
  private preparedBackend?: GaiaBackendHandle;
  private serverHandle?: GaiaServerHandle;

  private prepared = false;
  private started = false;
  private errorHandlerRegistered = false;
  private pendingMounts: Array<(app: express.Express) => void> = [];

  private readonly registeredRoutes = new Set<string>();
  private readonly registeredPluginNames = new Set<string>();
  private readonly registeredLlmProviderIds = new Set<string>();
  private readonly registeredEmbeddingModelProviderIds = new Set<string>();
  private readonly registeredVideoGenerationProviderIds = new Set<string>();
  private readonly registeredImageGenerationProviderIds = new Set<string>();
  private readonly registeredSpeechToTextProviderIds = new Set<string>();
  private readonly registeredTextToSpeechProviderIds = new Set<string>();
  private readonly registeredSpeechCloningProviderIds = new Set<string>();
  private readonly registeredDeviceRuntimeNames = new Set<string>();

  private ensureLlmProviderIdAvailable(id: string) {
    if (this.registeredLlmProviderIds.has(id)) {
      throw new Error(`LLMProvider conflict: A provider with id "${id}" is already registered.`);
    }
  }

  private validateLlmProviderFactoryId(id: string) {
    if (!/^[a-z][a-z0-9-]{0,62}$/.test(id)) {
      throw new Error(`Invalid approval-aware LLM provider id "${id}".`);
    }
  }

  private registerExistingLlmProviders(
    providers: readonly LLMProvider[],
    factories: readonly LLMProviderFactoryRegistration[],
  ) {
    this.registeredLlmProviderIds.clear();

    for (const provider of providers) {
      this.ensureLlmProviderIdAvailable(provider.id);
      this.registeredLlmProviderIds.add(provider.id);
    }
    for (const factory of factories) {
      this.validateLlmProviderFactoryId(factory.id);
      this.ensureLlmProviderIdAvailable(factory.id);
      this.registeredLlmProviderIds.add(factory.id);
    }
  }

  private registerExistingDeviceRuntimes(runtimes: ConnectedDeviceRuntime[]) {
    this.registeredDeviceRuntimeNames.clear();

    for (const runtime of runtimes) {
      this.ensureDeviceRuntimeNameAvailable(runtime.name);
      this.registeredDeviceRuntimeNames.add(runtime.name);
    }
  }

  private ensureDeviceRuntimeNameAvailable(name: string) {
    if (this.registeredDeviceRuntimeNames.has(name)) {
      throw new Error(`Device runtime conflict: A runtime named "${name}" is already registered.`);
    }
  }

  private normalizeApiBasePath(apiBasePath: string): string {
    const withLeadingSlash = apiBasePath.startsWith("/") ? apiBasePath : `/${apiBasePath}`;

    if (withLeadingSlash.length > 1 && withLeadingSlash.endsWith("/")) {
      return withLeadingSlash.slice(0, -1);
    }

    return withLeadingSlash;
  }

  private getPreparedApiBasePath(): string {
    if (!this.apiBasePath) {
      throw new Error("Backend is not prepared. Call backend.start(), or call backend.prepare() first for advanced prepared-app access.");
    }

    return this.apiBasePath;
  }

  private normalizeRouterSubPath(subPath: string): string {
    const withLeadingSlash = subPath.startsWith("/") ? subPath : `/${subPath}`;

    if (withLeadingSlash === "/")
      return "";

    if (withLeadingSlash.endsWith("/")) {
      return withLeadingSlash.slice(0, -1);
    }

    return withLeadingSlash;
  }

  private computeRouterMountPath(apiBasePath: string, normalizedSubPath: string): string {
    if (!normalizedSubPath)
      return apiBasePath;
    if (apiBasePath === "/")
      return normalizedSubPath;

    return `${apiBasePath}${normalizedSubPath}`;
  }

  protected createBuilderErrorHandler() {
    return createErrorHandler(this.loggerService!);
  }

  protected async startPreparedBackendServer(): Promise<GaiaServerHandle> {
    this.serverHandle = await startGaiaServer(this.preparedBackend!, {
      registerProcessHandlers: false,
      errorHandler: false,
    });

    return this.serverHandle;
  }

  constructor(
    options?: GaiaBackendOptions,
    private readonly _prepareBackendHandle: (options?: GaiaBackendOptions) => Promise<GaiaBackendHandle> = prepareGaiaBackendHandle
  ) {
    if (options) {
      this.openapi = options.openapi;
      this.voiceMedia = options.voiceMedia;
      this.promptOverrides = options.promptOverrides;
      this.tools = options.tools || [];
      this.mcpServers = options.mcpServers;
      this.llmProviders = options.llmProviders || [];
      this.llmProviderFactories = options.llmProviderFactories || [];
      this.registerExistingLlmProviders(this.llmProviders, this.llmProviderFactories);
      this.embeddingModelProviders = options.embeddingModelProviders || [];
      this.videoGenerationProviders = options.videoGenerationProviders || [];
      this.musicGenerationProviders = options.musicGenerationProviders || [];
      this.imageGenerationProviders = options.imageGenerationProviders || [];
      this.speechToTextProviders = options.speechToTextProviders || [];
      this.textToSpeechProviders = options.textToSpeechProviders || [];
      this.speechCloningProviders = options.speechCloningProviders || [];
      this.deviceRuntimes = options.deviceRuntimes || [];
      this.registerExistingDeviceRuntimes(this.deviceRuntimes);
    }
  }

  /**
   * Allows custom configuration of the backend builder via a callback.
   *
   * The provided function receives the current builder instance, enabling
   * grouped configuration or additional setup while preserving method chaining.
   *
   * @param fn - A callback that receives the current backend builder instance.
   * @returns The current instance for chaining.
   */
  configure(fn: (backend: this) => void): this {
    fn(this);

    return this;
  }

  /**
   * Configures custom routers for the backend.
   *
   * This is a semantic convenience wrapper around `configure()`, intended
   * specifically for router registration logic.
   *
   * @param fn - A callback that receives the backend builder and registers routers.
   * @returns The current instance for chaining.
   */
  configureRouters(fn: (backend: this) => void): this {
    return this.configure(fn);
  }

  /**
   * Registers a single external tool with the Gaia backend.
   *
   * The tool will be bound and made available to the backend during
   * the preparation phase, before the server is started.
   *
   * @param tool - The tool definition to register.
   * @returns The current instance for method chaining.
   */
  addTool(tool: GaiaTool) {
    this.tools.push(tool);

    return this;
  }

  /**
   * Registers multiple external tools with the Gaia backend.
   *
   * All provided tools will be bound and made available during
   * backend preparation, prior to server startup.
   *
   * @param tools - An array of tool definitions to register.
   * @returns The current instance for method chaining.
   */
  addTools(tools: GaiaTool[]) {
    this.tools.push(...tools);

    return this;
  }

  /**
   * Registers MCP server configuration for the Gaia backend.
   *
   * If no configuration is provided, this method is a no-op.
   * MCP servers will be connected during backend preparation
   * when MCP is enabled.
   *
   * @param mcpServers - Optional MCP server configuration.
   * @returns The current instance for method chaining.
   */
  addMcpServers(mcpServers?: McpServersConfig) {
    if (!mcpServers)
      return this;

    this.mcpServers = mcpServers;

    return this;
  }

  /**
   * Replaces one or both bundled framework prompts for this backend instance.
   * Prompt values are validated during backend preparation.
   */
  setPromptOverrides(promptOverrides: GaiaPromptOverrides) {
    if (this.prepared) {
      throw new Error("GAIA prompt overrides cannot be changed after the backend has been prepared.");
    }

    this.promptOverrides = promptOverrides;

    return this;
  }

  /**
   * Sets the backend options for the Gaia backend builder.
   *
   * Updates the builder's configuration with the provided options, overwriting
   * the corresponding internal values for tools, MCP servers, and LLM providers.
   * Only the options that are defined in the input will be applied.
   *
   * @param options - The configuration options to set.
   * @returns The current instance of the builder for method chaining.
   */
  setOptions(options: GaiaBackendOptions) {
    if (options.openapi)
      this.openapi = options.openapi;

    if (options.voiceMedia)
      this.voiceMedia = options.voiceMedia;

    if (options.promptOverrides) {
      this.setPromptOverrides(options.promptOverrides);
    }
    if (options.tools) {
      this.tools = options.tools;
    }
    if (options.mcpServers) {
      this.mcpServers = options.mcpServers;
    }
    if (options.llmProviders) {
      this.llmProviders = options.llmProviders;
    }
    if (options.llmProviderFactories) {
      this.llmProviderFactories = options.llmProviderFactories;
    }
    if (options.llmProviders || options.llmProviderFactories) {
      this.registerExistingLlmProviders(this.llmProviders, this.llmProviderFactories);
    }
    if (options.embeddingModelProviders) {
      this.embeddingModelProviders = options.embeddingModelProviders;
    }
    if (options.musicGenerationProviders) {
      this.musicGenerationProviders = options.musicGenerationProviders;
    }

    if (options.videoGenerationProviders) {
      this.videoGenerationProviders = options.videoGenerationProviders;
    }
    if (options.imageGenerationProviders) {
      this.imageGenerationProviders = options.imageGenerationProviders;
    }
    if (options.speechToTextProviders) {
      this.speechToTextProviders = options.speechToTextProviders;
    }
    if (options.textToSpeechProviders) {
      this.textToSpeechProviders = options.textToSpeechProviders;
    }
    if (options.speechCloningProviders) {
      this.speechCloningProviders = options.speechCloningProviders;
    }
    if (options.deviceRuntimes) {
      this.deviceRuntimes = options.deviceRuntimes;
      this.registerExistingDeviceRuntimes(this.deviceRuntimes);
    }

    return this;
  }

  /**
   * Registers metadata for a device-side device runtime used by enrollment clients.
   *
   * Backend-core does not execute these runtimes; consuming apps declare them so
   * React/desktop clients can generate the matching `gaia-device --runtime` command.
   */
  addDeviceRuntime(runtime: ConnectedDeviceRuntime) {
    this.ensureDeviceRuntimeNameAvailable(runtime.name);
    this.registeredDeviceRuntimeNames.add(runtime.name);
    this.deviceRuntimes.push(runtime);

    return this;
  }

  /**
   * Registers multiple device runtime metadata entries.
   */
  addDeviceRuntimes(runtimes: ConnectedDeviceRuntime[]) {
    for (const runtime of runtimes) {
      this.addDeviceRuntime(runtime);
    }

    return this;
  }

  /**
   * Adds a new LLM (Large Language Model) provider to the list of available providers.
   *
   * @param provider - The LLMProvider instance to add.
   * @returns The current instance of GaiaBackendBuilder for method chaining.
   */
  addLLMProvider(provider: LLMProvider) {
    this.ensureLlmProviderIdAvailable(provider.id);
    this.registeredLlmProviderIds.add(provider.id);
    this.llmProviders.push(provider);

    return this;
  }

  /**
   * Adds one or more LLM (Large Language Model) providers to list of available providers.
   *
   * @param providers - An array of `LLMProvider` instances to be added.
   * @returns The current instance of `GaiaBackendBuilder` for method chaining.
   */
  addLLMProviders(providers: LLMProvider[]) {
    for (const provider of providers) {
      this.addLLMProvider(provider);
    }

    return this;
  }

  /** Registers an approval-aware provider factory with a provider-scoped tool runtime. */
  addLLMProviderFactory<TContinuation>(
    registration: LLMProviderFactoryRegistration<TContinuation>,
  ) {
    this.validateLlmProviderFactoryId(registration.id);
    this.ensureLlmProviderIdAvailable(registration.id);
    this.registeredLlmProviderIds.add(registration.id);
    this.llmProviderFactories.push(registration as unknown as LLMProviderFactoryRegistration);

    return this;
  }

  addLLMProviderFactories(registrations: LLMProviderFactoryRegistration[]) {
    for (const registration of registrations)
      this.addLLMProviderFactory(registration);

    return this;
  }

  /**
 * Adds an embedding model provider to the builder.
 *
 * @param provider - The embedding model provider to add.
 * @returns The current instance of the builder for method chaining.
 */
  addEmbeddingModelProvider(provider: EmbeddingModelProvider) {
    if (this.registeredEmbeddingModelProviderIds.has(provider.id)) {
      throw new Error(`EmbeddingModelProvider conflict: A provider with id "${provider.id}" is already registered.`);
    }

    this.registeredEmbeddingModelProviderIds.add(provider.id);
    this.embeddingModelProviders.push(provider);

    return this;
  }

  /**
   * Adds one or more embedding model providers to the builder.
   *
   * @param providers - An array of `EmbeddingModelProvider` instances to be added.
   * @returns The current instance of `GaiaBackendBuilder` for method chaining.
   */
  addEmbeddingModelProviders(providers: EmbeddingModelProvider[]) {
    for (const provider of providers) {
      this.addEmbeddingModelProvider(provider);
    }

    return this;
  }

  addMusicGenerationProvider(provider: MusicGenerationProvider) {
    if (this.musicGenerationProviders.some(item => item.id === provider.id)) {
      throw new Error(`Duplicate music provider: ${provider.id}`);
    }
    this.musicGenerationProviders.push(provider);
    return this;
  }

  addMusicGenerationProviders(providers: MusicGenerationProvider[]) {
    for (const provider of providers) this.addMusicGenerationProvider(provider);
    return this;
  }

  /**
  * Adds a video generation provider to the list of available providers.
  *
  * @param provider - The video generation provider to add.
  * @returns The current instance of `GaiaBackendBuilder` for method chaining.
  */
  addVideoGenerationProvider(provider: VideoGenerationProvider) {
    if (this.registeredVideoGenerationProviderIds.has(provider.id)) {
      throw new Error(`VideoGenerationProvider conflict: A provider with id "${provider.id}" is already registered.`);
    }

    this.registeredVideoGenerationProviderIds.add(provider.id);
    this.videoGenerationProviders.push(provider);

    return this;
  }

  /**
   * Adds one or more video generation providers to the builder.
   *
   * @param providers - An array of `VideoGenerationProvider` instances to be added.
   * @returns The current instance of `GaiaBackendBuilder` for method chaining.
   */
  addVideoGenerationProviders(providers: VideoGenerationProvider[]) {
    for (const provider of providers) {
      this.addVideoGenerationProvider(provider);
    }

    return this;
  }

  /**
   * Adds an image generation provider to the list of available providers.
   *
   * @param provider - The image generation provider to add.
   * @returns The current instance of the builder for method chaining.
   */
  addImageGenerationProvider(provider: ImageGenerationProvider) {
    if (this.registeredImageGenerationProviderIds.has(provider.id)) {
      throw new Error(`ImageGenerationProvider conflict: A provider with id "${provider.id}" is already registered.`);
    }

    this.registeredImageGenerationProviderIds.add(provider.id);
    this.imageGenerationProviders.push(provider);

    return this;
  }

  /**
   * Adds one or more image generation providers to the builder.
   *
   * @param providers - An array of `ImageGenerationProvider` instances to be added.
   * @returns The current instance of the builder for method chaining.
   */
  addImageGenerationProviders(providers: ImageGenerationProvider[]) {
    for (const provider of providers) {
      this.addImageGenerationProvider(provider);
    }

    return this;
  }

  /**
  * Adds a speech-to-text provider to the list of available providers.
  *
  * @param provider - The speech-to-text provider to add.
  * @returns The current instance of the builder for method chaining.
  */
  addSpeechToTextProvider(provider: SpeechToTextProvider) {
    if (this.registeredSpeechToTextProviderIds.has(provider.id)) {
      throw new Error(`SpeechToTextProvider conflict: A provider with id "${provider.id}" is already registered.`);
    }

    this.registeredSpeechToTextProviderIds.add(provider.id);
    this.speechToTextProviders.push(provider);

    return this;
  }

  /**
   * Adds one or more speech-to-text providers to the builder.
   *
   * @param providers - An array of `SpeechToTextProvider` instances to be added.
   * @returns The current instance of `GaiaBackendBuilder` for method chaining.
   */
  addSpeechToTextProviders(providers: SpeechToTextProvider[]) {
    for (const provider of providers) {
      this.addSpeechToTextProvider(provider);
    }

    return this;
  }

  /**
   * Adds a text-to-speech provider to the list of available providers.
   *
   * @param provider - The text-to-speech provider to add.
   * @returns The current instance of the builder for method chaining.
   */
  addTextToSpeechProvider(provider: TextToSpeechProvider) {
    if (this.registeredTextToSpeechProviderIds.has(provider.id)) {
      throw new Error(`TextToSpeechProvider conflict: A provider with id "${provider.id}" is already registered.`);
    }

    this.registeredTextToSpeechProviderIds.add(provider.id);
    this.textToSpeechProviders.push(provider);

    return this;
  }

  /**
   * Adds one or more text-to-speech providers to the builder.
   *
   * @param providers - An array of `TextToSpeechProvider` instances to be added.
   * @returns The current instance of `GaiaBackendBuilder` for method chaining.
   */
  addTextToSpeechProviders(providers: TextToSpeechProvider[]) {
    for (const provider of providers) {
      this.addTextToSpeechProvider(provider);
    }

    return this;
  }

  /**
   * Adds a speech cloning provider to the list of available providers.
   *
   * @param provider - The speech cloning provider to add.
   * @returns The current instance of the builder for method chaining.
   */
  addSpeechCloningProvider(provider: SpeechCloningProvider) {
    if (this.registeredSpeechCloningProviderIds.has(provider.id)) {
      throw new Error(`SpeechCloningProvider conflict: A provider with id "${provider.id}" is already registered.`);
    }

    this.registeredSpeechCloningProviderIds.add(provider.id);
    this.speechCloningProviders.push(provider);

    return this;
  }

  /**
   * Adds one or more speech cloning providers to the builder.
   *
   * @param providers - An array of `SpeechCloningProvider` instances to be added.
   * @returns The current instance of `GaiaBackendBuilder` for method chaining.
   */
  addSpeechCloningProviders(providers: SpeechCloningProvider[]) {
    for (const provider of providers) {
      this.addSpeechCloningProvider(provider);
    }

    return this;
  }

  /**
   * Registers an Express router at the default API base path.
   *
   * The router will be mounted at the base path defined by the configuration.
   * If the backend has not yet been prepared, the router will be queued and mounted after initialization.
   *
   * @param router - The Express router to register.
   * @returns The current instance for method chaining.
   */
  registerRouter(router: express.Router, documentation?: HttpRouterDocumentation): this;

  /**
   * Registers an Express router at a specific sub-path under the API base path.
   *
   * The router will be mounted at the path composed of the API base path and the provided sub-path.
   * If the backend has not yet been prepared, the router will be queued and mounted after initialization.
   *
   * @param path - The sub-path under the API base path where the router should be mounted.
   * @param router - The Express router to register.
   * @returns The current instance for method chaining.
   */
  registerRouter(path: string, router: express.Router, documentation?: HttpRouterDocumentation): this;

  registerRouter(pathOrRouter: string | express.Router, routerOrDocumentation?: express.Router | HttpRouterDocumentation, documentation?: HttpRouterDocumentation) {
    const maybeRouter = typeof routerOrDocumentation === 'function' ? routerOrDocumentation : undefined;

    if (typeof pathOrRouter === "string" && maybeRouter) {
      const normalized = this.normalizeRouterSubPath(pathOrRouter);
      const routeKey = normalized ? `__sub__:${normalized}` : "__base__";

      if (this.registeredRoutes.has(routeKey)) {
        if (!normalized) {
          throw new Error("Route conflict: The base router is already registered.");
        }

        throw new Error(`Route conflict: The sub-path "${normalized}" is already registered.`);
      }

      this.mountRouterOrQueue(routeKey, app => {
        const apiBasePath = this.getPreparedApiBasePath();
        const fullPath = this.computeRouterMountPath(apiBasePath, normalized);

        if (documentation) {
          registerOpenApiExtension(app, { id: documentation.openapi.router, mountPath: normalized, contract: documentation.openapi });
        }

        app.use(fullPath, maybeRouter);
      });

      return this;
    }

    if (pathOrRouter && typeof pathOrRouter !== "string") {
      const baseKey = "__base__";

      if (this.registeredRoutes.has(baseKey)) {
        throw new Error("Route conflict: The base router is already registered.");
      }

      this.mountRouterOrQueue(baseKey, app => {
        const apiBasePath = this.getPreparedApiBasePath();
        const baseDocumentation = routerOrDocumentation as HttpRouterDocumentation | undefined;

        if (baseDocumentation?.openapi) {
          registerOpenApiExtension(app, { id: baseDocumentation.openapi.router, mountPath: '/', contract: baseDocumentation.openapi });
        }

        app.use(apiBasePath, pathOrRouter);
      });

      return this;
    }

    throw new Error("Invalid arguments to registerRouter");
  }

  /**
   * Registers a plugin with the GaiaBackendBuilder.
   *
   * This method accepts either a plugin function or an object with a `register` method.
   * The plugin is invoked with the current builder instance and the provided services.
   *
   * @param plugin - The plugin to register. Can be a function or an object with a `register` method.
   * @param services - The services to be passed to the plugin during registration.
   * @returns The current instance of `GaiaBackendBuilder` for method chaining.
   */
  registerPlugin(
    plugin: Plugin,
    services: Services
  ): GaiaBackendBuilder {
    if (typeof plugin === "function") {
      plugin(this, services);
    } else if (plugin && typeof plugin.register === "function") {
      if (plugin.name) {
        if (this.registeredPluginNames.has(plugin.name)) {
          throw new Error(`Plugin name conflict: A plugin named "${plugin.name}" is already registered.`);
        }

        this.registeredPluginNames.add(plugin.name);
      }

      plugin.register(this, services);
    }

    return this;
  }

  /**
   * Registers multiple plugins with the GaiaBackendBuilder.
   *
   * @param plugins - An array of plugin functions. Each function receives the builder instance and the services object, and is responsible for registering itself.
   * @param services - The services object to be passed to each plugin during registration.
   * @returns The current instance of GaiaBackendBuilder for method chaining.
   */
  registerPlugins(
    plugins: Plugin[],
    services: Services
  ): GaiaBackendBuilder {
    for (const plugin of plugins) {
      this.registerPlugin(plugin, services);
    }

    return this;
  }

  /**
   * Prepares the backend by initializing all configured services and dependencies,
   * such as database connections, external providers, and middleware.
   * Does not start the server. This method is idempotent and has no effect if called multiple times.
    * Most consumers should call `start()` directly and let the builder prepare the backend automatically.
   *
   * @returns A promise resolving to the current builder instance.
   */
  async prepare(): Promise<this> {
    if (this.prepared)
      return this;

    const preparedBackend =
      await this._prepareBackendHandle({
        openapi: this.openapi,
        voiceMedia: this.voiceMedia,
        promptOverrides: this.promptOverrides,
        tools: this.tools,
        mcpServers: this.mcpServers,
        llmProviders: this.llmProviders,
        llmProviderFactories: this.llmProviderFactories,
        embeddingModelProviders: this.embeddingModelProviders,
        videoGenerationProviders: this.videoGenerationProviders,
        musicGenerationProviders: this.musicGenerationProviders,
        imageGenerationProviders: this.imageGenerationProviders,
        speechToTextProviders: this.speechToTextProviders,
        textToSpeechProviders: this.textToSpeechProviders,
        speechCloningProviders: this.speechCloningProviders,
        deviceRuntimes: this.deviceRuntimes,
      });
    this.preparedBackend = preparedBackend;
    const { app, loggerService, configService, databaseClient, workerHosts } = preparedBackend.context;

    this.app = app;
    this.loggerService = loggerService;
    this.apiBasePath = this.normalizeApiBasePath(configService.getString("apiBasePath"));
    this.databaseClient = databaseClient;
    this.workerHosts = workerHosts ?? [];

    // Flush queued routers/middleware. Preparation has already started runtime resources.
    try {
      for (const mount of this.pendingMounts)
        mount(this.app);
    } catch (error) {
      this.preparedBackend = undefined;
      this.app = undefined;
      this.loggerService = undefined;
      this.apiBasePath = undefined;
      this.databaseClient = undefined;
      this.workerHosts = [];

      try {
        await preparedBackend.shutdown();
      } catch {
        // Preserve the mounting error so callers can correct the rejected registration.
      }

      throw error;
    }

    this.pendingMounts = [];

    this.prepared = true;

    return this;
  }

  /**
   * Starts the GAIA backend server.
   *
   * Ensures the backend is fully prepared before accepting incoming requests.
   * If the backend has not yet been prepared, this method will invoke {@link prepare} automatically.
   *
   * Throws an error if the server has already been started.
   *
   * @returns A promise that resolves once the server has started.
   * @throws Error if the backend has already been started.
   */
  async start() {
    if (this.started) {
      throw new Error("Gaia backend has already been started.");
    }

    if (!this.prepared) {
      await this.prepare();
    }

    if (!this.errorHandlerRegistered) {
      this.app!.use(this.createBuilderErrorHandler());
      this.errorHandlerRegistered = true;
    }

    this.started = true;
    const serverHandle = await this.startPreparedBackendServer();

    return serverHandle.server;
  }

  async shutdown(): Promise<void> {
    if (this.serverHandle) {
      await this.serverHandle.shutdown();

      return;
    }

    if (this.preparedBackend) {
      await this.preparedBackend.shutdown();
    }
  }

  /**
   * Returns the underlying Express application instance.
   *
   * @throws Error if the application has not been initialized. Call {@link prepare} first.
   * @returns The Express app instance.
   */
  getApp() {
    if (!this.app)
      throw new Error("App not initialized. Call backend.start(), or call backend.prepare() first for prepared-app access.");

    return this.app;
  }

  private mountOrQueue(mounter: (app: express.Express) => void) {
    if (this.app)
      mounter(this.app);
    else
      this.pendingMounts.push(mounter);
  }

  private mountRouterOrQueue(routeKey: string, mounter: (app: express.Express) => void) {
    this.registeredRoutes.add(routeKey);
    const mount = (app: express.Express) => {
      try {
        mounter(app);
      } catch (error) {
        this.registeredRoutes.delete(routeKey);
        this.pendingMounts = this.pendingMounts.filter(pending => pending !== mount);
        throw error;
      }
    };
    this.mountOrQueue(mount);
  }
}

/**
 * Creates a new instance of `GaiaBackendBuilder` with the provided options.
 *
 * @param options - Optional configuration options for the Gaia backend.
 * @returns A new `GaiaBackendBuilder` instance.
 */
export function createGaiaBackend(options?: GaiaBackendOptions): GaiaBackendBuilder {
  return new GaiaBackendBuilder(options);
}
