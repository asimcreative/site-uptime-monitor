import { readFile, writeFile, rename, mkdir, open, stat, unlink } from 'node:fs/promises';
import path from 'node:path';

/**
 * Reads a JSON document. A missing file returns `fallback()`; a corrupt file
 * is reported through `onCorrupt` and also replaced by `fallback()` so that a
 * broken state file never stops monitoring from cron.
 */
export async function readJson(file, fallback, { onCorrupt } = {}) {
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return fallback();
    throw err;
  }
  try {
    const data = JSON.parse(text);
    if (data === null || typeof data !== 'object') throw new Error('not a JSON object');
    return data;
  } catch (err) {
    onCorrupt?.(err);
    return fallback();
  }
}

/** Writes JSON via a temporary file and rename, so readers never see half a file. */
export async function writeJsonAtomic(file, data) {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  try {
    await rename(tmp, file);
  } catch (err) {
    // Windows can refuse to replace a file that another process (antivirus,
    // an editor) briefly holds open. Fall back to a direct write.
    if (err.code === 'EPERM' || err.code === 'EBUSY' || err.code === 'EACCES') {
      await writeFile(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
      await unlink(tmp).catch(() => {});
    } else {
      throw err;
    }
  }
}

export const emptyState = () => ({ version: 1, updatedAt: null, sites: {} });

export async function loadState(file, logger) {
  const data = await readJson(file, emptyState, {
    onCorrupt: (err) => logger?.warn(`State file ${file} is unreadable (${err.message}); starting fresh.`),
  });
  if (!data.sites || typeof data.sites !== 'object') data.sites = {};
  return data;
}

export async function saveState(file, state, now = Date.now()) {
  state.updatedAt = new Date(now).toISOString();
  await writeJsonAtomic(file, state);
}

/**
 * Creates a lock file so overlapping cron runs do not race on the state file.
 * Returns a release function, or null if another live run holds the lock.
 * Locks older than `staleMs` are assumed to belong to a crashed run.
 */
export async function acquireLock(file, { staleMs = 10 * 60_000, now = Date.now } = {}) {
  await mkdir(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fh = await open(file, 'wx');
      await fh.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date(now()).toISOString() }));
      await fh.close();
      let released = false;
      return async () => {
        if (released) return;
        released = true;
        await unlink(file).catch(() => {});
      };
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const info = await stat(file).catch(() => null);
      if (info && now() - info.mtimeMs < staleMs) return null;
      await unlink(file).catch(() => {});
    }
  }
  return null;
}
