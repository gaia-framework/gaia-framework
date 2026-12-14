/** Only an active, authorized interaction may ask a contextual date question. */
export type DateContext = {
  userId: string;
  conversationId: string;
  projectId: string | null;
} & ({ mode: 'chat'; text: string; requestedAt: number } | { mode: 'voice' });

export interface DateClarification {
  instruction(input: DateContext): Promise<string | undefined>;
}

export const dateClarification = Symbol.for('gaia.dateClarification');
