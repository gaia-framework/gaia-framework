import React, { useState } from 'react';
import { Form, Modal, Button } from 'react-bootstrap';
import { FaChevronRight } from 'react-icons/fa';
import { useTheme } from '../../../hooks/useTheme';
import { buildSettingsHash } from './settingsRoute';
import { useSettings } from '../../../hooks/useSettings';
import { toast } from 'react-toastify';
import './PersonalizationSettings.css';
import useModels from '../../../hooks/useModels';
import logger from '../../../utils/logger';
import { useRealtimeProviders } from '../../../hooks/useRealtimeProviders';
import { useCustomInstructions } from '../../../hooks/useCustomInstructions';
import ModelPicker from '../../ModelPicker/ModelPicker';

const PersonalizationSettings = () => {
  const { settings, setSettings } = useSettings();
  const [showCustomInstructionsModal, setShowCustomInstructionsModal] = useState(false);
  const customInstructionsPreference = useCustomInstructions();
  const [customInstructions, setCustomInstructions] = useState('');
  const { models, modelCatalog, selectedModel, setSelectedModel, catalogStatus, retryCatalog } = useModels();
  const { theme } = useTheme();
  const { providers: realtimeProviders, loading: realtimeProvidersLoading, error: realtimeProvidersError } = useRealtimeProviders();

  const handleOpenCustomInstructionsModal = () => {
    setCustomInstructions(customInstructionsPreference.instructions ?? '');
    customInstructionsPreference.clearError();
    setShowCustomInstructionsModal(true);
  };
  const handleCloseCustomInstructionsModal = () => setShowCustomInstructionsModal(false);

  const handleCustomInstructionsSave = async () => {
    try {
      await customInstructionsPreference.save(customInstructions.trim() || null);
      setShowCustomInstructionsModal(false);
      toast.success(customInstructions.trim() ? 'Custom instructions saved.' : 'Custom instructions cleared.');
    } catch {
      // The server-backed context exposes the sanitized error below.
    }
  };

  const handleModelChange = (selectedModelName: string) => {
    setSelectedModel(selectedModelName);
    logger.log(`Setting model to ${selectedModelName}`);

    toast.success(`Default model set to ${selectedModelName} for new conversations.`);
  };

  const selectedRealtimeProvider = realtimeProviders.find(provider => provider.name === settings.realtimeProvider)
    ?? realtimeProviders[0];
  const selectedRealtimeVoice = selectedRealtimeProvider?.voices.find(voice => voice.id === settings.realtimeVoice)
    ?? selectedRealtimeProvider?.voices.find(voice => voice.id === selectedRealtimeProvider.defaultVoice)
    ?? selectedRealtimeProvider?.voices[0];

  const handleRealtimeProviderChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    const provider = realtimeProviders.find(item => item.name === event.target.value);
    if (!provider) {
      return;
    }

    setSettings(prev => ({
      ...prev,
      realtimeProvider: provider.name,
      realtimeVoice: provider.defaultVoice,
      openaiLivePreference: undefined,
    }));
  };

  const handleRealtimeVoiceChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    setSettings(prev => ({
      ...prev,
      realtimeProvider: selectedRealtimeProvider?.name ?? prev.realtimeProvider,
      realtimeVoice: event.target.value,
      openaiLivePreference: undefined,
    }));
  };

  return (
    <div className={`personalization-settings ${theme}`}>
      <h2 className="settings-panel-title">Personalization</h2>
      <Form.Group className="mb-3">
        <Form.Label htmlFor="personalization-default-model">Default model</Form.Label>
        <ModelPicker
          id="personalization-default-model"
          models={models}
          modelCatalog={modelCatalog}
          value={selectedModel}
          disabled={!models.length}
          onChange={handleModelChange}
        />
        {models.length ? (
          <Form.Text className="settings-help-text">
            {selectedModel && !models.includes(selectedModel)
              ? 'Your saved model is currently unavailable.'
              : 'Used for new chats. Existing conversations keep their model.'}
          </Form.Text>
        ) : (
          <div className="settings-help-text mt-2" role="status">
            {catalogStatus === 'loading' && 'Loading models…'}
            {catalogStatus === 'error' && 'Couldn’t load chat models.'}
            {(!catalogStatus || catalogStatus === 'ready') && 'No chat models are available on this server.'}
            {retryCatalog && catalogStatus !== 'loading' && (
              <Button variant="secondary" size="sm" className="ms-2" onClick={retryCatalog}>Try again</Button>
            )}
          </div>
        )}
      </Form.Group>
      <hr />
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={handleOpenCustomInstructionsModal}
        className="d-flex w-100 justify-content-between align-items-center p-3 my-3 rounded custom-instructions"
      >
        <span>Custom Instructions</span>
        <FaChevronRight aria-hidden="true" />
      </button>

      <Form.Check
        type="switch"
        id="realtime-custom-instructions-toggle"
        className="my-3"
        label="Apply custom instructions to realtime voice sessions"
        checked={settings.realtimeUseCustomInstructions ?? false}
        onChange={(event) => setSettings(prev => ({
          ...prev,
          realtimeUseCustomInstructions: event.target.checked,
        }))}
      />

      <hr />
      <section className="settings-card realtime-settings-section">
        <div className="realtime-settings-header">
          <h3>Realtime Voice</h3>
          <a href={buildSettingsHash('companion')}>AI Companion settings</a>
        </div>
        <div className="realtime-settings-grid">
          <Form.Group controlId="personalization-voice-display" className="realtime-settings-field realtime-settings-field-wide">
            <Form.Label>Call Display</Form.Label>
            <Form.Select
              aria-label="Call display"
              value={settings.realtimeCallDisplayMode}
              onChange={(event) => setSettings(prev => ({
                ...prev,
                realtimeCallDisplayMode: event.target.value === 'inline' ? 'inline' : 'modal',
              }))}
            >
              <option value="inline">Conversation header</option>
              <option value="modal">Modal window</option>
            </Form.Select>
          </Form.Group>
          <Form.Group controlId="personalization-voice-provider" className="realtime-settings-field">
            <Form.Label>Provider</Form.Label>
            <Form.Select
              value={selectedRealtimeProvider?.name ?? ''}
              onChange={handleRealtimeProviderChange}
              disabled={realtimeProvidersLoading || realtimeProviders.length === 0}
            >
              {realtimeProviders.map(provider => (
                <option key={provider.name} value={provider.name}>
                  {provider.name.toUpperCase()}
                </option>
              ))}
            </Form.Select>
          </Form.Group>
          <Form.Group controlId="personalization-voice-model" className="realtime-settings-field">
            <Form.Label>Model</Form.Label>
            <Form.Control
              className="realtime-model-input"
              type="text"
              value={selectedRealtimeProvider?.defaultModel ?? ''}
              disabled
              readOnly
            />
          </Form.Group>
          <Form.Group controlId="personalization-voice-selection" className="realtime-settings-field realtime-settings-field-wide">
            <Form.Label>Voice</Form.Label>
            <Form.Select
              value={selectedRealtimeVoice?.id ?? ''}
              onChange={handleRealtimeVoiceChange}
              disabled={!selectedRealtimeProvider || realtimeProvidersLoading}
            >
              {selectedRealtimeProvider?.voices.map(voice => (
                <option key={voice.id} value={voice.id}>
                  {voice.displayName}{voice.tone ? ` - ${voice.tone}` : ''}
                </option>
              ))}
            </Form.Select>
          </Form.Group>
        </div>
        {(!selectedRealtimeProvider || realtimeProvidersError) && (
          <div className="realtime-settings-status">
            {realtimeProvidersError || 'Realtime providers are loading.'}
          </div>
        )}
      </section>

      {showCustomInstructionsModal && (
        <Modal aria-labelledby="personalizationsettings-custom-instructions"
          show={showCustomInstructionsModal}
          onHide={handleCloseCustomInstructionsModal}
          centered
          className="settings-child-modal"
          dialogClassName={`settings-nested-modal ${theme}`}
          backdropClassName="settings-child-backdrop"
        >
          <Modal.Header closeButton>
            <Modal.Title id="personalizationsettings-custom-instructions">Custom Instructions</Modal.Title>
          </Modal.Header>
          <Modal.Body>
            <Form.Group controlId="personalization-custom-instructions">
              <Form.Label>Instructions</Form.Label>
              <Form.Control
                as="textarea"
                rows={5}
                placeholder="Enter your custom instructions here..."
                value={customInstructions}
                onChange={(e) => setCustomInstructions(e.target.value)}
                disabled={customInstructionsPreference.loading || customInstructionsPreference.saving}
              />
              {customInstructionsPreference.error && (
                <Form.Text className="text-danger">{customInstructionsPreference.error}</Form.Text>
              )}
            </Form.Group>
          </Modal.Body>
          <Modal.Footer>
            <Button variant="secondary" onClick={handleCloseCustomInstructionsModal}>
              Cancel
            </Button>
            <Button
              variant="primary"
              onClick={() => void handleCustomInstructionsSave()}
              disabled={customInstructionsPreference.loading || customInstructionsPreference.saving}
            >
              {customInstructionsPreference.saving ? 'Saving...' : 'Save'}
            </Button>
          </Modal.Footer>
        </Modal>
      )}
    </div>
  );
};

export default PersonalizationSettings;
