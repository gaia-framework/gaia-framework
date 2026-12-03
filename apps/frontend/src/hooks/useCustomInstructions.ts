import { useContext } from 'react';
import { CustomInstructionsContext } from '../contexts/CustomInstructionsContext';

export function useCustomInstructions() {
  const context = useContext(CustomInstructionsContext);
  if (!context) throw new Error('useCustomInstructions must be used within a CustomInstructionsProvider');
  return context;
}
