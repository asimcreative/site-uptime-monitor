import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runChecks, mapLimit, loadSummary } from '../src/runner.js';
import { validateConfig } from '../src/config.js';
import { startServer } from './helpers.js';

let server;
let dir;
let shopUp = true;

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sum-runner-'));
  server = await startServer((req, res) => {
    if (req.url === '/shop') {
      res.writeHead(shopUp ? 200 : 502);
      res.end(shopUp ? 'Add to cart' : 'Bad gateway');
    } else if (req.url === '/notify') {
      res.writeHead(200);
      res.end('ok');
    } else {
      res.writeHead(200);
      res.end('fine');
    }
  });
});

after(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

test('mapLimit preserves order and respects the limit', async () => {
  let active = 0;
  let peak = 0;
  const out = await mapLimit([5, 1, 4, 2, 3], 2, async (n) => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, n * 5));
    active--;
    return n * 10;
  });
  assert.deepEqual(out, [50, 10, 40, 20, 30]);
  assert.equal(peak, 2);
});

test('full cycle across runs: down once, quiet while down, then recovered', async () => {
  const config = validateConfig(
    {
      stateFile: 'state.json',
      historyFile: 'history.json',
      defaults: { retries: 0, failureThreshold: 2 },
      sites: [
        { name: 'Shop', url: `${server.url}/shop`, contains: 'Add to cart' },
        { name: 'Blog', url: `${server.url}/blog` },
      ],
    },
    { baseDir: dir },
  );
  const sent = [];
  const notifiers = [{ name: 'memory', send: async (m) => sent.push(m) }];
  let clock = Date.parse('2026-12-16T10:00:00Z');
  const now = () => clock;
  const run = async () => {
    const r = await runChecks(config, { notifiers, now });
    clock += 60_000;
    return r;
  };

  let r = await run();
  assert.deepEqual(r.totals, { sites: 2, up: 2, failing: 0, down: 0 });
  assert.equal(sent.length, 0);

  shopUp = false;
  r = await run();
  assert.equal(r.sites[0].label, 'FAIL 1/2');
  assert.deepEqual(r.totals, { sites: 2, up: 1, failing: 1, down: 0 });
  assert.equal(sent.length, 0);

  r = await run();
  assert.equal(r.totals.down, 1);
  assert.deepEqual(r.events.map((e) => e.type), ['down']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].title, 'DOWN: Shop');
  assert.match(sent[0].text, /HTTP 502 \(expected 200-399\)/);

  await run();
  await run();
  assert.equal(sent.length, 1, 'no repeat alerts while down');

  shopUp = true;
  r = await run();
  assert.deepEqual(r.events.map((e) => e.type), ['recovered']);
  assert.equal(sent.length, 2);
  assert.equal(sent[1].title, 'RECOVERED: Shop');
  assert.match(sent[1].text, /Downtime: 4m \(down since 2026-12-16 10:01:00 UTC\)/);

  const state = JSON.parse(await readFile(path.join(dir, 'state.json'), 'utf8'));
  assert.equal(state.sites.Shop.status, 'UP');
  const history = JSON.parse(await readFile(path.join(dir, 'history.json'), 'utf8'));
  assert.deepEqual(history.sites.Shop.buckets['2026-12-16T10'].slice(0, 2), [6, 2]);
  assert.equal(history.sites.Shop.incidents.length, 1);
  assert.ok(history.sites.Shop.incidents[0].end);

  const summary = await loadSummary(config, { now });
  const shop = summary.sites.find((s) => s.name === 'Shop');
  assert.equal(shop.stats['24h'].checks, 6);
  assert.equal(Math.round(shop.stats['24h'].uptime), 33);
  assert.equal(shop.stats['24h'].incidents, 1);
});

test('sites removed from the config are dropped from state', async () => {
  const sub = await mkdtemp(path.join(dir, 'removed-'));
  const base = { stateFile: 'state.json', historyFile: 'history.json', defaults: { retries: 0 } };
  const two = validateConfig({ ...base, sites: [{ name: 'A', url: `${server.url}/a` }, { name: 'B', url: `${server.url}/b` }] }, { baseDir: sub });
  await runChecks(two, {});
  const one = validateConfig({ ...base, sites: [{ name: 'A', url: `${server.url}/a` }] }, { baseDir: sub });
  await runChecks(one, {});
  const state = JSON.parse(await readFile(path.join(sub, 'state.json'), 'utf8'));
  assert.deepEqual(Object.keys(state.sites), ['A']);
});
