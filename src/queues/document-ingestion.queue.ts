import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config.js';

export interface DocumentIngestionJobData {
  documentId: string;
  title: string;
  source: string;
  filename: string;
  mimeType: string;
  fileBase64: string;
  chunkSize: number;
  overlap: number;
  embeddingModel?: string;
  metadata: Record<string, unknown>;
}

export const DOCUMENT_INGESTION_QUEUE = 'document-ingestion';

export const ingestionRedisConnection = new Redis(config.redisUrl, {
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
});

export const documentIngestionQueue = new Queue<DocumentIngestionJobData>(
  DOCUMENT_INGESTION_QUEUE,
  { connection: ingestionRedisConnection },
);

export async function closeIngestionQueue(): Promise<void> {
  await documentIngestionQueue.close();
  await ingestionRedisConnection.quit();
}
