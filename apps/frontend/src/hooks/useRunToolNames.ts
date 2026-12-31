import { useEffect, useMemo, useState } from 'react';
import { resolveRunToolNames } from '../utils/runTools';
import { interactiveFunction, offersInteractiveAnswers } from '../utils/toolPresentation';
import { useServices } from './useServices';
import { useAssistant } from './useAssistant';
import { useInteractivePreference } from './useInteractivePreference';
import { useCodeAccess } from '../pages/Code/access/useCodeCapabilities';
import { taskToolsForPolicy } from '../utils/codeChatTools';
import { useSettings } from './useSettings';

export function useRunToolNames(supportsInteractive: boolean, requestScope?: string) {
  const { activeAssistantId, currentAssistant } = useAssistant();
  const { settings } = useSettings();
  const { toolService } = useServices();
  const { scope, mode } = useInteractivePreference();
  const personal = supportsInteractive && !activeAssistantId && !currentAssistant;
  const requestedPolicy = personal && scope && settings.codeChat?.scope === scope
    ? settings.codeChat.policy : undefined;
  const requestedSuggestions = personal && !!scope && settings.codeSuggestionsFor === scope;
  const { caps } = useCodeAccess(!!requestedPolicy || requestedSuggestions);
  const suggestions = requestedSuggestions && caps?.chatDelegation && caps.canCreate;
  const taskTools = !!requestedPolicy && caps?.chatTasks && caps.chatTaskPolicy === requestedPolicy;
  const eligible = personal && mode !== 'off';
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
    if (suggestions && names) names.push('prepare_code_task');
    if (taskTools && names && requestedPolicy) {
      for (const name of taskToolsForPolicy(requestedPolicy)) if (!names.includes(name)) names.push(name);
    }
    return allow && names ? [...names, interactiveFunction] : names;
  }, [activeAssistantId, currentAssistant, settings.enabledTools, allow, suggestions, taskTools, requestedPolicy]);

  return { runToolNames, onRequestScope, requested };
}
