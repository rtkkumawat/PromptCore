import 'dotenv/config';

export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl: process.env.DATABASE_URL ?? 'postgresql://postgres:postgres@localhost:5432/chat_application',
  ollamaBaseUrl: process.env.OLLAMA_BASE_URL ?? 'http://localhost:11434',
  ollamaModel: process.env.OLLAMA_MODEL ?? 'llama3.2',
  maxHistory: Number(process.env.OLLAMA_MAX_HISTORY ?? 20),
  ollamaEmbeddingModel: process.env.OLLAMA_EMBEDDING_MODEL ?? 'nomic-embed-text',
  ragChunkSize: Number(process.env.RAG_CHUNK_SIZE ?? 1000),
  ragChunkOverlap: Number(process.env.RAG_CHUNK_OVERLAP ?? 200),
  ragEmbeddingDimensions: Number(process.env.RAG_EMBEDDING_DIMENSIONS ?? 768),
  defaultSystemPrompt: process.env.DEFAULT_SYSTEM_PROMPT ?? 'You are a helpful and accurate assistant.',
  redisUrl: process.env.REDIS_URL ?? 'redis://localhost:6379',
  ingestionConcurrency: Number(process.env.INGESTION_CONCURRENCY ?? 2),
};
