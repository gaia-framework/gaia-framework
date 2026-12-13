import { createContext } from 'react';
import type { SendRunChatMessageOptions } from '../../../services/RunChatService';

// The exact object belongs to one uninterrupted opt-in. It stays in memory
// across navigation and is never serialized into a Run request.
export const RunConsent = createContext<SendRunChatMessageOptions['companion']>(undefined);

// Allow an explicit return to a pending request even with inline text mode off.
export const ReviewCompanionRun = createContext<string | undefined>(undefined);

/** Only the active run may replace its status row. The portal target stays
 * mounted when an in-progress message acquires its server ID or moves. */
export const RunDock = createContext<{
  runId: string;
  conversationId: string;
  closing?: boolean;
  mount: (element: HTMLDivElement | null) => void;
} | null>(null);
