import { pool } from './db.js';
import type { Conversation, Message, MessageRole } from './types.js';

export async function createConversation(title = 'New conversation', systemPrompt?: string): Promise<Conversation> {
  const result = await pool.query<Conversation>(
    'INSERT INTO conversations (title, system_prompt) VALUES ($1, $2) RETURNING *',
    [title.slice(0, 255), systemPrompt?.trim() || null],
  );
  return result.rows[0]!;
}

export async function getConversation(id: string): Promise<Conversation | null> {
  const result = await pool.query<Conversation>('SELECT * FROM conversations WHERE id = $1', [id]);
  return result.rows[0] ?? null;
}

export async function listConversations(limit = 50, offset = 0): Promise<Conversation[]> {
  const result = await pool.query<Conversation>(
    'SELECT * FROM conversations ORDER BY updated_at DESC LIMIT $1 OFFSET $2',
    [limit, offset],
  );
  return result.rows;
}

export async function deleteConversation(id: string): Promise<boolean> {
  const result = await pool.query('DELETE FROM conversations WHERE id = $1', [id]);
  return (result.rowCount ?? 0) > 0;
}

export async function getMessages(conversationId: string, limit = 100): Promise<Message[]> {
  const result = await pool.query<Message>(
    `SELECT * FROM (
       SELECT * FROM messages WHERE conversation_id = $1 ORDER BY created_at DESC LIMIT $2
     ) recent ORDER BY created_at ASC`,
    [conversationId, limit],
  );
  return result.rows;
}

export async function getHistory(conversationId: string, limit: number): Promise<Array<{ role: MessageRole; content: string }>> {
  const result = await pool.query<{ role: MessageRole; content: string }>(
    `SELECT role, content FROM (
       SELECT role, content, created_at FROM messages
       WHERE conversation_id = $1 AND role IN ('user', 'assistant')
       ORDER BY created_at DESC LIMIT $2
     ) recent ORDER BY created_at ASC`,
    [conversationId, limit],
  );
  return result.rows;
}

export async function addMessage(
  conversationId: string,
  role: MessageRole,
  content: string,
  usage = { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0 },
): Promise<Message> {
  const result = await pool.query<Message>(
    `INSERT INTO messages
      (conversation_id, role, content, prompt_tokens, completion_tokens, total_tokens, cost_usd)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [conversationId, role, content, usage.promptTokens, usage.completionTokens, usage.totalTokens, usage.costUsd],
  );
  return result.rows[0]!;
}

export async function updateConversationTitle(id: string, title: string): Promise<void> {
  await pool.query('UPDATE conversations SET title = $1, updated_at = NOW() WHERE id = $2', [title.slice(0, 255), id]);
}

export async function getUsage(conversationId?: string) {
  const where = conversationId ? 'WHERE conversation_id = $1' : '';
  const params = conversationId ? [conversationId] : [];
  const result = await pool.query(
    `SELECT
       COUNT(*) FILTER (WHERE role = 'assistant') AS assistant_messages,
       COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
       COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
       COALESCE(SUM(total_tokens), 0) AS total_tokens,
       COALESCE(SUM(cost_usd), 0) AS cost_usd
     FROM messages ${where}`,
    params,
  );
  return result.rows[0];
}
