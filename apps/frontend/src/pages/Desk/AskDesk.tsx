import { useEffect, useRef, useState } from 'react';
import { FiArrowRight } from 'react-icons/fi';
import { useSharedComposerDrafts } from '../../contexts/ComposerDrafts';
import { useAuth } from '../../hooks/useAuth';
import { useConversation } from '../../hooks/useConversation';
import useModels from '../../hooks/useModels';
import { useServices } from '../../hooks/useServices';
import MailToolSettings from './MailToolSettings';

const starters = [
  ['Draft an email', 'Help me draft an email to ', 'prepare_desk_mail'],
  ['Summarize unread mail', 'Summarize my unread email and flag anything that needs a reply.', 'prepare_desk_action'],
  ['Organize mail', 'Help me organize my inbox. Suggest changes for review.', 'prepare_desk_action'],
  ['Track a reply', 'Remind me if I haven’t received a reply from ', 'track_mail_reply'],
  ['Schedule a briefing', 'Set up an inbox briefing every weekday at ', 'schedule_mail_briefing'],
  ['Manage mail checks', 'Show my reply follow-ups and inbox briefings. Ask me which to stop before proposing a change.', 'cancel_mail_tracking'],
] as const;

export default function AskDesk({ close }: Readonly<{ close: () => void }>) {
  const { currentUser } = useAuth();
  const { conversationService } = useServices();
  const { addConversation, setActiveConversation } = useConversation();
  const { selectedModel, modelCatalog, catalogStatus } = useModels();
  const [alternative, setAlternative] = useState('');
  const defaultSupport = modelCatalog?.find(model => model.id === selectedModel)?.supportsTools;
  const supported = modelCatalog?.filter(model => model.supportsTools) ?? [];
  const custom = supported.find(model => model.id === alternative)?.id;
  const model = defaultSupport === false ? custom : selectedModel;
  const drafts = useSharedComposerDrafts();
  const [selection, setSelection] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const ready = currentUser && drafts && model && catalogStatus !== 'loading';

  useEffect(() => () => request.current?.abort(), []);

  async function openChat() {
    if (!ready || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const active = () => drafts.active && !controller.signal.aborted;
    setBusy(true);

    try {
      const id = await addConversation('Mail assistance', model, undefined, undefined, { activate: false, fresh: false });
      if (!active()) return;
      if (!id) throw new Error('Missing conversation');
      const chat = await conversationService.getConversationById(id);
      if (!active()) return;
      if (chat.id !== id || chat.userId !== currentUser.id || chat.fresh !== false || chat.projectId || chat.assistantId)
        throw new Error('Unexpected conversation');

      const entry = drafts.forKey('chat:' + id);
      const draft = entry.get();
      if (draft.text || draft.files.length || draft.images.length || draft.submitting || draft.reading)
        throw new Error('Nonempty draft');

      entry.update({ text: starters[selection][1] });
      await setActiveConversation(id);
    } catch {
      if (active()) setError('Couldn’t verify the new chat. Nothing was sent. Check your chats before trying again.');
    } finally {
      request.current = null;
      if (active()) setBusy(false);
    }
  }

  return <section className="desk-form desk-ask">
    <div className="desk-line"><h2 tabIndex={-1}>Ask GAIA about mail</h2>
      <button type="button" onClick={close} disabled={busy}>Cancel</button>
    </div>
    <p>Choose a starting point. Edit the request in chat or start a voice call.</p>
    <div className="desk-starters" role="group" aria-label="Mail requests">
      {starters.map(([label], index) => <button type="button" key={label} disabled={busy}
        aria-pressed={selection === index} onClick={() => setSelection(index)}>{label}</button>)}
    </div>
    <div className="desk-prompt" aria-live="polite">{starters[selection][1].trimEnd()}{starters[selection][1].endsWith(' ') && '…'}</div>
    {defaultSupport === false && (supported.length ? <label>{"This model can’t use tools. Choose one for this chat"}
      <select value={custom ?? ''} onChange={event => setAlternative(event.target.value)} disabled={busy}>
        <option value="" disabled>Select a model</option>
        {supported.map(row => <option key={row.id} value={row.id}>{row.id}</option>)}
      </select>
    </label> : <p role="status">This model can’t use mail tools. Choose a model that supports tools in chat settings.</p>)}
    {catalogStatus === 'loading' && <p role="status">Checking chat models…</p>}
    {defaultSupport === undefined && catalogStatus !== 'loading' && <p role="status">Tool support for this chat model is unconfirmed.</p>}
    <MailToolSettings tool={starters[selection][2]} busy={busy} />
    <p>Opens a new regular chat, even if Fresh is your default. Nothing is sent automatically.</p>
    {error && <p role="alert">{error}</p>}
    <div className="desk-actions">
      <button type="button" className="desk-primary" onClick={() => void openChat()} disabled={busy || !ready || !!error}>
        {busy ? 'Opening…' : 'Open new chat'} <FiArrowRight aria-hidden />
      </button>
    </div>
  </section>;
}
