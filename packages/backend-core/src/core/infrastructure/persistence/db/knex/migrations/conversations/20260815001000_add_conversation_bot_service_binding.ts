import type { Knex } from 'knex';

const BOT_SOURCES = ['discord', 'slack', 'telegram'];
const BOT_CAPABILITIES = [
  'bot:exchange-external-user',
  'bot:create-link-token',
  'bot:create-unlink-token',
  'bot:receive-deliveries',
] as const;

export async function up(knex: Knex): Promise<void> {
  await knex.schema.alterTable('conversations', table => {
    table.string('sourceServiceUserId').nullable()
      .references('id')
      .inTable('users')
      .onDelete('SET NULL');
    table.timestamp('sourceServiceBoundAt').nullable();
    table.index(
      ['sourceServiceUserId', 'source', 'sourceConversationId'],
      'conversations_bot_source_route_idx',
    );
  });

  const credentialRows = await knex('users as owners')
    .join('api_keys as keys', 'keys.userId', 'owners.id')
    .where('owners.type', 'service')
    .where('owners.servicePurpose', 'bot')
    .where('owners.status', 'active')
    .where('keys.authorizationMode', 'scoped')
    .whereNull('keys.revokedAt')
    .select('owners.id as serviceUserId', 'keys.capabilities');
  const eligibleServiceIds = [...new Set(credentialRows
    .filter(row => isEligibleBotCredential(parseCapabilities(row.capabilities)))
    .map(row => String(row.serviceUserId)))];
  if (eligibleServiceIds.length === 1) {
    await knex('conversations')
      .whereIn('source', BOT_SOURCES)
      .whereNotNull('sourceConversationId')
      .whereNull('sourceServiceUserId')
      .update({
        sourceServiceUserId: eligibleServiceIds[0],
        sourceServiceBoundAt: new Date(),
      });
  }
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.alterTable('conversations', table => {
    table.dropIndex(
      ['sourceServiceUserId', 'source', 'sourceConversationId'],
      'conversations_bot_source_route_idx',
    );
    table.dropColumn('sourceServiceUserId');
    table.dropColumn('sourceServiceBoundAt');
  });
}

function parseCapabilities(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string');
  if (typeof value !== 'string') return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : [];
  } catch {
    return [];
  }
}

function isEligibleBotCredential(capabilities: readonly string[]): boolean {
  return matchesPreset(capabilities, BOT_CAPABILITIES);
}

function matchesPreset(capabilities: readonly string[], preset: readonly string[]): boolean {
  return capabilities.length === preset.length
    && preset.every(capability => capabilities.includes(capability));
}
