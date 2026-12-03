import { createContext } from 'react';

export interface CustomInstructionsContextValue {
  instructions: string | null;
  updatedAt: string | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  save: (instructions: string | null) => Promise<void>;
  clearError: () => void;
}

export const CustomInstructionsContext = createContext<CustomInstructionsContextValue | undefined>(undefined);
