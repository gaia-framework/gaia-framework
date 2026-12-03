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
  addConversation: (title: string, model: string, instructions?: string, assistantId?: string, options?: { delegation?: { enabled: boolean } }) => void;
}

const AddConversationModal: React.FC<AddConversationModalProps> = ({ show, onHide, onExited, addConversation }) => {
  const [newConvoTitle, setNewConvoTitle] = useState('');
  const [customInstructions, setCustomInstructions] = useState('');
  const [delegationEnabled, setDelegationEnabled] = useState(false);
  const { theme } = useTheme();
  const { selectedModel } = useModels();

  const handleAddConversation = (event: React.FormEvent) => {
    event.preventDefault();

    if (newConvoTitle && newConvoTitle !== "") {
      logger.log(`Adding new conversation with model ${selectedModel}`);
      addConversation(newConvoTitle, selectedModel, customInstructions, undefined, { delegation: { enabled: delegationEnabled } });
      setDelegationEnabled(false);
      setNewConvoTitle('');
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
      className={`convo-modal ${theme}`}
    >
      <Modal.Header closeButton>
        <div className="creation-modal-heading">
          <Modal.Title>New chat</Modal.Title>
          <p>Create a focused space for a new conversation.</p>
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
            <Form.Text>Give this chat a short name that will be easy to find later.</Form.Text>
          </Form.Group>

          <Form.Group className="creation-modal-field" controlId="new-conversation-instructions">
            <Form.Label>Instructions <span className="creation-modal-optional">Optional</span></Form.Label>
            <Form.Control
              as="textarea"
              rows={5}
              placeholder="Enter custom instructions"
              value={customInstructions}
              onChange={(e) => setCustomInstructions(e.target.value)}
            />
            <Form.Text>Set context or preferences that should apply only to this chat.</Form.Text>
          </Form.Group>
          <Form.Check className="mt-3" type="switch" id="new-conversation-delegation" label="Allow subagents"
            checked={delegationEnabled} onChange={event => setDelegationEnabled(event.target.checked)} />
          <Form.Text>Allow this chat to delegate tasks to separate workers.</Form.Text>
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
