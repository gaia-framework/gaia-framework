import { scrollRegion } from '@gaia-framework/code-preview-client/react';
import { useContext, useState, useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  FiHelpCircle,
  FiMic,
  FiMicOff,
  FiHeadphones,
  FiPhoneOff,
  FiMessageSquare,
  FiSettings,
  FiX,
} from 'react-icons/fi';
import type { CallLine, VoiceTarget, VoiceChoice } from '@gaia-framework/code-preview-client';
import { SpeechContext } from './AnswerActions';
import { VoiceSession } from './VoiceSession';
import { providerLabel } from './settings/Preferences';

type Props = {
  workspace: HTMLDivElement | null;
  reader?: HTMLDivElement | null;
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
  reader,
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
  const guideId = useId();
  const [input, setInput] = useState('');
  const [typing, type] = useState(false);
  const [state, status] = useState<'idle' | 'connecting' | 'live' | 'finishing'>('idle');
  const [muted, mute] = useState(false);
  const [paused, pause] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const meter = useRef<HTMLSpanElement>(null);
  const [openingMic, setOpeningMic] = useState(false);
  const textInput = useRef<HTMLInputElement>(null);
  const [warning, warn] = useState('');
  const [prompt, setPrompt] = useState<CallLine>();
  const task = useRef(sessionId);
  const active = useRef<VoiceSession | undefined>(undefined);
  const latest = useRef(finish);
  latest.current = finish;
  const live = state === 'live';
  const listening = live && !muted && !paused && !recovering;
  const inputStatus = muted ? 'Muted' : paused ? 'Mic paused' : 'Listening';
  const reconnectStatus = muted ? 'Reconnecting (muted)' : 'Reconnecting…';
  const idle = state === 'idle';
  const provider = choice && providerLabel(choice.provider);
  const model = choice && (modelName || choice.model);
  const modelLabel =
    model && provider && !model.toLowerCase().startsWith(provider.toLowerCase())
      ? provider + ' · ' + model
      : model;
  const onCreate = useRef(created);
  onCreate.current = created;

  useEffect(() => {
    if (live && typing) textInput.current?.focus();
  }, [live, typing]);

  useEffect(() => {
    if (!prompt) return;
    const lifetime = prompt.text.startsWith('Code · I missed the reply.') ? 30_000 : 90_000;
    const timeout = window.setTimeout(() => setPrompt(undefined), lifetime);
    return () => window.clearTimeout(timeout);
  }, [prompt]);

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
    setPrompt(undefined);
    mute(false);
    pause(false);
    setRecovering(false);
    status('connecting');
    let session: VoiceSession | undefined;
    try {
      session = new VoiceSession(sound.api, {
        line: (message) => {
          line(message);
          // The expanded question reader covers the transcript. Mirror only
          // server read-backs there, never a model paraphrase or an action.
          if (message.kind === 'status') {
            const readback =
              /^Code · (?:For question \d+, I heard|Check what I heard\.|Guide the current run with |I missed |Nothing sent\.|No draft saved\.)/;
            setPrompt(readback.test(message.text) ? message : undefined);
          }
        },
        connected: () => status('live'),
        microphonePaused: pause,
        recovering: setRecovering,
        inputLevel: (value) => {
          // Keep 10 Hz visual feedback out of the conversation render loop.
          meter.current?.style.setProperty('--level', value.toFixed(2));
        },
        microphoneLost: () => {
          mute(true);
          warn('Microphone disconnected. Unmute to use your current microphone or keep typing.');
        },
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
      if (active.current !== session) return;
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
              <span>
                {choice
                  ? modelLabel + ' · ' + (voiceName || choice.voice)
                  : 'Choose a calling model in Settings'}
              </span>
            </div>
            <button type="button" className="icon" onClick={settings} aria-label="Voice settings">
              <FiSettings />
            </button>
            <button type="button" className="icon" onClick={() => finish()} aria-label="Close voice setup">
              <FiX />
            </button>
          </div>
          <div>
            Say <b>“Code task”</b> to give instructions or <b>“Code status”</b> for updates.
          </div>
          <p>
            {provider || 'Your voice provider'} receives audio and recent task context. The task saves
            transcripts and voice replies. Accepted work continues after you hang up with session permissions.
          </p>
        </div>
      )}
      {warning && <p role="alert">{warning}</p>}
      {live && !muted && paused && (
        <p role="status">Your microphone is temporarily unavailable. Audio will resume when it returns.</p>
      )}
      {live && reader && prompt && (
        <div key={prompt.id} role="status" className="call-readback" ref={scrollRegion}>
          {prompt.text.replace(/^Code · /, '')}
        </div>
      )}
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
        <span role="status" className={listening ? 'connected' : ''}>
          {listening && (
            <span className="call-level" aria-hidden="true" ref={meter} title="Microphone input">
              <span />
            </span>
          )}
          {live
            ? recovering
              ? reconnectStatus
              : inputStatus
            : idle
              ? pending
                ? 'Loading voices…'
                : warning
                  ? 'Call unavailable'
                  : choice
                    ? 'Ready when you are'
                    : 'Setup needed'
              : state === 'finishing'
                ? 'Finishing playback…'
                : 'Connecting…'}
        </span>
        {(live || idle) && (
          <>
            <button
              type="button"
              className="call-icon"
              aria-label="Voice commands"
              title="Voice commands"
              popoverTarget={guideId}
            >
              <FiHelpCircle />
            </button>
            <div
              id={guideId}
              popover="auto"
              className="voice-commands"
              role="region"
              aria-label="Voice commands"
            >
              <div>
                <strong>Voice commands</strong>
                <button
                  className="call-icon"
                  type="button"
                  aria-label="Close voice commands"
                  popoverTarget={guideId}
                  popoverTargetAction="hide"
                >
                  <FiX />
                </button>
              </div>
              <dl>
                <dt>Code task …</dt>
                <dd>Start work or queue a follow-up.</dd>
                <dt>Code steer …</dt>
                <dd>Guide the current task without stopping it.</dd>
                <dt>Code status</dt>
                <dd>Hear progress and pending requests.</dd>
                <dt>Code answer …</dt>
                <dd>Send a single reply or save one draft in a group.</dd>
              </dl>
              <p>When GAIA asks, check what it heard. Say “confirm instruction” or “cancel instruction”.</p>
              <strong>Grouped questions</strong>
              <dl>
                <dt>Code question two</dt>
                <dd>Jump by number, or say “Code next question” or “Code previous question”.</dd>
                <dt>Code skip question</dt>
                <dd>Mark this question as skipped.</dd>
                <dt>Code review answers</dt>
                <dd>Check your spoken drafts.</dd>
                <dt>Code submit answers</dt>
                <dd>Send all spoken drafts and skips together.</dd>
              </dl>
              <p>Made edits on screen? Use Submit all there to include them. Approvals are separate.</p>
            </div>
          </>
        )}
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
                className="call-icon"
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
                className="call-icon"
                title={muted ? 'Unmute' : 'Mute'}
                disabled={openingMic}
                onClick={toggleMicrophone}
              >
                {muted ? <FiMicOff /> : <FiMic />}
              </button>
            )}
            <button
              className="end-call"
              aria-label="End call"
              title="End call"
              type="button"
              onClick={() => {
                active.current?.close();
                finish(task.current);
              }}
            >
              <FiPhoneOff />
              <span>End call</span>
            </button>
          </>
        )}
      </div>
    </section>
  );

  // Move only the controls when a modal reader or the workspace covers the conversation.
  const destination = !idle && reader ? reader : workspace;
  return destination ? createPortal(controls, destination) : controls;
}
