import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pool } from './db.js';

const schemaPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'sql', 'schema.sql');

async function migrate(): Promise<void> {
  const sql = await fs.readFile(schemaPath, 'utf8');
  await pool.query(sql);
  console.log('Database schema initialized');
  await pool.end();
}

migrate().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
