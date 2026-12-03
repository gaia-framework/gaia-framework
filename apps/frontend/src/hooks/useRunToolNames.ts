import { useMemo } from 'react';
import { resolveRunToolNames } from '../utils/runTools';
import { useAssistant } from './useAssistant';
import { useSettings } from './useSettings';

export function useRunToolNames(): string[] | undefined {
  const { activeAssistantId, currentAssistant } = useAssistant();
  const { settings } = useSettings();

  return useMemo(
    () => resolveRunToolNames(currentAssistant, settings.enabledTools, activeAssistantId),
    [activeAssistantId, currentAssistant, settings.enabledTools],
  );
}
