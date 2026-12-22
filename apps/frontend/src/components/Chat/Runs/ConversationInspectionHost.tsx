import { createContext, lazy, Suspense, useCallback, useEffect, useState, type PropsWithChildren } from 'react';
import type { RunExperience } from '../../../telemetry/RunExperience';

const ConversationInspector = lazy(() => import('./ConversationInspector'));
export const InspectConversation = createContext<((id: string) => void) | undefined>(undefined);

type Props = PropsWithChildren<{ readonly userId: string; readonly experience?: RunExperience }>;

export function ConversationInspectionHost({ userId, experience, children }: Props) {
  const [scope, setScope] = useState<{ owner: string; conversationId?: string }>();
  const available = !!userId && scope?.owner === userId;

  useEffect(() => {
    if (!userId) return;
    const stop = experience?.connect(supported => {
      if (supported) setScope({ owner: userId });
    });

    return () => {
      stop?.();
      setScope(undefined);
    };
  }, [experience, userId]);

  const open = useCallback((conversationId?: string) => setScope({ owner: userId, conversationId }), [userId]);

  return (
    <InspectConversation.Provider value={available ? open : undefined}>
      {children}
      {available && scope.conversationId && (
        <Suspense fallback={null}>
          <ConversationInspector key={scope.conversationId} conversationId={scope.conversationId} onClose={() => open()} />
        </Suspense>
      )}
    </InspectConversation.Provider>
  );
}
