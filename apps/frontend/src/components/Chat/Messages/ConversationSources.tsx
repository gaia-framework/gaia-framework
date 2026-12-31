import { useContext, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ForumOutlinedIcon from '@mui/icons-material/ForumOutlined';
import { ConversationContext } from '../../../contexts/ConversationContext';
import { useServices } from '../../../hooks/useServices';
import type { ChatMessage } from '../../../types';

type Source = NonNullable<ChatMessage['conversationSources']>[number];

function sourceDate(timestamp?: string): Date | undefined {
  if (!timestamp) return undefined;
  const date = new Date(timestamp);
  // Older APIs could turn a missing assistant timestamp into the Unix epoch.
  return Number.isFinite(date.getTime()) && date.getTime() !== 0 ? date : undefined;
}

function SourcePreview({ source, origin, answer }: Readonly<{ source: Source; origin: string; answer: string }>) {
  const { messageService } = useServices();
  const { conversationId, messageId } = source;
  const [excerpt, setExcerpt] = useState<string>();
  const [failure, setFailure] = useState<'unavailable' | 'retry'>();
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let pending: AbortController | undefined;
    async function load(signal: AbortSignal) {
      try {
        const page = await messageService.getPage(conversationId, {
          aroundMessageId: messageId,
          sourceConversationId: origin,
          answerMessageId: answer,
          limit: 1,
        }, { signal });
        if (signal.aborted) return;
        const row = page.messages.find(item => item.id === messageId && (!item.conversationId || item.conversationId === conversationId));
        if (!row) return setFailure('unavailable');
        const text = row.content.flatMap(item => item.type === 'text' ? [item.text] : []).join(' ');
        setExcerpt(text.length > 700 ? text.slice(0, 700) + '…' : text || 'Open the original message for details.');
      } catch (error) {
        if (signal.aborted) return;
        const status = (error as { status?: number })?.status;
        setFailure(status === 403 || status === 404 ? 'unavailable' : 'retry');
      }
    }

    // Access can change on another device while this tab is in the background.
    function refresh() {
      pending?.abort();
      setExcerpt(undefined);
      setFailure(undefined);
      if (document.visibilityState !== 'visible') return;
      pending = new AbortController();
      void load(pending.signal);
    }

    refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      pending?.abort();
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [origin, answer, conversationId, messageId, messageService, attempt]);

  if (failure === 'unavailable') return <span className="chat-source-state" role="status">This source is no longer available.</span>;
  if (failure === 'retry') return <div className="chat-source-state">
    <span role="status">Couldn’t check this source.</span>{' '}
    <button type="button" className="chat-source-more" onClick={() => setAttempt(value => value + 1)}>Retry</button>
  </div>;
  if (!excerpt) return <span className="chat-source-state" role="status">Checking access…</span>;
  return <div className="chat-source-excerpt">
    <p>{excerpt}</p>
    <Link to={'/conversations/' + encodeURIComponent(conversationId) + '?' + new URLSearchParams({ messageId, fromChat: origin, fromAnswer: answer })}>
      Open original message
    </Link>
  </div>;
}

export function ConversationSources({ message, origin }: Readonly<{ message: ChatMessage; origin?: string }>) {
  const numbers = useContext(ConversationContext)?.titleNumbers;
  const [selected, setSelected] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (!selected) return;
    const dismiss = () => {
      if (document.visibilityState === 'hidden') setSelected(undefined);
    };
    document.addEventListener('visibilitychange', dismiss);
    return () => document.removeEventListener('visibilitychange', dismiss);
  }, [selected]);
  const answer = message.id;
  if (!origin || !answer || message.role !== 'assistant') return null;
  const sources = message.conversationSources ?? [];
  if (!sources.length) return null;

  const multiple = sources.length > 1;
  return <div className="chat-sources">
    {sources.slice(0, expanded ? sources.length : 1).map((source, index) => {
      const key = [origin, answer, source.conversationId, source.messageId].join('/');
      const open = selected === key;
      const repeated = sources.some(other => other !== source && other.conversationId === source.conversationId);
      const titleNumber = numbers?.get(source.conversationId);
      const date = sourceDate(source.timestamp);
      return <div className="chat-source" key={key}>
        <button type="button" className="chat-source-toggle" aria-expanded={open}
          onClick={() => setSelected(open ? undefined : key)}>
          <ForumOutlinedIcon fontSize="small" />
          <span className="chat-source-label">
            <span className="chat-source-heading">
              <span className="chat-source-title" title={source.title}>
                {multiple && (!titleNumber || repeated) ? 'Source ' + (index + 1) : 'Earlier chat'} · {source.title || 'Untitled chat'}
              </span>
              {titleNumber && <span>({titleNumber})</span>}
            </span>
            {date && <time dateTime={source.timestamp}>
              {date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
            </time>}
          </span>
          <ExpandMoreIcon className="chat-source-chevron" fontSize="small" />
        </button>
        {open && <SourcePreview source={source} origin={origin} answer={answer} />}
      </div>;
    })}
    {multiple && <button type="button" className="chat-source-more" aria-expanded={expanded} onClick={() => {
      if (expanded) setSelected(undefined);
      setExpanded(!expanded);
    }}>
      {expanded ? 'Show fewer sources' : '+' + (sources.length - 1) + (sources.length === 2 ? ' more source' : ' more sources')}
    </button>}
  </div>;
}
