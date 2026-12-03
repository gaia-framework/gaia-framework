import React, { useId, useMemo } from 'react';
import { Modal, Box, Typography, TextField, Button, Paper, Divider } from '@mui/material';
import './PromptVariableModal.css';

interface PromptVariableModalProps {
  open: boolean;
  theme: string;
  promptName?: string;
  variables: string[];
  variableValues: { [key: string]: string };
  onChangeVariable: (varName: string, value: string) => void;
  onSubmit: () => void;
  onClose: () => void;
  disabled: boolean;
}

const PromptVariableModal: React.FC<PromptVariableModalProps> = ({
  open,
  theme,
  promptName,
  variables,
  variableValues,
  onChangeVariable,
  onSubmit,
  onClose,
  disabled,
}) => {
  const fieldIdPrefix = useId();
  const uniqueVariables = useMemo(() => [...new Set(variables)], [variables]);

  return (
    <Modal
      open={open}
      onClose={onClose}
      className={`prompt-variable-modal ${theme}`}
    >
      <Paper role="dialog" aria-modal="true" aria-labelledby="prompt-variables-title" aria-describedby="prompt-variables-description" className="prompt-variable-modal-content" elevation={0}>
        <Box className="prompt-variable-header">
          <Typography id="prompt-variables-title" variant="h6">
            Fill in prompt variables
          </Typography>
          <Typography id="prompt-variables-description">
            Enter the values to use with <strong>{promptName}</strong>.
          </Typography>
        </Box>
        <Divider />
        <Box className="prompt-variable-fields">
          {uniqueVariables.map((varName, index) => {
            const fieldId = `${fieldIdPrefix}-variable-${index}`;
            return (
              <Box key={varName} className="prompt-variable-row-vertical">
                <Typography component="label" htmlFor={fieldId}>{varName}</Typography>
                <TextField
                  id={fieldId}
                  variant="outlined"
                  size="small"
                  value={variableValues[varName] ?? ""}
                  onChange={e => onChangeVariable(varName, e.target.value)}
                  placeholder={`Enter ${varName}`}
                  fullWidth
                />
              </Box>
            );
          })}
        </Box>
        <Box className="prompt-variable-actions">
          <Button className="dialog-cancel" variant="outlined" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="contained" color="primary" onClick={onSubmit} disabled={disabled}>
            Set Instructions
          </Button>
        </Box>
      </Paper>
    </Modal>
  );
};

export default PromptVariableModal;