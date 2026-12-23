import { BrowserRealtimeClient } from "./clients/BrowserRealtimeClient";
import { BrowserTransport } from "./transport/BrowserTransport";
import {
  AuthClient,
  AssistantsClient,
  ConversationsClient,
  EmbeddingsClient,
  TasksClient,
  WatchersClient,
  ActivityClient,
  InsightsClient,
  WorkflowsClient,
  ProjectsClient,
  normalizeGaiaAuthOptions,
  ImagesClient,
  VideosClient,
  MusicClient,
  MessagesClient,
  ModelsClient,
  NotificationsClient,
  PromptsClient,
  SpeechClient,
  ToolsClient,
  UsersClient,
  VoiceClient,
  VoiceSessionsClient,
  RunsClient,
  AgentTeamsClient,
  SubagentsClient,
  ConnectedDevicesClient,
  ComputersClient,
  WorkspaceGuiClient,
  AdaptiveIdentityClient,
  MemoriesClient,
  CodeReviewsClient,
  MediaClient,
  AdminClient,
  IntegrationsClient,
  RealtimeMediaClient,
} from "@gaia-framework/core-sdk";
import type { GaiaAuthOptions, GaiaFrameworkClientOptions } from "@gaia-framework/core-sdk";

export class GaiaFrameworkClient {
  public auth: AuthClient;
  public users: UsersClient;
  public tools: ToolsClient;
  public realtime: BrowserRealtimeClient;
  public assistants: AssistantsClient;
  public conversations: ConversationsClient;
  public embeddings: EmbeddingsClient;
  public tasks: TasksClient;
  public watchers: WatchersClient;
  public activity: ActivityClient;
  public insights: InsightsClient;
  public workflows: WorkflowsClient;
  public projects: ProjectsClient;
  public images: ImagesClient;
  public videos: VideosClient;
  public music: MusicClient;
  public models: ModelsClient;
  public messages: MessagesClient;
  public notifications: NotificationsClient;
  public speech: SpeechClient;
  public voice: VoiceClient;
  public voiceSessions: VoiceSessionsClient;
  public prompts: PromptsClient;
  public runs: RunsClient;
  public agentTeams: AgentTeamsClient;
  public subagents: SubagentsClient;
  public connectedDevices: ConnectedDevicesClient;
  public computers: ComputersClient;
  public workspaceGui: WorkspaceGuiClient;
  public identity: AdaptiveIdentityClient;
  public memories: MemoriesClient;
  public codeReviews: CodeReviewsClient;
  public media: MediaClient;
  public admin: AdminClient;
  public integrations: IntegrationsClient;
  public realtimeMedia: RealtimeMediaClient;

  private readonly transport: BrowserTransport;

  constructor(options: GaiaFrameworkClientOptions) {
    const endpoint = options.endpoint || 'http://localhost:3001/api/v1';

    this.transport = new BrowserTransport({
      endpoint,
      auth: normalizeGaiaAuthOptions(options),
    });

    this.auth = new AuthClient(this.transport);
    this.users = new UsersClient(this.transport);
    this.tools = new ToolsClient(this.transport);
    this.realtime = new BrowserRealtimeClient(this.transport);
    this.assistants = new AssistantsClient(this.transport);
    this.conversations = new ConversationsClient(this.transport);
    this.embeddings = new EmbeddingsClient(this.transport);
    this.tasks = new TasksClient(this.transport);
    this.watchers = new WatchersClient(this.transport);
    this.activity = new ActivityClient(this.transport);
    this.insights = new InsightsClient(this.transport);
    this.workflows = new WorkflowsClient(this.transport);
    this.projects = new ProjectsClient(this.transport);
    this.images = new ImagesClient(this.transport);
    this.videos = new VideosClient(this.transport);
    this.music = new MusicClient(this.transport);
    this.models = new ModelsClient(this.transport);
    this.messages = new MessagesClient(this.transport);
    this.notifications = new NotificationsClient(this.transport);
    this.speech = new SpeechClient(this.transport);
    this.voice = new VoiceClient(this.transport);
    this.voiceSessions = new VoiceSessionsClient(this.transport);
    this.prompts = new PromptsClient(this.transport);
    this.runs = new RunsClient(this.transport);
    this.agentTeams = new AgentTeamsClient(this.transport);
    this.subagents = new SubagentsClient(this.transport);
    this.connectedDevices = new ConnectedDevicesClient(this.transport);
    this.computers = new ComputersClient(this.transport);
    this.workspaceGui = new WorkspaceGuiClient(this.transport);
    this.identity = new AdaptiveIdentityClient(this.transport);
    this.memories = new MemoriesClient(this.transport);
    this.codeReviews = new CodeReviewsClient(this.transport);
    this.media = new MediaClient(this.transport);
    this.admin = new AdminClient(this.transport);
    this.integrations = new IntegrationsClient(this.transport);
    this.realtimeMedia = new RealtimeMediaClient(this.transport);
  }

  setAuth(auth?: GaiaAuthOptions): void {
    this.transport.setAuth(auth);
  }

  /** Load current cookie-session credentials after signing in in another tab. */
  synchronizeBrowserSession(): Promise<void> {
    return this.transport.synchronizeBrowserSession();
  }

  createSocketAuthorization(socket: Pick<WebSocket, 'send' | 'close' | 'readyState'>) {
    return this.transport.createSocketAuthorization(socket);
  }

  clearAuth(): void {
    this.transport.clearAuth();
  }
}
