import type { Request, Response } from 'express';
import { config } from '../config.js';
import { streamOllamaChat } from '../ollama.js';
import * as repo from '../repository.js';
import { DEFAULT_SYSTEM_PROMPT, promptInjectionGuard, protectedUserMessage } from '../prompts.js';

export async function chatStreamHandler(req: Request, res: Response): Promise<void> {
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
      content: `${conversation.system_prompt ?? DEFAULT_SYSTEM_PROMPT}\n\n${promptInjectionGuard()}`,
    }];

    messages.push(...history.map((item, index) => ({
      role: item.role,
      content: item.role === 'user' && index === history.length - 1 ? protectedUserMessage(item.content) : item.content,
    })));

    let format: Record<string, unknown> | undefined;
    if (formatJson) {
      try { format = JSON.parse(formatJson) as Record<string, unknown>; }
      catch { throw new Error('formatJson must contain valid JSON'); }
    }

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
}
