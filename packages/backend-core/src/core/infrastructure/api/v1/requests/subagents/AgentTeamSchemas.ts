import { z } from 'zod';

export const Key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/);
const Revision = z.number().int().min(1);
const Name = z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u);
const Text = z.string().trim().min(1).max(2000);
const Instructions = z.string().trim().min(1).max(12_000);

const RoleSpec = z.strictObject({ key: Key, name: Name, assistantId: z.uuid().optional() });
export const FallbackModels = z.array(z.string().min(1).max(255).regex(/^\S+$/u)).max(3)
  .refine(models => new Set(models).size === models.length, 'Choose distinct backup models.');
const PresetRole = RoleSpec.extend({ fallbackModels: FallbackModels.optional() });
export const Role = RoleSpec.extend({ subagentId: z.uuid().optional(), bindingRevision: Revision.optional() });
export const Strategy = z.enum(['lead', 'hybrid', 'automatic', 'supervised']);
export const Requirements = z.strictObject({
  maxRequests: Revision.max(1000).optional(),
  resultSchema: z.strictObject({
    type: z.literal('object'),
    properties: z.record(Key, z.strictObject({ type: z.enum(['string', 'integer', 'number', 'boolean']) })),
    required: z.array(Key).max(12),
  }).optional(),
  expectedResult: Text.optional(),
  requiredFindings: z.array(Key).max(4).optional(),
  requiredArtifacts: z.array(Key).max(4).optional(),
  resources: z.array(Key).max(8).optional(),
  readResources: z.array(Key).max(8).optional(),
  independentReview: z.boolean().optional(),
  maxAttempts: Revision.max(64).optional(),
});

export const TaskSpec = Requirements.extend({
  key: Key, role: Key, instructions: Instructions, acceptance: Text,
  dependsOn: z.array(Key).max(64), allowMessages: z.boolean().optional(),
});
export const Preset = z.strictObject({
  name: Name, roles: z.array(PresetRole).min(1).max(64),
  strictRoles: z.boolean().optional(), strategy: Strategy.optional(),
  objective: Text.optional(), tasks: z.array(TaskSpec).min(1).max(64).optional(),
  projectId: z.uuid().optional(),
  shareKnowledge: z.boolean().optional(),
});
export const ReplacePreset = Preset.extend({ expectedRevision: Revision });
export const Plan = z.strictObject({
  strategy: Strategy.optional(),
  objective: Text,
  roles: z.array(Role).min(1).max(64),
  tasks: z.array(TaskSpec).min(1).max(64),
});
export const Edit = z.strictObject({
  strategy: Strategy.optional(),
  expectedRevision: Revision,
  roles: z.array(Role).min(1).max(64).optional(),
  tasks: z.array(TaskSpec).min(1).max(64).optional(),
}).refine(value => value.roles || value.tasks || value.strategy);

export const Input = z.strictObject({ taskKey: Key, revision: Revision, findingKey: Key });
export const Finding = z.strictObject({ artifactKeys: z.array(Key).max(4).optional(), key: Key, text: Text, mediaIds: z.array(z.uuid()).max(4).optional() });

export const Assign = z.strictObject({
  expectedTaskRevision: Revision, expectedBindingRevision: Revision, inputs: z.array(Input).max(8),
});

export const Decide = z.strictObject({
  expectedTaskRevision: Revision,
  attempt: Revision.optional(),
  childRunId: z.uuid().optional(),
  decision: z.enum(['accept', 'revise', 'block', 'abandon']),
  reason: Text,
  findings: z.array(Finding).max(4).optional(),
  instructions: Instructions.optional(),
});

export const Cursor = z.strictObject({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export const NoteKind = z.enum(['info', 'question', 'answer', 'blocker', 'handoff', 'review', 'broadcast', 'assistance']);
export const Publish = z.strictObject({
  key: Key, expectedVersion: z.number().int().min(0), title: Name, text: z.string().trim().min(1).max(8000), mediaIds: z.array(z.uuid()).max(4),
});
export const Note = z.strictObject({ noteKind: NoteKind.optional(), replyTo: z.uuid().optional(), to: Key, text: z.string().trim().min(1).max(4000) });
