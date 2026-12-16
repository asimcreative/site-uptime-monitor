// Shared test utilities: a throwaway local HTTP server and a site factory.
import http from 'node:http';
import { validateConfig } from '../src/config.js';

/**
 * Starts an HTTP server on a random local port.
 * `handler(req, res, body)` receives the fully read request body.
 * Every request is also recorded in `server.requests`.
 */
export async function startServer(handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      handler(req, res, body);
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** Builds one fully normalized site, as the config loader would. */
export function makeSite(overrides = {}) {
  const cfg = validateConfig({ sites: [{ url: 'http://127.0.0.1:1', retryDelayMs: 0, ...overrides }] });
  return cfg.sites[0];
}

/** Returns a port that nothing is listening on. */
export async function freePort() {
  const server = http.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}
