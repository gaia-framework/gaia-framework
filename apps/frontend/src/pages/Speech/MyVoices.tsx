import { FiMic } from 'react-icons/fi';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Modal, Spinner } from 'react-bootstrap';
import type { OwnedVoice, VoiceCloningCapabilities } from '@gaia-framework/browser-sdk';
import { useServices } from '../../hooks/useServices';
import { useSettings } from '../../hooks/useSettings';
import useVoices from '../../hooks/useVoices';
import CloneVoiceModal from '../../components/Modals/CloneVoiceModal';
import TestVoiceModal from '../../components/Modals/TestVoiceModal';
import { useTheme } from '../../hooks/useTheme';
import { speechProviderName } from '../../utils/speechProviderName';
import './MyVoices.css';

export default function MyVoices() {
  const { theme } = useTheme();
  const { voiceService } = useServices();
  const { setSettings } = useSettings();
  const { currentVoice, setCurrentVoice, refreshVoices } = useVoices();
  const [voices, setVoices] = useState<OwnedVoice[]>([]);
  const [capability, setCapability] = useState<VoiceCloningCapabilities>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [showClone, setShowClone] = useState(false);
  const [showTest, setShowTest] = useState(false);
  const [deleting, setDeleting] = useState<OwnedVoice>();
  const operation = useRef(false);
  const mounted = useRef(true);

  const cloneProviders =
    capability?.providers ?? (capability?.available ? [capability.provider] : []);

  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(undefined);
      setCapability(undefined);

      try {
        const [owned, available] = await Promise.all([
          voiceService.listOwnedVoices(signal),
          voiceService.cloningCapabilities(signal).catch(() => undefined),
        ]);
        if (signal?.aborted || !mounted.current) return;

        setVoices(owned.voices);
        setCapability(available);
      } catch {
        if (!signal?.aborted && mounted.current)
          setError('Could not load your voices. Please refresh.');
      } finally {
        if (!signal?.aborted && mounted.current) setLoading(false);
      }
    },
    [voiceService],
  );

  useEffect(() => {
    mounted.current = true;
    const controller = new AbortController();
    void refresh(controller.signal);

    return () => {
      mounted.current = false;
      controller.abort();
    };
  }, [refresh]);

  const selectVoice = (voice: OwnedVoice) => {
    setCurrentVoice({
      name: voice.name,
      platform: voice.provider,
      gender: 'unknown',
      language: 'Multilingual',
    });
    setSettings((previous) => ({
      ...previous,
      currentVoice: voice.name,
      currentVoicePlatform: voice.provider,
    }));
  };

  const clone = async (
    name: string,
    description: string,
    labels?: string,
    provider?: string,
    file?: File | null,
  ) => {
    if (!file || operation.current) return;

    operation.current = true;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);

    try {
      const voice = await voiceService.cloneVoice(name, description, file, labels, provider);
      if (!mounted.current) return;
      setVoices((previous) => [...previous.filter((item) => item.id !== voice.id), voice]);
      setShowClone(false);

      selectVoice(voice);
      setNotice(
        voice.metadata?.requiresVerification
          ? 'Voice saved. ElevenLabs requires verification before it can speak. Contact your server administrator.'
          : 'Voice created and selected for read-aloud. Use Test selected voice to try it.',
      );

      // Creation is already confirmed. A failed refresh must never invite a second clone.
      await refreshVoices?.().catch(() =>
        setNotice(
          'Voice created and selected. Refresh the speech voice list when the provider is available.',
        ),
      );
      await refresh();
    } catch (failure) {
      if (mounted.current)
        setError(
          failure instanceof Error
            ? failure.message
            : 'Voice creation could not be confirmed. Refresh before trying again.',
        );
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const remove = async () => {
    if (!deleting || operation.current) return;

    operation.current = true;
    setBusy(true);
    setError(undefined);

    try {
      await voiceService.deleteVoice(deleting.id);
      if (!mounted.current) return;
      setVoices((previous) => previous.filter((voice) => voice.id !== deleting.id));
      if (currentVoice?.name === deleting.name && currentVoice.platform === deleting.provider) {
        setCurrentVoice(null);
        setSettings((previous) => ({ ...previous, currentVoice: '', currentVoicePlatform: '' }));
      }
      setDeleting(undefined);
      setNotice('Voice deleted. Existing audio recordings are unchanged.');
      await refreshVoices?.().catch(() => undefined);
      await refresh();
    } catch {
      if (mounted.current)
        setError('Could not confirm deletion. Refresh your voices before trying again.');
    } finally {
      operation.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <section className="my-voices" aria-labelledby="my-voices-heading">
      <div className="my-voices-heading">
        <div>
          <h2 id="my-voices-heading">My voices</h2>
          <p>
            Personal voices for message read-aloud and speech generation. Voice calls use their own
            voices.
          </p>
        </div>
        <div className="my-voices-actions">
          <Button
            variant="outline-secondary"
            disabled={loading || busy}
            onClick={() => void refresh()}
          >
            Refresh
          </Button>
          {cloneProviders.length > 0 && (
            <Button
              disabled={busy}
              onClick={() => {
                setError(undefined);
                setShowClone(true);
              }}
            >
              Clone your voice
            </Button>
          )}
        </div>
      </div>
      {error && (
        <Alert variant="danger" role="alert">
          {error}
        </Alert>
      )}
      {notice && (
        <Alert variant="info" role="status">
          {notice}
        </Alert>
      )}
      {!cloneProviders.length && capability?.reason && (
        <p className="my-voices-hint">{capability.reason} Existing voices remain listed below.</p>
      )}
      {loading && (
        <div role="status">
          <Spinner size="sm" animation="border" /> Loading voices…
        </div>
      )}
      {!loading && voices.length === 0 && (
        <div className="workspace-empty">
          <FiMic aria-hidden="true" />
          <h2>No personal voices yet</h2>
          <p>Voices you create here belong to your GAIA account.</p>
        </div>
      )}
      <div className="my-voices-grid">
        {voices.map((voice) => {
          const selected =
            currentVoice?.name === voice.name && currentVoice.platform === voice.provider;
          return (
            <article className="my-voice-card" key={voice.id}>
              <div>
                <h3>{voice.name}</h3>
                <span>
                  {speechProviderName(voice.provider)} · Only your GAIA account
                </span>
              </div>
              {voice.description && <p>{voice.description}</p>}
              {voice.metadata?.requiresVerification === true && (
                <p role="status">
                  Verification required by ElevenLabs before this voice can speak.
                </p>
              )}
              <div className="my-voices-actions">
                <Button
                  variant={selected ? 'primary' : 'outline-primary'}
                  disabled={busy || selected}
                  onClick={() => selectVoice(voice)}
                >
                  {selected ? 'Selected for read-aloud' : 'Use for read-aloud'}
                </Button>
                <Button
                  variant="outline-danger"
                  disabled={busy}
                  onClick={() => {
                    setError(undefined);
                    setDeleting(voice);
                  }}
                >
                  Delete
                </Button>
              </div>
            </article>
          );
        })}
      </div>
      {voices.some(
        (voice) => voice.name === currentVoice?.name && voice.provider === currentVoice.platform,
      ) && (
        <Button
          className="mt-3"
          variant="outline-primary"
          disabled={busy}
          onClick={() => setShowTest(true)}
        >
          Test selected voice
        </Button>
      )}
      {showClone && (
        <CloneVoiceModal
          show
          onHide={() => setShowClone(false)}
          onSave={clone}
          providers={cloneProviders}
          loading={busy}
          error={error}
        />
      )}
      {showTest && <TestVoiceModal show onHide={() => setShowTest(false)} />}
      <Modal aria-labelledby="myvoices-delete-voice"
        show={!!deleting}
        onHide={() => !busy && setDeleting(undefined)}
        centered
        dialogClassName={`clone-voice-modal clone-voice-modal--${theme}`}
        backdrop={busy ? 'static' : true}
        keyboard={!busy}
      >
        <Modal.Header closeButton={!busy}>
          <Modal.Title id="myvoices-delete-voice">Delete voice?</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          {error && (
            <Alert variant="danger" role="alert">
              {error}
            </Alert>
          )}
          Delete “{deleting?.name}” from GAIA and its provider? This cannot be undone. Saved audio
          remains available.
        </Modal.Body>
        <Modal.Footer>
          <Button variant="secondary" disabled={busy} onClick={() => setDeleting(undefined)}>
            Cancel
          </Button>
          <Button variant="danger" disabled={busy} onClick={() => void remove()}>
            {busy ? 'Deleting…' : 'Delete voice'}
          </Button>
        </Modal.Footer>
      </Modal>
    </section>
  );
}
