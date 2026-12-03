import React, { useMemo, useState, useEffect } from 'react';
import { Form, Spinner, Button } from 'react-bootstrap';
import useVoices from '../../../hooks/useVoices';
import { useSettings } from '../../../hooks/useSettings';
import TestVoiceModal from '../TestVoiceModal';
import VolumeSlider from '../../VolumeSlider/VolumeSlider';

const SpeechSettings: React.FC = () => {
  const {
    voices,
    loadingVoices,
    currentVoice,
    setCurrentVoice,
    speechModels = [],
    selectedSpeechModel,
    setSpeechModel,
  } = useVoices();
  const { setSettings } = useSettings();
  const [showTestModal, setShowTestModal] = useState(false);
  const [selectedPlatform, setSelectedPlatform] = useState<string>('Azure');

  useEffect(() => {
    if (currentVoice && currentVoice.platform) {
      setSelectedPlatform(currentVoice.platform);
    }
  }, [currentVoice]);

  const handleVoiceChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const selectedVoiceName = event.target.value;
    const selectedVoice = voices.find(
      (voice) => voice.name === selectedVoiceName && voice.platform === selectedPlatform,
    );
    if (selectedVoice) {
      setCurrentVoice(selectedVoice);
      setSettings((prev) => ({
        ...prev,
        currentVoice: selectedVoice.name,
        currentVoicePlatform: selectedVoice.platform,
      }));
    }
  };

  const groupedVoices = useMemo(() => {
    return voices.reduce(
      (groups, voice) => {
        const platform = voice.platform || 'Unknown';
        if (!groups[platform]) {
          groups[platform] = [];
        }
        groups[platform].push(voice);
        return groups;
      },
      {} as Record<string, typeof voices>,
    );
  }, [voices]);

  const platforms = Object.keys(groupedVoices);

  return (
    <div>
      <h2 className="settings-panel-title">Speech</h2>
      <VolumeSlider />
      {loadingVoices && !voices.length ? (
        <div className="d-flex justify-content-center align-items-center">
          <Spinner animation="border" role="status">
            <span className="visually-hidden">Loading...</span>
          </Spinner>
        </div>
      ) : !voices.length ? (
        <p className="settings-help-text" role="status">No speech voices are available from the configured providers.</p>
      ) : (
        <>
          <fieldset className="mb-3">
            <legend className="form-label fs-6">Voice provider</legend>
            <div className="d-flex flex-column">
              {platforms.map((platform) => (
                <Form.Check
                  id={`speech-provider-${platform}`}
                  type="radio"
                  label={platform}
                  name="platform"
                  value={platform}
                  checked={selectedPlatform === platform}
                  onChange={() => {
                    setSelectedPlatform(platform);
                    const voice = groupedVoices[platform]?.[0];
                    if (voice) {
                      setCurrentVoice(voice);
                      setSettings((previous) => ({
                        ...previous,
                        currentVoice: voice.name,
                        currentVoicePlatform: platform,
                      }));
                    }
                  }}
                  key={platform}
                />
              ))}
            </div>
          </fieldset>

          {selectedPlatform && groupedVoices[selectedPlatform] && (
            <>
              <Form.Group className="mb-3" controlId="speech-default-voice">
                <Form.Label>Default voice</Form.Label>
                <Form.Select value={currentVoice?.name || ''} onChange={handleVoiceChange}>
                  {groupedVoices[selectedPlatform].map((voice: any, index: any) => (
                    <option key={`${voice.name}-${index}`} value={voice.name}>
                      {voice.name}
                    </option>
                  ))}
                </Form.Select>
              </Form.Group>
              <Form.Group className="mb-3" controlId="speech-model">
                <Form.Label>Speech model</Form.Label>
                <Form.Select
                  value={selectedSpeechModel ?? ''}
                  onChange={(event) => setSpeechModel?.(event.target.value)}
                >
                  <option value="">Provider default</option>
                  {speechModels.map((model) => (
                    <option key={model.id} value={model.id}>
                      {model.displayName}
                    </option>
                  ))}
                </Form.Select>
              </Form.Group>
              <Button variant="primary" onClick={() => setShowTestModal(true)}>
                Test Voice
              </Button>
            </>
          )}

        </>
      )}

      {showTestModal && (
        <TestVoiceModal nested show={showTestModal} onHide={() => setShowTestModal(false)} />
      )}
    </div>
  );
};

export default SpeechSettings;
