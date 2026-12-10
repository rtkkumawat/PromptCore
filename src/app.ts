import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { ApolloServer } from '@apollo/server';
import { expressMiddleware } from '@as-integrations/express5';
import { pool } from './db.js';
import { typeDefs } from './graphql/typeDefs.js';
import { resolvers } from './graphql/resolvers.js';
import { chatStreamHandler } from './routes/chat-stream.route.js';
import { documentUploadErrorHandler, ingestionJobStatusHandler, parseDocumentHandler, parseDocumentUpload, uploadAndIngestDocumentHandler } from './routes/document-upload.route.js';
import { errorHandler, notFoundHandler } from './middleware/error.middleware.js';

export const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(cors());
app.use(express.json({ limit: '1mb' }));

app.get('/health', async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'ok', api: 'graphql', server: 'apollo' });
  } catch {
    res.status(503).json({ status: 'degraded', database: 'unavailable' });
  }
});

app.post('/graphql/chat/stream', chatStreamHandler);
app.post('/api/documents/parse', parseDocumentUpload, parseDocumentHandler);
app.post('/api/documents/ingest', parseDocumentUpload, uploadAndIngestDocumentHandler);
app.get('/api/documents/jobs/:jobId', ingestionJobStatusHandler);
app.use(documentUploadErrorHandler);

const apolloServer = new ApolloServer({ typeDefs, resolvers, introspection: true });

export async function startApolloServer(): Promise<void> {
  await apolloServer.start();
  app.use('/graphql', cors(), express.json(), expressMiddleware(apolloServer));
  app.use(notFoundHandler);
  app.use(errorHandler);
}
