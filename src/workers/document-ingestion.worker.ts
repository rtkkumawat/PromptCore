import { Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { RecursiveCharacterTextSplitter, MarkdownTextSplitter } from '@langchain/textsplitters';
import { config } from '../config.js';
import { pool } from '../db.js';
import { parseDocument } from '../services/document-parser.service.js';
import { storeChunks } from '../services/rag.service.js';
import {
  DOCUMENT_INGESTION_QUEUE,
  type DocumentIngestionJobData,
} from '../queues/document-ingestion.queue.js';

let worker: Worker<DocumentIngestionJobData> | null = null;

export function startDocumentIngestionWorker(): Worker<DocumentIngestionJobData> {
  if (worker) return worker;

  const connection = new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  });

  worker = new Worker<DocumentIngestionJobData>(
    DOCUMENT_INGESTION_QUEUE,
    async (job: Job<DocumentIngestionJobData>) => {
      const data = job.data;

      await pool.query(
        `UPDATE rag_ingestion_jobs
         SET status = 'active', progress = 10, updated_at = NOW()
         WHERE id = $1`,
        [job.id],
      );
      await job.updateProgress(10);

      const fileBuffer = Buffer.from(data.fileBase64, 'base64');
      const parsed = await parseDocument({
        originalname: data.filename,
        mimetype: data.mimeType,
        buffer: fileBuffer,
      });

      await pool.query(
        `UPDATE rag_ingestion_jobs
         SET character_count = $2, format = $3, progress = 35, status = 'active', updated_at = NOW()
         WHERE id = $1`,
        [job.id, parsed.characterCount, parsed.format],
      );
      await job.updateProgress(35);

      let chunks: string[];
      if (parsed.format === 'markdown') {
        const splitter = new MarkdownTextSplitter({
          chunkSize: data.chunkSize,
          chunkOverlap: data.overlap,
        });
        chunks = await splitter.splitText(parsed.text);
      } else {
        const splitter = new RecursiveCharacterTextSplitter({
          chunkSize: data.chunkSize,
          chunkOverlap: data.overlap,
          separators: ['\n\n', '\n', ' ', ''],
        });
        chunks = await splitter.splitText(parsed.text);
      }

      await pool.query(
        `UPDATE rag_ingestion_jobs
         SET chunk_count = $2, progress = 55, updated_at = NOW()
         WHERE id = $1`,
        [job.id, chunks.length],
      );
      await job.updateProgress(55);

      const result = await storeChunks({
        documentId: data.documentId,
        title: data.title,
        source: data.source,
        text: parsed.text,
        chunkSize: data.chunkSize,
        overlap: data.overlap,
        embeddingModel: data.embeddingModel,
        chunks,
        metadata: {
          ...data.metadata,
          filename: data.filename,
          mimeType: data.mimeType,
          format: parsed.format,
          characterCount: parsed.characterCount,
        },
      });

      await job.updateProgress(100);
      await pool.query(
        `UPDATE rag_ingestion_jobs
         SET status = 'completed', chunk_count = $2, progress = 100,
             completed_at = NOW(), updated_at = NOW(), error = NULL
         WHERE id = $1`,
        [job.id, result.chunkCount],
      );

      return {
        documentId: result.documentId,
        chunkCount: result.chunkCount,
        format: parsed.format,
        characterCount: parsed.characterCount,
        warnings: parsed.warnings,
      };
    },
    { connection, concurrency: config.ingestionConcurrency },
  );

  worker.on('failed', async (job, error) => {
    if (!job) return;
    await pool.query(
      `UPDATE rag_ingestion_jobs
       SET status = 'failed', error = $2, updated_at = NOW(), completed_at = NOW()
       WHERE id = $1`,
      [job.id, error.message],
    );
  });

  return worker;
}

export async function closeDocumentIngestionWorker(): Promise<void> {
  if (worker) {
    await worker.close();
    worker = null;
  }
}
