import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

export const emptyStore = () => ({ instruments: [], observations: [], provider_evidence: [], portfolios: [], flows: [], valuations: [], snapshots: [], corporate_actions: [], ledger_events: [], ledger_transitions: [] });
const lockWaitMs = 10000;
const staleLockMs = 30000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function storePath() { return process.env.QUANT_STUFF_DB || path.join(process.cwd(), 'data', 'store.json'); }
function normalize(data) { const base = emptyStore(); for (const [key, value] of Object.entries(base)) data[key] ??= value; return data; }

export async function readStore() {
  try { return normalize(JSON.parse(await readFile(storePath(), 'utf8'))); }
  catch (error) { if (error.code === 'ENOENT') return emptyStore(); throw error; }
}

async function acquireLock(lockPath) {
  const started = Date.now();
  while (Date.now() - started < lockWaitMs) {
    try {
      const handle = await open(lockPath, 'wx', 0o600);
      await handle.writeFile(JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() }));
      await handle.sync();
      return async () => { await handle.close(); try { await unlink(lockPath); } catch (error) { if (error.code !== 'ENOENT') throw error; } };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const stat = await import('node:fs/promises').then(fs => fs.stat(lockPath));
        if (Date.now() - stat.mtimeMs > staleLockMs) {
          let lock = {}; try { lock = JSON.parse(await readFile(lockPath, 'utf8')); } catch {}
          let alive = false;
          if (Number.isInteger(lock.pid)) { try { process.kill(lock.pid, 0); alive = true; } catch (e) { if (e.code === 'EPERM') alive = true; } }
          if (!alive) { try { await unlink(lockPath); } catch (e) { if (e.code !== 'ENOENT') throw e; } continue; }
        }
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
      await sleep(15);
    }
  }
  throw new Error('transaction lock timeout; no changes were committed');
}

async function durableReplace(filename, data) {
  const directory = path.dirname(filename);
  await mkdir(directory, { recursive: true });
  const temp = path.join(directory, `.${path.basename(filename)}.${process.pid}.${randomUUID()}.tmp`);
  const handle = await open(temp, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(data, null, 2)); await handle.sync(); }
  catch (error) { await handle.close(); try { await unlink(temp); } catch {} throw error; }
  await handle.close();
  try {
    await rename(temp, filename);
    let dirHandle;
    try { dirHandle = await open(directory, 'r'); await dirHandle.sync(); }
    catch (error) { if (!['EINVAL', 'ENOTSUP', 'EISDIR', 'EPERM'].includes(error.code)) throw error; }
    finally { await dirHandle?.close(); }
  } catch (error) { try { await unlink(temp); } catch {} throw error; }
}

/** Serialize read/modify/write across local processes and commit with same-filesystem atomic rename. */
export async function transactStore(mutator) {
  const filename = storePath();
  await mkdir(path.dirname(filename), { recursive: true });
  const release = await acquireLock(`${filename}.lock`);
  try {
    const db = await readStore();
    const result = await mutator(db);
    await durableReplace(filename, db);
    return result;
  } finally { await release(); }
}
