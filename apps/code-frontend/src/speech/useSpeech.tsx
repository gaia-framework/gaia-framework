import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FiHeadphones, FiSettings, FiX } from 'react-icons/fi';
import type { CallLine, CodeClient, SpeechOptions, VoiceTarget } from '@gaia-framework/code-preview-client';
import { type AudioActions } from './AnswerActions';
import { SpeechSettings } from './settings/SpeechSettings';
import { Transcript } from './transcript/Transcript';
import { canLoadCallHistory } from './transcript/transcriptPage';
import { VoicePanel } from './VoicePanel';
import { Playback } from './audio/Playback';
import { preferences, savePreferences, type Preferences } from './settings/Preferences';
import './speech.css';

type Options = {
  api: CodeClient;
  id: string;
  title: string;
  scope?: string;
  models: string[];
  model: string;
  light: boolean;
  toggle: () => void;
  logout: () => void;
  selectModel: (value: string) => void;
  newTask?: VoiceTarget;
  refreshTask: () => void;
  follow: (id: string) => void;
  showLatest: () => void;
  disabled: boolean;
  addTranscript: (text: string) => string;
};

export function useSpeech(options: Options) {
  const { id, scope, light, api, toggle, logout, selectModel } = options;
  const key = 'code.speech.v1.' + scope;
  const [panel, setPanel] = useState<'settings' | 'call' | 'call-settings'>();
  const [workspace, setWorkspace] = useState<HTMLDivElement | null>(null);
  const [reader, setReader] = useState<HTMLDivElement | null>(null);
  const [catalog, setCatalog] = useState<SpeechOptions>();
  const [pending, setPending] = useState(false);
  const [saved, setSaved] = useState<Preferences>({});
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState<string>();
  const [failed, setFailed] = useState<string>();
  const modal = useRef<HTMLDialogElement>(null);
  const [player] = useState(() => new Playback());
  const generation = useRef(0);
  const [incoming, setIncoming] = useState<CallLine[]>([]);
  const target = useRef(id);
  const opened = panel === 'call' || panel === 'call-settings';
  const settingsVisible = panel === 'settings' || panel === 'call-settings';
  const callModel = catalog?.calls.find(
    (option) => option.provider === saved.calls?.provider && option.model === saved.calls.model,
  );

  useEffect(() => {
    if (target.current !== id) {
      target.current = id;
      setIncoming([]);
      if (opened) setPanel(undefined);
    }
  }, [id, opened]);

  const stop = useCallback(() => {
    generation.current++;
    player.stop();
    setPlaying(undefined);
    setFailed(undefined);
  }, [player]);

  useEffect(() => {
    if (!scope) return;
    const abort = new AbortController();
    setPending(true);
    void api.speech
      .options(abort.signal)
      .then((data) => {
        if (abort.signal.aborted) return;
        setCatalog(data);
        setSaved(preferences(key, data));
        setError('');
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('Speech is unavailable on this server.');
      })
      .finally(() => {
        if (!abort.signal.aborted) setPending(false);
      });
    return () => abort.abort();
  }, [api, key, scope]);

  useEffect(() => {
    if (!settingsVisible) return;
    const dialog = modal.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [settingsVisible]);

  useEffect(() => {
    stop();
    return stop;
  }, [id, stop]);

  function save(next: Preferences) {
    setSaved(next);
    try {
      savePreferences(key, next);
      setError('');
    } catch {
      setError('These preferences will last until the page closes.');
    }
  }

  const sound = useMemo<AudioActions>(
    () => ({
      api: api.speech,
      addTranscript: opened ? undefined : options.addTranscript,
      stop,
      selected: opened ? undefined : saved.tts,
      playing,
      failed,
      toggle: (item, load) => {
        stop();
        if (item === playing) return;
        const version = generation.current;
        setPlaying(item);
        void player
          .play((part, signal) => load(signal, part))
          .catch(() => {
            if (generation.current === version) setFailed(item);
          })
          .finally(() => {
            if (generation.current === version) setPlaying(undefined);
          });
      },
    }),
    [api, failed, opened, options.addTranscript, player, playing, saved.tts, stop],
  );

  function finish() {
    stop();
    setPanel(undefined);
    if (opened) options.refreshTask();
  }

  function closeSettings() {
    setPanel(panel === 'call-settings' ? 'call' : undefined);
  }

  return {
    sound,
    inCall: opened,
    mount: setWorkspace,
    mountReader: setReader,
    transcript:
      opened || (id && canLoadCallHistory(catalog)) ? (
        <Transcript
          key={'voice:' + id}
          id={id}
          active={opened}
          incoming={target.current === id ? incoming : []}
        />
      ) : null,
    inline: opened && (
      <VoicePanel
        workspace={workspace}
        reader={reader}
        choice={saved.calls}
        allowText={callModel?.textInput}
        modelName={callModel?.label}
        voiceName={callModel?.voices.find((voice) => voice.id === saved.calls?.voice)?.label}
        title={options.title}
        sessionId={id || undefined}
        newTask={options.newTask}
        pending={pending}
        created={(task) => {
          target.current = task;
          options.follow(task);
        }}
        line={(line) => {
          setIncoming((previous) => [...previous.slice(-79), line]);
          // Task receipts include saved replies and skips, even after the run has finished.
          if (line.kind === 'status') options.refreshTask();
        }}
        finish={finish}
        settings={() => {
          stop();
          setPanel('call-settings');
        }}
      />
    ),
    settings: (
      <button
        type="button"
        className="icon"
        aria-label="Settings"
        title={opened ? 'Close the call before opening Settings' : 'Settings'}
        disabled={opened}
        onClick={() => {
          stop();
          setPanel('settings');
        }}
      >
        <FiSettings />
      </button>
    ),
    button:
      !opened && catalog?.calls.length ? (
        <button
          type="button"
          className="icon voice-open"
          aria-label="Voice call"
          title="Voice call"
          disabled={options.disabled}
          onClick={() => {
            stop();
            setIncoming([]);
            options.showLatest();
            setPanel('call');
          }}
        >
          <FiHeadphones />
        </button>
      ) : null,
    modal: settingsVisible && (
      <dialog
        className="speech-modal"
        aria-labelledby="speech-title"
        ref={modal}
        onCancel={(e) => {
          e.preventDefault();
          closeSettings();
        }}
      >
        <div className="speech-heading">
          <h2 id="speech-title">Settings</h2>
          <button type="button" className="icon" aria-label="Close" onClick={closeSettings}>
            <FiX />
          </button>
        </div>
        {error && <output className="speech-warning">{error}</output>}
        <SpeechSettings
          catalog={catalog}
          preferences={saved}
          save={save}
          models={options.models}
          codingModel={options.model}
          light={light}
          toggle={toggle}
          logout={logout}
          selectModel={selectModel}
        />
      </dialog>
    ),
  };
}
