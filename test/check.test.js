import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { checkSite, attemptOnce, describeFetchError } from '../src/check.js';
import { startServer, makeSite, freePort } from './helpers.js';

let server;
let flakyCalls = 0;

before(async () => {
  server = await startServer((req, res) => {
    switch (req.url) {
      case '/ok':
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<html><body>Welcome to Acme Store</body></html>');
        break;
      case '/db-error':
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('<h1>Error establishing a database connection</h1>');
        break;
      case '/down':
        res.writeHead(503);
        res.end('maintenance');
        break;
      case '/redirect':
        res.writeHead(301, { location: '/ok' });
        res.end();
        break;
      case '/slow':
        setTimeout(() => {
          res.writeHead(200);
          res.end('finally');
        }, 1500);
        break;
      case '/slow-body':
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write('<html>');
        setTimeout(() => res.end('Welcome</html>'), 1500);
        break;
      case '/flaky':
        flakyCalls += 1;
        res.writeHead(flakyCalls === 1 ? 500 : 200);
        res.end('ok');
        break;
      case '/echo':
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ method: req.method, ua: req.headers['user-agent'], auth: req.headers.authorization || null }));
        break;
      default:
        res.writeHead(404);
        res.end('not found');
    }
  });
});

after(() => server.close());

test('healthy page passes and records response time', async () => {
  const r = await checkSite(makeSite({ url: `${server.url}/ok` }), { userAgent: 'test-agent' });
  assert.equal(r.ok, true);
  assert.equal(r.statusCode, 200);
  assert.equal(r.error, null);
  assert.equal(r.attempts, 1);
  assert.ok(Number.isInteger(r.responseTime) && r.responseTime >= 0);
  assert.equal(server.requests.at(-1).headers['user-agent'], 'test-agent');
});

test('unexpected status code fails with a clear reason', async () => {
  const r = await checkSite(makeSite({ url: `${server.url}/down`, retries: 0 }));
  assert.equal(r.ok, false);
  assert.equal(r.statusCode, 503);
  assert.equal(r.error, 'HTTP 503 (expected 200-399)');
});

test('custom expected status (e.g. a 404 health page) is honoured', async () => {
  const r = await checkSite(makeSite({ url: `${server.url}/missing`, expectedStatus: 404 }));
  assert.equal(r.ok, true);
});

test('keyword check: present passes, missing fails', async () => {
  const ok = await checkSite(makeSite({ url: `${server.url}/ok`, contains: 'Acme Store' }));
  assert.equal(ok.ok, true);

  const missing = await checkSite(makeSite({ url: `${server.url}/db-error`, contains: 'Acme Store', retries: 0 }));
  assert.equal(missing.ok, false);
  assert.equal(missing.statusCode, 200);
  assert.equal(missing.error, 'Keyword "Acme Store" not found in response');
});

test('keyword check is case-sensitive', async () => {
  const r = await checkSite(makeSite({ url: `${server.url}/ok`, contains: 'acme store', retries: 0 }));
  assert.equal(r.ok, false);
});

test('notContains catches a 200 page that is really an error', async () => {
  const r = await checkSite(
    makeSite({ url: `${server.url}/db-error`, notContains: 'Error establishing a database connection', retries: 0 }),
  );
  assert.equal(r.ok, false);
  assert.match(r.error, /Unwanted text "Error establishing a database connection" found/);
});

test('timeout while waiting for headers', async () => {
  const r = await checkSite(makeSite({ url: `${server.url}/slow`, timeoutMs: 200, retries: 0 }));
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Timed out after 200 ms');
  assert.ok(r.responseTime < 1400, `took ${r.responseTime} ms`);
});

test('timeout also covers reading the body for keyword checks', async () => {
  const r = await checkSite(makeSite({ url: `${server.url}/slow-body`, timeoutMs: 300, retries: 0, contains: 'Welcome' }));
  assert.equal(r.ok, false);
  assert.equal(r.error, 'Timed out after 300 ms');
});

test('retries within a run: a single blip does not count as a failure', async () => {
  flakyCalls = 0;
  const sleeps = [];
  const r = await checkSite(makeSite({ url: `${server.url}/flaky`, retries: 2, retryDelayMs: 50 }), {
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.equal(r.ok, true);
  assert.equal(r.attempts, 2);
  assert.deepEqual(sleeps, [50]);
});

test('gives up after all retries and reports the last error', async () => {
  const r = await checkSite(makeSite({ url: `${server.url}/down`, retries: 2 }), { sleep: async () => {} });
  assert.equal(r.ok, false);
  assert.equal(r.attempts, 3);
});

test('redirects are followed by default and can be checked as-is', async () => {
  const followed = await checkSite(makeSite({ url: `${server.url}/redirect`, contains: 'Welcome' }));
  assert.equal(followed.statusCode, 200);
  assert.equal(followed.ok, true);

  const manual = await checkSite(makeSite({ url: `${server.url}/redirect`, followRedirects: false, expectedStatus: 301 }));
  assert.equal(manual.statusCode, 301);
  assert.equal(manual.ok, true);
});

test('connection refused is reported, not thrown', async () => {
  const port = await freePort();
  const r = await checkSite(makeSite({ url: `http://127.0.0.1:${port}/`, retries: 0 }));
  assert.equal(r.ok, false);
  assert.equal(r.statusCode, null);
  assert.match(r.error, /Connection refused \(ECONNREFUSED\)/);
});

test('a header from the config replaces the built-in one in any letter case', async () => {
  const headers = { 'User-Agent': 'acme-probe', ACCEPT: 'application/json' };
  await checkSite(makeSite({ url: `${server.url}/echo`, headers }), { userAgent: 'test-agent' });
  const req = server.requests.at(-1);
  assert.equal(req.headers['user-agent'], 'acme-probe');
  assert.equal(req.headers.accept, 'application/json');
});

test('method, headers and URL credentials are sent', async () => {
  const site = makeSite({ url: `${server.url.replace('http://', 'http://bob:pa%3Ass@')}/echo`, method: 'HEAD' });
  const r = await attemptOnce(site, { userAgent: 'ua' });
  assert.equal(r.ok, true);
  const req = server.requests.at(-1);
  assert.equal(req.method, 'HEAD');
  assert.equal(req.headers.authorization, `Basic ${Buffer.from('bob:pa:ss').toString('base64')}`);
});

test('a password with a plain % sign works', async () => {
  const site = makeSite({ url: `${server.url.replace('http://', 'http://bob:50%off%21@')}/echo` });
  const r = await attemptOnce(site, { userAgent: 'ua' });
  assert.equal(r.ok, true);
  assert.equal(server.requests.at(-1).headers.authorization, `Basic ${Buffer.from('bob:50%off!').toString('base64')}`);
});

test('describeFetchError falls back gracefully', () => {
  assert.equal(describeFetchError(new Error('boom')), 'boom');
  const err = new TypeError('fetch failed', { cause: Object.assign(new Error('x'), { code: 'ENOTFOUND' }) });
  assert.equal(describeFetchError(err), 'DNS lookup failed (host not found) (ENOTFOUND)');
  const odd = new TypeError('fetch failed', { cause: Object.assign(new Error('weird thing'), { code: 'EWEIRD' }) });
  assert.equal(describeFetchError(odd), 'EWEIRD: weird thing');
});
