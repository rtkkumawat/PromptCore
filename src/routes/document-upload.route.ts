import type { Request, Response, NextFunction, RequestHandler } from 'express';
import multer from 'multer';
import { randomUUID } from 'node:crypto';
import { parseDocument } from '../services/document-parser.service.js';
import { documentIngestionQueue } from '../queues/document-ingestion.queue.js';
import { pool } from '../db.js';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
});

export const parseDocumentUpload: RequestHandler = upload.single('file');

export async function parseDocumentHandler(req: Request, res: Response): Promise<void> {
  if (!req.file) {
    res.status(400).json({ error: 'file is required' });
    return;
  }

  const parsed = await parseDocument(req.file);
  res.json({
    filename: req.file.originalname,
    format: parsed.format,
    characterCount: parsed.characterCount,
    text: parsed.text,
    warnings: parsed.warnings,
  });
}

export async function uploadAndIngestDocumentHandler(req: Request, res: Response): Promise<void> {
  if (!req.file) {
    res.status(400).json({ error: 'file is required' });
    return;
  }

  const documentId = typeof req.body.documentId === 'string' ? req.body.documentId.trim() : '';
  if (!documentId) {
    res.status(400).json({ error: 'documentId is required' });
    return;
  }

  const chunkSize = req.body.chunkSize ? Number(req.body.chunkSize) : undefined;
  const overlap = req.body.overlap ? Number(req.body.overlap) : undefined;
  if (chunkSize !== undefined && (!Number.isInteger(chunkSize) || chunkSize < 100)) {
    res.status(400).json({ error: 'chunkSize must be an integer of at least 100' });
    return;
  }
  if (overlap !== undefined && (!Number.isInteger(overlap) || overlap < 0)) {
    res.status(400).json({ error: 'overlap must be a non-negative integer' });
    return;
  }
  if (chunkSize !== undefined && overlap !== undefined && overlap >= chunkSize) {
    res.status(400).json({ error: 'overlap must be smaller than chunkSize' });
    return;
  }

  let metadata: Record<string, unknown> = {};
  if (typeof req.body.metadata === 'string' && req.body.metadata.trim()) {
    try {
      metadata = JSON.parse(req.body.metadata) as Record<string, unknown>;
    } catch {
      res.status(400).json({ error: 'metadata must contain valid JSON' });
      return;
    }
  }

  const jobId = randomUUID();
  await pool.query(
    `INSERT INTO rag_ingestion_jobs
      (id, document_id, filename, status, progress)
     VALUES ($1, $2, $3, 'waiting', 0)`,
    [jobId, documentId, req.file.originalname],
  );

  try {
    const job = await documentIngestionQueue.add(
      'ingest-document',
      {
        documentId,
        title: typeof req.body.title === 'string' ? req.body.title : req.file.originalname,
        source: typeof req.body.source === 'string' ? req.body.source : req.file.originalname,
        filename: req.file.originalname,
        mimeType: req.file.mimetype,
        fileBase64: req.file.buffer.toString('base64'),
        chunkSize: chunkSize ?? 1000,
        overlap: overlap ?? 200,
        embeddingModel: typeof req.body.embeddingModel === 'string' ? req.body.embeddingModel : undefined,
        metadata,
      },
      {
        jobId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 3000 },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );

    res.status(202).json({
      jobId: job.id,
      documentId,
      filename: req.file.originalname,
      status: 'waiting',
      statusUrl: `/api/documents/jobs/${job.id}`,
    });
  } catch (error) {
    await pool.query(
      `UPDATE rag_ingestion_jobs
       SET status = 'failed', error = $2, completed_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [jobId, error instanceof Error ? error.message : 'Could not enqueue job'],
    );
    throw error;
  }
}

export async function ingestionJobStatusHandler(req: Request, res: Response): Promise<void> {
  const jobId = req.params.jobId;
  if (!jobId) {
    res.status(400).json({ error: 'jobId is required' });
    return;
  }

  const result = await pool.query(
    `SELECT id, document_id, filename, status, chunk_count, character_count,
            format, error, progress, created_at, updated_at, completed_at
     FROM rag_ingestion_jobs
     WHERE id = $1`,
    [jobId],
  );

  if (!result.rows[0]) {
    res.status(404).json({ error: 'Ingestion job not found' });
    return;
  }

  res.json(result.rows[0]);
}

export function documentUploadErrorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  if (error instanceof multer.MulterError) {
    res.status(400).json({ error: error.message });
    return;
  }

  res.status(400).json({ error: error instanceof Error ? error.message : 'Document parsing failed' });
}
