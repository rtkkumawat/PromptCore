import type { Request, Response, NextFunction, RequestHandler } from 'express';
import multer from 'multer';
import { parseDocument } from '../services/document-parser.service.js';
import { storeChunks } from '../services/rag.service.js';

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

  const parsed = await parseDocument(req.file);
  const chunkSize = req.body.chunkSize ? Number(req.body.chunkSize) : undefined;
  const overlap = req.body.overlap ? Number(req.body.overlap) : undefined;

  let metadata: Record<string, unknown> = {};
  if (typeof req.body.metadata === 'string' && req.body.metadata.trim()) {
    try {
      metadata = JSON.parse(req.body.metadata) as Record<string, unknown>;
    } catch {
      res.status(400).json({ error: 'metadata must contain valid JSON' });
      return;
    }
  }

  const result = await storeChunks({
    documentId,
    title: typeof req.body.title === 'string' ? req.body.title : req.file.originalname,
    source: typeof req.body.source === 'string' ? req.body.source : req.file.originalname,
    text: parsed.text,
    chunkSize,
    overlap,
    embeddingModel: typeof req.body.embeddingModel === 'string' ? req.body.embeddingModel : undefined,
    metadata: {
      ...metadata,
      filename: req.file.originalname,
      mimeType: req.file.mimetype,
      format: parsed.format,
      characterCount: parsed.characterCount,
    },
  });

  res.status(201).json({
    documentId: result.documentId,
    filename: req.file.originalname,
    format: parsed.format,
    characterCount: parsed.characterCount,
    chunkCount: result.chunkCount,
    warnings: parsed.warnings,
  });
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
