import { useContext } from "react";
import { PromptInstructionsContext } from "../contexts/PromptInstructionsContext";

export const usePromptInstructions = () => useContext(PromptInstructionsContext);