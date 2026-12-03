import { z } from 'zod';
import { WORKSPACE_GUI_INPUT_ACTIONS } from '../../../../../shared/domain/models/workspaces/WorkspaceGuiAction.js';

const positive = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);
export const workspaceGuiStateSchema = z.object({ workspaceId: z.string(), parentRunId: z.string(), generation: positive,
  control: z.object({ revision: positive, epoch: positive,
    controller: z.discriminatedUnion('kind', [z.object({ kind: z.literal('run') }),
      z.object({ kind: z.literal('human'), currentView: z.boolean() })]),
    pendingInput: z.object({ commandId: z.string().regex(/^[a-f0-9]{64}$/), action: z.enum(WORKSPACE_GUI_INPUT_ACTIONS) }).nullable(),
  }).nullable(),
}).meta({ id: 'WorkspaceGuiState' });
export const workspaceGuiCommandSchema = z.object({ commandId: z.string().regex(/^[a-f0-9]{64}$/),
  action: z.enum(WORKSPACE_GUI_INPUT_ACTIONS), success: z.boolean() }).meta({ id: 'WorkspaceGuiCommand' });
export const workspaceGuiScreenshotSchema = z.object({ image: z.string().min(1).max(16_777_216).regex(/^[A-Za-z0-9+/]+={0,2}$/),
  mimeType: z.literal('image/png') }).meta({ id: 'WorkspaceGuiScreenshot' });
