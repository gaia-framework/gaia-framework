export type PromptContentPiece =
  | {
    type: "text";
    text: string;
  }
  | {
    type: "input_variable";
    name: string;
  };

export interface Prompt {
  id: string;
  userId: string;
  name: string;
  description?: string;
  content: PromptContentPiece[];
  createdAt: string;
  updatedAt: string;
}

export type CreatePromptParams = Pick<Prompt, 'name' | 'description' | 'content'>;
export type UpdatePromptParams = Partial<CreatePromptParams>;
