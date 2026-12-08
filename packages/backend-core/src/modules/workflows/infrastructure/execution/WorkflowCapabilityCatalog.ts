import { configuredToolApprovalPolicy } from '../../../../core/infrastructure/services/runs/approval/resolveToolApprovalPolicy.js';
import type { ConfigService } from '@gaia-framework/config';
import type { GaiaWorkflowEffects } from './GaiaWorkflowEffects.js';
import type { ToolRegistry } from '../../../../core/infrastructure/ai/tools/registry/ToolRegistry.js';
import type { WorkflowProfiles } from '../runtime/WorkflowProfiles.js';

export interface CatalogQuery {
  limit?: number;
  cursor?: string;
  projectId?: string;
  conversationId?: string;
  search?: string;
}

const kinds = [
  'output',
  'transform',
  'condition',
  'timer',
  'decision',
  'agent',
  'tool',
  'device',
  'notification',
  'subworkflow',
  'forEach',
  'parallel',
];

export class WorkflowCapabilityCatalog {
  constructor(
    private readonly profiles: WorkflowProfiles,
    private readonly registry: () => ToolRegistry,
    private readonly effects: () => Pick<GaiaWorkflowEffects, 'availableFunctions'>,
    private readonly config: ConfigService,
  ) {}

  async list(owner: string, query: CatalogQuery) {
    const tools = this.registry();
    const allowed = await this.effects().availableFunctions(owner, query.projectId, query.conversationId);
    const owners = tools.functionOwners();
    const names = new Set(allowed.map((reference) => reference.name));
    const candidates = this.candidates(tools, names, query);
    const functions = this.descriptors(candidates, owners, query.limit);
    const more = query.limit !== undefined && functions.length > query.limit;
    if (more) functions.pop();
    return {
      schemaVersions: [1],
      nodeKinds: kinds,
      defaultProfile: this.profiles.defaultProfile,
      runtimeProfiles: Object.entries(this.profiles.profiles).map(([id, engine]) => ({
        id,
        engine,
        acceptingNewExecutions: !this.profiles.draining?.includes(id),
      })),
      functions,
      nextCursor: more ? functions.at(-1)!.name : null,
      discovery: {
        devices: '/connected-devices',
        githubInstallations: '/integrations/github/app/installations',
        spotifyAccounts: '/integrations/connected',
        mcpConnections: '/integrations/mcp/endpoints',
      },
    };
  }

  private candidates(tools: ToolRegistry, names: Set<string>, query: CatalogQuery) {
    const search = query.search?.toLowerCase();
    return tools
      .getAllSchemas()
      .filter((spec) => {
        if (!names.has(spec.name) || spec.name <= (query.cursor ?? '')) return false;
        return !search || (spec.name + ' ' + spec.description).toLowerCase().includes(search);
      })
      .sort((a, b) => (a.name < b.name ? -1 : Number(a.name > b.name)));
  }

  private descriptors(
    candidates: ReturnType<ToolRegistry['getAllSchemas']>,
    owners: ReturnType<ToolRegistry['functionOwners']>,
    limit?: number,
  ) {
    const functions = [];
    const specs = new Map(
      [...new Set(owners.values())].flatMap((tool) =>
        (tool.getFunctions?.() ?? []).map((fn) => [fn.schema.name, fn] as const),
      ),
    );
    for (const schema of candidates) {
      const registration = owners.get(schema.name);
      if (!registration || registration.id === 'workflows' || registration.requiresDurableRun) continue;
      const declared = registration.getApprovalPolicy?.()[schema.name];
      const policy = configuredToolApprovalPolicy(this.config, schema.name, declared);
      const spec = specs.get(schema.name);
      functions.push({
        ...schema,
        registrationId: registration.id,
        accountSource: registration.workflowAccountSource
          ? registration.workflowAccountSource(schema.name)
          : registration.resolveWorkflowAccount
            ? 'manual'
            : undefined,
        approvalMode: policy?.mode === 'always' ? 'always' : declared?.mandatoryWhen ? 'conditional' : 'allow',
        outputSchema: spec?.outputSchema,
      });
      if (limit && functions.length > limit) break;
    }
    return functions;
  }
}
