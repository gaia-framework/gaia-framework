import { requireChatMemory } from '../../../../../domain/services/memory/FreshChatPolicy.js';
import type { ContextScopeResolver } from '../../../../../domain/ports/services/ContextScopeResolver.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { inject, injectable } from "inversify";
import CoreTypes from "../../../../di/types.js";
import { Neo4jService } from "../../../graphs/neo4j/Neo4jService.js";

@injectable()
export class KnowledgeGraphToolService {
  constructor(
    @inject(CoreTypes.Neo4jService) private readonly neo4jService: Neo4jService,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes?: ContextScopeResolver,
  ) { }

  async storeUserFact(userId: string, params: { predicate: string, object: string, objectLabel: string}, conversationId?: string, context?: ToolExecutionContext) {
    await this.assertAvailable(userId, conversationId, context);
    return await this.neo4jService.storeFact(userId, params.predicate, params.object, params.objectLabel);
  }

  async getUserFacts(userId: string, conversationId?: string, context?: ToolExecutionContext) {
    await this.assertAvailable(userId, conversationId, context);
    return await this.neo4jService.queryFacts(userId);
  }

  private async assertAvailable(userId: string, conversationId?: string, context?: ToolExecutionContext): Promise<void> {
    const scope = await this.scopes!.resolve(userId, context?.conversation?.id ?? conversationId, context?.contextScope);
    requireChatMemory(scope);
    if (scope.mode === 'project-only') throw new Error('Knowledge graph is unavailable in project-only conversations.');
  }
}
