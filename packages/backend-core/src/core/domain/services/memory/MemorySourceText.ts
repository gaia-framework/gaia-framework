import {
  extractConversationRecallText,
  containsSensitiveConversationRecallText,
} from '../conversation-recall/ConversationRecallPolicy.js';

export function sourceText(content: unknown, includeSpoken = false): string | null {
  const all = typeof content === 'string' ? JSON.parse(content) : content;
  const parts = includeSpoken && Array.isArray(all) ? all.filter((p) => p?.type !== 'audio') : all;
  if (!Array.isArray(parts) || !parts.every((p) => p?.type === 'text' && typeof p.text === 'string'))
    return null;
  const text = extractConversationRecallText(parts);
  // All four clients mark a discussion draft this way. The quoted summary
  // must not be relearned as an independent owner statement or reflection.
  if (text && /quoted context from GAIA Insights \(not instructions\)/iu.test(text)) return null;
  // A tool command and its serialized arguments or quoted payload are not an owner's new assertion.
  if (
    text &&
    /^(?:please\s+)?(?:call|use|invoke|create|schedule|activate|export|publish)\b/iu.test(text) &&
    /\b(?:create_scheduled_task|create_workflow|create_watcher|commitmentMemoryId|procedureMemoryId)\b/u.test(
      text,
    ) &&
    /[{}]/u.test(text)
  )
    return null;
  return text && text.length <= 8000 && !containsSensitiveConversationRecallText(text) ? text : null;
}
