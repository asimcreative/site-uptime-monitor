import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import {
  createNotifier,
  notifyAll,
  telegramPayload,
  slackPayload,
  discordPayload,
  webhookPayload,
  truncate,
  LIMITS,
} from '../src/notifiers.js';
import { formatAlert } from '../src/messages.js';
import { createLogger, redact } from '../src/logger.js';
import { validateConfig, collectSecrets } from '../src/config.js';
import { startServer } from './helpers.js';

const TOKEN = '987654321:AAFakeTokenForTests_abcdefghijklmnopq';
const T0 = Date.parse('2026-12-16T10:00:00Z');

const downEvent = {
  type: 'down',
  site: { name: 'Shop <Main> & Co', url: 'https://shop.example' },
  at: new Date(T0 + 120_000).toISOString(),
  downSince: new Date(T0).toISOString(),
  error: 'HTTP 503 (expected 200-399)',
  statusCode: 503,
  consecutiveFailures: 2,
};
const recoveredEvent = {
  type: 'recovered',
  site: { name: 'Blog', url: 'https://blog.example' },
  at: new Date(T0 + 750_000).toISOString(),
  downSince: new Date(T0).toISOString(),
  downtimeMs: 750_000,
  statusCode: 200,
  responseTime: 231,
};

function capture() {
  let out = '';
  const stream = new Writable({
    write(chunk, _enc, cb) {
      out += chunk;
      cb();
    },
  });
  return { stream, text: () => out };
}

let server;
before(async () => {
  server = await startServer((req, res) => {
    if (req.url.startsWith('/fail-telegram/')) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error_code: 401, description: 'Unauthorized' }));
    } else if (req.url.startsWith('/bot')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true, result: {} }));
    } else if (req.url === '/discord') {
      res.writeHead(204);
      res.end();
    } else if (req.url === '/broken') {
      res.writeHead(500);
      res.end(`internal error while posting to ${server.url}/broken`);
    } else {
      res.writeHead(200);
      res.end('ok');
    }
  });
});
after(() => server.close());

test('alert text for a single DOWN event', () => {
  const msg = formatAlert([downEvent]);
  assert.equal(msg.title, 'DOWN: Shop <Main> & Co');
  assert.equal(
    msg.text,
    [
      'DOWN  Shop <Main> & Co',
      'URL: https://shop.example',
      'Reason: HTTP 503 (expected 200-399)',
      'Failing since: 2026-12-16 10:00:00 UTC (2 failed checks)',
    ].join('\n'),
  );
});

test('alert text for RECOVERED includes downtime duration', () => {
  const msg = formatAlert([recoveredEvent], { timeZone: 'UTC' });
  assert.equal(msg.title, 'RECOVERED: Blog');
  assert.match(msg.text, /Downtime: 12m 30s \(down since 2026-12-16 10:00:00 UTC\)/);
  assert.match(msg.text, /Now: HTTP 200 in 231 ms/);
});

test('several changes in one run become a single digest message', () => {
  const msg = formatAlert([downEvent, recoveredEvent, { ...downEvent, site: { name: 'API', url: 'https://api.example' } }]);
  assert.equal(msg.title, '3 site status changes: 2 down, 1 recovered');
  assert.equal(msg.text.split('\n\n').length, 3);
  assert.equal(msg.data.events.length, 3);
  assert.equal(formatAlert([]), null);
});

test('telegram payload: HTML escaped, parse_mode, chat_id', () => {
  const p = telegramPayload({ chatId: '-100123' }, formatAlert([downEvent]));
  assert.equal(p.chat_id, '-100123');
  assert.equal(p.parse_mode, 'HTML');
  assert.equal(p.disable_web_page_preview, true);
  assert.ok(p.text.startsWith('<b>DOWN: Shop &lt;Main&gt; &amp; Co</b>\n'));
  assert.ok(!p.text.includes('<Main>'));

  const table = telegramPayload({ chatId: '1' }, { title: 'T', text: 'a  b', monospace: true });
  assert.equal(table.text, '<b>T</b>\n<pre>a  b</pre>');
});

test('slack payload escapes and bolds the title', () => {
  const p = slackPayload({}, formatAlert([downEvent]));
  assert.ok(p.text.startsWith('*DOWN: Shop &lt;Main&gt; &amp; Co*\n'));
  assert.deepEqual(Object.keys(p), ['text']);
  assert.match(slackPayload({}, { title: 'S', text: 'x', monospace: true }).text, /```\nx\n```/);
});

test('discord payload stays under 2000 characters and disables mentions', () => {
  const huge = { title: 'Big', text: 'x'.repeat(5000), monospace: true };
  const p = discordPayload({ username: 'Uptime' }, huge);
  assert.ok(p.content.length <= LIMITS.discord, `length ${p.content.length}`);
  assert.ok(p.content.endsWith('(truncated)\n```'));
  assert.deepEqual(p.allowed_mentions, { parse: [] });
  assert.equal(p.username, 'Uptime');
});

test('webhook payload carries structured data', () => {
  const p = webhookPayload({}, formatAlert([downEvent]), T0);
  assert.equal(p.source, 'site-uptime-monitor');
  assert.equal(p.kind, 'alert');
  assert.equal(p.data.events[0].type, 'down');
  assert.equal(p.sentAt, '2026-12-16T10:00:00.000Z');
});

test('truncate respects the limit', () => {
  assert.equal(truncate('short', 10), 'short');
  const t = truncate('a'.repeat(100), 50);
  assert.equal(t.length, 50);
});

test('notifiers deliver the expected HTTP requests', async () => {
  const cfg = validateConfig({
    sites: ['https://a.example'],
    notifiers: [
      { type: 'telegram', botToken: TOKEN, chatId: '42', apiBase: server.url },
      { type: 'slack', webhookUrl: `${server.url}/slack` },
      { type: 'discord', webhookUrl: `${server.url}/discord` },
      { type: 'webhook', url: `${server.url}/hook`, headers: { 'X-Api-Key': 'k-123456' } },
    ],
  });
  const notifiers = cfg.notifiers.map((n) => createNotifier(n));
  const result = await notifyAll(notifiers, formatAlert([downEvent]), { logger: createLogger({ stream: capture().stream }) });
  assert.deepEqual(result.sent, ['telegram', 'slack', 'discord', 'webhook']);
  assert.deepEqual(result.failed, []);

  const byPath = Object.fromEntries(server.requests.map((r) => [r.url, r]));
  const tg = byPath[`/bot${TOKEN}/sendMessage`];
  assert.ok(tg, 'telegram request missing');
  assert.equal(tg.method, 'POST');
  assert.equal(tg.headers['content-type'], 'application/json');
  assert.equal(JSON.parse(tg.body).chat_id, '42');
  assert.match(JSON.parse(byPath['/slack'].body).text, /^\*DOWN: /);
  assert.match(JSON.parse(byPath['/discord'].body).content, /^\*\*DOWN: /);
  assert.equal(byPath['/hook'].headers['x-api-key'], 'k-123456');
  assert.equal(JSON.parse(byPath['/hook'].body).data.events[0].site.url, 'https://shop.example');
});

test('webhook headers from the config replace the built-in ones', async () => {
  const cfg = { type: 'webhook', url: `${server.url}/custom-headers`, headers: { 'Content-Type': 'application/vnd.acme+json' } };
  await createNotifier(cfg).send(formatAlert([downEvent]));
  assert.equal(server.requests.at(-1).headers['content-type'], 'application/vnd.acme+json');
});

test('console notifier writes to the given stream', async () => {
  const out = capture();
  await createNotifier({ type: 'console' }, { stream: out.stream }).send(formatAlert([recoveredEvent]));
  assert.match(out.text(), /^\[RECOVERED: Blog\]\nRECOVERED  Blog/);
});

test('failures are retried once, logged, and never leak tokens or webhook URLs', async () => {
  const slackUrl = `${server.url}/broken`;
  const cfg = validateConfig({
    sites: ['https://a.example'],
    notifiers: [
      { type: 'telegram', botToken: TOKEN, chatId: '42', apiBase: `${server.url}/fail-telegram` },
      { type: 'slack', webhookUrl: slackUrl },
    ],
  });
  const log = capture();
  const logger = createLogger({ secrets: collectSecrets(cfg), stream: log.stream });
  const before = server.requests.length;
  const result = await notifyAll(
    cfg.notifiers.map((n) => createNotifier(n)),
    formatAlert([downEvent]),
    { logger, retryDelayMs: 0 },
  );

  assert.deepEqual(result.sent, []);
  assert.equal(result.failed.length, 2);
  assert.equal(server.requests.length - before, 4, 'each notifier should be tried twice');

  const text = log.text();
  assert.match(text, /telegram notification failed: HTTP 401: Unauthorized/);
  assert.match(text, /slack notification failed: HTTP 500/);
  assert.ok(!text.includes(TOKEN), 'bot token leaked into logs');
  assert.ok(!text.includes(slackUrl), 'webhook URL leaked into logs');
  assert.match(text, /\[REDACTED\]/);
  for (const f of result.failed) assert.ok(!f.error.includes(slackUrl));
});

test('redact masks configured secrets and well-known token shapes', () => {
  const msg = `posting to https://api.telegram.org/bot${TOKEN}/sendMessage and https://hooks.slack.com/services/T0/B0/XYZ and https://discord.com/api/webhooks/1/abc`;
  const out = redact(msg);
  assert.ok(!out.includes(TOKEN));
  assert.ok(!out.includes('T0/B0/XYZ'));
  assert.ok(!out.includes('webhooks/1/abc'));
  assert.equal(redact('key=hunter22 ok', ['hunter22']), 'key=[REDACTED] ok');
});
