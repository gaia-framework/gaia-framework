import { BOT_EXTERNAL_IDENTITY_PROVIDERS } from '../../../../../shared/types/BotServiceAuthority.js';
import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'inversify';
import type { Knex } from 'knex';
import {
  ProjectError,
  type Project,
  type ProjectUpdate,
} from '../../../../domain/models/projects/Project.js';
import type { ProjectRepository } from '../../../../domain/ports/repositories/conversations/ProjectRepository.js';
import CoreTypes from '../../../di/types.js';
import {
  readDatabaseTimestamp,
  type DatabaseTimestamp,
} from '../../dao/knex/DatabaseTimestamp.js';

const projectNames = new Intl.Collator('en', { sensitivity: 'base' });

type ProjectRow = Omit<Project, 'instructions' | 'createdAt' | 'updatedAt' | 'pinned' | 'defaultAssistantId'> & {
  defaultAssistantId: string | null;
  pinned: boolean | 0 | 1;
  instructionsId: string | null;
  resolvedInstructions?: string | null;
  createdAt: DatabaseTimestamp;
  updatedAt: DatabaseTimestamp;
};

@injectable()
export class KnexProjectRepository implements ProjectRepository {
  constructor(@inject(CoreTypes.KnexClient) private readonly db: Knex) {}

  private query(database: Knex | Knex.Transaction = this.db) {
    return database('projects')
      .leftJoin('instructions', 'projects.instructionsId', 'instructions.id')
      .select('projects.*', 'instructions.content as resolvedInstructions');
  }

  async list(userId: string): Promise<Project[]> {
    const rows = await this.query().where('projects.userId', userId);
    const projects = rows.map((row) => this.map(row));

    return projects.sort((a, b) =>
      Number(b.pinned) - Number(a.pinned)
      || projectNames.compare(a.name, b.name)
      || a.id.localeCompare(b.id),
    );
  }

  async get(id: string, userId: string): Promise<Project | null> {
    const row = await this.query()
      .where({ 'projects.id': id, 'projects.userId': userId })
      .first();

    return row ? this.map(row) : null;
  }

  async create(project: Project): Promise<void> {
    await this.db.transaction(async (trx) => {
      await this.requireOwnedAssistant(trx, project.userId, project.defaultAssistantId);
      const { instructions, ...fields } = project;
      const instructionsId = await this.createInstructions(
        trx,
        project.userId,
        instructions,
      );

      await trx('projects').insert({ ...fields, instructionsId });
    });
  }

  async update(
    id: string,
    userId: string,
    input: ProjectUpdate,
  ): Promise<Project> {
    return this.db.transaction(async (trx) => {
      const current = await this.requireProject(trx, id, userId);
      if (current.revision !== input.expectedRevision) {
        throw new ProjectError(
          409,
          'Project changed elsewhere. Reload before saving.',
        );
      }

      await this.requireOwnedAssistant(trx, userId, input.defaultAssistantId);
      const { expectedRevision, instructions, ...changes } = input;
      const instructionsId =
        instructions === undefined
          ? current.instructionsId
          : await this.createInstructions(trx, userId, instructions);

      await trx('projects')
        .where({ id, userId, revision: expectedRevision })
        .update({
          ...changes,
          instructionsId,
          revision: expectedRevision + 1,
          updatedAt: new Date(),
        });

      if (instructions !== undefined && current.instructionsId) {
        await trx('instructions')
          .where({ id: current.instructionsId, userId })
          .del();
      }

      return this.map(await this.query(trx).where('projects.id', id).first());
    });
  }

  async delete(id: string, userId: string): Promise<string[]> {
    return this.db.transaction(async (trx) => {
      const project = await this.requireProject(trx, id, userId);
      const conversations = await trx('conversations')
        .where({ projectId: id })
        .orderBy('id')
        .forUpdate()
        .select('id');
      if (project.memoryMode === 'project-only' && conversations.length) {
        throw new ProjectError(409, 'Move or delete this project’s conversations before deleting it. Existing transcripts keep their content.');
      }
      for (const table of ['memories', 'knowledge_documents', 'embeddings']) {
        if (await trx(table).where({ projectId: id }).first('id')) {
          throw new ProjectError(409, 'Move or delete the project’s memories and Knowledge before deleting it.');
        }
      }

      for (const conversation of conversations) {
        await this.assertIdle(trx, String(conversation.id));
      }

      await trx('conversations')
        .where({ projectId: id })
        .update({ projectId: null });
      await trx('projects').where({ id, userId }).del();

      if (project.instructionsId) {
        await trx('instructions')
          .where({ id: project.instructionsId, userId })
          .del();
      }

      return conversations.map((row) => String(row.id));
    });
  }

  async moveConversation(
    conversationId: string,
    userId: string,
    projectId: string | null,
  ): Promise<void> {
    await this.db.transaction(async (trx) => {
      if (projectId) await this.requireProject(trx, projectId, userId);

      const conversation = await trx('conversations')
        .where({ id: conversationId, userId, purpose: 'chat' })
        .forUpdate()
        .first();
      if (!conversation) throw new ProjectError(404, 'Conversation not found');
      if ((conversation.projectId ?? null) === projectId) return;

      const others = await trx('conversation_participants')
        .where({ conversationId })
        .whereNot({ userId })
        .first();
      const botSource = BOT_EXTERNAL_IDENTITY_PROVIDERS.some(
        (source) => source === conversation.source,
      );
      if (others || conversation.sourceServiceUserId || conversation.sourceServiceBoundAt != null || botSource) {
        throw new ProjectError(
          409,
          'Projects currently support private conversations only.',
        );
      }

      await this.assertIdle(trx, conversationId);
      await trx('conversations')
        .where({ id: conversationId, userId })
        .update({ projectId });
    });
  }

  private async requireOwnedAssistant(trx: Knex.Transaction, userId: string, assistantId?: string | null): Promise<void> {
    if (!assistantId) return;

    const assistant = await trx('assistants').where({ id: assistantId, createdBy: userId }).forShare().first('id');
    if (!assistant) throw new ProjectError(404, 'Assistant not found');
  }

  private async requireProject(
    trx: Knex.Transaction,
    id: string,
    userId: string,
  ): Promise<ProjectRow> {
    const project = await trx('projects')
      .where({ id, userId })
      .forUpdate()
      .first();
    if (!project) throw new ProjectError(404, 'Project not found');

    return project;
  }

  private async assertIdle(
    trx: Knex.Transaction,
    conversationId: string,
  ): Promise<void> {
    const active = await trx('runs')
      .where({ conversationId })
      .whereNotIn('status', ['completed', 'failed', 'cancelled'])
      .first();
    const voice = await trx('realtime_sessions').where({ conversationId })
      .whereNotIn('status', ['completed', 'closed', 'failed', 'ended', 'disconnected'])
      .whereNotExists(trx('voice_sessions').select('sessionId')
        .whereRaw('?? = ??', ['voice_sessions.sessionId', 'realtime_sessions.id']))
      .first('id');
    const live = await trx('voice_sessions').where({ conversationId })
      .whereNotIn('status', ['closed', 'failed'])
      .andWhere(query => query.whereNot('status', 'disconnected').orWhere('leaseExpiresAt', '>', Date.now()))
      .first('sessionId');
    const worker = await trx('subagents').where({ parentConversationId: conversationId }).whereNot('lifecycle', 'closed').first('id');

    const retainedContext = await trx('conversation_context_leases').where({ conversationId }).andWhere('expiresAt', '>', Date.now()).first('id');

    if (active || voice || live || worker || retainedContext) {
      throw new ProjectError(
        409,
        'Finish active Runs, end voice sessions and close retained workers before moving this conversation or deleting its project.',
      );
    }
  }

  private async createInstructions(
    trx: Knex.Transaction,
    userId: string,
    value: string,
  ): Promise<string | null> {
    const content = value.trim();
    if (!content) return null;

    const id = randomUUID();
    const now = new Date();
    await trx('instructions').insert({
      id,
      userId,
      content,
      createdAt: now,
      updatedAt: now,
    });

    return id;
  }

  private map(row: ProjectRow): Project {
    return {
      id: row.id,
      userId: row.userId,
      name: row.name,
      ...(row.defaultAssistantId && { defaultAssistantId: row.defaultAssistantId }),
      pinned: Boolean(row.pinned),
      memoryMode: row.memoryMode ?? 'default',
      instructions: row.resolvedInstructions ?? '',
      revision: row.revision,
      createdAt: readDatabaseTimestamp(row.createdAt),
      updatedAt: readDatabaseTimestamp(row.updatedAt),
    };
  }
}
