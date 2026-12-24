import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import { TeamSettings } from '../Chat/Subagents/TeamSettings';
import { WorkUpdatesField, type WorkUpdates } from './WorkUpdates';
import React, { useState, useEffect, useRef } from 'react';
import { Alert, Button, Modal, Form } from 'react-bootstrap';
import type { UpdateConversationParams } from '@gaia-framework/browser-sdk';
import './EditConversationModal.css';
import ModelPicker from '../ModelPicker/ModelPicker';
import { IdentityPageLink } from './Settings/IdentityPageLink';
import { useTheme } from '../../hooks/useTheme';
import { useServices } from '../../hooks/useServices';
import useModels from '../../hooks/useModels';
import { useConversation } from '../../hooks/useConversation';
import logger from '../../utils/logger';

interface EditConversationModalProps {
  show: boolean;
  onHide: () => void;
  conversationId: string;
}

const EditConversationModal: React.FC<EditConversationModalProps> = ({ show, onHide, conversationId }) => {
  const [convoTitle, setConvoTitle] = useState('');
  const [customInstructions, setCustomInstructions] = useState('');
  const [initialUpdates, setInitialUpdates] = useState<WorkUpdates>();
  const [updates, setUpdates] = useState<WorkUpdates>();
  const [fresh, setFresh] = useState(false);
  const [freshChange, setFreshChange] = useState<boolean>();
  const [preference, setPreference] = useState<DelegationSettings>({ enabled: false });
  const [delegationChanged, setDelegationChanged] = useState(false);
  const [delegationInherited, setDelegationInherited] = useState(false);
  const [assistantId, setAssistantId] = useState<string>();
  const [projectId, setProjectId] = useState<string>();
  const [inheritanceLoading, setInheritanceLoading] = useState(false);
  const [settingsLoading, setSettingsLoading] = useState(true);
  const [settingsError, setSettingsError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const saveInFlight = useRef(false);
  const settingsRevision = useRef(0);
  const [convoModel, setConvoModel] = useState<string>('');
  
  const { theme } = useTheme();
  const { models, modelCatalog, catalogStatus } = useModels();
  const { updateConversation } = useConversation();
  const { conversationService, assistantService } = useServices();

  useEffect(() => {
    if (!show || !conversationId) return;
    let current = true;
    settingsRevision.current += 1;
    setSettingsLoading(true);
    setInheritanceLoading(false);
    setAssistantId(undefined);
    setProjectId(undefined);
    setSettingsError('');
    setSaveError('');

    const loadSettings = async () => {
      try {
        const conversation = await conversationService.getConversationById(conversationId);
        const inherited = conversation.delegation === undefined && Boolean(conversation.assistantId);
        const assistant = inherited && conversation.assistantId
          ? await assistantService.getAssistant(conversation.assistantId)
          : undefined;
        if (!current) return;

        setConvoTitle(conversation.title);
        setAssistantId(conversation.assistantId);
        setProjectId(conversation.projectId ?? undefined);
        setInitialUpdates(conversation.workUpdates);
        setUpdates(conversation.workUpdates);
        setFresh(!!conversation.fresh);
        setFreshChange(undefined);
        setPreference(conversation.delegation ?? assistant?.delegation ?? { enabled: false });
        setDelegationInherited(inherited);
        setDelegationChanged(false);
        setCustomInstructions(conversation.instructions || '');
        setConvoModel(conversation.model || '');
      } catch (error) {
        if (!current) return;
        logger.error('Failed to load conversation settings:', error);
        setSettingsError('Unable to load conversation settings. Close and reopen this dialog to retry.');
      } finally {
        if (current) setSettingsLoading(false);
      }
    };
    void loadSettings();

    return () => { current = false; settingsRevision.current += 1; };
  }, [show, conversationId, conversationService, assistantService]);

  const resetToAssistant = async () => {
    if (!assistantId || settingsLoading || inheritanceLoading || saveInFlight.current) return;
    const revision = settingsRevision.current;
    setInheritanceLoading(true);
    setSaveError('');
    try {
      const assistant = await assistantService.getAssistant(assistantId);
      if (settingsRevision.current !== revision) return;
      setPreference(assistant.delegation ?? { enabled: false });
      setDelegationInherited(true);
      setDelegationChanged(true);
    } catch {
      if (settingsRevision.current === revision)
        setSaveError('Unable to load the Assistant setting. Your changes are preserved; retry to use it.');
    } finally {
      if (settingsRevision.current === revision) setInheritanceLoading(false);
    }
  };

  const handleUpdateConversation = async (event: React.FormEvent) => {
    event.preventDefault();
    if (saveInFlight.current || settingsLoading || inheritanceLoading || settingsError || !convoTitle.trim()) return;
    const revision = settingsRevision.current;
    saveInFlight.current = true;
    setSaving(true);
    setSaveError('');
    let delegation: UpdateConversationParams['delegation'];
    if (delegationChanged) delegation = delegationInherited ? null : preference;

    try {
      const preferences: [boolean?, WorkUpdates?] = !fresh && updates !== initialUpdates
        ? [freshChange, updates] : freshChange === undefined ? [] : [freshChange];
      await conversationService.updateConversation(conversationId, convoTitle, customInstructions, convoModel, delegation, ...preferences);
      updateConversation(conversationId, convoTitle, convoModel, customInstructions, delegation, ...preferences);
      if (settingsRevision.current === revision) onHide();
    } catch {
      // The server may have accepted the update before the response was lost.
      // Refresh the shared state without replacing the user's editable draft.
      try {
        const canonical = await conversationService.getConversationById(conversationId);
        const mode: [boolean?, WorkUpdates?] = canonical.workUpdates !== undefined
          ? [canonical.fresh, canonical.workUpdates]
          : canonical.fresh === undefined ? [] : [canonical.fresh];
        updateConversation(conversationId, canonical.title, canonical.model || '', canonical.instructions,
          canonical.delegation ?? null, ...mode);
      } catch {
        // Retrying the same settings is safe; do not claim the change was rejected.
      }
      if (settingsRevision.current === revision) {
        setSaveError('The update could not be confirmed. Your draft is preserved; retry to apply these settings.');
      }
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  };

  const fieldsDisabled = saving || settingsLoading || inheritanceLoading || Boolean(settingsError);

  return (
    <Modal
      aria-labelledby="editconversationmodal-edit-conversation"
      show={show}
      onHide={() => { if (!saveInFlight.current) onHide(); }}
      centered
      scrollable
      className={`edit-conversation-modal ${theme}`}
    >
      <Modal.Header closeButton={!saving}>
        <Modal.Title id="editconversationmodal-edit-conversation">Edit Conversation</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {settingsError && <Alert variant="danger">{settingsError}</Alert>}
        {saveError && <Alert variant="warning">{saveError}</Alert>}
        <Form>
          <fieldset disabled={fieldsDisabled}>
            <Form.Group className="mb-3" controlId="edit-chat-title">
              <Form.Label>Title</Form.Label>
              <Form.Control
                type="text"
                placeholder="Enter conversation title"
                value={convoTitle}
                onChange={(e) => setConvoTitle(e.target.value)}
              />
            </Form.Group>

            <Form.Group className="mb-3" controlId="edit-chat-instructions">
              <Form.Label>Instructions <i>Optional</i></Form.Label>
              <Form.Control
                as="textarea"
                rows={3}
                placeholder="Enter custom instructions"
                value={customInstructions}
                onChange={(e) => setCustomInstructions(e.target.value)}
              />
            </Form.Group>

            <Form.Group className="mb-3">
              <Form.Label htmlFor="edit-chat-model">Model</Form.Label>
              <ModelPicker
                id="edit-chat-model"
                models={models}
                modelCatalog={modelCatalog}
                value={convoModel}
                onChange={setConvoModel}
                disabled={fieldsDisabled}
                loading={catalogStatus === 'loading'}
              />
            </Form.Group>
            <Form.Check
              type="switch"
              id="edit-fresh"
              label="Fresh chat"
              aria-describedby="edit-chat-memory-help"
              checked={fresh}
              onChange={event => {
                setFresh(event.target.checked);
                setFreshChange(event.target.checked);
              }}
            />
            <Form.Text id="edit-chat-memory-help">
              Fresh removes observations learned from this chat and turns off cross-chat recall and work updates here.
              Saved memories remain. Turn Fresh off to allow recall to index this chat again.
            </Form.Text>
            {!fresh && updates && <WorkUpdatesField value={updates} change={setUpdates} />}
            <div className="my-2">
              <IdentityPageLink editor assistantId={assistantId} projectId={projectId} fresh={fresh}>
                {assistantId ? 'View Assistant identity' : 'View GAIA identity'}
              </IdentityPageLink>
            </div>
            <TeamSettings projectId={projectId} fresh={fresh} value={preference} onChange={next => {
              setPreference(next);
              setDelegationInherited(false);
              setDelegationChanged(true);
            }}>
              <Form.Check type="switch" id="edit-conversation-delegation" label="Allow subagents"
                checked={preference.enabled} onChange={event => {
                  setPreference({ enabled: event.target.checked });
                  setDelegationInherited(false);
                  setDelegationChanged(true);
                }} />
            </TeamSettings>
            {delegationInherited && <Form.Text>
              Uses the Assistant setting. Choosing another mode overrides it for this conversation.
            </Form.Text>}
            {assistantId && !delegationInherited && <Button variant="link" size="sm" className="px-0"
              onClick={() => void resetToAssistant()}>
              {inheritanceLoading ? 'Loading Assistant setting…' : 'Use Assistant setting'}
            </Button>}
          </fieldset>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" type="button" disabled={saving} onClick={onHide}>Cancel</Button>
        <Button variant="primary" disabled={fieldsDisabled || !convoTitle.trim()} onClick={handleUpdateConversation}>
          {saving ? 'Saving…' : 'Update Conversation'}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default EditConversationModal;
