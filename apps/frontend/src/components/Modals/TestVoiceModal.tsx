import React, { useState, useEffect, useRef, useId } from "react";
import { Alert, Button, Form, Modal, Spinner } from "react-bootstrap";
import "./TestVoiceModal.css";
import useVoices from "../../hooks/useVoices";
import { useServices } from "../../hooks/useServices";
import { useTheme } from "../../hooks/useTheme";

interface TestVoiceModalProps {
  show: boolean;
  nested?: boolean;
  onHide: () => void;
}
const audioExtensions: Readonly<Record<string, string>> = {
  "audio/wav": "wav",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "audio/mp4": "m4a",
  "audio/webm": "webm",
};

function useVoiceTest(show: boolean) {
  const { currentVoice, selectedSpeechModel, speechModels = [] } = useVoices();
  const { speechService } = useServices();
  const [text, setText] = useState("");
  const [instructions, setInstructions] = useState("");
  const [loading, setLoading] = useState(false);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [generatedText, setGeneratedText] = useState("");
  const [audioUrl, setAudioUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const request = useRef<AbortController | null>(null);
  const supportsInstructions =
    !selectedSpeechModel ||
    speechModels.find((model) => model.id === selectedSpeechModel)?.supportsInstructions;

  useEffect(() => {
    if (!audioBlob) {
      setAudioUrl(undefined);
      return;
    }
    const url = URL.createObjectURL(audioBlob);
    setAudioUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [audioBlob]);

  useEffect(() => {
    request.current?.abort();
    request.current = null;
    setLoading(false);
    setAudioBlob(null);
    setError(undefined);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [show, currentVoice?.platform, currentVoice?.name, selectedSpeechModel]);

  const cancel = () => {
    request.current?.abort();
    request.current = null;
    setLoading(false);
  };

  const handleTestVoice = async () => {
    if (!currentVoice || !text.trim() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(undefined);
    setAudioBlob(null);
    try {
      const blob = await speechService.synthesize(
        text,
        currentVoice.name,
        currentVoice.platform,
        supportsInstructions ? instructions : undefined,
        selectedSpeechModel,
        controller.signal,
      );
      if (request.current === controller && !controller.signal.aborted) {
        setGeneratedText(text);
        setAudioBlob(blob);
      }
    } catch {
      if (request.current === controller && !controller.signal.aborted)
        setError(
          "Speech generation failed. Check the selected provider and model, then try again.",
        );
    } finally {
      if (request.current === controller) {
        request.current = null;
        setLoading(false);
      }
    }
  };

  return {
    currentVoice,
    selectedSpeechModel,
    speechModels,
    text,
    setText,
    instructions,
    setInstructions,
    loading,
    audioUrl,
    generatedText,
    error,
    supportsInstructions,
    cancel,
    handleTestVoice,
    extension: audioExtensions[audioBlob?.type ?? ""] ?? "bin",
  };
}

const TestVoiceModal: React.FC<TestVoiceModalProps> = ({ show, onHide, nested = false }) => {
  const { theme } = useTheme();
  const transcriptId = useId();
  const {
    currentVoice,
    selectedSpeechModel,
    speechModels,
    text,
    setText,
    instructions,
    setInstructions,
    loading,
    audioUrl,
    generatedText,
    error,
    supportsInstructions,
    cancel,
    handleTestVoice,
    extension,
  } = useVoiceTest(show);

  return (
    <Modal aria-labelledby="testvoicemodal-test-voice"
      show={show}
      onHide={() => {
        cancel();
        onHide();
      }}
      centered
      scrollable
      className={nested ? "settings-child-modal" : undefined}
      backdropClassName={nested ? "settings-child-backdrop" : undefined}
      dialogClassName={`voice-test-modal voice-test-modal--${theme}`}
    >
      <Modal.Header closeButton>
        <Modal.Title id="testvoicemodal-test-voice">Test Voice</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p className="voice-test-modal__selection">
          {currentVoice?.name} ·{" "}
          {speechModels.find((model) => model.id === selectedSpeechModel)?.displayName ??
            selectedSpeechModel ??
            "Provider default"}
        </p>
        <Form.Group className="mb-3" controlId="voice-test-text">
          <Form.Label>Text to speak</Form.Label>
          <Form.Control
            as="textarea"
            rows={3}
            placeholder="Type something…"
            value={text}
            onChange={(event) => setText(event.target.value)}
            disabled={loading}
          />
        </Form.Group>
        {supportsInstructions && (
          <Form.Group className="mb-3" controlId="voice-test-instructions">
            <Form.Label>Delivery instructions (optional)</Form.Label>
            <Form.Control
              placeholder="For example, warm and relaxed"
              value={instructions}
              onChange={(event) => setInstructions(event.target.value)}
              disabled={loading}
            />
          </Form.Group>
        )}
        {error && (
          <Alert variant="danger" role="alert">
            {error}
          </Alert>
        )}
        {loading && (
          <output>
            <Spinner animation="border" size="sm" /> Generating speech…
          </output>
        )}
        {audioUrl && (
          <>
            <audio
              controls
              src={audioUrl}
              style={{ width: "100%" }}
              aria-label="Generated speech"
              aria-describedby={transcriptId}
            />
            <p id={transcriptId} className="voice-test-modal__transcript">
              <strong>Spoken text: </strong>{generatedText}
            </p>
            <a href={audioUrl} download={`speech.${extension}`}>
              Download audio
            </a>
          </>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button
          variant="secondary"
          onClick={() => {
            cancel();
            onHide();
          }}
        >
          Close
        </Button>
        {loading ? (
          <Button variant="outline-secondary" onClick={cancel}>
            Cancel generation
          </Button>
        ) : (
          <Button
            variant="primary"
            onClick={handleTestVoice}
            disabled={!text.trim() || !currentVoice}
          >
            Test Voice
          </Button>
        )}
      </Modal.Footer>
    </Modal>
  );
};

export default TestVoiceModal;
