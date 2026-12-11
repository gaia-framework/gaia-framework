import React, { useEffect, useMemo, useState } from 'react';
import { Button, Modal, Form, Spinner } from 'react-bootstrap';
import { IdentityPageLink } from './Settings/IdentityPageLink';
import './AddAssistantModal.css';
import { useTheme } from '../../hooks/useTheme';
import { toast } from 'react-toastify';
import { useServices } from '../../hooks/useServices';
import useModels from '../../hooks/useModels';
import logger from '../../utils/logger';
import type { Assistant, ToolInfo } from '@gaia-framework/browser-sdk';
import { hasExplicitToolAllowlist } from '../../utils/runTools';
import { filterToolsByQuery } from './Settings/ToolSettings';

export interface AssistantEditorValues {
  name: string;
  model: string;
  description: string;
  instructions: string;
  tools?: string[];
  delegation?: { enabled: boolean };
  voiceDelegationMode?: Assistant['voiceDelegationMode'] | null;
}

interface AddAssistantModalProps {
  show: boolean;
  onHide: () => void;
  onExited?: () => void;
  addAssistant?: (
    name: string,
    model: string,
    description: string,
    instructions: string,
    tools?: string[],
    delegation?: { enabled: boolean },
    voiceDelegationMode?: Assistant['voiceDelegationMode'],
  ) => void | Promise<void>;
  assistantId?: string;
  updateAssistant?: (id: string, updates: AssistantEditorValues) => void | Promise<void>;
}

const toolNamesFrom = (assistant?: Assistant | null): string[] => (
  assistant?.tools?.map(tool => tool.name).filter(Boolean) ?? []
);

const AddAssistantModal: React.FC<AddAssistantModalProps> = ({
  show,
  onHide,
  onExited,
  addAssistant,
  assistantId,
  updateAssistant,
}) => {
  const isEditing = Boolean(assistantId);
  const formId = isEditing ? 'edit-assistant-form' : 'add-assistant-form';
  const [newAssistantName, setNewAssistantName] = useState('');
  const { theme } = useTheme();
  const { selectedModel } = useModels();
  const [models, setModels] = useState<string[]>([]);
  const [selectedAssistantModel, setSelectedAssistantModel] = useState<string>('');
  const [instructions, setInstructions] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [selectedTools, setSelectedTools] = useState<string[]>([]);
  const [assistantToolsExplicit, setAssistantToolsExplicit] = useState(false);
  const [loadingTools, setLoadingTools] = useState(true);
  const [toolSearch, setToolSearch] = useState('');
  const [prefilledAssistantId, setPrefilledAssistantId] = useState<string | null>(null);
  const [createError, setCreateError] = useState('');
  const [saving, setSaving] = useState(false);
  const [voiceMode, setVoiceMode] = useState<Assistant['voiceDelegationMode']>();
  const [originalVoiceMode, setOriginalVoiceMode] = useState<Assistant['voiceDelegationMode']>();
  const [delegationEnabled, setDelegationEnabled] = useState(false);
  const { assistantService, toolService, modelService } = useServices();
  const isPrefillPending = Boolean(assistantId && prefilledAssistantId !== assistantId);
  const visibleTools = useMemo(() => filterToolsByQuery(tools, toolSearch), [toolSearch, tools]);
  const hasToolSearch = Boolean(toolSearch.trim());
  const toolsEmptyMessage = hasToolSearch
    ? 'No tools match this search.'
    : 'No tools are available.';

  const applyLoadedAssistant = (assistant: Assistant) => {
    setNewAssistantName(assistant.name ?? '');
    setVoiceMode(assistant.voiceDelegationMode);
    setOriginalVoiceMode(assistant.voiceDelegationMode);
    setDelegationEnabled(assistant.delegation?.enabled === true);
    setDescription(assistant.description ?? '');
    setInstructions(assistant.instructions ?? '');
    setSelectedAssistantModel(assistant.model ?? '');
    setAssistantToolsExplicit(hasExplicitToolAllowlist(assistant));
    setSelectedTools(hasExplicitToolAllowlist(assistant) ? toolNamesFrom(assistant) : []);
    setModels(current => (
      assistant.model && !current.includes(assistant.model)
        ? [assistant.model, ...current]
        : current
    ));
  };

  useEffect(() => {
    if (!show) {
      setCreateError('');
      setPrefilledAssistantId(null);
      setAssistantToolsExplicit(false);
      setVoiceMode(undefined);
      setOriginalVoiceMode(undefined);
      setDelegationEnabled(false);
      setToolSearch('');
      return;
    }

    let cancelled = false;

    async function fetchModels() {
      const models = await modelService.fetchModels();
      if (cancelled) {
        return;
      }

      const modelNames = models
        .filter(model => model)
        .map(model => model.id);

      setModels(current => {
        const extras = current.filter(model => !modelNames.includes(model));
        return extras.length > 0 ? [...extras, ...modelNames] : modelNames;
      });
      if (!isEditing) {
        setSelectedAssistantModel(selectedModel);
      }
    }

    async function fetchTools() {
      try {
        const tools: ToolInfo[] = await toolService.listTools();
        if (!cancelled) {
          setTools(tools);
        }
      } catch (error: any) {
        if (!cancelled) {
          logger.error('Error fetching tools:', error);
          toast.error(`Error fetching tools: ${error.message}`);
        }
      } finally {
        if (!cancelled) {
          setLoadingTools(false);
        }
      }
    }

    async function fetchAssistant() {
      if (!assistantId) {
        return;
      }

      try {
        const assistant = await assistantService.getAssistant(assistantId);
        if (cancelled) {
          return;
        }

        applyLoadedAssistant(assistant);
        setPrefilledAssistantId(assistantId);
      } catch (error: any) {
        if (cancelled) {
          return;
        }

        logger.error('Error loading assistant:', error);
        toast.error(`Error loading assistant: ${error.message ?? 'Unable to load this assistant.'}`);
        onHide();
      }
    }

    setLoadingTools(true);
    void fetchModels();
    void fetchTools();
    if (isEditing) {
      void fetchAssistant();
    }

    return () => {
      cancelled = true;
    };
  }, [assistantId, assistantService, isEditing, modelService, selectedModel, show, toolService]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!newAssistantName.trim() || !instructions.trim() || saving || isPrefillPending) {
      return;
    }

    const values: AssistantEditorValues = {
      name: newAssistantName,
      model: selectedAssistantModel || selectedModel,
      description,
      instructions,
      delegation: { enabled: delegationEnabled },
      ...(voiceMode !== originalVoiceMode && { voiceDelegationMode: voiceMode ?? null }),
      ...(!isEditing || assistantToolsExplicit ? { tools: selectedTools } : {}),
    };

    if (isEditing && assistantId && updateAssistant) {
      setSaving(true);
      try {
        await updateAssistant(assistantId, values);
        onHide();
      } catch (error: any) {
        logger.error('Error updating assistant:', error);
        toast.error(`Error updating assistant: ${error.message ?? 'Unable to save this assistant.'}`);
      } finally {
        setSaving(false);
      }
      return;
    }

    if (addAssistant) {
      setCreateError('');
      setSaving(true);
      try {
        await addAssistant(
          values.name,
          values.model,
          values.description,
          values.instructions,
          values.tools,
          values.delegation,
          voiceMode,
        );
        setNewAssistantName('');
        onHide();
      } catch (error) {
        logger.error('Error creating assistant:', error);
        setCreateError('Could not create the assistant. Your entries are still here. Try again.');
      } finally {
        setSaving(false);
      }
    }
  };

  const handleModelChange = (event: React.ChangeEvent<HTMLSelectElement>) => {
    setSelectedAssistantModel(event.target.value);
  };

  const handleFunctionToggle = (functionName: string) => {
    setAssistantToolsExplicit(true);
    setSelectedTools(prev =>
      prev.includes(functionName)
        ? prev.filter(name => name !== functionName)
        : [...prev, functionName]
    );
  };

  let submitLabel = 'Create';
  if (saving) {
    submitLabel = 'Saving…';
  } else if (isEditing) {
    submitLabel = 'Save';
  }

  return (
    <Modal
      aria-label={isEditing ? 'Edit assistant' : 'Add assistant'}
      show={show}
      onHide={saving ? undefined : onHide}
      onExited={onExited}
      centered
      className={`assistant-modal ${theme}`}
      data-bs-theme={theme}
    >
      <Modal.Header closeButton={!saving} closeVariant={theme === 'dark' ? 'white' : undefined}>
        <div className="creation-modal-heading">
          <Modal.Title>{isEditing ? 'Edit assistant' : 'Add assistant'}</Modal.Title>
          <p>
            {isEditing
              ? 'Update this reusable assistant. Future chats that use it will pick up these defaults.'
              : 'Configure a reusable assistant for a specific role or workflow.'}
          </p>
        </div>
      </Modal.Header>
      <Modal.Body>
        {isPrefillPending ? (
          <div className="creation-modal-loading" role="status">
            <Spinner animation="border" size="sm" />
            <span>Loading assistant…</span>
          </div>
        ) : (
          <Form id={formId} onSubmit={event => void handleSubmit(event)}>
            <Form.Group className="creation-modal-field" controlId={`${formId}-name`}>
              <Form.Label>Name</Form.Label>
              <Form.Control
                type="text"
                placeholder="Enter assistant name"
                value={newAssistantName}
                onChange={(e) => setNewAssistantName(e.target.value)}
                required
              />
              <Form.Text>Choose a concise name that describes what this assistant does.</Form.Text>
            </Form.Group>
            <Form.Group className="creation-modal-field" controlId={`${formId}-model`}>
              <Form.Label>Model</Form.Label>
              <Form.Select value={selectedAssistantModel} onChange={handleModelChange}>
                {selectedAssistantModel && !models.includes(selectedAssistantModel) && (
                  <option value={selectedAssistantModel} disabled>{selectedAssistantModel}</option>
                )}
                {models.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))}
              </Form.Select>
              <Form.Text>Select the model this assistant should use.</Form.Text>
            </Form.Group>
            <Form.Group className="creation-modal-field" controlId={`${formId}-description`}>
              <Form.Label>Description</Form.Label>
              <Form.Control
                type="text"
                placeholder="Enter assistant description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
              <Form.Text>Summarize the assistant’s purpose for people choosing it.</Form.Text>
            </Form.Group>
            <Form.Group className="creation-modal-field" controlId={`${formId}-instructions`}>
              <Form.Label>Instructions</Form.Label>
              <Form.Control
                as="textarea"
                rows={4}
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder='Enter assistant instructions'
                required
              />
              <Form.Text>Define its role, boundaries, and preferred response style.</Form.Text>
            </Form.Group>
            <Form.Group controlId={`${formId}-voice-mode`} className="creation-modal-field">
              <Form.Label>GPT Live delegation</Form.Label>
              <Form.Select value={voiceMode ?? ''} onChange={event => {
                const mode = event.target.value;
                setVoiceMode(mode === 'responses' || mode === 'client' ? mode : undefined);
              }}>
                <option value="">Use server default</option>
                <option value="client">GAIA (client delegation)</option>
                <option value="responses">OpenAI Responses</option>
              </Form.Select>
              <Form.Text>Applies to new voice calls with this assistant.</Form.Text>
            </Form.Group>
            <Form.Check className="mt-3" type="switch" id={`${formId}-delegation`} label="Allow subagents"
              checked={delegationEnabled} onChange={event => setDelegationEnabled(event.target.checked)} />
            <Form.Text className="d-block mb-3">Allow this assistant to delegate tasks to separate workers.</Form.Text>
            <Form.Group as="fieldset" className="creation-modal-field">
              <Form.Label as="legend">Tools</Form.Label>
              <Form.Text className="creation-modal-tools-help">
                Enable only the capabilities this assistant needs.
              </Form.Text>
              {loadingTools ? (
                <div className="creation-modal-loading" role="status">
                  <Spinner animation="border" size="sm" />
                  <span>Loading tools…</span>
                </div>
              ) : (
                <>
                  <div className="creation-modal-tool-search">
                    <Form.Label htmlFor={`${formId}-tool-search`} className="visually-hidden">Search tools</Form.Label>
                    <Form.Control
                      id={`${formId}-tool-search`}
                      type="search"
                      value={toolSearch}
                      onChange={event => setToolSearch(event.target.value)}
                      placeholder="Search tools or functions..."
                      autoComplete="off"
                    />
                  </div>
                  {visibleTools.length === 0 ? (
                    <p className="creation-modal-tools-empty" role="status">
                      {toolsEmptyMessage}
                    </p>
                  ) : (
                    <div className={`tool-list-modal tool-list-modal-${theme}`}>
                      {visibleTools.map(tool => (
                        <div className="tool-item-modal" key={tool.id}>
                          <div className="tool-header-modal">
                            <div className="tool-name-modal">{tool.id}</div>
                            <div className="tool-description-modal">{tool.description}</div>
                          </div>
                          <div className="tool-functions-list-modal">
                            {tool.functions.map(func => (
                              <div className="tool-function-item-modal" key={func.name}>
                                <div className="function-details-modal">
                                  <span className="function-name-modal">{func.name}</span>
                                  {func.description && (
                                    <span className="function-desc-modal">{func.description}</span>
                                  )}
                                </div>
                                <Form.Check
                                  type="switch"
                                  id={`${formId}-enabled-switch-${func.name}`}
                                  checked={selectedTools.includes(func.name)}
                                  onChange={() => handleFunctionToggle(func.name)}
                                  aria-label={`Toggle enabled for ${func.name}`}
                                  className="function-toggle-modal"
                                />
                              </div>
                            ))}
                          </div>
                          <div className="tool-provider-section-modal">
                            <span className="section-label-modal">Provider:</span>
                            <span className="tool-provider-badge-modal">{tool.provider}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </Form.Group>
          </Form>
        )}
      </Modal.Body>
      <Modal.Footer>
        {assistantId && <IdentityPageLink editor assistantId={assistantId}>View identity</IdentityPageLink>}
        {createError && <p className="w-100 mb-0 text-danger" role="alert">{createError}</p>}
        <Button variant="secondary" type="button" onClick={onHide} disabled={saving}>Cancel</Button>
        <Button
          variant="primary"
          type="submit"
          form={formId}
          disabled={isPrefillPending || saving || !newAssistantName.trim() || !instructions.trim()}
        >
          {submitLabel}
        </Button>
      </Modal.Footer>
    </Modal>
  );
};

export default AddAssistantModal;
