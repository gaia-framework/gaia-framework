import { integrationsHttpContract } from '../../../../src/modules/integrations/infrastructure/api/openapi/IntegrationsRouter.openapi.js';
import { expect } from 'chai';
import { readFile } from 'node:fs/promises';
import { inventorySource } from '../../../support/openapi/routeInventory.js';
import { createDocument } from 'zod-openapi';
import { moduleHttpContracts } from '../../../../src/infrastructure/api/openapi/moduleContracts.js';
import { adminHttpContract } from '../../../../src/modules/admin/infrastructure/api/v1/openapi/AdminRouter.openapi.js';
import { authHttpContract } from '../../../../src/modules/auth/infrastructure/api/v1/routers/openapi/AuthRouter.openapi.js';
import { oauthHttpContract } from '../../../../src/modules/auth/infrastructure/api/v1/routers/openapi/OAuthRouter.openapi.js';
import { workspacesHttpContract } from '../../../../src/modules/workspaces/infrastructure/api/openapi/WorkspacesRouter.openapi.js';

const modules = new URL('../../../../src/modules/', import.meta.url);
const routerFiles: Record<string, string> = {
  AdminRouter: 'admin/infrastructure/api/v1/AdminRouter.ts',
  AuthRouter: 'auth/infrastructure/api/v1/routers/AuthRouter.ts',
  OAuthRouter: 'auth/infrastructure/api/v1/routers/OAuthRouter.ts',
  registerCode: '../infrastructure/code/registerCode.ts',
  CodeReviewRouter: 'code-review/infrastructure/api/CodeReviewRouter.ts',
  CodeReviewWebhookRouter: 'code-review/infrastructure/api/CodeReviewWebhookRouter.ts',
  ExecutionRunRouter: 'executions/infrastructure/api/ExecutionRunRouter.ts',
  DeskController: 'integrations/infrastructure/api/DeskController.ts',
  IntegrationsRouter: 'integrations/infrastructure/api/IntegrationsRouter.ts',
  GoogleIntegrationsController: 'integrations/infrastructure/api/GoogleIntegrationsController.ts',
  MicrosoftIntegrationsController: 'integrations/infrastructure/api/MicrosoftIntegrationsController.ts',
  NotificationsRouter: 'notifications/infrastructure/api/v1/routers/NotificationsRouter.ts',
  UsersRouter: 'user/infrastructure/api/v1/routers/UsersRouter.ts',
  DelegationRouter: 'delegation/infrastructure/api/DelegationRouter.ts',
  InsightsRouter: 'proactive-intelligence/infrastructure/api/InsightsRouter.ts',
  WatchersRouter: 'watchers/infrastructure/api/WatchersRouter.ts',
  WorkflowsRouter: 'workflows/infrastructure/api/WorkflowsRouter.ts',
  WorkflowExecutionsRouter: 'workflows/infrastructure/api/WorkflowExecutionsRouter.ts',
  WorkflowCapabilitiesRouter: 'workflows/infrastructure/api/WorkflowCapabilitiesRouter.ts',
  ToolOperationsRouter: 'workflows/infrastructure/api/ToolOperationsRouter.ts',
  WebhookRouter: 'webhooks/infrastructure/api/WebhookRouter.ts',
  WorkspacesRouter: 'workspaces/infrastructure/api/WorkspacesRouter.ts',
  ComputersRouter: 'workspaces/infrastructure/api/computers/ComputersRouter.ts',
  MachineAdministrationRouter: 'workspaces/infrastructure/api/machines/MachineAdministrationRouter.ts',
};
const methods = new Set(['get', 'post', 'put', 'patch', 'delete', 'head', 'options']);

async function declaredRoutes(file: string): Promise<string[]> {
  return inventorySource(await readFile(new URL(file, modules), 'utf8'), file).routes
    .map(route => `${route.method.toUpperCase()} ${route.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`).sort();
}

describe('Module HTTP contracts', () => {
  it('maps every module contract to an explicit owning router source', () => {
    expect(Object.keys(routerFiles).sort()).to.deep.equal(moduleHttpContracts.map(contract => contract.router).sort());
  });
  for (const contract of moduleHttpContracts) {
    it(`covers every declared ${contract.router} operation without importing its runtime`, async () => {
      const documented = Object.entries(contract.paths)
        .flatMap(([path, item]) =>
          Object.keys(item)
            .filter((method) => methods.has(method))
            .map((method) => `${method.toUpperCase()} ${path}`),
        )
        .sort();
      expect(documented).to.deep.equal(await declaredRoutes(routerFiles[contract.router]));
    });
  }

  it('generates OpenAPI 3.1 with unique operation IDs and namespaced schemas', () => {
    const operationIds: string[] = [];
    for (const contract of moduleHttpContracts) {
      for (const item of Object.values(contract.paths)) {
        for (const [method, operation] of Object.entries(item)) {
          if (methods.has(method) && operation && 'operationId' in operation) operationIds.push(operation.operationId);
        }
      }
    }
    expect(new Set(operationIds).size).to.equal(operationIds.length);
    const document = createDocument({
      openapi: '3.1.0',
      info: { title: 'Module contracts', version: 'test' },
      paths: Object.fromEntries(
        moduleHttpContracts.flatMap((contract) =>
          Object.entries(contract.paths).map(([path, value]) => [`/${contract.router}${path}`, value]),
        ),
      ),
    });
    expect(document.openapi).to.equal('3.1.0');
    expect(Object.keys(document.paths ?? {})).to.have.length.greaterThan(100);
    expect(Object.keys(document.components?.schemas ?? {})).to.include('AuthAuthorizationSessionSummary');
  });

  it('requires form-encoded OAuth token and revocation requests', () => {
    for (const path of ['/token', '/revoke']) {
      const body = oauthHttpContract.paths[path].post?.requestBody;
      expect(body && 'content' in body ? Object.keys(body.content) : []).to.deep.equal([
        'application/x-www-form-urlencoded',
      ]);
    }
    expect(oauthHttpContract.paths['/operation-authorizations/token'].post?.requestBody).to.have.property('content');
  });

  it('distinguishes Microsoft, public callbacks, human sessions and scoped bot authority', () => {
    expect(authHttpContract.paths['/verify'].get?.security).to.deep.equal([{ msEntraAuth: [] }]);
    expect(authHttpContract.paths['/google/redirect'].post?.security).to.deep.equal([]);
    expect(authHttpContract.paths['/sessions'].get?.security).to.deep.equal([
      { bearerAuth: [] },
      { browserSession: [] },
      { browserSessionDevelopment: [] },
    ]);
    expect(authHttpContract.paths['/external-session-exchanges'].post?.security).to.deep.equal([{ apiKeyAuth: [] }]);
    expect(authHttpContract.paths['/session/refresh'].post?.security).to.deep.equal([
      { browserRefresh: [] },
      { browserRefreshDevelopment: [] },
    ]);
  });

  it('documents interactive admin credential previews and their authorization responses', () => {
    const preview = adminHttpContract.paths['/credential-verification'].get;
    expect(preview?.security).to.deep.equal([{ bearerAuth: [] }, { browserSession: [] }, { browserSessionDevelopment: [] }]);
    expect(preview?.responses).to.include.all.keys('200', '401', '403');
  });

  it('documents binary workspace uploads with exact integrity headers and Run authority', () => {
    const upload = workspacesHttpContract.paths['/runs/{runId}/artifacts'].post;
    expect(upload?.security).to.deep.equal([{ workspaceRunToken: [] }]);
    const body = upload?.requestBody;
    expect(body && 'content' in body ? Object.keys(body.content) : []).to.deep.equal([
      'application/vnd.gaia.workspace-artifact',
    ]);
    const document = createDocument({
      openapi: '3.1.1',
      info: { title: 'Workspaces', version: 'test' },
      paths: workspacesHttpContract.paths,
    });
    expect(
      document.paths?.['/runs/{runId}/artifacts']?.post?.parameters
        ?.filter((parameter) => 'name' in parameter && parameter.required)
        .map((parameter) => ('name' in parameter ? parameter.name : '')),
    ).to.include.members([
      'runId',
      'x-gaia-artifact-path',
      'x-gaia-artifact-mime',
      'x-gaia-artifact-length',
      'x-gaia-artifact-sha256',
    ]);
  });
  it('documents optional GitHub method capabilities and unavailable method responses', () => {
    const document = createDocument({ openapi: '3.1.1', info: { title: 'Integrations', version: 'test' },
      paths: integrationsHttpContract.paths });
    const response = document.paths?.['/']?.get?.responses?.[200];
    const schema = response && 'content' in response ? response.content?.['application/json']?.schema : undefined;
    expect(schema).to.have.nested.property('properties.integrations.items.properties.supportsOAuthFlow.type', 'boolean');
    expect(schema).to.have.nested.property('properties.integrations.items.properties.supportsAppInstallFlow.type', 'boolean');
    expect(schema).to.have.nested.property('properties.integrations.items.properties.supportsAppOAuthFlow.type', 'boolean');
    expect(schema).to.have.nested.property('properties.integrations.items.properties.supportsAppInstallationLink.type', 'boolean');
    for (const [path, method] of [
      ['/github/oauth/callback', 'get'], ['/github/app/callback', 'get'], ['/github/app/setup', 'get'],
      ['/github/app/oauth/authorize', 'get'], ['/github/app/oauth/start', 'post'],
      ['/github/app/oauth/url', 'get'], ['/github/app/installations', 'get'],
      ['/github/app/link-installation', 'post'], ['/github/app/install', 'get'],
      ['/github/app/start', 'post'], ['/github/app/url', 'get'],
      ['/{provider}/oauth/authorize', 'get'], ['/{provider}/oauth/url', 'get'],
    ] as const) {
      expect(integrationsHttpContract.paths[path][method]?.responses, path).to.have.property('503');
    }
  });

});
