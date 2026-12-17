import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Writable } from 'node:stream';
import { main } from '../src/cli.js';
import { startServer } from './helpers.js';

const BIN = fileURLToPath(new URL('../bin/monitor.js', import.meta.url));
const TOKEN = '555555555:AAClitestTokenValue_abcdefghijklmnopq';

let server;
let dir;
let blogUp = true;

/** Runs the real executable asynchronously (the test server lives in this process). */
function cli(args, env = {}) {
  return new Promise((resolve) => {
    execFile(process.execPath, [BIN, ...args], { env: { ...process.env, ...env }, cwd: dir }, (err, stdout, stderr) => {
      resolve({ code: err ? err.code : 0, stdout, stderr });
    });
  });
}

function sink() {
  let text = '';
  return {
    stream: new Writable({
      write(c, _e, cb) {
        text += c;
        cb();
      },
    }),
    text: () => text,
  };
}

async function writeConfig(name, config) {
  const file = path.join(dir, name);
  await writeFile(file, JSON.stringify(config, null, 2));
  return file;
}

before(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'sum-cli-'));
  server = await startServer((req, res) => {
    if (req.url === '/blog') {
      res.writeHead(blogUp ? 200 : 500);
      res.end(blogUp ? 'Latest posts' : 'oops');
    } else if (req.url.startsWith('/bot')) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, description: 'Unauthorized' }));
    } else {
      res.writeHead(200);
      res.end('ok');
    }
  });
});

after(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

test('--help and --version', async () => {
  const help = await cli(['--help']);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Exit codes:/);
  const v = await cli(['--version']);
  assert.equal(v.stdout.trim(), '1.0.2');
});

test('bad usage and invalid config exit with 2', async () => {
  const unknown = await cli(['--bogus']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Unknown option '--bogus'/);

  assert.equal((await cli(['--watch', '2'])).code, 2);
  assert.equal((await cli(['--notify'])).code, 2);

  const missing = await cli(['--config', 'nope.json']);
  assert.equal(missing.code, 2);
  assert.match(missing.stderr, /config file not found/);

  const bad = await writeConfig('bad.json', { sites: [{ url: 'not-a-url' }] });
  const invalid = await cli(['--config', bad]);
  assert.equal(invalid.code, 2);
  assert.match(invalid.stderr, /sites\[0\]\.url: must be an http/);
});

test('--json output and exit codes across a down/recovery cycle', async () => {
  const file = await writeConfig('sites.json', {
    stateFile: 'cycle-state.json',
    historyFile: 'cycle-history.json',
    defaults: { retries: 0, failureThreshold: 1 },
    sites: [
      { name: 'Home', url: `${server.url}/` },
      { name: 'Blog', url: `${server.url}/blog`, contains: 'Latest posts' },
    ],
    notifiers: [{ type: 'console' }],
  });

  blogUp = true;
  let r = await cli(['--config', file, '--json']);
  assert.equal(r.code, 0, r.stderr);
  let out = JSON.parse(r.stdout);
  assert.deepEqual(out.totals, { sites: 2, up: 2, failing: 0, down: 0 });
  assert.equal(out.sites[1].statusCode, 200);
  assert.ok(Number.isInteger(out.sites[1].responseTime));

  blogUp = false;
  r = await cli(['--config', file, '--json']);
  assert.equal(r.code, 1, 'exit code 1 while a site is down');
  out = JSON.parse(r.stdout);
  assert.equal(out.events[0].type, 'down');
  // The console notifier writes to stderr in --json mode so stdout stays valid JSON.
  assert.match(r.stderr, /\[DOWN: Blog\]/);

  r = await cli(['--config', file]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /^DOWN\s+500/m);
  assert.doesNotMatch(r.stdout, /\[DOWN: Blog\]/, 'no repeated alert');

  blogUp = true;
  r = await cli(['--config', file]);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /\[RECOVERED: Blog\]/);
  assert.match(r.stdout, /Downtime: /);
  assert.match(r.stdout, /2 sites: 2 up/);

  const summary = await cli(['--config', file, '--summary']);
  assert.equal(summary.code, 0);
  assert.match(summary.stdout, /^Uptime summary: 2\/2 sites up/);
  assert.match(summary.stdout, /^Blog\s+UP\s+50\.00%/m);

  const json = JSON.parse((await cli(['--config', file, '--summary', '--json'])).stdout);
  assert.equal(json.sites.find((s) => s.name === 'Home').stats['24h'].uptime, 100);
});

test('a held lock skips the run with exit 2', async () => {
  const file = await writeConfig('locked.json', { stateFile: 'locked-state.json', sites: [`${server.url}/`] });
  await writeFile(path.join(dir, 'locked-state.json.lock'), '{}');
  const r = await cli(['--config', file]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /another run is still in progress/);
});

test('--test-notify reports failures without printing the token', async () => {
  const file = await writeConfig('tg.json', {
    sites: [`${server.url}/`],
    notifiers: [{ type: 'telegram', botToken: '${TG_TOKEN}', chatId: '1', apiBase: server.url, timeoutMs: 2000 }],
  });
  const r = await cli(['--config', file, '--test-notify'], { TG_TOKEN: TOKEN });
  assert.equal(r.code, 2);
  assert.match(r.stderr, /telegram notification failed: HTTP 401: Unauthorized/);
  assert.ok(!r.stderr.includes(TOKEN) && !r.stdout.includes(TOKEN));
});

test('--watch loops until stopped and prints one JSON line per pass', async () => {
  const file = await writeConfig('watch.json', {
    stateFile: 'watch-state.json',
    historyFile: 'watch-history.json',
    sites: [`${server.url}/`],
    notifiers: [],
  });
  const out = sink();
  const err = sink();
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 6500);
  const code = await main(['--config', file, '--watch', '5', '--json'], {
    stdout: out.stream,
    stderr: err.stream,
    signal: controller.signal,
  });
  assert.equal(code, 0);
  const lines = out.text().trim().split('\n');
  assert.equal(lines.length, 2, out.text());
  for (const line of lines) assert.equal(JSON.parse(line).totals.up, 1);
});
