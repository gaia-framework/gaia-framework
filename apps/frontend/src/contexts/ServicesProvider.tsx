import { CodeClient } from '@gaia-framework/code-preview-client';
import { env } from '../config/env';
import { BrowserTransport, GaiaFrameworkClient, type GaiaAuthOptions } from "@gaia-framework/browser-sdk";
import React, { type ReactNode, useMemo } from "react";
import { config } from "../config/config";
import { AssistantService } from "../services/AssistantService";
import { AuthService } from "../services/AuthService";
import { ConversationService } from "../services/ConversationService";
import { EmbeddingService } from "../services/EmbeddingService";
import { ImageService } from "../services/ImageService";
import { MessageService } from "../services/MessageService";
import { ModelService } from "../services/ModelService";
import { NotificationService } from "../services/NotificationService";
import { PromptsService } from "../services/PromptsService";
import { SubagentsService } from "../services/SubagentsService";
import { RunChatService } from "../services/RunChatService";
import { SpeechService } from "../services/SpeechService";
import { ToolService } from "../services/ToolService";
import { UserService } from "../services/UserService";
import { VoiceService } from "../services/VoiceService";
import { ServicesContext } from "./ServicesContext";
import type { ServicesContextValue } from "./ServicesContext";
import { IntegrationsService } from "../services/IntegrationsService";
import { RealtimeService } from "../services/RealtimeService";
import { ConnectedDevicesService } from "../services/ConnectedDevicesService";
import { ComputersService } from '../services/ComputersService';
import { MemoryService } from "../services/MemoryService";
import { MediaService } from "../services/MediaService";
import { LibraryRenderService } from "../services/LibraryRenderService";
import { RealtimeMediaService } from "../services/RealtimeMediaService";
import { useAuth } from "../hooks/useAuth";

import { ConversationInspectionHost } from '../components/Chat/Runs/ConversationInspectionHost';

interface ServicesProviderProps {
  children: ReactNode;
}

export const ServicesProvider: React.FC<ServicesProviderProps> = ({ children }) => {
  const { currentUser } = useAuth();
  const userId = currentUser?.id ?? '';
  const { gaiaFrameworkClient, endpoint, sharedServices } = useMemo(() => {
    const API_BASE_URL = config.apiBaseUrl;
    const endpoint = `${API_BASE_URL}${config.apiBasePath}`;
    const auth: GaiaAuthOptions = {
      session: { mode: 'cookies' as const, clientId: 'gaia-web' as const },
    };

    const gaiaFrameworkClient = new GaiaFrameworkClient({
      endpoint: endpoint,
      auth,
    });

    const authService = new AuthService(gaiaFrameworkClient);
    const assistantService = new AssistantService(gaiaFrameworkClient);
    const runChatService = new RunChatService(gaiaFrameworkClient);
    const conversationService = new ConversationService(gaiaFrameworkClient);
    const embeddingService = new EmbeddingService(gaiaFrameworkClient);
    const imageService = new ImageService(gaiaFrameworkClient);
    const messageService = new MessageService(gaiaFrameworkClient);
    const modelService = new ModelService(gaiaFrameworkClient);
    const notificationsService = new NotificationService(gaiaFrameworkClient);
    const speechService = new SpeechService(gaiaFrameworkClient);
    const toolService = new ToolService(gaiaFrameworkClient);
    const voiceService = new VoiceService(gaiaFrameworkClient);
    const userService = new UserService(gaiaFrameworkClient);
    const promptsService = new PromptsService(gaiaFrameworkClient);
    const realtimeService = new RealtimeService(gaiaFrameworkClient);
    const integrationsService = new IntegrationsService(gaiaFrameworkClient);
    const connectedDevicesService = new ConnectedDevicesService(gaiaFrameworkClient);
    const memoryService = new MemoryService(gaiaFrameworkClient);
    const mediaService = new MediaService(gaiaFrameworkClient);
    const realtimeMediaService = new RealtimeMediaService(gaiaFrameworkClient);

    const sharedServices = {
      tasksService: gaiaFrameworkClient.tasks,
      watchersService: gaiaFrameworkClient.watchers,
      activityService: gaiaFrameworkClient.activity,
      insightsService: gaiaFrameworkClient.insights,
      workflowsService: gaiaFrameworkClient.workflows,
      projectsService: gaiaFrameworkClient.projects,
      authService,
      assistantService,
      runChatService,
      conversationService,
      embeddingService,
      imageService,
      messageService,
      modelService,
      notificationsService,
      speechService,
      toolService,
      voiceService,
      userService,
      promptsService,
      realtimeService,
      integrationsService,
      connectedDevicesService,
      computersService: new ComputersService(gaiaFrameworkClient),
      memoryService,
      mediaService,
      realtimeMediaService,
    };
    return { gaiaFrameworkClient, endpoint, sharedServices };
  }, []);
  const [preview, setPreview] = React.useState<{ userId: string; client: CodeClient }>();
  React.useEffect(() => {
    if (!env.CODE_PREVIEW || !userId) return;
    const transport = new BrowserTransport({
      endpoint, auth: { session: { mode: 'cookies', clientId: 'gaia-web' } },
    });
    setPreview({ userId, client: new CodeClient(transport) });
    return () => {
      transport.clearAuth();
      setPreview(undefined);
    };
  }, [endpoint, userId]);
  const services = useMemo<ServicesContextValue>(() => ({
    ...sharedServices,
    codeService: preview?.userId === userId ? preview.client : undefined,
    libraryRenderService: new LibraryRenderService(sharedServices.mediaService),
    subagentsService: new SubagentsService(gaiaFrameworkClient, { endpoint, userId }),
  }), [gaiaFrameworkClient, endpoint, sharedServices, userId, preview]);

  React.useEffect(() => () => services.libraryRenderService.dispose(), [services]);

  return (
    <ServicesContext.Provider value={services}>
      <ConversationInspectionHost userId={userId} experience={services.runChatService.experience}>
        {children}
      </ConversationInspectionHost>
    </ServicesContext.Provider>
  );
};
