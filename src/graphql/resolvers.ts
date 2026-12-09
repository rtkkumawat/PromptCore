import { z } from 'zod';
import { config } from '../config.js';
import { streamOllamaChat } from '../ollama.js';
import * as repo from '../repository.js';
import { DEFAULT_SYSTEM_PROMPT, promptInjectionGuard, protectedUserMessage } from '../prompts.js';
import { SummarySchema, SummaryJsonSchema, ExtractionSchema, ExtractionJsonSchema } from '../structured.js';
import { generateValidatedJson } from '../services/structured-json.service.js';
import { cosineSearch, storeChunks } from '../services/rag.service.js';

function conversationView(row: Awaited<ReturnType<typeof repo.getConversation>>) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    systemPrompt: row.system_prompt,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function messageView(row: Awaited<ReturnType<typeof repo.addMessage>>) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
    costUsd: String(row.cost_usd),
    createdAt: row.created_at.toISOString(),
  };
}

export const resolvers = {
  Query: {
    conversation: async (_: unknown, { id }: { id: string }) => conversationView(await repo.getConversation(id)),
    conversations: async (_: unknown, { limit, offset }: { limit: number; offset: number }) =>
      (await repo.listConversations(Math.min(Math.max(limit, 1), 100), Math.max(offset, 0))).map(conversationView),
    messages: async (_: unknown, { conversationId, limit }: { conversationId: string; limit: number }) => {
      if (!(await repo.getConversation(conversationId))) throw new Error('Conversation not found');
      return (await repo.getMessages(conversationId, Math.min(Math.max(limit, 1), 500))).map(messageView);
    },
    usage: async (_: unknown, { conversationId }: { conversationId?: string }) => {
      const row = await repo.getUsage(conversationId);
      return {
        assistantMessages: Number(row.assistant_messages),
        promptTokens: Number(row.prompt_tokens),
        completionTokens: Number(row.completion_tokens),
        totalTokens: Number(row.total_tokens),
        costUsd: String(row.cost_usd),
      };
    },
    searchChunks: async (_: unknown, { query, limit, embeddingModel }: { query: string; limit?: number; embeddingModel?: string }) =>
      cosineSearch(query, limit ?? 5, embeddingModel),
  },
  Mutation: {
    createConversation: async (_: unknown, { title, systemPrompt }: { title?: string; systemPrompt?: string }) =>
      conversationView(await repo.createConversation(title, systemPrompt)),
    deleteConversation: (_: unknown, { id }: { id: string }) => repo.deleteConversation(id),
    ingestDocument: async (_: unknown, args: {
      documentId: string;
      text: string;
      title?: string;
      source?: string;
      metadata?: Record<string, unknown>;
      chunkSize?: number;
      overlap?: number;
      embeddingModel?: string;
    }) => {
      const result = await storeChunks(args);
      return { documentId: result.documentId, chunkCount: result.chunkCount };
    },
    summarize: async (_: unknown, { text, model }: { text: string; model?: string }) =>
      generateValidatedJson(text, model ?? config.ollamaModel, SummarySchema, SummaryJsonSchema, 'Summarize the text. Return valid JSON only.'),
    extract: async (_: unknown, { text, model }: { text: string; model?: string }) =>
      generateValidatedJson(text, model ?? config.ollamaModel, ExtractionSchema, ExtractionJsonSchema, 'Extract structured entities and key facts. Return valid JSON only.'),
    sendMessage: async (_: unknown, args: {
      conversationId?: string;
      message: string;
      model?: string;
      fewShot?: Array<{ role: 'user' | 'assistant'; content: string }>;
      formatJson?: string;
      ragLimit?: number;
      embeddingModel?: string;
    }) => {
      const trimmed = args.message.trim();
      if (!trimmed) throw new Error('Message cannot be empty');

      let finalConversationId = args.conversationId;
      let conversation;
      if (finalConversationId) {
        conversation = await repo.getConversation(finalConversationId);
        if (!conversation) throw new Error('Conversation not found');
      } else {
        conversation = await repo.createConversation(trimmed.slice(0, 60));
        finalConversationId = conversation.id;
      }

      await repo.addMessage(finalConversationId, 'user', trimmed);
      const history = await repo.getHistory(finalConversationId, config.maxHistory);
      let ragContext = '';
      if ((args.ragLimit ?? 0) > 0) {
        const chunks = await cosineSearch(trimmed, args.ragLimit, args.embeddingModel);
        ragContext = chunks.length
          ? `\n\nRetrieved context (use only if relevant):\n${chunks.map((chunk) => `[${chunk.metadata.source ?? chunk.documentId} | similarity ${chunk.similarity.toFixed(3)}]\n${chunk.content}`).join('\n\n')}`
          : '';
      }
      const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [{
        role: 'system',
        content: `${conversation.system_prompt ?? DEFAULT_SYSTEM_PROMPT}\n\n${promptInjectionGuard()}${ragContext}`,
      }];

      for (const example of args.fewShot ?? []) {
        if (example.role === 'user' || example.role === 'assistant') {
          messages.push({ role: example.role, content: example.role === 'user' ? protectedUserMessage(example.content) : example.content });
        }
      }

      messages.push(...history.map((item, index) => ({
        role: item.role,
        content: item.role === 'user' && index === history.length - 1 ? protectedUserMessage(item.content) : item.content,
      })));

      let format: Record<string, unknown> | undefined;
      if (args.formatJson) {
        try { format = JSON.parse(args.formatJson) as Record<string, unknown>; }
        catch { throw new Error('formatJson must contain valid JSON'); }
      }

      let fullResponse = '';
      let promptTokens = 0;
      let completionTokens = 0;
      let totalTokens = 0;

      for await (const event of streamOllamaChat({ model: args.model ?? config.ollamaModel, messages, format })) {
        if (event.type === 'message' && event.content) fullResponse += event.content;
        if (event.type === 'done' && event.usage) {
          promptTokens = event.usage.promptTokens;
          completionTokens = event.usage.completionTokens;
          totalTokens = event.usage.totalTokens;
        }
      }

      if (format) {
        try { JSON.parse(fullResponse); }
        catch { throw new Error('Ollama returned invalid JSON despite formatJson'); }
      }

      const assistant = await repo.addMessage(finalConversationId, 'assistant', fullResponse, {
        promptTokens,
        completionTokens,
        totalTokens,
        costUsd: 0,
      });

      return {
        conversationId: finalConversationId,
        message: messageView(assistant),
        usage: { assistantMessages: 1, promptTokens, completionTokens, totalTokens, costUsd: '0' },
      };
    },
  },
};
