import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, utimes, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadState, saveState, writeJsonAtomic, acquireLock } from '../src/store.js';

async function withDir(fn) {
  const dir = await mkdtemp(path.join(tmpdir(), 'sum-store-'));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('missing state file yields an empty state', () =>
  withDir(async (dir) => {
    const state = await loadState(path.join(dir, 'state.json'));
    assert.deepEqual(state, { version: 1, updatedAt: null, sites: {} });
  }));

test('state round-trips through an atomic write in a new directory', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'nested', 'state.json');
    const state = await loadState(file);
    state.sites.A = { status: 'UP' };
    await saveState(file, state, Date.parse('2026-12-16T00:00:00Z'));

    const again = await loadState(file);
    assert.equal(again.sites.A.status, 'UP');
    assert.equal(again.updatedAt, '2026-12-16T00:00:00.000Z');
    const leftovers = (await readdir(path.dirname(file))).filter((f) => f.endsWith('.tmp'));
    assert.deepEqual(leftovers, []);
  }));

test('corrupt state file is reported and replaced, never fatal', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'state.json');
    await writeFile(file, '{"sites": {"A": ');
    const warnings = [];
    const state = await loadState(file, { warn: (m) => warnings.push(m) });
    assert.deepEqual(state.sites, {});
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /unreadable/);
  }));

test('writeJsonAtomic overwrites existing files', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'x.json');
    await writeJsonAtomic(file, { a: 1 });
    await writeJsonAtomic(file, { a: 2 });
    assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { a: 2 });
  }));

test('lock prevents overlapping runs and is released', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'run.lock');
    const release = await acquireLock(file);
    assert.equal(typeof release, 'function');
    assert.equal(await acquireLock(file), null);
    await release();
    const again = await acquireLock(file);
    assert.equal(typeof again, 'function');
    await again();
  }));

test('stale lock from a crashed run is taken over', () =>
  withDir(async (dir) => {
    const file = path.join(dir, 'run.lock');
    await writeFile(file, '{}');
    const old = new Date(Date.now() - 60 * 60_000);
    await utimes(file, old, old);
    const release = await acquireLock(file, { staleMs: 10 * 60_000 });
    assert.equal(typeof release, 'function');
    await release();
  }));
