import { z } from 'zod';
import { GOOGLE_CAPABILITIES } from '../../../../../shared/integrations/google/GoogleIntegrationService.js';
import { MICROSOFT_CAPABILITIES } from '../../../../../shared/integrations/microsoft/MicrosoftIntegrationService.js';

export const googleCapabilitiesSchema = z.array(z.enum(GOOGLE_CAPABILITIES))
  .max(GOOGLE_CAPABILITIES.length).transform(value => [...new Set(value)]);
export const microsoftCapabilitiesSchema = z.array(z.enum(MICROSOFT_CAPABILITIES))
  .max(MICROSOFT_CAPABILITIES.length).transform(value => [...new Set(value)]);

export const integrationAccountIdSchema = z.string().min(1).max(256);
export const googleServiceSchema = z.enum(['gmail', 'drive', 'calendar']);
export const microsoftServiceSchema = z.enum(['outlook', 'onedrive', 'calendar']);

const oauthFields = {
  providerAccountId: integrationAccountIdSchema.optional(),
  redirectUri: z.string().max(2048),
};

export const googleOAuthStartSchema = z.object({
  capabilities: googleCapabilitiesSchema.refine(value => value.length > 0), ...oauthFields,
}).strict();
export const microsoftOAuthStartSchema = z.object({
  capabilities: microsoftCapabilitiesSchema.refine(value => value.length > 0), ...oauthFields,
}).strict();
export const googleCapabilitiesUpdateSchema = z.object({ enabledCapabilities: googleCapabilitiesSchema }).strict();
export const microsoftCapabilitiesUpdateSchema = z.object({ enabledCapabilities: microsoftCapabilitiesSchema }).strict();
export const integrationDefaultSchema = z.object({ providerAccountId: integrationAccountIdSchema }).strict();
export const preferredCalendarSchema = z.object({ calendarId: z.string().min(1).max(2048) }).strict();
export const workspaceOAuthCallbackSchema = z.object({
  state: z.string().min(1).max(256),
  code: z.string().max(4096).optional(),
  error: z.string().max(256).optional(),
});
