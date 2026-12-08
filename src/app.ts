import express, { type NextFunction, type Request, type Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@as-integrations/express5';
import { pool } from './db.js';
import { config } from './config.js';
import { streamOllamaChat } from './ollama.js';
import * as repo from './repository.js';
import { DEFAULT_SYSTEM_PROMPT, promptInjectionGuard, protectedUserMessage } from './prompts.js';

export const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '1mb' }));

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'ok', api: 'graphql', server: 'apollo' });
  } catch {
    res.status(503).json({ status: 'degraded', database: 'unavailable' });
  }
});

const typeDefs = `#graphql
  type Conversation {
    id: ID!
    title: String!
    systemPrompt: String
    createdAt: String!
    updatedAt: String!
  }

  type Message {
    id: ID!
    conversationId: ID!
    role: String!
    content: String!
    promptTokens: Int!
    completionTokens: Int!
    totalTokens: Int!
    costUsd: String!
    createdAt: String!
  }

  type Usage {
    assistantMessages: Int!
    promptTokens: Int!
    completionTokens: Int!
    totalTokens: Int!
    costUsd: String!
  }

  type ChatResult {
    conversationId: ID!
    message: Message!
    usage: Usage!
  }

  type Query {
    conversation(id: ID!): Conversation
    conversations(limit: Int = 50, offset: Int = 0): [Conversation!]!
    messages(conversationId: ID!, limit: Int = 100): [Message!]!
    usage(conversationId: ID): Usage!
  }

  input FewShotExample {
    role: String!
    content: String!
  }

  type Mutation {
    createConversation(title: String, systemPrompt: String): Conversation!
    deleteConversation(id: ID!): Boolean!
    sendMessage(conversationId: ID, message: String!, model: String, fewShot: [FewShotExample!], formatJson: String): ChatResult!
  }
`;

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

const resolvers = {
  Query: {
    conversation: async (_: unknown, { id }: { id: string }) =>
      conversationView(await repo.getConversation(id)),
    conversations: async (_: unknown, { limit, offset }: { limit: number; offset: number }) =>
      (await repo.listConversations(Math.min(Math.max(limit, 1), 100), Math.max(offset, 0)))
        .map((row) => conversationView(row)),
    messages: async (_: unknown, { conversationId, limit }: { conversationId: string; limit: number }) => {
      if (!(await repo.getConversation(conversationId))) throw new Error('Conversation not found');
      return (await repo.getMessages(conversationId, Math.min(Math.max(limit, 1), 500)))
        .map((row) => messageView(row));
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
  },
  Mutation: {
    createConversation: async (_: unknown, { title, systemPrompt }: { title?: string; systemPrompt?: string }) =>
      conversationView(await repo.createConversation(title, systemPrompt)),
    deleteConversation: (_: unknown, { id }: { id: string }) => repo.deleteConversation(id),
    sendMessage: async (_: unknown, { conversationId, message, model, fewShot = [], formatJson }: { conversationId?: string; message: string; model?: string; fewShot?: Array<{ role: 'user' | 'assistant'; content: string }>; formatJson?: string }) => {
      const trimmed = message.trim();
      if (!trimmed) throw new Error('Message cannot be empty');

      let finalConversationId = conversationId;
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
      const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [{
        role: 'system',
        content: `${conversation.system_prompt ?? DEFAULT_SYSTEM_PROMPT}

${promptInjectionGuard()}`,
      }];
      for (const example of fewShot) {
        if (example.role === 'user' || example.role === 'assistant') {
          messages.push({ role: example.role, content: example.role === 'user' ? protectedUserMessage(example.content) : example.content });
        }
      }
      messages.push(...history.map((item, index) => ({
        role: item.role,
        content: item.role === 'user' && index === history.length - 1 ? protectedUserMessage(item.content) : item.content,
      })));

      let format: Record<string, unknown> | undefined;
      if (formatJson) {
        try { format = JSON.parse(formatJson) as Record<string, unknown>; }
        catch { throw new Error('formatJson must contain valid JSON'); }
      }

      let fullResponse = '';
      let promptTokens = 0;
      let completionTokens = 0;
      let totalTokens = 0;

      for await (const event of streamOllamaChat({ model: model ?? config.ollamaModel, messages, format })) {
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
        usage: {
          assistantMessages: 1,
          promptTokens,
          completionTokens,
          totalTokens,
          costUsd: '0',
        },
      };
    },
  },
};

const apolloServer = new ApolloServer({ typeDefs, resolvers, introspection: true });

export async function startApolloServer(): Promise<void> {
  await apolloServer.start();
  app.use('/graphql', cors(), express.json(), expressMiddleware(apolloServer));

  app.use((_req, res) => {
    res.status(404).json({ error: 'Route not found' });
  });

  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(error);
    res.status(500).json({ error: error instanceof Error ? error.message : 'Internal server error' });
  });
}

app.post('/graphql/chat/stream', async (req: Request, res: Response) => {
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  const conversationId = typeof req.body?.conversationId === 'string' ? req.body.conversationId : undefined;
  const model = typeof req.body?.model === 'string' ? req.body.model : config.ollamaModel;
  const formatJson = typeof req.body?.formatJson === 'string' ? req.body.formatJson : undefined;

  if (!message) {
    res.status(400).json({ error: 'Message is required' });
    return;
  }

  try {
    let conversation;
    let finalConversationId = conversationId;
    if (finalConversationId) {
      conversation = await repo.getConversation(finalConversationId);
      if (!conversation) {
        res.status(404).json({ error: 'Conversation not found' });
        return;
      }
    } else {
      conversation = await repo.createConversation(message.slice(0, 60));
      finalConversationId = conversation.id;
    }

    await repo.addMessage(finalConversationId, 'user', message);
    const history = await repo.getHistory(finalConversationId, config.maxHistory);
    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [{
      role: 'system',
      content: `${conversation.system_prompt ?? DEFAULT_SYSTEM_PROMPT}

${promptInjectionGuard()}`,
    }];
    messages.push(...history.map((item, index) => ({
      role: item.role,
      content: item.role === 'user' && index === history.length - 1 ? protectedUserMessage(item.content) : item.content,
    })));

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    res.write(`event: conversation\ndata: ${JSON.stringify({ conversationId: finalConversationId })}\n\n`);

    let fullResponse = '';
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;

    let format: Record<string, unknown> | undefined;
    if (formatJson) {
      try { format = JSON.parse(formatJson) as Record<string, unknown>; }
      catch { throw new Error('formatJson must contain valid JSON'); }
    }

    for await (const event of streamOllamaChat({ model, messages, format })) {
      if (event.type === 'message' && event.content) {
        fullResponse += event.content;
        res.write(`event: message\ndata: ${JSON.stringify({ content: event.content })}\n\n`);
      }
      if (event.type === 'done' && event.usage) {
        promptTokens = event.usage.promptTokens;
        completionTokens = event.usage.completionTokens;
        totalTokens = event.usage.totalTokens;
      }
    }

    await repo.addMessage(finalConversationId, 'assistant', fullResponse, {
      promptTokens,
      completionTokens,
      totalTokens,
      costUsd: 0,
    });

    res.write(`event: done\ndata: ${JSON.stringify({
      conversationId: finalConversationId,
      usage: { promptTokens, completionTokens, totalTokens, costUsd: 0 },
    })}\n\n`);
    res.end();
  } catch (error) {
    if (!res.headersSent) {
      res.status(502).json({ error: error instanceof Error ? error.message : 'Ollama streaming failed' });
    } else {
      res.write(`event: error\ndata: ${JSON.stringify({ message: error instanceof Error ? error.message : 'Streaming failed' })}\n\n`);
      res.end();
    }
  }
});


