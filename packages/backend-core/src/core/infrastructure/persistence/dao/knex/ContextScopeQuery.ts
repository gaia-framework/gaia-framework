import type { Knex } from 'knex';
import type { ContextScope } from '../../../../domain/models/projects/ContextScope.js';

/** Apply before ranking/limiting. Undefined is reserved for authenticated owner management. */
export function applyContextScope(query: Knex.QueryBuilder, column: string, userId: string, scope?: ContextScope): void {
  if (!scope) return;

  if (scope.mode === 'project-only') {
    if (!scope.projectId) throw new Error('Project-only scope requires a project');
    query.where(column, scope.projectId);
  }

  query.andWhere(builder => {
    if (scope.mode === 'default') builder.whereNull(column).orWhereExists(ownedProject(query, column, userId, 'default'));
    else builder.whereExists(ownedProject(query, column, userId, 'project-only'));
  });
}

function ownedProject(query: Knex.QueryBuilder, column: string, userId: string, mode: string): Knex.QueryBuilder {
  return query.client.queryBuilder().select('scope_project.id').from('projects as scope_project')
    .whereRaw('?? = ??', ['scope_project.id', column])
    .where({ 'scope_project.userId': userId, 'scope_project.memoryMode': mode });
}
