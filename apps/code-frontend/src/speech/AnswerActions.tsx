import { createContext, useContext, useState, useEffect } from 'react';
import { FiCheck, FiCopy, FiEdit2, FiSquare, FiVolume2 } from 'react-icons/fi';
import { LuQuote } from 'react-icons/lu';
import type { InsertTurn } from '../components/conversation/turnDraft';
import type { CodeSpeechClient, SpeechClip, VoiceChoice } from '@gaia-framework/code-preview-client';

export type AudioActions = {
  api: CodeSpeechClient;
  selected?: VoiceChoice;
  stop: () => void;
  addTranscript?: (text: string) => string;
  toggle: (key: string, load: (signal: AbortSignal, part: number) => Promise<SpeechClip>) => void;
  playing?: string;
  failed?: string;
};

export const SpeechContext = createContext<AudioActions | undefined>(undefined);

type PlaybackAction = {
  key: string;
  label: string;
  stopLabel: string;
  error: string;
  load: Parameters<AudioActions['toggle']>[1];
};

type TurnActions = { text: string; insertTurn?: InsertTurn };

export function PromptActions({ text, insertTurn }: Readonly<TurnActions>) {
  return (
    <fieldset className="code-run answer-actions prompt-actions" aria-label="Your message">
      <MessageControls
        text={text}
        copyLabel="Copy prompt"
        draftLabel="Reuse prompt"
        addToDraft={insertTurn && ((message) => insertTurn('reuse', message))}
      />
    </fieldset>
  );
}

export function AnswerActions({
  id,
  turn,
  text,
  insertTurn,
}: Readonly<TurnActions & { id: string; turn: number }>) {
  const sound = useContext(SpeechContext);
  const choice = sound?.selected;
  const audio: PlaybackAction | undefined =
    sound && choice
      ? {
          key: id + ':' + turn,
          label: 'Read aloud',
          stopLabel: 'Stop reading',
          error: 'Unable to play. Check Speech settings.',
          load: (signal, part) => sound.api.synthesize(id, turn, part, choice, signal),
        }
      : undefined;

  return (
    <MessageControls
      text={text}
      audio={audio}
      copyLabel="Copy answer"
      draftLabel="Quote reply"
      addToDraft={insertTurn && ((message) => insertTurn('quote', message))}
    />
  );
}

export function VoiceActions({ id, lineId, text }: Readonly<{ id: string; lineId?: string; text: string }>) {
  const sound = useContext(SpeechContext);
  const audio: PlaybackAction | undefined =
    sound && id && lineId
      ? {
          key: lineId,
          label: 'Play original audio',
          stopLabel: 'Stop playback',
          error: 'Recording unavailable.',
          load: (signal) => sound.api.replay(id, lineId, signal),
        }
      : undefined;

  return (
    <fieldset className="code-run answer-actions" aria-label="Voice message">
      <MessageControls
        text={text}
        audio={audio}
        copyLabel="Copy transcript"
        addToDraft={sound?.addTranscript}
      />
    </fieldset>
  );
}

function MessageControls({
  text,
  audio,
  copyLabel,
  addToDraft,
  draftLabel = 'Add to draft',
}: Readonly<{
  text: string;
  audio?: PlaybackAction;
  copyLabel: string;
  addToDraft?: (text: string) => string;
  draftLabel?: 'Add to draft' | 'Quote reply' | 'Reuse prompt';
}>) {
  const [copied, setCopied] = useState('');
  const sound = useContext(SpeechContext);
  const playing = !!audio && audio.key === sound?.playing;
  const action = playing ? audio.stopLabel : audio?.label;
  const failure = audio && sound?.failed === audio.key ? audio.error : '';

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(''), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <>
      <button
        type="button"
        aria-label={copyLabel}
        title={copyLabel}
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setCopied('Copied');
          } catch {
            setCopied('Select text to copy.');
          }
        }}
      >
        {copied === 'Copied' ? <FiCheck /> : <FiCopy />}
      </button>
      {sound && audio && (
        <button
          type="button"
          aria-label={action}
          title={action}
          onClick={() => sound.toggle(audio.key, audio.load)}
        >
          {playing ? <FiSquare fill="currentColor" /> : <FiVolume2 />}
        </button>
      )}
      {addToDraft && (
        <button
          type="button"
          title={draftLabel}
          aria-label={draftLabel}
          onClick={() => setCopied(addToDraft(text))}
        >
          {draftLabel === 'Quote reply' ? <LuQuote /> : <FiEdit2 />}
        </button>
      )}
      <output>{copied || failure}</output>
    </>
  );
}
