import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { decodeUserInfo, mergeHeaders } from './headers.js';
import { parseExpectedStatus } from './status-range.js';

export const VERSION = '1.0.3';
export const DEFAULT_USER_AGENT = `site-uptime-monitor/${VERSION} (+https://github.com/asimcreative/site-uptime-monitor)`;

export const SITE_DEFAULTS = Object.freeze({
  method: 'GET',
  expectedStatus: '200-399',
  timeoutMs: 10000,
  retries: 1,
  retryDelayMs: 2000,
  failureThreshold: 2,
  followRedirects: true,
  remindEveryMinutes: 0,
});

export const NOTIFIER_TYPES = ['console', 'telegram', 'slack', 'discord', 'webhook'];
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];

export class ConfigError extends Error {
  /** @param {string[]} errors */
  constructor(errors, file) {
    const where = file ? ` in ${file}` : '';
    super(`Invalid configuration${where}:\n  - ${errors.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.errors = errors;
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Replaces ${VAR} references in every string of the config with values from
 * the environment, so tokens can live outside the JSON file.
 */
export function expandEnv(value, env, errors, where = 'config', missing = new Set()) {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name) => {
      if (env[name] === undefined || env[name] === '') {
        errors.push(`${where}: environment variable ${name} is not set`);
        missing.add(where);
        return '';
      }
      return env[name];
    });
  }
  if (Array.isArray(value)) return value.map((v, i) => expandEnv(v, env, errors, `${where}[${i}]`, missing));
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = expandEnv(v, env, errors, `${where}.${k}`, missing);
    return out;
  }
  return value;
}

function isHttpUrl(value) {
  if (typeof value !== 'string') return false;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

function checkInt(errors, where, value, { min, max }) {
  if (!Number.isInteger(value) || value < min || (max !== undefined && value > max)) {
    const range = max !== undefined ? `${min}-${max}` : `>= ${min}`;
    errors.push(`${where}: must be an integer ${range} (got ${JSON.stringify(value)})`);
    return false;
  }
  return true;
}

function checkHeaders(errors, where, headers) {
  if (headers === undefined) return {};
  if (!isPlainObject(headers)) {
    errors.push(`${where}: must be an object of header names to string values`);
    return {};
  }
  const out = {};
  for (const [k, v] of Object.entries(headers)) {
    if (typeof v !== 'string') errors.push(`${where}.${k}: header value must be a string`);
    else out[k] = v;
  }
  return out;
}

export function isValidTimeZone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function normalizeSite(raw, index, defaults, errors) {
  const where = `sites[${index}]`;
  if (typeof raw === 'string') raw = { url: raw };
  if (!isPlainObject(raw)) {
    errors.push(`${where}: must be an object or a URL string`);
    return null;
  }

  const merged = { ...SITE_DEFAULTS, ...defaults, ...raw };
  merged.headers = mergeHeaders(defaults.headers, raw.headers);

  if (!isHttpUrl(merged.url)) {
    errors.push(`${where}.url: must be an http:// or https:// URL (got ${JSON.stringify(merged.url)})`);
    return null;
  }

  // user:pass in the URL is only for the request. Everything that is shown or
  // sent (names, alerts, tables, --json, history) uses the URL without them.
  const shown = new URL(merged.url);
  const hasCredentials = Boolean(shown.username || shown.password);
  shown.username = '';
  shown.password = '';
  const url = hasCredentials ? shown.href : merged.url;
  const site = {
    name: typeof merged.name === 'string' && merged.name.trim() ? merged.name.trim() : url,
    url,
  };
  if (hasCredentials) site.requestUrl = merged.url;
  const label = `${where} (${site.name})`;

  const method = typeof merged.method === 'string' ? merged.method.toUpperCase() : merged.method;
  if (!METHODS.includes(method)) errors.push(`${label}.method: must be one of ${METHODS.join(', ')}`);
  site.method = method;

  try {
    site.expectedStatus = parseExpectedStatus(merged.expectedStatus);
  } catch (err) {
    errors.push(`${label}.expectedStatus: ${err.message}`);
  }

  for (const key of ['contains', 'notContains']) {
    if (merged[key] !== undefined && (typeof merged[key] !== 'string' || merged[key] === '')) {
      errors.push(`${label}.${key}: must be a non-empty string`);
    }
  }
  site.contains = merged.contains;
  site.notContains = merged.notContains;
  if ((site.contains || site.notContains) && method === 'HEAD') {
    errors.push(`${label}: keyword checks need a response body, so they cannot be used with method HEAD`);
  }

  checkInt(errors, `${label}.timeoutMs`, merged.timeoutMs, { min: 100, max: 300000 });
  checkInt(errors, `${label}.retries`, merged.retries, { min: 0, max: 10 });
  checkInt(errors, `${label}.retryDelayMs`, merged.retryDelayMs, { min: 0, max: 60000 });
  checkInt(errors, `${label}.failureThreshold`, merged.failureThreshold, { min: 1, max: 100 });
  checkInt(errors, `${label}.remindEveryMinutes`, merged.remindEveryMinutes, { min: 0 });
  site.timeoutMs = merged.timeoutMs;
  site.retries = merged.retries;
  site.retryDelayMs = merged.retryDelayMs;
  site.failureThreshold = merged.failureThreshold;
  site.remindEveryMinutes = merged.remindEveryMinutes;

  if (typeof merged.followRedirects !== 'boolean') errors.push(`${label}.followRedirects: must be true or false`);
  site.followRedirects = merged.followRedirects;

  site.headers = checkHeaders(errors, `${label}.headers`, merged.headers);

  if (merged.body !== undefined) {
    if (typeof merged.body !== 'string') errors.push(`${label}.body: must be a string`);
    else if (method === 'GET' || method === 'HEAD') errors.push(`${label}.body: not allowed with method ${method}`);
  }
  site.body = merged.body;

  return site;
}

function normalizeNotifier(raw, index, errors, missing = new Set()) {
  const where = `notifiers[${index}]`;
  if (!isPlainObject(raw)) {
    errors.push(`${where}: must be an object with a "type"`);
    return null;
  }
  if (!NOTIFIER_TYPES.includes(raw.type)) {
    errors.push(`${where}.type: must be one of ${NOTIFIER_TYPES.join(', ')} (got ${JSON.stringify(raw.type)})`);
    return null;
  }

  const n = { ...raw };
  const requireString = (key) => {
    if (typeof n[key] !== 'string' || n[key].trim() === '') {
      // A missing ${VAR} is already reported; don't report the same field twice.
      if (!missing.has(`config.${where}.${key}`)) errors.push(`${where} (${n.type}).${key}: is required`);
      return false;
    }
    return true;
  };

  switch (n.type) {
    case 'telegram':
      if (requireString('botToken') && !/^\d+:[A-Za-z0-9_-]+$/.test(n.botToken)) {
        errors.push(`${where} (telegram).botToken: does not look like a bot token (expected "123456:ABC...")`);
      }
      if (typeof n.chatId === 'number') n.chatId = String(n.chatId);
      requireString('chatId');
      if (n.apiBase !== undefined && !isHttpUrl(n.apiBase)) errors.push(`${where} (telegram).apiBase: must be an http(s) URL`);
      n.apiBase = (n.apiBase || 'https://api.telegram.org').replace(/\/+$/, '');
      break;
    case 'slack':
    case 'discord':
      if (requireString('webhookUrl') && !isHttpUrl(n.webhookUrl)) {
        errors.push(`${where} (${n.type}).webhookUrl: must be an http(s) URL`);
      }
      break;
    case 'webhook':
      if (requireString('url') && !isHttpUrl(n.url)) errors.push(`${where} (webhook).url: must be an http(s) URL`);
      n.headers = checkHeaders(errors, `${where} (webhook).headers`, n.headers);
      break;
    default:
      break;
  }

  if (n.timeoutMs === undefined) n.timeoutMs = 10000;
  checkInt(errors, `${where} (${n.type}).timeoutMs`, n.timeoutMs, { min: 100, max: 120000 });
  return n;
}

/**
 * Validates a parsed config object and returns a normalized copy.
 * All problems are collected and thrown together as a ConfigError.
 *
 * @param {object} raw     parsed JSON
 * @param {object} [opts]
 * @param {string} [opts.baseDir]  directory that relative paths resolve against
 * @param {object} [opts.env]      environment used for ${VAR} expansion
 * @param {string} [opts.file]     file name used in error messages
 */
export function validateConfig(raw, { baseDir = process.cwd(), env = process.env, file } = {}) {
  const errors = [];

  if (!isPlainObject(raw)) throw new ConfigError(['top level must be a JSON object'], file);

  const missing = new Set();
  const input = expandEnv(raw, env, errors, 'config', missing);
  const defaults = input.defaults === undefined ? {} : input.defaults;
  if (!isPlainObject(defaults)) errors.push('defaults: must be an object');

  const config = {
    concurrency: input.concurrency ?? 5,
    stateFile: path.resolve(baseDir, input.stateFile ?? '.uptime-state.json'),
    historyFile: path.resolve(baseDir, input.historyFile ?? '.uptime-history.json'),
    historyDays: input.historyDays ?? 30,
    timezone: input.timezone ?? 'UTC',
    userAgent: input.userAgent ?? DEFAULT_USER_AGENT,
    sites: [],
    notifiers: [],
  };

  checkInt(errors, 'concurrency', config.concurrency, { min: 1, max: 100 });
  checkInt(errors, 'historyDays', config.historyDays, { min: 1, max: 366 });
  if (typeof config.timezone !== 'string' || !isValidTimeZone(config.timezone)) {
    errors.push(`timezone: unknown IANA time zone ${JSON.stringify(config.timezone)} (e.g. "UTC", "Asia/Karachi")`);
  }
  if (typeof config.userAgent !== 'string' || !config.userAgent) errors.push('userAgent: must be a non-empty string');

  if (!Array.isArray(input.sites) || input.sites.length === 0) {
    errors.push('sites: must be a non-empty array');
  } else {
    const seen = new Set();
    input.sites.forEach((s, i) => {
      const site = normalizeSite(s, i, isPlainObject(defaults) ? defaults : {}, errors);
      if (!site) return;
      if (seen.has(site.name)) {
        errors.push(`sites[${i}]: duplicate site name "${site.name}" (names identify sites in the state file)`);
      }
      seen.add(site.name);
      config.sites.push(site);
    });
  }

  if (input.notifiers === undefined) {
    config.notifiers = [{ type: 'console', timeoutMs: 10000 }];
  } else if (!Array.isArray(input.notifiers)) {
    errors.push('notifiers: must be an array');
  } else {
    input.notifiers.forEach((n, i) => {
      const notifier = normalizeNotifier(n, i, errors, missing);
      if (notifier) config.notifiers.push(notifier);
    });
  }

  if (errors.length) throw new ConfigError(errors, file);
  return config;
}

/** Reads, parses and validates a JSON config file. */
export async function loadConfig(file, { env = process.env } = {}) {
  const abs = path.resolve(file);
  let text;
  try {
    text = await readFile(abs, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') {
      throw new ConfigError([`config file not found: ${abs} (copy sites.example.json to get started)`]);
    }
    throw new ConfigError([`cannot read config file ${abs}: ${err.message}`]);
  }

  let raw;
  try {
    raw = JSON.parse(text.replace(/^﻿/, ''));
  } catch (err) {
    throw new ConfigError([`config is not valid JSON: ${err.message}`], abs);
  }

  return validateConfig(raw, { baseDir: path.dirname(abs), env, file: abs });
}

/**
 * Every value in the config that must never appear in logs: bot tokens,
 * webhook URLs and custom header values.
 */
export function collectSecrets(config) {
  const secrets = new Set();
  const add = (v) => {
    if (typeof v === 'string' && v.length >= 6) secrets.add(v);
  };
  for (const n of config.notifiers || []) {
    add(n.botToken);
    add(n.webhookUrl);
    add(n.url);
    for (const v of Object.values(n.headers || {})) add(v);
  }
  for (const s of config.sites || []) {
    for (const v of Object.values(s.headers || {})) add(v);
    const raw = s.requestUrl ?? s.url;
    const u = URL.canParse?.(raw) ? new URL(raw) : null;
    if (u && u.password) add(decodeUserInfo(u.password));
  }
  return [...secrets];
}
