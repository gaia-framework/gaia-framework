import React, { useState } from 'react';
import { Modal, Box, Typography, TextField, Button, IconButton, Chip, Stack, Tooltip } from '@mui/material';
import CloseIcon from '@mui/icons-material/Close';
import EditIcon from '@mui/icons-material/Edit';
import type { Prompt, PromptContentPiece } from '@gaia-framework/browser-sdk';
import { useTheme } from '../../hooks/useTheme';
import './PromptModal.css';
import { toast } from 'react-toastify';

interface PromptModalProps {
  open: boolean;
  onClose: () => void;
  name: string;
  setName: (val: string) => void;
  description: string;
  setDescription: (val: string) => void;
  content: PromptContentPiece[];
  setContent: React.Dispatch<React.SetStateAction<PromptContentPiece[]>>;
  onCreate: (parsed: PromptContentPiece[]) => void;
  loading?: boolean;
  editingPrompt?: Prompt | null;
}

function hasEmptyVariables(template: string): boolean {
  return /{{\s*}}/.test(template);
}

function parsePromptTemplate(template: string): PromptContentPiece[] {
  const regex = /{{([^{}]+)}}/g;
  const result: PromptContentPiece[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(template)) !== null) {
    const name = match[1].trim();
    if (name && /^[a-z0-9_]+$/.test(name)) {
      if (match.index > lastIndex) {
        result.push({
          type: "text",
          text: template.slice(lastIndex, match.index),
        });
      }
      result.push({
        type: "input_variable",
        name,
      });
      lastIndex = regex.lastIndex;
    } else {
      continue;
    }
  }
  if (lastIndex < template.length) {
    result.push({
      type: "text",
      text: template.slice(lastIndex),
    });
  }
  return result;
}

function extractVariables(template: string): string[] {
  const regex = /{{([^{}]+)}}/g;
  const variables = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = regex.exec(template)) !== null) {
    const name = match[1].trim();
    if (name && /^[a-z0-9_]+$/.test(name)) variables.add(name);
  }
  return Array.from(variables);
}

const PromptModal: React.FC<PromptModalProps> = ({
  open, onClose, name, setName, description, setDescription,
  content, setContent, onCreate, loading, editingPrompt
}) => {
  const { theme } = useTheme();
  const [template, setTemplate] = useState('');
  const [editingVar, setEditingVar] = useState<string | null>(null);
  const [editingVarValue, setEditingVarValue] = useState('');
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const nameInput = React.useRef<HTMLInputElement>(null);
  const resumeEditing = () => {
    setConfirmDiscard(false);
    requestAnimationFrame(() => nameInput.current?.focus());
  };
  const initial = React.useRef({ name: '', description: '', template: '' });
  const [templateError, setTemplateError] = useState('');

  React.useEffect(() => {
    if (/{{\s*}}/.test(template)) {
      setTemplateError("Variables must have a name. Please fix any '{{}}' in your template.");
    } else {
      setTemplateError('');
    }
  }, [template]);

  React.useEffect(() => {
    if (!open) return;
    const text = content.map(piece => piece.type === 'input_variable' ? `{{${piece.name}}}` : piece.text || '').join('');
    initial.current = { name, description, template: text };
    setTemplate(text);
    setEditingVar(null);
    setConfirmDiscard(false);
    // Preserve edits until the modal is reopened.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const requestClose = () => {
    if (loading) return;
    const saved = initial.current;
    if (name !== saved.name || description !== saved.description || template !== saved.template ||
        (editingVar && editingVarValue !== editingVar)) setConfirmDiscard(true);
    else onClose();
  };

  const submitLabel = editingPrompt ? 'Save' : 'Create';
  const variables = extractVariables(template);

  const handleEditVariable = (variable: string) => {
    setEditingVar(variable);
    setEditingVarValue(variable);
  };

  const handleSaveVariable = () => {
    if (!editingVar || !editingVarValue.trim()) {
      setEditingVar(null);
      setEditingVarValue('');
      return;
    }
    const regex = new RegExp(`{{\\s*${editingVar}\\s*}}`, 'g');
    const newTemplate = template.replace(regex, `{{${editingVarValue.trim()}}}`);
    setTemplate(newTemplate);
    setEditingVar(null);
    setEditingVarValue('');
  };

  const handleCreateOrEdit = () => {
    if (hasEmptyVariables(template)) {
      toast.error("Variables must have a name. Please fix any '{{}}' in your template.");
      return;
    }
    const parsed = parsePromptTemplate(template);
    setContent(parsed);
    onCreate(parsed);
  };

  return (
    <Modal
      open={open}
      onClose={confirmDiscard ? resumeEditing : requestClose}
      className={`prompt-modal ${theme}`}
    >
      <Box role="dialog" aria-modal="true" aria-labelledby="prompt-editor-title" className="prompt-editor-modal-content">
        {confirmDiscard ? <>
          <Box className="prompt-editor-header"><Typography variant="h6" id="prompt-editor-title">Discard prompt changes?</Typography></Box>
          <Box className="prompt-editor-body">Your edits to this prompt will be lost.</Box>
          <Box className="prompt-editor-actions">
            <Button autoFocus className="dialog-cancel" variant="outlined" onClick={resumeEditing}>Keep editing</Button>
            <Button color="error" variant="contained" onClick={onClose}>Discard changes</Button>
          </Box>
        </> : <>
          <Box className="prompt-editor-header">
            <Box>
              <Typography id="prompt-editor-title" variant="h6">
              {editingPrompt ? "Edit Prompt" : "Create Prompt"}
              </Typography>
              <Typography className="prompt-editor-subtitle">
                Build reusable instructions with optional variables.
              </Typography>
            </Box>
            <IconButton onClick={requestClose} disabled={loading} aria-label="Close prompt editor"><CloseIcon /></IconButton>
          </Box>

          <Box className="prompt-editor-body">
            <TextField
              disabled={loading}
              inputRef={nameInput}
              label="Name"
              value={name}
              onChange={e => setName(e.target.value)}
              fullWidth
              required
              className="prompt-editor-field"
            />
            <TextField
              disabled={loading}
              label="Description"
              value={description}
              onChange={e => setDescription(e.target.value)}
              fullWidth
              className="prompt-editor-field"
            />

            <Box className="prompt-template-section">
              <Typography variant="subtitle1">Prompt template</Typography>
              <Typography className="prompt-template-help">
                Add variables with double braces, for example <code>{'{{name}}'}</code>.
              </Typography>
              <TextField
                disabled={loading}
                label="Prompt"
                value={template}
                onChange={e => setTemplate(e.target.value)}
                fullWidth
                multiline
                minRows={6}
                maxRows={8}
                placeholder="Your name is {{name}}. Your favorite animal is {{animal}}."
                error={!!templateError}
                helperText={templateError}
                className="prompt-editor-field prompt-template-field"
              />
            </Box>

            <Box className="variables-section">
              <Box className="variables-heading">
                <Typography variant="subtitle2">Variables</Typography>
                <Typography>{variables.length} detected</Typography>
              </Box>
              <Box className="variables-list">
                <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
                  {variables.length === 0 ? (
                    <Typography variant="body2" className="variables-empty">No variables detected.</Typography>
                  ) : (
                    variables.map(variable => (
                      <Tooltip title="Edit variable name" key={variable}>
                        <Chip
                          disabled={loading}
                          label={variable}
                          variant="outlined"
                          onClick={() => handleEditVariable(variable)}
                          icon={<EditIcon fontSize="small" />}
                          className="variable-chip"
                        />
                      </Tooltip>
                    ))
                  )}
                </Stack>
              </Box>
              {editingVar && (
                <Box className="variable-editor">
                  <TextField
                    disabled={loading}
                    label="Edit variable name"
                    value={editingVarValue}
                    onChange={e => setEditingVarValue(e.target.value.replace(/\s/g, ""))}
                    size="small"
                    autoFocus
                    fullWidth
                  />
                  <Button disabled={loading} variant="contained" onClick={handleSaveVariable}>Save</Button>
                  <Button disabled={loading} onClick={() => setEditingVar(null)}>Cancel</Button>
                </Box>
              )}
            </Box>
          </Box>

          <Box className="prompt-editor-actions">
            <Button className="dialog-cancel" variant="outlined" disabled={loading} onClick={requestClose}>Cancel</Button>
            <Button
              variant="contained"
              onClick={handleCreateOrEdit}
              disabled={loading}
            >
              {loading ? 'Saving…' : submitLabel}
            </Button>
          </Box>
        </>}
      </Box>
    </Modal>
  );
};

export default PromptModal;
