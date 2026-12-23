import { z } from 'zod';

export const Key = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,47}$/);
const Revision = z.number().int().min(1);
const Name = z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Zl}\p{Zp}]+$/u);
const Text = z.string().trim().min(1).max(2000);
const Instructions = z.string().trim().min(1).max(12_000);

const PresetRole = z.strictObject({ key: Key, name: Name, assistantId: z.uuid().optional() });
export const Role = PresetRole.extend({ subagentId: z.uuid().optional(), bindingRevision: Revision.optional() });
export const Preset = z.strictObject({ name: Name, roles: z.array(PresetRole).min(1).max(64) });
export const ReplacePreset = Preset.extend({ expectedRevision: Revision });

export const TaskSpec = z.strictObject({
  key: Key, role: Key, instructions: Instructions, acceptance: Text,
  dependsOn: z.array(Key).max(64), allowMessages: z.boolean().optional(),
});
export const Plan = z.strictObject({
  objective: Text,
  roles: z.array(Role).min(1).max(64),
  tasks: z.array(TaskSpec).min(1).max(64),
});
export const Edit = z.strictObject({
  expectedRevision: Revision,
  roles: z.array(Role).min(1).max(64).optional(),
  tasks: z.array(TaskSpec).min(1).max(64).optional(),
}).refine(value => value.roles || value.tasks);

export const Input = z.strictObject({ taskKey: Key, revision: Revision, findingKey: Key });
export const Finding = z.strictObject({ key: Key, text: Text, mediaIds: z.array(z.uuid()).max(4).optional() });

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
export const Note = z.strictObject({ to: Key, text: z.string().trim().min(1).max(1000) });
