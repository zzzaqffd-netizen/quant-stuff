import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Pool } from 'pg';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required to run accounting migrations');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, application_name: 'quant-stuff-migrate' });
try {
  const schema = await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)), '001_accounting.sql'), 'utf8');
  await pool.query(schema);
  console.log('Accounting PostgreSQL schema is ready.');
} finally {
  await pool.end();
}
