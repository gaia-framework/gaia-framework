import AccountTreeOutlinedIcon from '@mui/icons-material/AccountTreeOutlined';
import { Tooltip } from '@mui/material';
import { useSubagentConversation } from './SubagentConversationContext';

/** Conversation history stays reachable without scrolling to an earlier reply. */
export function ConversationSubagentsButton() {
  const activity = useSubagentConversation();
  if (!activity || activity.embedded) return null;

  return <Tooltip title="Conversation subagents">
    <button type="button" className="icon-button" aria-label="Conversation subagents"
      aria-haspopup="dialog" aria-expanded={activity.expanded} onClick={() => activity.open()}>
      <AccountTreeOutlinedIcon />
    </button>
  </Tooltip>;
}
