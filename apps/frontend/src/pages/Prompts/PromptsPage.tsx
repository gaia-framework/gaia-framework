import { FiFileText } from 'react-icons/fi';
import ItemActionsMenu from '../../components/Layout/ItemActionsMenu';
import WorkspacePageHeader from '../../components/Layout/WorkspacePageHeader';
import React, { useCallback, useEffect, useState } from 'react';
import { Typography, CircularProgress, Button, Box, Card, CardContent, CardActions, Chip } from '@mui/material';
import AddIcon from '@mui/icons-material/Add';
import ChatBubbleIcon from '@mui/icons-material/ChatBubble';
import { useTheme } from '../../hooks/useTheme';
import { useAuth } from '../../hooks';
import { toast } from 'react-toastify';
import DeleteItemDialog from '../../components/Modals/DeleteItemDialog';
import PromptModal from './PromptModal';
import { useServices } from '../../hooks/useServices';
import './PromptsPage.css';
import { usePromptInstructions } from '../../hooks/usePromptInstructions';
import { useConversation } from '../../hooks/useConversation';
import { useAssistant } from '../../hooks/useAssistant';
import PromptVariableModal from './PromptVariableModal';
import type { PromptContentPiece, Prompt } from '@gaia-framework/browser-sdk';

function reconstructPrompt(content: PromptContentPiece[]): string {
  return content.map(piece =>
    piece.type === "input_variable"
      ? `{{${piece.name}}}`
      : piece.text || ""
  ).join('');
}

const defaultContent: PromptContentPiece[] = [
  { type: "text", text: "" }
];

function getVariables(content: PromptContentPiece[]): string[] {
  return [...new Set(content
    .filter(piece => piece.type === "input_variable")
    .map(piece => piece.type === "input_variable" ? piece.name : ""))];
}

function fillPromptVariables(content: PromptContentPiece[], values: { [key: string]: string }) {
  return content.map(piece =>
    piece.type === "input_variable"
      ? values[piece.name] ?? `{{${piece.name}}}`
      : piece.type === "text"
        ? piece.text
        : ""
  ).join('');
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

const PromptsPage: React.FC = () => {
  const { theme } = useTheme();
  const { accessToken } = useAuth();
  const [prompts, setPrompts] = useState<Prompt[]>([]);
  const [loading, setLoading] = useState(false);
  const { promptsService } = useServices();
  const { startNewChat } = useConversation();
  const { resetActiveAssistant } = useAssistant();

  const [deleteTarget, setDeleteTarget] = useState<Prompt | null>(null);

  // Modal state
  const [saving, setSaving] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [editingPrompt, setEditingPrompt] = useState<Prompt | null>(null);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [content, setContent] = useState<PromptContentPiece[]>(defaultContent);

  // Chat from prompt modal state
  const [chatPromptModalOpen, setChatPromptModalOpen] = useState(false);
  const [chatPrompt, setChatPrompt] = useState<Prompt | null>(null);
  const [variableValues, setVariableValues] = useState<{ [key: string]: string }>({});
  const { setPendingInstructions } = usePromptInstructions();

  const fetchPrompts = useCallback(async () => {
    setLoading(true);
    try {
      setPrompts(await promptsService.listPrompts());
    } catch (error: unknown) {
      setPrompts([]);
      toast.error(getErrorMessage(error, 'Failed to load prompts'));
    } finally {
      setLoading(false);
    }
  }, [promptsService]);

  useEffect(() => {
    void fetchPrompts();
  }, [accessToken, fetchPrompts]);

  const handleOpenModal = () => {
    setEditingPrompt(null);
    setName('');
    setDescription('');
    setContent([{ type: "text", text: "" }]);
    setModalOpen(true);
  };

  const handleEditPrompt = (prompt: Prompt) => {
    setEditingPrompt(prompt);
    setName(prompt.name);
    setDescription(prompt.description || '');
    setContent(prompt.content);
    setModalOpen(true);
  };

  const handleCloseModal = () => {
    setModalOpen(false);
    setEditingPrompt(null);
  };

  const handleSavePrompt = async (newContent?: PromptContentPiece[]) => {
    const actualContent = newContent ?? content;
    if (!name.trim()) {
      toast.error("Name is required");
      return;
    }
    if (
      !actualContent.length ||
      (actualContent.length === 1 && actualContent[0].type === "text" && !actualContent[0].text?.trim())
    ) {
      toast.error("Content is required");
      return;
    }

    if (saving) return;
    setSaving(true);
    try {
      let result: Prompt;
      if (editingPrompt) {
        result = await promptsService.updatePrompt(editingPrompt.id, {
          name,
          description,
          content: actualContent,
        });
        setPrompts(current => current.map(p => p.id === result.id ? result : p));
        toast.success("Prompt updated!");
      } else {
        result = await promptsService.createPrompt({
          name,
          description,
          content: actualContent,
        });
        setPrompts(current => [result, ...current]);
        toast.success("Prompt created!");
      }
      setModalOpen(false);
      setEditingPrompt(null);
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, "Failed to save prompt"));
    } finally {
      setSaving(false);
    }
  };

  const handleDeletePrompt = async (id: string) => {
    try {
      await promptsService.deletePrompt(id);
      setPrompts(current => current.filter(p => p.id !== id));
      toast.success("Prompt deleted!");
    } catch (error: unknown) {
      toast.error(getErrorMessage(error, "Failed to delete prompt"));
    }
  };

  // Chat from prompt handlers
  const handleStartChatFromPrompt = (prompt: Prompt) => {
    setChatPrompt(prompt);
    const vars = getVariables(prompt.content);
    const initialValues: { [key: string]: string } = {};
    vars.forEach(v => initialValues[v] = "");
    setVariableValues(initialValues);
    setChatPromptModalOpen(true);
  };

  const handleChangeVariableValue = (varName: string, value: string) => {
    setVariableValues(prev => ({ ...prev, [varName]: value }));
  };

  const handleSubmitPromptVariables = () => {
    if (!chatPrompt) return;
    const filledInstructions = fillPromptVariables(chatPrompt.content, variableValues);
    setPendingInstructions(filledInstructions);
    setChatPromptModalOpen(false);
    toast.info("Prompt instructions set! Starting a new chat...");

    // For now we'll just navigate to the main page for the user to start a chat
    startNewChat();
    resetActiveAssistant();
  };

  const handleCloseChatPromptModal = () => {
    setChatPromptModalOpen(false);
    setChatPrompt(null);
    setVariableValues({});
  };

  return (
    <Box component="main" className={`prompts-page workspace-page-scroll ${theme}`}>
      <WorkspacePageHeader title="Prompts" icon={<FiFileText />}
          description="Save reusable instructions and fill in the details when you start a chat.">
        <Button
          variant="contained"
          startIcon={<AddIcon />}
          onClick={handleOpenModal}
          className="create-prompt-btn"
        >
          Create Prompt
        </Button>
      </WorkspacePageHeader>
      <Box className="prompts-content">
        {loading ? (
          <Box className="prompts-loading">
            <CircularProgress />
          </Box>
        ) : prompts.length === 0 ? (
          <Box className="workspace-empty">
            <FiFileText aria-hidden="true" />
            <h2>No prompts yet</h2>
            <Typography>Create a reusable prompt to get started.</Typography>
          </Box>
        ) : (
          <Box className="prompts-grid">
            {prompts.map((prompt) => (
              <Card
                key={prompt.id}
                className="prompt-card"
                elevation={0}
              >
                <CardContent className="prompt-card-content">
                  <Box className="prompt-card-heading">
                    <Typography variant="h6" className="prompt-card-title">
                      {prompt.name}
                    </Typography>
                    <Typography variant="caption" className="prompt-card-date">
                      Created {new Date(prompt.createdAt).toLocaleDateString()}
                    </Typography>
                  </Box>

                  {prompt.description && (
                    <Box className="prompt-card-section">
                      <Typography className="prompt-card-label">Description</Typography>
                      <Typography variant="body2" className="prompt-description">
                        {prompt.description}
                      </Typography>
                    </Box>
                  )}

                  <Box className="prompt-card-section">
                    <Typography className="prompt-card-label">Prompt template</Typography>
                    <Typography className="prompt-snippet">
                      {reconstructPrompt(prompt.content)}
                    </Typography>
                  </Box>

                  <Box className="prompt-card-section">
                    <Typography className="prompt-card-label">Variables</Typography>
                    <Box className="prompt-variables">
                      {getVariables(prompt.content).length > 0 ? (
                        getVariables(prompt.content).map(variable => (
                          <Chip
                            key={variable}
                            label={variable}
                            size="small"
                            className="prompt-var-chip"
                          />
                        ))
                      ) : (
                        <Typography variant="body2" className="prompt-no-variables">None</Typography>
                      )}
                    </Box>
                  </Box>
                </CardContent>
                <CardActions disableSpacing className="prompt-card-actions">
                  <Button
                    startIcon={<ChatBubbleIcon />}
                    onClick={() => handleStartChatFromPrompt(prompt)}
                    className="prompt-action-button prompt-chat-btn"
                  >
                    Use prompt
                  </Button>
                  <ItemActionsMenu name={prompt.name} actions={[
                    { label: 'Edit', onSelect: () => handleEditPrompt(prompt) },
                    { label: 'Delete', danger: true, onSelect: () => setDeleteTarget(prompt) },
                  ]} />
                </CardActions>
              </Card>
            ))}
          </Box>
        )}
      </Box>

      {deleteTarget && <DeleteItemDialog className="item-delete-dialog" kind="prompt" name={deleteTarget.name} onDismiss={() => setDeleteTarget(null)}
        onConfirm={() => handleDeletePrompt(deleteTarget.id)} />}
      <PromptModal
        open={modalOpen}
        onClose={handleCloseModal}
        name={name}
        setName={setName}
        description={description}
        setDescription={setDescription}
        content={content}
        setContent={setContent}
        onCreate={handleSavePrompt}
        loading={saving}
        editingPrompt={editingPrompt}
      />

      <PromptVariableModal
        open={chatPromptModalOpen}
        theme={theme}
        promptName={chatPrompt?.name}
        variables={getVariables(chatPrompt?.content ?? [])}
        variableValues={variableValues}
        onChangeVariable={handleChangeVariableValue}
        onSubmit={handleSubmitPromptVariables}
        onClose={handleCloseChatPromptModal}
        disabled={getVariables(chatPrompt?.content ?? []).some(varName => !variableValues[varName])}
      />
    </Box>
  );
};

export default PromptsPage;
