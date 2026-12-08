export type MessageRole = 'system' | 'user' | 'assistant';

export interface Conversation {
  id: string;
  title: string;
  system_prompt: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: MessageRole;
  content: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: string;
  created_at: Date;
}
