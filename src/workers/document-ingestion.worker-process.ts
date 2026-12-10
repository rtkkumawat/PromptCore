import { pool } from '../db.js';
import { startDocumentIngestionWorker, closeDocumentIngestionWorker } from './document-ingestion.worker.js';

startDocumentIngestionWorker();
console.log('Document ingestion worker started');

async function shutdown(signal: string): Promise<void> {
  console.log(`Received ${signal}; shutting down ingestion worker`);
  await closeDocumentIngestionWorker();
  await pool.end();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
