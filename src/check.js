import { setTimeout as delay } from 'node:timers/promises';
import { decodeUserInfo, mergeHeaders } from './headers.js';

/** Keyword checks only look at the first part of large pages. */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;

const ERROR_HINTS = {
  ECONNREFUSED: 'Connection refused',
  ECONNRESET: 'Connection reset by peer',
  ENOTFOUND: 'DNS lookup failed (host not found)',
  EAI_AGAIN: 'DNS lookup failed (temporary failure)',
  EHOSTUNREACH: 'Host unreachable',
  ENETUNREACH: 'Network unreachable',
  ETIMEDOUT: 'Connection timed out',
  CERT_HAS_EXPIRED: 'TLS certificate has expired',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'TLS certificate is self-signed',
  SELF_SIGNED_CERT_IN_CHAIN: 'TLS chain contains a self-signed certificate',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'TLS chain is incomplete (missing intermediate certificate)',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'TLS chain is incomplete (missing intermediate certificate)',
  ERR_TLS_CERT_ALTNAME_INVALID: 'TLS certificate does not match the host name',
  UND_ERR_HEADERS_OVERFLOW: 'Response headers too large',
  UND_ERR_SOCKET: 'Socket closed unexpectedly',
};

/** Turns a fetch() rejection into a short, human readable reason. */
export function describeFetchError(err) {
  const cause = err?.cause ?? err;
  const code = cause?.code;
  if (code && ERROR_HINTS[code]) return `${ERROR_HINTS[code]} (${code})`;
  if (code) return `${code}: ${cause.message}`;
  if (cause?.message && cause.message !== err?.message) return `${err.message}: ${cause.message}`;
  return err?.message || String(err);
}

/** Moves user:pass from the URL into an Authorization header (fetch rejects credentials in URLs). */
function splitCredentials(url, headers) {
  const u = new URL(url);
  if (!u.username && !u.password) return { url, headers };
  const user = decodeUserInfo(u.username);
  const pass = decodeUserInfo(u.password);
  u.username = '';
  u.password = '';
  const hasAuth = Object.keys(headers).some((k) => k.toLowerCase() === 'authorization');
  return {
    url: u.toString(),
    headers: hasAuth ? headers : { ...headers, authorization: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}` },
  };
}

async function readBodyText(res, limit = MAX_BODY_BYTES) {
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } finally {
    if (size >= limit) await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
}

/**
 * Performs a single HTTP request against the site and evaluates it.
 * Never throws: failures are returned as { ok: false, error }.
 */
export async function attemptOnce(site, { fetchImpl = fetch, userAgent } = {}) {
  const started = performance.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), site.timeoutMs);
  const elapsed = () => Math.round(performance.now() - started);

  try {
    const baseHeaders = { 'user-agent': userAgent, accept: 'text/html,application/json;q=0.9,*/*;q=0.8' };
    const target = splitCredentials(site.requestUrl ?? site.url, mergeHeaders(baseHeaders, site.headers));

    const res = await fetchImpl(target.url, {
      method: site.method,
      headers: target.headers,
      body: site.body,
      redirect: site.followRedirects ? 'follow' : 'manual',
      signal: controller.signal,
    });

    const needsBody = Boolean(site.contains || site.notContains) && site.method !== 'HEAD';
    let text = '';
    if (needsBody) text = await readBodyText(res);
    else await res.body?.cancel().catch(() => {});

    const result = { ok: true, statusCode: res.status, responseTime: elapsed(), error: null };

    if (!site.expectedStatus.matches(res.status)) {
      return { ...result, ok: false, error: `HTTP ${res.status} (expected ${site.expectedStatus.label})` };
    }
    if (site.contains && !text.includes(site.contains)) {
      return { ...result, ok: false, error: `Keyword "${site.contains}" not found in response` };
    }
    if (site.notContains && text.includes(site.notContains)) {
      return { ...result, ok: false, error: `Unwanted text "${site.notContains}" found in response` };
    }
    return result;
  } catch (err) {
    const error = controller.signal.aborted ? `Timed out after ${site.timeoutMs} ms` : describeFetchError(err);
    return { ok: false, statusCode: null, responseTime: elapsed(), error };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Checks a site, retrying failed attempts `site.retries` times within the
 * same run before reporting a failure.
 */
export async function checkSite(site, { fetchImpl = fetch, userAgent, sleep = delay } = {}) {
  const maxAttempts = site.retries + 1;
  let result;
  let attempts = 0;
  while (attempts < maxAttempts) {
    attempts += 1;
    result = await attemptOnce(site, { fetchImpl, userAgent });
    if (result.ok) break;
    if (attempts < maxAttempts && site.retryDelayMs > 0) await sleep(site.retryDelayMs);
  }
  return { ...result, attempts, checkedAt: new Date().toISOString() };
}
