import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import dotenv from 'dotenv';
import { Pool } from 'pg';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required to run migrations');
const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1, application_name: 'quant-stuff-migrate' });
try {
  const root=path.dirname(fileURLToPath(import.meta.url));
  for(const name of ['001_accounting.sql','002_accounting_corporate_actions.sql','003_market_data.sql']) {
    await pool.query(await readFile(path.join(root,'../db',name),'utf8'));
    console.log(`Applied ${name}`);
  }
} finally { await pool.end(); }
