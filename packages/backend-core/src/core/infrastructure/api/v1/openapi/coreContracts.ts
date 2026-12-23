import { projectsContract } from '../routers/projects/ProjectsRouter.openapi.js';
import type { HttpApiContract } from '../../../../../shared/http/openapi/HttpApiContract.js';
import { assistantsContract } from '../routers/assistants/AssistantsRouter.openapi.js';
import { conversationsContract } from '../routers/conversations/openapi/ConversationsRouter.openapi.js';
import { sessionsContract } from '../routers/conversations/openapi/SessionsRouter.openapi.js';
import { embeddingsContract } from '../routers/memory/openapi/EmbeddingsRouter.openapi.js';
import { identityContract } from '../routers/identity/IdentityRouter.openapi.js';
import { memoriesContract } from '../routers/memory/openapi/MemoriesRouter.openapi.js';
import { modelsContract } from '../routers/models/ModelsRouter.openapi.js';
import { promptsContract } from '../routers/prompts/PromptsRouter.openapi.js';
import { runsContract } from '../routers/runs/openapi/RunsRouter.openapi.js';
import { agentTeamsContract } from '../routers/subagents/openapi/AgentTeams.openapi.js';
import { subagentsContract } from '../routers/subagents/openapi/SubagentsRouter.openapi.js';
import { tasksContract } from '../routers/tasks/TaskDefinitionsRouter.openapi.js';
import { toolsContract } from '../routers/tools/ToolsRouter.openapi.js';

export const coreHttpContracts: HttpApiContract[] = [
  assistantsContract,
  conversationsContract,
  sessionsContract,
  embeddingsContract,
  memoriesContract,
  identityContract(false),
  identityContract(true),
  modelsContract,
  promptsContract,
  projectsContract,
  runsContract,
  agentTeamsContract,
  subagentsContract,
  tasksContract,
  toolsContract,
];
