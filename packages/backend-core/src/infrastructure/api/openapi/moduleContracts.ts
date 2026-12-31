import { deskPaths } from '../../../modules/integrations/infrastructure/api/openapi/Desk.openapi.js';
import type { HttpApiContract } from '../../../shared/http/openapi/HttpApiContract.js';
import { adminHttpContract } from '../../../modules/admin/infrastructure/api/v1/openapi/AdminRouter.openapi.js';
import { authHttpContract } from '../../../modules/auth/infrastructure/api/v1/routers/openapi/AuthRouter.openapi.js';
import { oauthHttpContract } from '../../../modules/auth/infrastructure/api/v1/routers/openapi/OAuthRouter.openapi.js';
import { codeReviewHttpContract } from '../../../modules/code-review/infrastructure/api/openapi/CodeReviewRouter.openapi.js';
import { codeReviewWebhookHttpContract } from '../../../modules/code-review/infrastructure/api/openapi/CodeReviewWebhookRouter.openapi.js';
import { executionRunHttpContract } from '../../../modules/executions/infrastructure/api/openapi/ExecutionRunRouter.openapi.js';
import { integrationsHttpContract } from '../../../modules/integrations/infrastructure/api/openapi/IntegrationsRouter.openapi.js';
import { workspaceIntegrationHttpContracts } from '../../../modules/integrations/infrastructure/api/openapi/WorkspaceIntegrations.openapi.js';
import { notificationsHttpContract } from '../../../modules/notifications/infrastructure/api/v1/routers/openapi/NotificationsRouter.openapi.js';
import { usersHttpContract } from '../../../modules/user/infrastructure/api/v1/routers/openapi/UsersRouter.openapi.js';
import { webhookHttpContract } from '../../../modules/webhooks/infrastructure/api/openapi/WebhookRouter.openapi.js';
import { delegationHttpContract } from '../../../modules/delegation/infrastructure/api/DelegationRouter.openapi.js';
import { insightsHttpContract } from '../../../modules/proactive-intelligence/infrastructure/api/InsightsRouter.openapi.js';
import { watchersHttpContract } from '../../../modules/watchers/infrastructure/api/WatchersRouter.openapi.js';
import { workflowsHttpContract, workflowExecutionsHttpContract, workflowCapabilitiesHttpContract, toolOperationsHttpContract } from '../../../modules/workflows/infrastructure/api/WorkflowsRouter.openapi.js';
import { workspacesHttpContract } from '../../../modules/workspaces/infrastructure/api/openapi/WorkspacesRouter.openapi.js';
import { computersHttpContract } from '../../../modules/workspaces/infrastructure/api/computers/openapi/ComputersRouter.openapi.js';
import { machineAdministrationHttpContract } from '../../../modules/workspaces/infrastructure/api/machines/openapi/MachineAdministrationRouter.openapi.js';
import { codeHttpContract } from '../../code/openapi/registerCode.openapi.js';

/** Pure HTTP metadata only; importing this catalog never creates controllers or runtime services. */
export const moduleHttpContracts: readonly HttpApiContract[] = [
  adminHttpContract,
  authHttpContract,
  oauthHttpContract,
  codeHttpContract,
  codeReviewHttpContract,
  codeReviewWebhookHttpContract,
  executionRunHttpContract,
  integrationsHttpContract,
  { router: 'DeskController', paths: deskPaths },
  ...workspaceIntegrationHttpContracts,
  notificationsHttpContract,
  usersHttpContract,
  webhookHttpContract,
  delegationHttpContract,
  insightsHttpContract,
  watchersHttpContract,
  workflowsHttpContract,
  workflowExecutionsHttpContract,
  workflowCapabilitiesHttpContract,
  toolOperationsHttpContract,
  workspacesHttpContract,
  computersHttpContract,
  machineAdministrationHttpContract,
];
