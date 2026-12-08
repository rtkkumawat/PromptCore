import { z } from 'zod';
import { config } from '../config.js';
import { streamOllamaChat } from '../ollama.js';
import { DEFAULT_SYSTEM_PROMPT, promptInjectionGuard, protectedUserMessage } from '../prompts.js';
import { formatZodErrors } from '../structured.js';

export async function generateValidatedJson<T>(
  text: string,
  model: string,
  schema: z.ZodType<T>,
  format: Record<string, unknown>,
  task: string,
): Promise<T> {
  const trimmed = text.trim();
  if (!trimmed) throw new Error('Text cannot be empty');

  let messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [
    {
      role: 'system',
      content: `${DEFAULT_SYSTEM_PROMPT}\n\n${promptInjectionGuard()}\nReturn only valid JSON matching the requested schema.`,
    },
    { role: 'user', content: protectedUserMessage(trimmed) },
    { role: 'user', content: task },
  ];

  let lastError = '';

  for (let attempt = 1; attempt <= 2; attempt++) {
    let fullResponse = '';

    for await (const event of streamOllamaChat({ model: model || config.ollamaModel, messages, format })) {
      if (event.type === 'message' && event.content) fullResponse += event.content;
    }

    const jsonText = fullResponse.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();

    try {
      const parsed = JSON.parse(jsonText);
      const validated = schema.safeParse(parsed);
      if (!validated.success) lastError = formatZodErrors(validated.error);
      else return validated.data;
    } catch (error) {
      lastError = error instanceof Error ? error.message : 'Invalid JSON';
    }

    if (attempt === 1) {
      messages = [
        ...messages,
        { role: 'assistant', content: fullResponse },
        {
          role: 'user',
          content: `Your previous output was invalid. Correct it and return only valid JSON. Validation error: ${lastError}`,
        },
      ];
    }
  }

  throw new Error(`Ollama JSON validation failed after retry: ${lastError}`);
}
