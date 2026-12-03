import React, { useState } from "react";
import { PromptInstructionsContext } from "./PromptInstructionsContext";


export const PromptInstructionsProvider: React.FC<{ children: React.ReactNode; }> = ({ children }) => {
  const [pendingInstructions, setPendingInstructions] = useState<string | null>(null);

  return (
    <PromptInstructionsContext.Provider value={{ pendingInstructions, setPendingInstructions }}>
      {children}
    </PromptInstructionsContext.Provider>
  );
};
