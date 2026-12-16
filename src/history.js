/**
 * Rolling uptime history.
 *
 * Results are aggregated into hourly buckets per site instead of storing every
 * check, so the file stays small and bounded: at most 24 * historyDays buckets
 * per site (720 for the default 30 days), however often cron runs.
 *
 * File shape:
 * {
 *   "version": 1,
 *   "sites": {
 *     "Client A": {
 *       "buckets": { "2026-12-16T10": [checks, up, totalResponseMs, timedChecks] },
 *       "incidents": [{ "start": iso, "end": iso|null, "reason": "..." }]
 *     }
 *   }
 * }
 */
import { formatDuration, formatTime, table } from './format.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const MAX_INCIDENTS_PER_SITE = 100;

export const emptyHistory = () => ({ version: 1, sites: {} });

const hourKey = (ms) => new Date(ms).toISOString().slice(0, 13);
const hourStart = (key) => Date.parse(`${key}:00:00.000Z`);
const floorHour = (ms) => Math.floor(ms / HOUR) * HOUR;

function siteEntry(history, name) {
  history.sites ??= {};
  history.sites[name] ??= { buckets: {}, incidents: [] };
  history.sites[name].buckets ??= {};
  history.sites[name].incidents ??= [];
  return history.sites[name];
}

/** Adds one check result to the bucket for the current hour. */
export function recordCheck(history, name, result, now) {
  const entry = siteEntry(history, name);
  const key = hourKey(now);
  const b = (entry.buckets[key] ??= [0, 0, 0, 0]);
  b[0] += 1;
  if (result.ok) {
    b[1] += 1;
    if (Number.isFinite(result.responseTime)) {
      b[2] += result.responseTime;
      b[3] += 1;
    }
  }
}

/** Opens an incident on "down" and closes it on "recovered". */
export function recordEvent(history, event) {
  const entry = siteEntry(history, event.site.name);
  if (event.type === 'down') {
    entry.incidents.push({ start: event.downSince, end: null, reason: event.error });
  } else if (event.type === 'recovered') {
    const open = [...entry.incidents].reverse().find((i) => i.end === null);
    if (open) open.end = event.at;
    else entry.incidents.push({ start: event.downSince, end: event.at, reason: event.previousError ?? null });
  }
  if (entry.incidents.length > MAX_INCIDENTS_PER_SITE) {
    entry.incidents.splice(0, entry.incidents.length - MAX_INCIDENTS_PER_SITE);
  }
}

/** Drops buckets and incidents older than `historyDays`, and sites no longer configured. */
export function pruneHistory(history, now, { historyDays, siteNames }) {
  const cutoff = now - historyDays * DAY;
  const keep = siteNames ? new Set(siteNames) : null;
  for (const [name, entry] of Object.entries(history.sites ?? {})) {
    if (keep && !keep.has(name)) {
      delete history.sites[name];
      continue;
    }
    for (const key of Object.keys(entry.buckets ?? {})) {
      if (hourStart(key) + HOUR <= cutoff || Number.isNaN(hourStart(key))) delete entry.buckets[key];
    }
    entry.incidents = (entry.incidents ?? []).filter((i) => i.end === null || Date.parse(i.end) >= cutoff);
  }
  return history;
}

/**
 * Aggregates a site's history over the last `windowMs`, using whole hourly
 * buckets (the current hour counts as one of them).
 */
export function summarizeWindow(entry, now, windowMs) {
  const from = floorHour(now) + HOUR - windowMs;
  let checks = 0;
  let up = 0;
  let totalMs = 0;
  let timed = 0;
  for (const [key, b] of Object.entries(entry?.buckets ?? {})) {
    if (hourStart(key) < from) continue;
    checks += b[0];
    up += b[1];
    totalMs += b[2];
    timed += b[3];
  }

  let incidents = 0;
  let downtimeMs = 0;
  for (const i of entry?.incidents ?? []) {
    const start = Date.parse(i.start);
    const end = i.end ? Date.parse(i.end) : now;
    if (end < from) continue;
    incidents += 1;
    downtimeMs += Math.max(0, end - Math.max(start, from));
  }

  return {
    checks,
    up,
    uptime: checks ? (up / checks) * 100 : null,
    avgResponseTime: timed ? Math.round(totalMs / timed) : null,
    incidents,
    downtimeMs,
  };
}

export function summaryWindows(historyDays) {
  const windows = [{ label: '24h', ms: DAY }];
  if (historyDays >= 7) windows.push({ label: '7d', ms: 7 * DAY });
  if (historyDays >= 30) windows.push({ label: '30d', ms: 30 * DAY });
  return windows;
}

/** Builds the structured summary used by --summary (text and --json). */
export function buildSummary(history, stateDoc, sites, now, { historyDays }) {
  const windows = summaryWindows(historyDays);
  return {
    generatedAt: new Date(now).toISOString(),
    windows: windows.map((w) => w.label),
    sites: sites.map((site) => {
      const entry = history.sites?.[site.name];
      const state = stateDoc.sites?.[site.name];
      const stats = {};
      for (const w of windows) stats[w.label] = summarizeWindow(entry, now, w.ms);
      return {
        name: site.name,
        url: site.url,
        status: state?.status ?? 'UNKNOWN',
        lastCheck: state?.lastCheck ?? null,
        lastError: state?.lastError ?? null,
        stats,
      };
    }),
  };
}

/** Uptime as text without ever rounding 99.996% up to a misleading 100%. */
export function formatPercent(value) {
  if (value === null || value === undefined) return 'n/a';
  if (value >= 100) return '100%';
  return `${(Math.floor(value * 100) / 100).toFixed(2)}%`;
}

const shorten = (s, n) => (s.length > n ? s.slice(0, n - 1) + '~' : s);

/** Renders the summary as a notifier message with a plain-text table. */
export function formatSummary(summary, { timeZone = 'UTC' } = {}) {
  const header = ['Site', 'Now', ...summary.windows, 'Avg 24h', 'Incidents 24h'];
  const rows = summary.sites.map((s) => [
    shorten(s.name, 32),
    s.status,
    ...summary.windows.map((w) => formatPercent(s.stats[w].uptime)),
    s.stats['24h'].avgResponseTime === null ? '-' : `${s.stats['24h'].avgResponseTime} ms`,
    String(s.stats['24h'].incidents),
  ]);
  const align = [null, null, ...summary.windows.map(() => 'right'), 'right', 'right'];

  const upCount = summary.sites.filter((s) => s.status === 'UP').length;
  const down = summary.sites.filter((s) => s.status === 'DOWN');
  const totals = summary.sites.reduce(
    (acc, s) => ({ checks: acc.checks + s.stats['24h'].checks, up: acc.up + s.stats['24h'].up }),
    { checks: 0, up: 0 },
  );

  const lines = [table([header, ...rows], { align }), ''];
  lines.push(`Overall 24h uptime: ${formatPercent(totals.checks ? (totals.up / totals.checks) * 100 : null)}`);
  for (const s of down) {
    lines.push(`Currently DOWN: ${s.name} (${s.lastError ?? 'unknown error'})`);
  }
  const downtime24 = summary.sites
    .filter((s) => s.stats['24h'].downtimeMs > 0)
    .map((s) => `${s.name} ${formatDuration(s.stats['24h'].downtimeMs)}`);
  if (downtime24.length) lines.push(`Downtime in last 24h: ${downtime24.join(', ')}`);
  lines.push(`Generated ${formatTime(summary.generatedAt, timeZone)}`);

  return {
    kind: 'summary',
    title: `Uptime summary: ${upCount}/${summary.sites.length} sites up`,
    text: lines.join('\n'),
    monospace: true,
    data: summary,
  };
}
