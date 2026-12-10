import { config } from '../config.js';
import { pool } from '../db.js';

export interface ChunkMetadata {
  source?: string;
  title?: string;
  documentId?: string;
  chunkIndex?: number;
  [key: string]: unknown;
}

export interface RetrievedChunk {
  id: string;
  documentId: string;
  chunkIndex: number;
  content: string;
  metadata: ChunkMetadata;
  similarity: number;
}

export function chunkText(text: string, chunkSize = 1000, overlap = 200): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (overlap >= chunkSize) throw new Error('Chunk overlap must be smaller than chunk size');

  const chunks: string[] = [];
  let start = 0;

  while (start < clean.length) {
    let end = Math.min(start + chunkSize, clean.length);

    if (end < clean.length) {
      const breakPoint = clean.lastIndexOf('\n\n', end);
      const fallback = clean.lastIndexOf(' ', end);
      if (breakPoint > start + chunkSize * 0.5) end = breakPoint;
      else if (fallback > start + chunkSize * 0.5) end = fallback;
    }

    const chunk = clean.slice(start, end).trim();
    if (chunk) chunks.push(chunk);

    if (end >= clean.length) break;
    start = Math.max(0, end - overlap);
  }

  return chunks;
}

export async function createEmbedding(text: string, model = config.ollamaEmbeddingModel): Promise<number[]> {
  const response = await fetch(`${config.ollamaBaseUrl}/api/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, prompt: text }),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Ollama embedding failed: ${response.status} ${response.statusText}${body ? ` - ${body}` : ''}`);
  }

  const payload = await response.json() as { embedding?: number[] };
  if (!payload.embedding || !Array.isArray(payload.embedding) || payload.embedding.length === 0) {
    throw new Error('Ollama returned no embedding');
  }
  return payload.embedding;
}

export async function storeChunks(params: {
  documentId: string;
  title?: string;
  source?: string;
  text: string;
  chunkSize?: number;
  overlap?: number;
  embeddingModel?: string;
  metadata?: Record<string, unknown>;
  chunks?: string[];
}) {
  const chunkSize = params.chunkSize ?? config.ragChunkSize;
  const overlap = params.overlap ?? config.ragChunkOverlap;
  const chunks = params.chunks ?? chunkText(params.text, chunkSize, overlap);
  const dimension = Number(config.ragEmbeddingDimensions);

  await pool.query(
    `INSERT INTO rag_documents (id, title, source, metadata)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, source = EXCLUDED.source, metadata = EXCLUDED.metadata, updated_at = NOW()`,
    [params.documentId, params.title ?? 'Untitled', params.source ?? null, params.metadata ?? {}],
  );

  await pool.query('DELETE FROM rag_chunks WHERE document_id = $1', [params.documentId]);

  const stored: string[] = [];
  for (let index = 0; index < chunks.length; index++) {
    const chunk = chunks[index]!;
    const embedding = await createEmbedding(chunk, params.embeddingModel);
    if (embedding.length !== dimension) {
      throw new Error(`Embedding dimension mismatch: expected ${dimension}, received ${embedding.length}`);
    }

    const vector = `[${embedding.join(',')}]`;
    await pool.query(
      `INSERT INTO rag_chunks (document_id, chunk_index, content, embedding, metadata)
       VALUES ($1, $2, $3, $4::vector, $5)`,
      [params.documentId, index, chunk, vector, {
        ...(params.metadata ?? {}),
        title: params.title ?? 'Untitled',
        source: params.source ?? null,
        chunkIndex: index,
      }],
    );
    stored.push(chunk);
  }

  return { documentId: params.documentId, chunkCount: chunks.length, chunks: stored };
}

export async function cosineSearch(query: string, limit = 5, embeddingModel?: string): Promise<RetrievedChunk[]> {
  const embedding = await createEmbedding(query, embeddingModel);
  if (embedding.length !== Number(config.ragEmbeddingDimensions)) {
    throw new Error(`Embedding dimension mismatch: expected ${config.ragEmbeddingDimensions}, received ${embedding.length}`);
  }

  const vector = `[${embedding.join(',')}]`;
  const result = await pool.query<{
    id: string;
    document_id: string;
    chunk_index: number;
    content: string;
    metadata: ChunkMetadata;
    similarity: number;
  }>(
    `SELECT id, document_id, chunk_index, content, metadata,
            1 - (embedding <=> $1::vector) AS similarity
     FROM rag_chunks
     ORDER BY embedding <=> $1::vector
     LIMIT $2`,
    [vector, Math.min(Math.max(limit, 1), 50)],
  );

  return result.rows.map((row) => ({
    id: row.id,
    documentId: row.document_id,
    chunkIndex: row.chunk_index,
    content: row.content,
    metadata: row.metadata,
    similarity: Number(row.similarity),
  }));
}
