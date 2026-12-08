import { app, startApolloServer } from './app.js';
import { config } from './config.js';
import { pool } from './db.js';

await startApolloServer();

const server = app.listen(config.port, () => {
  console.log(`Apollo GraphQL API listening on http://localhost:${config.port}/graphql`);
});

async function shutdown(signal: string) {
  console.log(`Received ${signal}; shutting down`);
  server.close(async () => {
    await pool.end();
    process.exit(0);
  });
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
