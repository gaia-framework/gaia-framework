import type { ContextScopeResolver } from '../../../../../domain/ports/services/ContextScopeResolver.js';
import type { ToolExecutionContext } from '../../../../../domain/models/tools/ToolExecutionContext.js';
import { inject, injectable } from "inversify";
import CoreTypes from "../../../../di/types.js";
import type { EmbeddingAppService } from "../../../../../application/services/memory/EmbeddingAppService.js";

@injectable()
export class KnowledgeBaseToolService {
  constructor(
    @inject(CoreTypes.EmbeddingAppService) private readonly embeddings: EmbeddingAppService,
    @inject(CoreTypes.ContextScopeResolver) private readonly scopes?: ContextScopeResolver,
  ) { }

  async queryKnowledgeBase(params: { query: string }, userId: string, conversationId?: string, context?: ToolExecutionContext): Promise<string> {
    const scope = await this.scopes!.resolve(userId, context?.conversation?.id ?? conversationId, context?.contextScope);
    const similarEmbeddings = await this.embeddings.findSimilarEmbeddings(params.query, 3, userId, undefined, undefined, undefined, context?.abortSignal, scope);
    const similarEmbeddingsText = similarEmbeddings.map(e => e.text);
    return JSON.stringify({ query: params.query, similarEmbeddings: similarEmbeddingsText });
  }
}
