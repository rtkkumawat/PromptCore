import { config } from './config.js';

type OllamaRole = 'system' | 'user' | 'assistant';

interface StreamChatParams {
  model: string;
  messages: Array<{ role: OllamaRole; content: string }>;
  format?: Record<string, unknown>;
}

interface OllamaLine {
  message?: { role?: OllamaRole; content?: string };
  done?: boolean;
  prompt_eval_count?: number;
  eval_count?: number;
}

export interface OllamaStreamEvent {
  type: 'message' | 'done';
  content?: string;
  usage?: {
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costUsd: number;
  };
}

function parseLine(line: string): OllamaLine {
  try {
    return JSON.parse(line) as OllamaLine;
  } catch {
    return {};
  }
}

export async function* streamOllamaChat({ model, messages, format }: StreamChatParams): AsyncGenerator<OllamaStreamEvent> {
  const response = await fetch(`${config.ollamaBaseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      ...(format ? { format } : {}),
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Ollama request failed: ${response.status} ${response.statusText}${text ? ` - ${text}` : ''}`);
  }

  if (!response.body) {
    throw new Error('Ollama response stream is unavailable');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let doneUsage: OllamaStreamEvent['usage'];

  for await (const chunk of response.body) {
    buffer += decoder.decode(chunk, { stream: true });

    while (true) {
      const newlineIndex = buffer.indexOf('\n');
      if (newlineIndex === -1) break;

      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (!line) continue;

      const payload = parseLine(line);
      const content = payload.message?.content;
      if (content) {
        yield { type: 'message', content };
      }

      if (payload.done) {
        const promptTokens = payload.prompt_eval_count ?? 0;
        const completionTokens = payload.eval_count ?? 0;
        doneUsage = {
          promptTokens,
          completionTokens,
          totalTokens: promptTokens + completionTokens,
          costUsd: 0,
        };
      }
    }
  }

  if (buffer.trim()) {
    const payload = parseLine(buffer.trim());
    const content = payload.message?.content;
    if (content) {
      yield { type: 'message', content };
    }
    if (payload.done) {
      const promptTokens = payload.prompt_eval_count ?? 0;
      const completionTokens = payload.eval_count ?? 0;
      doneUsage = {
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        costUsd: 0,
      };
    }
  }

  yield {
    type: 'done',
    usage: doneUsage ?? {
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      costUsd: 0,
    },
  };
}
