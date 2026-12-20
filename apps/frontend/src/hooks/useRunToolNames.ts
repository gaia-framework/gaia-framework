import { useEffect, useMemo, useState } from 'react';
import { resolveRunToolNames } from '../utils/runTools';
import { interactiveFunction, offersInteractiveAnswers } from '../utils/toolPresentation';
import { useServices } from './useServices';
import { useAssistant } from './useAssistant';
import { useInteractivePreference } from './useInteractivePreference';
import { useSettings } from './useSettings';

export function useRunToolNames(supportsInteractive: boolean, requestScope?: string) {
  const { activeAssistantId, currentAssistant } = useAssistant();
  const { settings } = useSettings();
  const { toolService } = useServices();
  const { scope, mode } = useInteractivePreference();
  const eligible = supportsInteractive && !activeAssistantId && !currentAssistant && mode !== 'off';
  const discovery = useMemo(() => eligible && scope ? { toolService, scope } : undefined, [eligible, scope, toolService]);
  const [verified, setVerified] = useState<typeof discovery>();

  // The preference can outlive a deployment of the preview. Fail closed if
  // discovery fails and never delay ordinary chat while the catalog loads.
  useEffect(() => {
    if (!discovery) return;
    let active = true;
    void discovery.toolService.listTools().then(tools => {
      if (active && offersInteractiveAnswers(tools)) setVerified(discovery);
    }).catch(() => {
      if (active) setVerified(undefined);
    });
    return () => { active = false; };
  }, [discovery]);

  const available = discovery !== undefined && verified === discovery;
  const onRequestScope = available && mode === 'on-request' ? scope : undefined;
  const requested = !!onRequestScope && requestScope === onRequestScope;
  const allow = available && (mode === 'automatic' || requested);
  const runToolNames = useMemo(() => {
    const names = resolveRunToolNames(currentAssistant, settings.enabledTools, activeAssistantId);
    return allow && names ? [...names, interactiveFunction] : names;
  }, [activeAssistantId, currentAssistant, settings.enabledTools, allow]);

  return { runToolNames, onRequestScope, requested };
}
