import { IdentityRouter, NamedIdentityRouter } from '../../../core/infrastructure/api/v1/routers/identity/IdentityRouter.js';
import { ProjectsRouter } from '../../../core/infrastructure/api/v1/routers/projects/ProjectsRouter.js';
import { AgentTeamsRouter } from '../../../core/infrastructure/api/v1/routers/subagents/AgentTeamsRouter.js';
import { SubagentsRouter } from '../../../core/infrastructure/api/v1/routers/subagents/SubagentsRouter.js';
import express from 'express';
import { MediaRouter } from '../../../core/infrastructure/api/v1/routers/media/library/MediaRouter.js';
import { RealtimeRouter } from '../../../core/infrastructure/api/v1/routers/media/live/RealtimeRouter.js';
import { VoiceSessionRouter } from '../../../core/infrastructure/api/v1/routers/media/live/VoiceSessionRouter.js';
import { ToolsRouter } from '../../../core/infrastructure/api/v1/routers/tools/ToolsRouter.js';
import { AuthRouter } from "../../../modules/auth/infrastructure/api/v1/routers/AuthRouter.js";
import { OAuthRouter } from "../../../modules/auth/infrastructure/api/v1/routers/OAuthRouter.js";
import CoreTypes from '../../../core/infrastructure/di/types.js';
import NotificationTypes from '../../../modules/notifications/infrastructure/di/types.js';
import UserTypes from '../../../modules/user/infrastructure/di/types.js';
import AuthTypes from '../../../modules/auth/infrastructure/di/types.js';
import { AudioRouter } from '../../../core/infrastructure/api/v1/routers/media/audio/AudioRouter.js';
import { NotificationsRouter } from '../../../modules/notifications/infrastructure/api/v1/routers/NotificationsRouter.js';
import { UsersRouter } from '../../../modules/user/infrastructure/api/v1/routers/UsersRouter.js';
import { AdminRouter } from '../../../modules/admin/infrastructure/api/v1/AdminRouter.js';
import AdminTypes from '../../../modules/admin/infrastructure/di/types.js';
import { AssistantsRouter } from '../../../core/infrastructure/api/v1/routers/assistants/AssistantsRouter.js';
import { ConversationRouter } from '../../../core/infrastructure/api/v1/routers/conversations/ConversationsRouter.js';
import { EmbeddingsRouter } from '../../../core/infrastructure/api/v1/routers/memory/EmbeddingsRouter.js';
import { ImagesRouter } from '../../../core/infrastructure/api/v1/routers/media/images/ImagesRouter.js';
import { MemoriesRouter } from '../../../core/infrastructure/api/v1/routers/memory/MemoriesRouter.js';
import { ModelsRouter } from '../../../core/infrastructure/api/v1/routers/models/ModelsRouter.js';
import { PromptsRouter } from '../../../core/infrastructure/api/v1/routers/prompts/PromptsRouter.js';
import { VideosRouter } from '../../../core/infrastructure/api/v1/routers/media/videos/VideosRouter.js';
import { MusicRouter } from '../../../core/infrastructure/api/v1/routers/media/music/MusicRouter.js';
import { SessionsRouter } from '../../../core/infrastructure/api/v1/routers/conversations/SessionsRouter.js';
import { SpeechRouter } from '../../../core/infrastructure/api/v1/routers/media/audio/SpeechRouter.js';
import compression from "compression";
import { VoiceRouter } from '../../../core/infrastructure/api/v1/routers/media/audio/VoiceRouter.js';
import { AuthMiddleware } from '../../../core/infrastructure/api/v1/middleware/AuthMiddleware.js';
import { IntegrationsRouter } from '../../../modules/integrations/infrastructure/api/IntegrationsRouter.js';
import { IntegrationTypes } from '../../../modules/integrations/infrastructure/di/types.js';
import { ExecutionRunRouter } from '../../../modules/executions/infrastructure/api/ExecutionRunRouter.js';
import { ExecutionRunTypes } from '../../../modules/executions/infrastructure/di/types.js';
import { WorkspacesRouter } from '../../../modules/workspaces/infrastructure/api/WorkspacesRouter.js';
import { ComputersRouter } from '../../../modules/workspaces/infrastructure/api/computers/ComputersRouter.js';
import { MachineAdministrationRouter } from '../../../modules/workspaces/infrastructure/api/machines/MachineAdministrationRouter.js';
import { WorkspaceTypes } from '../../../modules/workspaces/infrastructure/di/types.js';
import { ConnectedDevicesRouter } from '../../../modules/devices/infrastructure/api/ConnectedDevicesRouter.js';
import { DeviceTypes } from '../../../modules/devices/infrastructure/di/types.js';
import { RunsRouter } from '../../../core/infrastructure/api/v1/routers/runs/RunsRouter.js';
import { TaskDefinitionsRouter } from '../../../core/infrastructure/api/v1/routers/tasks/TaskDefinitionsRouter.js';
import { DelegationRouter } from '../../../modules/delegation/infrastructure/api/DelegationRouter.js';
import { InsightsRouter } from '../../../modules/proactive-intelligence/infrastructure/api/InsightsRouter.js';
import { WatchersRouter } from '../../../modules/watchers/infrastructure/api/WatchersRouter.js';
import { WorkflowsRouter } from '../../../modules/workflows/infrastructure/api/WorkflowsRouter.js';
import { WorkflowExecutionsRouter } from '../../../modules/workflows/infrastructure/api/WorkflowExecutionsRouter.js';
import { WorkflowCapabilitiesRouter } from '../../../modules/workflows/infrastructure/api/WorkflowCapabilitiesRouter.js';
import { ToolOperationsRouter } from '../../../modules/workflows/infrastructure/api/ToolOperationsRouter.js';
import { getActiveContainer } from '../../runtime/runtimeContext.js';
import { CodeReviewRouter } from '../../../modules/code-review/infrastructure/api/CodeReviewRouter.js';
import { CodeReviewTypes } from '../../../modules/code-review/infrastructure/di/types.js';
import { ConfigService } from '@gaia-framework/config';
import { MediaContentRouter } from '../../../core/infrastructure/api/v1/routers/media/library/MediaContentRouter.js';
import { RealtimeMediaRouter } from '../../../modules/realtime-media/infrastructure/api/RealtimeMediaRouter.js';
import { RealtimeMediaTypes } from '../../../modules/realtime-media/infrastructure/di/types.js';

export default () => {
  const container = getActiveContainer();
  const router = express.Router();

  const imagesRouter = container.get<ImagesRouter>(CoreTypes.ImagesRouter);
  const modelsRouter = container.get<ModelsRouter>(CoreTypes.ModelsRouter);
  const conversationRouter = container.get<ConversationRouter>(CoreTypes.ConversationRouter);
  const authRouter = container.get<AuthRouter>(AuthTypes.AuthRouter);
  const oauthRouter = container.get<OAuthRouter>(AuthTypes.OAuthRouter);
  const assistantRouter = container.get<AssistantsRouter>(CoreTypes.AssistantsRouter);
  const memoriesRouter = container.get<MemoriesRouter>(CoreTypes.MemoriesRouter);
  const usersRouter = container.get<UsersRouter>(UserTypes.UsersRouter);
  const notificationsRouter = container.get<NotificationsRouter>(NotificationTypes.NotificationsRouter);
  const embeddingsRouter = container.get<EmbeddingsRouter>(CoreTypes.EmbeddingsRouter);
  const mediaRouter = container.get<MediaRouter>(CoreTypes.MediaRouter);
  const sessionsRouter = container.get<SessionsRouter>(CoreTypes.SessionsRouter);
  const toolsRouter = container.get<ToolsRouter>(CoreTypes.ToolsRouter);
  const realtimeRouter = container.get<RealtimeRouter>(CoreTypes.RealtimeRouter);
  const voiceSessionRouter = container.get<VoiceSessionRouter>(CoreTypes.VoiceSessionRouter);
  const audioRouter = container.get<AudioRouter>(CoreTypes.AudioRouter);
  const adminRouter = container.get<AdminRouter>(AdminTypes.AdminRouter);
  const promptsRouter = container.get<PromptsRouter>(CoreTypes.PromptsRouter);
  const videosRouter = container.get<VideosRouter>(CoreTypes.VideosRouter);
  const musicRouter = container.get<MusicRouter>(CoreTypes.MusicRouter);
  const authMiddleware = container.get<AuthMiddleware>(CoreTypes.AuthMiddleware);
  const speechRouter = container.get<SpeechRouter>(CoreTypes.SpeechRouter);
  const voiceRouter = container.get<VoiceRouter>(CoreTypes.VoiceRouter);
  const integrationsRouter = container.get<IntegrationsRouter>(IntegrationTypes.IntegrationsRouter);
  const executionRunRouter = container.get<ExecutionRunRouter>(ExecutionRunTypes.ExecutionRunRouter);
  const workspacesRouter = container.get<WorkspacesRouter>(WorkspaceTypes.WorkspacesRouter);
  const computersRouter = container.get(ComputersRouter);
  const connectedDevicesRouter = container.get<ConnectedDevicesRouter>(DeviceTypes.ConnectedDevicesRouter);
  const runsRouter = container.get<RunsRouter>(CoreTypes.RunsRouter);
  const taskDefinitionsRouter = container.get<TaskDefinitionsRouter>(CoreTypes.TaskDefinitionsRouter);
  const codeReviewRouter = container.get<CodeReviewRouter>(CodeReviewTypes.CodeReviewRouter);
  const configService = container.get<ConfigService>(CoreTypes.ConfigService);
  const realtimeMediaRouter = container.get<RealtimeMediaRouter>(RealtimeMediaTypes.Router);

  router.use('/integrations', compression(), integrationsRouter.router);
  router.use('/auth', compression(), authRouter.router);
  router.use('/oauth', compression(), oauthRouter.router);
  router.use('/admin', compression(), adminRouter.router);
  router.use('/conversations', compression(), authMiddleware.authenticate, conversationRouter.router);
  router.use('/images', authMiddleware.authenticate, imagesRouter.router);
  router.use('/models', compression(), authMiddleware.authenticate, modelsRouter.router);
  const identityRouter = container.get(IdentityRouter);
  router.use('/me/identity', authMiddleware.authenticate, identityRouter.router);
  router.use('/assistants/:assistantId/identity', authMiddleware.authenticate, container.get(NamedIdentityRouter).router);
  router.use('/assistants', compression(), authMiddleware.authenticate, assistantRouter.router);
  router.use('/memories', compression(), authMiddleware.authenticate, memoriesRouter.router);
  router.use('/users', usersRouter.router);
  router.use('/notifications', compression(), authMiddleware.authenticate, notificationsRouter.router);
  router.use('/embeddings', compression(), authMiddleware.authenticate, embeddingsRouter.router);

  if (
    configService.getBoolean('objectStorage.enabled')
    && configService.getString('objectStorage.provider') === 'filesystem'
  ) {
    const mediaContentRouter = container.get<MediaContentRouter>(CoreTypes.MediaContentRouter);
    router.use('/media/content', mediaContentRouter.router);
  }

  router.use('/media', authMiddleware.authenticate, mediaRouter.router);
  router.use('/sessions', compression(), sessionsRouter.router);
  router.use('/tools', compression(), authMiddleware.authenticate, toolsRouter.router);
  router.use('/realtime', compression(), realtimeRouter.router);
  router.use('/voice', compression(), authMiddleware.authenticate, voiceSessionRouter.router);
  router.use('/audio', authMiddleware.authenticate, audioRouter.router);
  router.use('/projects', compression(), authMiddleware.authenticate, container.get<ProjectsRouter>(CoreTypes.ProjectsRouter).router);
  router.use('/prompts', compression(), authMiddleware.authenticate, promptsRouter.router);
  router.use('/videos', authMiddleware.authenticate, videosRouter.router);
  router.use('/music', authMiddleware.authenticate, musicRouter.router);
  router.use('/speech', authMiddleware.authenticate, speechRouter.router);
  router.use('/voices', authMiddleware.authenticate, voiceRouter.router);
  router.use('/executions', compression(), authMiddleware.authenticate, executionRunRouter.router);
  router.use('/workspaces', compression(), workspacesRouter.router);
  router.use('/computers', compression(), computersRouter.router);
  if (container.isBound(MachineAdministrationRouter)) {
    router.use('/workspace-machines', container.get(MachineAdministrationRouter).router);
  }
  router.use('/connected-devices', compression(), connectedDevicesRouter.router);
  router.use('/realtime-media', realtimeMediaRouter.router);
  router.use('/runs', authMiddleware.authenticate, runsRouter.router);
  router.use('/agent-teams', authMiddleware.authenticate, container.get(AgentTeamsRouter).router);
  router.use('/subagents', authMiddleware.authenticate, container.get<SubagentsRouter>(CoreTypes.SubagentsRouter).router);
  router.use('/tasks', compression(), authMiddleware.authenticate, taskDefinitionsRouter.router);
  router.use('/me', container.get(DelegationRouter).router);
  router.use('/me/insights', compression(), authMiddleware.authenticate, container.get(InsightsRouter).router);

  if (configService.getOptionalBoolean('watchers.enabled') !== false) {
    router.use('/watchers', compression(), authMiddleware.authenticate, container.get(WatchersRouter).router);
  }
  router.use('/code-reviews', compression(), codeReviewRouter.router);
  if (configService.getOptionalBoolean('workflows.enabled') !== false) {
    router.use('/workflows', authMiddleware.authenticate, container.get(WorkflowsRouter).router);
    router.use('/workflow-executions', authMiddleware.authenticate, container.get(WorkflowExecutionsRouter).router);
    router.use('/workflow-capabilities', authMiddleware.authenticate, container.get(WorkflowCapabilitiesRouter).router);
    router.use('/tool-operations', authMiddleware.authenticate, container.get(ToolOperationsRouter).router);
  }

  return router;
};
