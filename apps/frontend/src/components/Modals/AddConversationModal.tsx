import type { DelegationSettings } from '@gaia-framework/browser-sdk';
import { TeamSettings } from '../Chat/Subagents/TeamSettings';
import { useServices } from '../../hooks/useServices';
import { WorkUpdatesField, type WorkUpdates } from './WorkUpdates';
import React, { useState } from 'react';
import { Button, Modal, Form } from 'react-bootstrap';
import './AddConversationModal.css';
import { useTheme } from '../../hooks/useTheme';
import useModels from '../../hooks/useModels';
import logger from '../../utils/logger';

interface AddConversationModalProps {
  show: boolean;
  onHide: () => void;
  onExited?: () => void;
  addConversation: (title: string, model: string, instructions?: string, assistantId?: string, options?: { fresh?: boolean; workUpdates?: 'inherit' | 'on_request'; delegation?: DelegationSettings }) => void;
}

const AddConversationModal: React.FC<AddConversationModalProps> = ({ show, onHide, onExited, addConversation }) => {
  const [newConvoTitle, setNewConvoTitle] = useState('');
  const [customInstructions, setCustomInstructions] = useState('');
  const [memoryMode, setMemoryMode] = useState('default');
  const [preference, setPreference] = useState<DelegationSettings>({ enabled: false });
  const { memoryService } = useServices();
  const [workUpdates, setWorkUpdates] = useState<WorkUpdates>('inherit');
  const [defaultFresh, setDefaultFresh] = useState<boolean>();
  React.useEffect(() => {
    let active = true;
    if (show) {
      setDefaultFresh(undefined);
      void memoryService.getChatDefault().then(settings => {
        if (active && settings.workUpdatesSupported) setDefaultFresh(settings.fresh);
      }).catch(() => undefined);
    }
    return () => { active = false; };
  }, [show, memoryService]);
  const showWork = defaultFresh !== undefined && (memoryMode === 'regular' || (memoryMode === 'default' && !defaultFresh));
  const { theme } = useTheme();
  const { selectedModel } = useModels();

  const handleAddConversation = (event: React.FormEvent) => {
    event.preventDefault();

    if (newConvoTitle && newConvoTitle !== "") {
      logger.log(`Adding new conversation with model ${selectedModel}`);
      addConversation(newConvoTitle, selectedModel, customInstructions, undefined, {
        delegation: preference,
        ...(showWork && workUpdates === 'on_request' && { workUpdates }),
        ...(memoryMode === 'default' ? {} : { fresh: memoryMode === 'fresh' }),
      });
      setMemoryMode('default');
      setWorkUpdates('inherit');
      setPreference({ enabled: false });
      setNewConvoTitle('');
      setCustomInstructions('');
      onHide();
    }
  };

  return (
    <Modal
      aria-label="New chat"
      show={show}
      onHide={onHide}
      onExited={onExited}
      centered
      scrollable
      className={`convo-modal ${theme}`}
    >
      <Modal.Header closeButton>
        <div className="creation-modal-heading">
          <Modal.Title>New chat</Modal.Title>
          <p>Choose how GAIA uses memory and offers work updates.</p>
        </div>
      </Modal.Header>
      <Modal.Body>
        <Form id="new-conversation-form" onSubmit={handleAddConversation}>
          <Form.Group className="creation-modal-field" controlId="new-conversation-title">
            <Form.Label>Title</Form.Label>
            <Form.Control
              type="text"
              placeholder="Enter conversation title"
              value={newConvoTitle}
              onChange={(e) => setNewConvoTitle(e.target.value)}
              required
            />
          </Form.Group>

          <Form.Group className="creation-modal-field" controlId="new-conversation-instructions">
            <Form.Label>Instructions <span className="creation-modal-optional">Optional</span></Form.Label>
            <Form.Control
              as="textarea"
              rows={3}
              placeholder="Enter custom instructions"
              aria-describedby="new-chat-instructions-help"
              value={customInstructions}
              onChange={(e) => setCustomInstructions(e.target.value)}
            />
            <Form.Text id="new-chat-instructions-help">These instructions apply only to this chat.</Form.Text>
          </Form.Group>
          <Form.Group className="creation-modal-field" controlId="new-chat-memory">
            <Form.Label>Memory</Form.Label>
            <Form.Select
              aria-describedby="new-chat-memory-help"
              value={memoryMode}
              onChange={event => setMemoryMode(event.target.value)}
            >
              <option value="default">
                Use account default{defaultFresh === undefined ? '' : defaultFresh ? ' · Fresh chat' : ' · Use memory'}
              </option>
              <option value="fresh">Fresh chat</option>
              <option value="regular">Use memory</option>
            </Form.Select>
            <Form.Text id="new-chat-memory-help">
              Fresh chats keep their transcript and skip saved memories, cross-chat recall, background learning and work updates.
            </Form.Text>
          </Form.Group>
          {showWork && <WorkUpdatesField value={workUpdates} change={setWorkUpdates} />}
          <TeamSettings value={preference} onChange={setPreference}>
            <Form.Check
              className="mt-3"
              type="switch"
              id="new-conversation-delegation"
              label="Allow subagents"
              aria-describedby="new-chat-delegation-help"
              checked={preference.enabled}
              onChange={event => setPreference({ enabled: event.target.checked })}
            />
            <Form.Text id="new-chat-delegation-help">Let GAIA delegate tasks in this chat.</Form.Text>
          </TeamSettings>
        </Form>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" type="button" onClick={onHide}>Cancel</Button>
        <Button variant="primary" type="submit" form="new-conversation-form">Create</Button>
      </Modal.Footer>
    </Modal>
  );
};

export default AddConversationModal;
