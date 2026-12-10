export interface Memory {
  id: string;
  content: string;
  userId: string;
  projectId?: string | null;
  sourceConversationId?: string | null;
  createdAt?: Date;
  updatedAt?: Date;
}

export interface MemoryPage {
  memories: Memory[];
  total: number;
  nextCursor?: string;
}

export interface ListMemoriesOptions {
  projectId?: string | null;
  query?: string;
  limit?: number;
  cursor?: string;
}

export interface UpdateMemoryInput {
  memory: string;
}

export interface ClearMemoriesResult {
  deletedCount: number;
}

export interface MemoryLearningPreference { enabled: boolean; available: boolean }
export interface LearnedMemory {
  id: string;
  kind: 'episodic' | 'semantic' | 'procedural' | 'prospective' | 'user_model';
  state: 'reported' | 'verified' | 'open' | 'completed' | 'cancelled' | 'stated' | 'observed' | 'uncertain';
  quote: string;
  verification: string;
  projectId: string | null;
  conversationId: string;
  messageId: string;
  observedAt: number;
  recordedAt?: number;
  temporalReference?: string;
  previousId: string | null;
  supersededAt: number | null;
  pinned: boolean;
  basis: 'owner_statement' | 'owner_correction';
  support?: {messageId:string;conversationId:string;observedAt?:number;role:'step'|'failure'|'success_check'|'context'|'outcome'|'corroboration';quote:string}[];
  actions: {kind:'reminder'|'watcher'|'workflow_draft';resourceId:string;status:'requested'|'created';deliveryStatus?:string;deliveryReceipt?:{id:string;status:string;at:string};executionReceipt?:{id:string;status:string;at:string}}[];
}
