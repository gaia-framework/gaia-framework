import { z } from 'zod';
import { describeTrimmedNonblankText } from '../../../../../../../shared/http/openapi/normalizedTextHttpSchema.js';
import { CreateRunRequestSchema } from '../../../requests/runs/CreateRunRequestSchema.js';
import { ExtendRunPolicyRequestSchema, ExtendSharedBudgetRequestSchema } from '../../../requests/runs/ExtendRunBudgetRequestSchema.js';
import { DateTimeSchema, MessageInputHttpSchema, ToolReferenceInputSchema } from '../../../openapi/coreSchemas.js';

export const CreateRunHttpRequestSchema = CreateRunRequestSchema.extend({
  content: z.array(MessageInputHttpSchema).min(1),
  tools: z.array(ToolReferenceInputSchema).nullable().optional(),
  workspaceIds: CreateRunRequestSchema.shape.workspaceIds.meta({
    override: ({ jsonSchema }) => {
      jsonSchema.uniqueItems = true;
    },
  }),
});

export const RunPolicyExtensionHttpRequestSchema = ExtendRunPolicyRequestSchema.extend({
  idempotencyKey: describeTrimmedNonblankText(ExtendRunPolicyRequestSchema.shape.idempotencyKey),
  limits: ExtendRunPolicyRequestSchema.shape.limits.meta({
    override: ({ jsonSchema }) => {
      jsonSchema.minProperties = 1;
    },
  }),
});
export const SharedBudgetExtensionHttpRequestSchema = ExtendSharedBudgetRequestSchema.extend({
  idempotencyKey: describeTrimmedNonblankText(ExtendSharedBudgetRequestSchema.shape.idempotencyKey),
  limits: ExtendSharedBudgetRequestSchema.shape.limits.meta({
    override: ({ jsonSchema }) => {
      jsonSchema.minProperties = 1;
    },
  }),
});

const ExecutionSettingsRequestSchema = CreateRunRequestSchema.shape.execution.unwrap();
export const RunExecutionSettingsSchema = ExecutionSettingsRequestSchema.extend({
  version: z.literal(1).optional(),
  durable: z.boolean(),
  budget: z.object({ ...ExtendSharedBudgetRequestSchema.shape.limits.shape }).optional(),
  maxToolCallRounds: ExecutionSettingsRequestSchema.shape.maxToolCallRounds.unwrap(),
  deadlineAt: DateTimeSchema.optional(),
}).meta({ id: 'CoreResolvedRunExecutionSettings' });

const usageCounter = z.number().int().nonnegative();
export const SharedExecutionBudgetSchema = z.object({
  rootRunId: z.string(), revision: usageCounter, legacyUsagePolicyUnknown: z.boolean(),
  limits: z.object({ ...ExtendSharedBudgetRequestSchema.shape.limits.shape }),
  modelRequestCount: usageCounter, admissionCount: usageCounter,
  reservedInputTokens: usageCounter, reservedOutputTokens: usageCounter, reservedCostMicroUnits: usageCounter,
  unknownInputRequests: usageCounter, unknownCostRequests: usageCounter, unresolvedCostRequests: usageCounter,
  estimatedCostMicroUnits: usageCounter, estimatedCostRequests: usageCounter,
}).meta({ id: 'CoreSharedExecutionBudget' });

export const RunPolicyRevisionSchema = z.object({
  revision: usageCounter, settings: RunExecutionSettingsSchema,
}).meta({ id: 'CoreRunPolicyRevision' });

export const RunExecutionStatusSchema = z.object({
  runId: z.string(),
  settings: RunExecutionSettingsSchema.optional(),
  consumedToolRounds: z.number().int().nonnegative(),
  compactions: z.number().int().nonnegative(),
  contextCountingSkips: z.number().int().nonnegative(),
  recoveryRequired: z.boolean(),
  budgetRequired: z.boolean(),
  policyRevision: z.number().int().nonnegative(),
  sharedBudget: SharedExecutionBudgetSchema.optional(),
  uncertainToolCallIds: z.array(z.string()),
}).meta({ id: 'CoreRunExecutionStatus' });

export const RunToolResultSchema = z.object({
  providerCallId: z.string(),
  executionStatus: z.enum(['succeeded', 'failed', 'skipped']),
  output: z.json().describe('Original tool-defined JSON output; retained media references are resolved for delivery.').optional(),
  error: z.json().describe('Original tool-defined JSON error.').optional(),
}).meta({ id: 'CoreRunToolResult' });

export const RunResumeReceiptSchema = z.object({
  runId: z.string(),
  status: z.literal('queued'),
}).meta({ id: 'CoreRunResumeReceipt' });

export const RunResumeFailureSchema = z.object({
  code: z.string().optional(),
  message: z.string(),
}).meta({ id: 'CoreRunResumeFailure' });

export const RunRecoveryRequiredEventSchema = z.object({
  runId: z.string(),
  code: z.string(),
  error: z.string(),
  retryable: z.literal(false),
}).meta({ id: 'CoreRunRecoveryRequiredEvent' });

export const RunBudgetRequiredEventSchema = RunRecoveryRequiredEventSchema.meta({ id: 'CoreRunBudgetRequiredEvent' });
