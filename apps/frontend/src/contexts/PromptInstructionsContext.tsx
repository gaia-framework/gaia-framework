import { createContext, type Dispatch, type SetStateAction } from 'react';

interface PromptInstructionsContextType {
  pendingInstructions: string | null;
  setPendingInstructions: Dispatch<SetStateAction<string | null>>;
}

export const PromptInstructionsContext = createContext<PromptInstructionsContextType>({
  pendingInstructions: null,
  setPendingInstructions: () => {},
});