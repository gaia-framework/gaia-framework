import { hasExplicitToolAllowlist, type RunToolAssistant } from '../../../utils/runTools';
import { buildSettingsHash } from '../../Modals/Settings/settingsRoute';
import './ComputerSelector.css';

export function ComputerToolsHint({ computerId, toolNames, assistant }: Readonly<{
  computerId: string; toolNames: string[] | undefined; assistant?: RunToolAssistant | null;
}>) {
  if (!computerId || toolNames === undefined || toolNames.some(name => name.startsWith('workspace_'))) return null;
  return <p className="chat-computer-tool-hint"><output>
    {hasExplicitToolAllowlist(assistant)
      ? 'This assistant has no workspace tools. Choose an assistant with workspace tools to request work on this Computer.'
      : <>Workspace tools are off for this chat. Enable them in <a href={buildSettingsHash('tools')}>Settings → Tools</a> so the AI can request work on this Computer.</>}
  </output></p>;
}
