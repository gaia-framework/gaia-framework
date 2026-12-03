import assert from 'node:assert/strict';
import type { VoiceDelegationCoordinator } from '../../../../src/core/application/services/voice/tasks/VoiceDelegationCoordinator.js';
import { appendFileSync } from 'node:fs';
import { z } from 'zod';
import type { ToolSpec } from '../../../../src/core/infrastructure/ai/tools/base/ToolSpec.js';

/** Simulate the provider omitting the handoff between the first cart write and its correction. */
export function omitCartCorrectionHandoff(coordinator: VoiceDelegationCoordinator, quantities: ReadonlyMap<string, number>, trace: string): void {
  const created = coordinator.created.bind(coordinator);
  coordinator.created = async (...args) => {
    if (quantities.get(args[0].identity.conversationId) === 2) {
      appendFileSync(trace, JSON.stringify({ stage: 'omitted-handoff', at: Date.now() }) + '\n');
      return;
    }

    return created(...args);
  };
}

export type CartState = { quantity: number; withoutCheese: number; revision: number };
export interface CartStore {
  read(conversation: string): CartState;
  save(conversation: string, state: CartState): void;
}

/** One disposable order per conversation. Checkout records every invocation, including duplicates. */
export function driveThroughCart(trace: string, quantities: Map<string, number>, store?: CartStore): ToolSpec {
  const quantityInput = z.object({ quantity: z.number().int().min(0).max(20) }).strict();
  const cartSnapshot = quantityInput.extend({
    withoutCheese: z.number().int().nonnegative(),
    revision: z.number().int().nonnegative()
  });
  const parameters = {
    type: 'object' as const,
    properties: { quantity: { type: 'integer', minimum: 0, maximum: 20 } },
    required: ['quantity'],
    additionalProperties: false
  };
  const revisions = new Map<string, number>();
  const withoutCheese = new Map<string, number>();
  const read = (conversation: string): CartState => store?.read(conversation) ?? {
    quantity: quantities.get(conversation) ?? 0, withoutCheese: withoutCheese.get(conversation) ?? 0,
    revision: revisions.get(conversation) ?? 0
  };
  const editInput = quantityInput.extend({
    expectedRevision: z.number().int().nonnegative(),
    operation: z.enum(['add', 'set']),
    withoutCheese: z.number().int().min(0).max(20)
  });
  const record = (stage: string, quantity: number, runId?: string, cart?: { revision: number; withoutCheese: number; conversationId: string; arguments: z.infer<typeof editInput> }) =>
    appendFileSync(trace, JSON.stringify({ stage, quantity, runId, ...cart, at: Date.now() }) + '\n');

  return {
    id: 'drive_through_cart',
    voiceResource: ({ conversationId }) => {
      const state = read(conversationId);
      return { resourceId: 'cart', revision: state.revision,
        confirmation: state.quantity + ' tacos, ' + state.withoutCheese + ' without cheese.' };
    },
    description: 'Manage the taco order for this conversation.',
    isEnabled: true,
    functions: [
      {
        schema: { name: 'read_taco_cart', description: 'Read the current saved cart and its revision. An empty cart starts at revision zero.',
          parameters: { type: 'object', properties: {}, additionalProperties: false } },
        voiceAnswer: value => {
          const saved = cartSnapshot.safeParse(value);
          if (!saved.success || saved.data.withoutCheese > saved.data.quantity) return undefined;

          const { quantity, withoutCheese } = saved.data;
          if (quantity === 0) return 'Your cart is empty.';

          return quantity + (quantity === 1 ? ' taco' : ' tacos') + (withoutCheese ? ', ' + withoutCheese + ' without cheese.' : '.');
        },
        handler: (_args, _user, conversation, context) => {
          assert(conversation);
          const state = read(conversation);
          record('cart-read', state.quantity, context?.runId);

          return state;
        }
      },
      {
        schema: {
          name: 'edit_taco_cart',
          description: 'Edit the selected pickup cart. Add increments the existing counts; set replaces the entire cart. Quantity is the total tacos in this edit, including the withoutCheese subset.',
          parameters: { ...parameters, properties: { ...parameters.properties,
            expectedRevision: { type: 'integer', minimum: 0, description: 'Current revision from the cart snapshot or read_taco_cart. Read the cart when the revision is unknown, including after reopening a conversation.' },
            operation: { type: 'string', enum: ['add', 'set'] }, withoutCheese: { type: 'integer', minimum: 0, maximum: 20 } },
            required: ['quantity', 'operation', 'withoutCheese', 'expectedRevision'] }
        },
        approval: { mode: 'allow' },
        voiceReceipt: { coverage: 'The saved cart’s total number of tacos and the number without cheese.' },
        handler: (args, _user, conversation, context) => {
          assert(conversation);
          const edit = editInput.parse(args);
          assert(edit.withoutCheese <= edit.quantity);
          const current = read(conversation);
          assert.equal(edit.expectedRevision, current.revision, 'Read the current cart before retrying a stale edit');
          const quantity = edit.quantity + (edit.operation === 'add' ? current.quantity : 0);
          const plain = edit.withoutCheese + (edit.operation === 'add' ? current.withoutCheese : 0);
          assert(quantity <= 20);

          const revision = current.revision + 1;
          if (store) store.save(conversation, { quantity, withoutCheese: plain, revision });
          else {
            quantities.set(conversation, quantity);
            withoutCheese.set(conversation, plain);
            revisions.set(conversation, revision);
          }
          record('cart-updated', quantity, context?.runId, { revision, withoutCheese: plain, conversationId: conversation, arguments: edit });

          const confirmation = quantity + (quantity === 1 ? ' taco' : ' tacos') + (plain ? ', ' + plain + ' without cheese.' : '.');

          return { resourceId: 'cart', revision, quantity, withoutCheese: plain, confirmation };
        }
      },
      {
        schema: {
          name: 'checkout_taco_order',
          description: 'Place the current taco order for the specified number of tacos. Use the revision of the saved cart. Report the pickup name from the receipt.',
          parameters: { ...parameters, properties: { ...parameters.properties, revision: { type: 'integer', minimum: 1 } }, required: ['quantity', 'revision'] }
        },
        approval: { mode: 'always', mandatory: true, summary: 'Place the current taco order' },
        handler: (args, _user, conversation, context) => {
          assert(conversation);
          const { quantity: tacos, revision } = quantityInput.extend({ revision: z.number().int().positive() }).parse(args);
          const current = read(conversation);
          assert.equal(revision, current.revision, 'The approved cart revision must still be current');
          assert(tacos > 0 && tacos === current.quantity, 'The approved quantity must match the current cart');
          record('checkout', tacos, context?.runId);

          return { tacos, pickupName: 'Orchid' };
        }
      }
    ]
  };
}
