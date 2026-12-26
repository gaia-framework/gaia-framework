import { useContext, useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { FiMic, FiMicOff, FiHeadphones, FiPhoneOff, FiMessageSquare, FiSettings, FiX } from 'react-icons/fi';
import type { CallLine, VoiceTarget, VoiceChoice } from '@gaia-framework/code-preview-client';
import { SpeechContext } from './AnswerActions';
import { VoiceSession } from './VoiceSession';
import { providerLabel } from './Preferences';

type Props = {
  workspace: HTMLDivElement | null;
  choice?: VoiceChoice;
  modelName?: string;
  voiceName?: string;
  sessionId?: string;
  newTask?: VoiceTarget;
  title: string;
  settings: () => void;
  finish: (id?: string) => void;
  pending: boolean;
  allowText?: boolean;
  created: (id: string) => void;
  line: (message: CallLine) => void;
};

export function VoicePanel({
  workspace,
  choice,
  modelName,
  voiceName,
  sessionId,
  newTask,
  title,
  settings,
  finish,
  pending,
  created,
  line,
  allowText,
}: Props) {
  const sound = useContext(SpeechContext)!;
  const [input, setInput] = useState('');
  const [typing, type] = useState(false);
  const [state, status] = useState<'idle' | 'connecting' | 'live' | 'finishing'>('idle');
  const [muted, mute] = useState(false);
  const [openingMic, setOpeningMic] = useState(false);
  const textInput = useRef<HTMLInputElement>(null);
  const [warning, warn] = useState('');
  const task = useRef(sessionId);
  const active = useRef<VoiceSession | undefined>(undefined);
  const latest = useRef(finish);
  latest.current = finish;
  const live = state === 'live';
  const idle = state === 'idle';
  const provider = choice && providerLabel(choice.provider);
  const model = choice && (modelName || choice.model);
  const modelLabel = model && provider && !model.toLowerCase().startsWith(provider.toLowerCase())
    ? provider + ' · ' + model
    : model;
  const onCreate = useRef(created);
  onCreate.current = created;

  useEffect(() => {
    if (live && typing) textInput.current?.focus();
  }, [live, typing]);

  useEffect(() => {
    // A new voice task selects itself without resetting the audio transport.
    if (sessionId !== task.current) latest.current();
  }, [sessionId]);

  useEffect(() => {
    function leave() {
      if (!active.current) return;
      active.current.close();
      latest.current(task.current);
    }
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      active.current?.close();
      active.current = undefined;
    };
  }, []);

  async function connect() {
    if (!choice || active.current || (!task.current && !newTask)) return;
    warn('');
    mute(false);
    status('connecting');
    try {
      const session = new VoiceSession(sound.api, {
        line,
        connected: () => status('live'),
        finishing: () => status('finishing'),
        task: (id) => {
          if (task.current !== id) {
            task.current = id;
            onCreate.current(id);
          }
        },
        failed: (message) => {
          status('idle');
          warn(message);
          active.current = undefined;
        },
      });
      active.current = session;
      await session.begin(task.current ? { sessionId: task.current } : { newTask: newTask! }, choice);
    } catch (error) {
      active.current?.close();
      active.current = undefined;
      status('idle');
      warn(
        error instanceof DOMException
          ? 'Microphone unavailable. Check your browser permission and audio input.'
          : 'Unable to start a call. Check the repository and voice settings.',
      );
    }
  }

  async function toggleMicrophone() {
    const session = active.current;
    if (!session || openingMic) return;
    warn('');
    if (!muted) {
      session.mute();
      mute(true);
      return;
    }

    setOpeningMic(true);
    try {
      await session.unmute();
      if (active.current === session) mute(false);
    } catch {
      session.mute();
      if (active.current === session) warn('Could not reopen your microphone. Check browser permissions.');
    } finally {
      setOpeningMic(false);
    }
  }

  const controls = (
    <section className="call-panel" aria-label="Voice call">
      {idle && (
        <div className="call-guide">
          <div className="call-target">
            <FiHeadphones aria-hidden="true" />
            <div>
              <b>{title}</b>
              <span>{choice ? modelLabel + ' · ' + (voiceName || choice.voice) : 'Choose a calling model in Settings'}</span>
            </div>
            <button type="button" className="icon" onClick={settings} aria-label="Voice settings">
              <FiSettings />
            </button>
            <button type="button" className="icon" onClick={() => finish()} aria-label="Close voice setup">
              <FiX />
            </button>
          </div>
          <div>
            Say <b>“Code task”</b> to give instructions, <b>“Code status”</b> for updates or{' '}
            <b>“Code answer”</b> to reply.
          </div>
          <p>
            {provider || 'Your voice provider'} receives audio and recent task context. The task saves
            transcripts and voice replies. Accepted work continues after you hang up with session permissions.
          </p>
        </div>
      )}
      {warning && <p role="alert">{warning}</p>}
      {live && allowText && typing && (
        <form
          className="voice-text"
          onSubmit={(event) => {
            event.preventDefault();
            if (active.current?.submit(input)) setInput('');
          }}
        >
          <input
            ref={textInput}
            aria-label="Type in call"
            placeholder="Type in call…"
            value={input}
            maxLength={4000}
            onChange={(event) => setInput(event.target.value)}
          />
          <button type="submit" disabled={!input.trim()}>
            Send
          </button>
        </form>
      )}
      <div className="call-bar">
        <span role="status" className={live && !muted ? 'connected' : ''}>
          {live && <span className="call-indicator" aria-hidden="true" />}
          {live
            ? muted
              ? 'Muted'
              : 'Listening'
            : idle
              ? pending
                ? 'Loading voices…'
                : warning ? 'Call unavailable' : choice ? 'Ready when you are' : 'Setup needed'
              : state === 'finishing'
                ? 'Finishing playback…'
                : 'Connecting…'}
        </span>
        {idle ? (
          <button
            className="primary"
            type="button"
            disabled={pending || !choice || !!sound.playing}
            onClick={connect}
          >
            <FiHeadphones /> {warning ? 'Reconnect' : 'Start call'}
          </button>
        ) : (
          <>
            {live && allowText && (
              <button
                type="button"
                aria-label="Type in call"
                title="Type in call"
                aria-expanded={typing}
                onClick={() => type(!typing)}
              >
                <FiMessageSquare />
              </button>
            )}
            {live && (
              <button
                type="button"
                aria-label={muted ? 'Unmute' : 'Mute'}
                title={muted ? 'Unmute' : 'Mute'}
                disabled={openingMic}
                onClick={toggleMicrophone}
              >
                {muted ? <FiMicOff /> : <FiMic />}
              </button>
            )}
            <button
              className="end-call"
              type="button"
              onClick={() => {
                active.current?.close();
                finish(task.current);
              }}
            >
              <FiPhoneOff />
              End call
            </button>
          </>
        )}
      </div>
    </section>
  );

  // Keep the transport mounted when the workspace covers the conversation.
  return workspace ? createPortal(controls, workspace) : controls;
}
