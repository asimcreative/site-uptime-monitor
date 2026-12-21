import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig, loadConfig, ConfigError, collectSecrets, expandEnv } from '../src/config.js';
import { formatAlert } from '../src/messages.js';
import { applyResult } from '../src/state.js';

const TOKEN = '123456789:AAH-test_token_value_abcdefghijklmnop';

function errorsOf(fn) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof ConfigError, `expected ConfigError, got ${err}`);
    return err.errors;
  }
  assert.fail('expected validation to fail');
}

test('minimal config gets sensible defaults', () => {
  const cfg = validateConfig({ sites: ['https://example.com'] }, { baseDir: '/srv/monitor' });
  assert.equal(cfg.concurrency, 5);
  assert.equal(cfg.historyDays, 30);
  assert.equal(cfg.timezone, 'UTC');
  assert.equal(cfg.stateFile, path.resolve('/srv/monitor', '.uptime-state.json'));
  assert.deepEqual(cfg.notifiers.map((n) => n.type), ['console']);

  const [site] = cfg.sites;
  assert.equal(site.name, 'https://example.com');
  assert.equal(site.method, 'GET');
  assert.equal(site.timeoutMs, 10000);
  assert.equal(site.retries, 1);
  assert.equal(site.failureThreshold, 2);
  assert.equal(site.expectedStatus.label, '200-399');
});

test('defaults block applies to every site and can be overridden per site', () => {
  const cfg = validateConfig({
    defaults: { timeoutMs: 5000, failureThreshold: 3, headers: { 'X-Team': 'ops' } },
    sites: [
      { name: 'A', url: 'https://a.example' },
      { name: 'B', url: 'https://b.example', timeoutMs: 2000, method: 'head', headers: { Accept: 'text/html' } },
    ],
  });
  assert.equal(cfg.sites[0].timeoutMs, 5000);
  assert.equal(cfg.sites[0].failureThreshold, 3);
  assert.equal(cfg.sites[1].timeoutMs, 2000);
  assert.equal(cfg.sites[1].method, 'HEAD');
  assert.deepEqual(cfg.sites[1].headers, { 'X-Team': 'ops', Accept: 'text/html' });
});

test('collects every problem instead of stopping at the first', () => {
  const errors = errorsOf(() =>
    validateConfig({
      concurrency: 0,
      timezone: 'Mars/Olympus',
      sites: [
        { name: 'dup', url: 'https://a.example' },
        { name: 'dup', url: 'https://b.example' },
        { url: 'ftp://nope.example' },
        { url: 'https://c.example', expectedStatus: 'fine', timeoutMs: 10 },
        { url: 'https://d.example', method: 'HEAD', contains: 'Welcome' },
      ],
      notifiers: [{ type: 'pager' }, { type: 'telegram', chatId: 1 }, { type: 'slack', webhookUrl: 'not a url' }],
    }),
  );
  const all = errors.join('\n');
  assert.match(all, /concurrency: must be an integer 1-100/);
  assert.match(all, /timezone: unknown IANA time zone/);
  assert.match(all, /duplicate site name "dup"/);
  assert.match(all, /sites\[2\]\.url: must be an http/);
  assert.match(all, /expectedStatus: invalid status spec "fine"/);
  assert.match(all, /timeoutMs: must be an integer 100-300000/);
  assert.match(all, /cannot be used with method HEAD/);
  assert.match(all, /notifiers\[0\]\.type: must be one of/);
  assert.match(all, /notifiers\[1\] \(telegram\)\.botToken: is required/);
  assert.match(all, /notifiers\[2\] \(slack\)\.webhookUrl: must be an http/);
  assert.ok(errors.length >= 10);
});

test('reports a missing environment variable once, not also as a required field', () => {
  const errors = errorsOf(() =>
    validateConfig(
      {
        sites: ['https://a.example'],
        notifiers: [{ type: 'telegram', botToken: '${TG_TOKEN}', chatId: '${TG_CHAT}' }],
      },
      { env: {} },
    ),
  );
  assert.deepEqual(errors, [
    'config.notifiers[0].botToken: environment variable TG_TOKEN is not set',
    'config.notifiers[0].chatId: environment variable TG_CHAT is not set',
  ]);
});

test('rejects an empty or missing site list', () => {
  assert.match(errorsOf(() => validateConfig({}))[0], /sites: must be a non-empty array/);
  assert.match(errorsOf(() => validateConfig({ sites: [] }))[0], /non-empty array/);
  assert.match(errorsOf(() => validateConfig([]))[0], /top level must be a JSON object/);
});

test('validates telegram token shape', () => {
  const errors = errorsOf(() =>
    validateConfig({ sites: ['https://a.example'], notifiers: [{ type: 'telegram', botToken: 'abc', chatId: '1' }] }),
  );
  assert.match(errors[0], /does not look like a bot token/);
});

test('expands ${VAR} from the environment and reports missing variables', () => {
  const cfg = validateConfig(
    {
      sites: ['https://a.example'],
      notifiers: [{ type: 'telegram', botToken: '${TG_TOKEN}', chatId: '${TG_CHAT}' }],
    },
    { env: { TG_TOKEN: TOKEN, TG_CHAT: '-100200300' } },
  );
  assert.equal(cfg.notifiers[0].botToken, TOKEN);
  assert.equal(cfg.notifiers[0].chatId, '-100200300');

  const errors = errorsOf(() =>
    validateConfig(
      { sites: ['https://a.example'], notifiers: [{ type: 'slack', webhookUrl: '${SLACK_URL}' }] },
      { env: {} },
    ),
  );
  assert.match(errors.join('\n'), /notifiers\[0\]\.webhookUrl: environment variable SLACK_URL is not set/);

  const errs = [];
  assert.equal(expandEnv('x-${A}-${B}', { A: '1', B: '2' }, errs), 'x-1-2');
  assert.deepEqual(errs, []);
});

test('loadConfig resolves paths against the config file and reports bad JSON', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'sum-config-'));
  try {
    const file = path.join(dir, 'sites.json');
    await writeFile(file, '﻿' + JSON.stringify({ stateFile: 'data/state.json', sites: ['https://a.example'] }));
    const cfg = await loadConfig(file);
    assert.equal(cfg.stateFile, path.join(dir, 'data', 'state.json'));

    await writeFile(file, '{ "sites": [ }');
    await assert.rejects(loadConfig(file), /config is not valid JSON/);
    await assert.rejects(loadConfig(path.join(dir, 'missing.json')), /config file not found/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('collectSecrets finds tokens, webhook URLs and header values', () => {
  const cfg = validateConfig({
    sites: [{ url: 'https://user:s3cretpass@a.example', headers: { Authorization: 'Bearer abcdef123' } }],
    notifiers: [
      { type: 'telegram', botToken: TOKEN, chatId: '1' },
      { type: 'discord', webhookUrl: 'https://discord.com/api/webhooks/1/xyz' },
      { type: 'webhook', url: 'https://hooks.example/in', headers: { 'X-Api-Key': 'key-123456' } },
    ],
  });
  const secrets = collectSecrets(cfg);
  for (const s of [TOKEN, 'https://discord.com/api/webhooks/1/xyz', 'https://hooks.example/in', 'key-123456', 'Bearer abcdef123', 's3cretpass']) {
    assert.ok(secrets.includes(s), `missing secret ${s}`);
  }
});

test('a site header replaces the default one in any letter case', () => {
  const cfg = validateConfig({
    defaults: { headers: { 'x-team': 'ops', 'X-Env': 'prod' } },
    sites: [{ url: 'https://a.example', headers: { 'X-Team': 'web' } }],
  });
  assert.deepEqual(cfg.sites[0].headers, { 'X-Team': 'web', 'X-Env': 'prod' });
});

test('credentials in a site URL are kept for the request but never shown', () => {
  const cfg = validateConfig({ sites: ['https://user:s3cretpass@a.example/health', { name: 'API', url: 'https://bob:pa%3Assword@b.example/' }] });
  const [plain, named] = cfg.sites;
  assert.equal(plain.url, 'https://a.example/health');
  assert.equal(plain.name, 'https://a.example/health', 'the default name has no password either');
  assert.equal(plain.requestUrl, 'https://user:s3cretpass@a.example/health');
  assert.equal(named.url, 'https://b.example/');
  assert.equal(named.requestUrl, 'https://bob:pa%3Assword@b.example/');
  assert.ok(collectSecrets(cfg).includes('pa:ssword'));
  const alert = formatAlert([applyResult(undefined, { ok: false, error: 'HTTP 500' }, { ...plain, failureThreshold: 1 }, Date.now()).event]);
  assert.doesNotMatch(JSON.stringify(alert), /s3cretpass/);
  assert.equal(validateConfig({ sites: ['https://a.example/'] }).sites[0].requestUrl, undefined);
});

test('the shipped sites.example.json is valid', async () => {
  const file = fileURLToPath(new URL('../sites.example.json', import.meta.url));
  const cfg = await loadConfig(file, {
    env: {
      API_HEALTH_TOKEN: 'health-token',
      TELEGRAM_BOT_TOKEN: TOKEN,
      TELEGRAM_CHAT_ID: '-1001234567890',
      SLACK_WEBHOOK_URL: 'https://hooks.slack.com/services/T000/B000/XXXX',
      DISCORD_WEBHOOK_URL: 'https://discord.com/api/webhooks/1/abc',
      HOOK_API_KEY: 'key-abcdef',
    },
  });
  assert.equal(cfg.sites.length, 5);
  assert.deepEqual(cfg.notifiers.map((n) => n.type), ['console', 'telegram', 'slack', 'discord', 'webhook']);
});

test('collectSecrets accepts a password with a plain % sign', () => {
  const cfg = validateConfig({ sites: ['https://user:50%discount@a.example/'] });
  assert.ok(collectSecrets(cfg).includes('50%discount'));
});
