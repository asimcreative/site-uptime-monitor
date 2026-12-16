import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyHistory,
  recordCheck,
  recordEvent,
  pruneHistory,
  summarizeWindow,
  buildSummary,
  formatSummary,
  formatPercent,
  MAX_INCIDENTS_PER_SITE,
} from '../src/history.js';

const NOW = Date.parse('2026-12-16T09:30:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const okR = (ms = 100) => ({ ok: true, responseTime: ms });
const failR = { ok: false, responseTime: 50 };

test('checks are aggregated into hourly buckets', () => {
  const h = emptyHistory();
  recordCheck(h, 'A', okR(100), NOW);
  recordCheck(h, 'A', okR(300), NOW + MIN);
  recordCheck(h, 'A', failR, NOW + 2 * MIN);
  recordCheck(h, 'A', okR(200), NOW + HOUR);
  assert.deepEqual(h.sites.A.buckets, {
    '2026-12-16T09': [3, 2, 400, 2],
    '2026-12-16T10': [1, 1, 200, 1],
  });
});

test('history stays bounded: a month of per-minute checks is at most 720 buckets', () => {
  const h = emptyHistory();
  const start = NOW - 40 * DAY;
  for (let t = start; t <= NOW; t += 5 * MIN) recordCheck(h, 'A', okR(), t);
  pruneHistory(h, NOW, { historyDays: 30 });
  const keys = Object.keys(h.sites.A.buckets);
  assert.ok(keys.length <= 30 * 24 + 1, `${keys.length} buckets`);
  assert.ok(keys.every((k) => Date.parse(`${k}:00:00Z`) + HOUR > NOW - 30 * DAY));
});

test('prune removes sites that are no longer configured and old incidents', () => {
  const h = emptyHistory();
  recordCheck(h, 'A', okR(), NOW);
  recordCheck(h, 'Removed', okR(), NOW);
  h.sites.A.incidents.push({ start: new Date(NOW - 40 * DAY).toISOString(), end: new Date(NOW - 39 * DAY).toISOString() });
  h.sites.A.incidents.push({ start: new Date(NOW - 40 * DAY).toISOString(), end: null });
  pruneHistory(h, NOW, { historyDays: 30, siteNames: ['A'] });
  assert.deepEqual(Object.keys(h.sites), ['A']);
  assert.equal(h.sites.A.incidents.length, 1, 'open incidents are kept');
});

test('incidents open on down and close on recovery; list is capped', () => {
  const h = emptyHistory();
  const site = { name: 'A', url: 'https://a.example' };
  recordEvent(h, { type: 'down', site, downSince: '2026-12-16T08:00:00.000Z', error: 'HTTP 500' });
  recordEvent(h, { type: 'recovered', site, downSince: '2026-12-16T08:00:00.000Z', at: '2026-12-16T08:20:00.000Z' });
  assert.deepEqual(h.sites.A.incidents, [{ start: '2026-12-16T08:00:00.000Z', end: '2026-12-16T08:20:00.000Z', reason: 'HTTP 500' }]);

  for (let i = 0; i < MAX_INCIDENTS_PER_SITE + 20; i++) {
    recordEvent(h, { type: 'down', site, downSince: new Date(NOW - i * MIN).toISOString(), error: 'x' });
  }
  assert.equal(h.sites.A.incidents.length, MAX_INCIDENTS_PER_SITE);
});

test('24h window: uptime %, average response and downtime', () => {
  const h = emptyHistory();
  // 100 checks in the window, 3 failed.
  for (let i = 0; i < 100; i++) recordCheck(h, 'A', i < 3 ? failR : okR(200), NOW - i * 10 * MIN);
  // One check from 3 days ago must not count.
  recordCheck(h, 'A', failR, NOW - 3 * DAY);
  h.sites.A.incidents.push({ start: new Date(NOW - 30 * MIN).toISOString(), end: new Date(NOW - 10 * MIN).toISOString() });

  const s = summarizeWindow(h.sites.A, NOW, DAY);
  assert.equal(s.checks, 100);
  assert.equal(s.up, 97);
  assert.equal(s.uptime, 97);
  assert.equal(s.avgResponseTime, 200);
  assert.equal(s.incidents, 1);
  assert.equal(s.downtimeMs, 20 * MIN);

  const week = summarizeWindow(h.sites.A, NOW, 7 * DAY);
  assert.equal(week.checks, 101);
});

test('formatPercent never rounds up to 100%', () => {
  assert.equal(formatPercent(100), '100%');
  assert.equal(formatPercent(99.996), '99.99%');
  assert.equal(formatPercent(97), '97.00%');
  assert.equal(formatPercent(null), 'n/a');
});

test('summary lists every site with uptime per window', () => {
  const h = emptyHistory();
  recordCheck(h, 'Shop', okR(150), NOW);
  recordCheck(h, 'Shop', okR(250), NOW - MIN);
  recordCheck(h, 'Blog', failR, NOW);
  recordCheck(h, 'Blog', okR(100), NOW - MIN);
  const state = {
    sites: {
      Shop: { status: 'UP', lastCheck: new Date(NOW).toISOString() },
      Blog: { status: 'DOWN', lastError: 'Connection refused (ECONNREFUSED)' },
    },
  };
  const sites = [
    { name: 'Shop', url: 'https://shop.example' },
    { name: 'Blog', url: 'https://blog.example' },
    { name: 'New', url: 'https://new.example' },
  ];

  const summary = buildSummary(h, state, sites, NOW, { historyDays: 30 });
  assert.deepEqual(summary.windows, ['24h', '7d', '30d']);
  assert.equal(summary.sites[0].stats['24h'].uptime, 100);
  assert.equal(summary.sites[1].stats['24h'].uptime, 50);
  assert.equal(summary.sites[2].status, 'UNKNOWN');

  const msg = formatSummary(summary);
  assert.equal(msg.kind, 'summary');
  assert.equal(msg.monospace, true);
  assert.equal(msg.title, 'Uptime summary: 1/3 sites up');
  const lines = msg.text.split('\n');
  assert.match(lines[0], /^Site\s+Now\s+24h\s+7d\s+30d\s+Avg 24h\s+Incidents 24h$/);
  assert.match(lines[1], /^Shop\s+UP\s+100%\s+100%\s+100%\s+200 ms\s+0$/);
  assert.match(lines[2], /^Blog\s+DOWN\s+50\.00%/);
  assert.match(lines[3], /^New\s+UNKNOWN\s+n\/a/);
  assert.match(msg.text, /Overall 24h uptime: 75\.00%/);
  assert.match(msg.text, /Currently DOWN: Blog \(Connection refused \(ECONNREFUSED\)\)/);
});

test('short history only shows the windows it can cover', () => {
  const summary = buildSummary(emptyHistory(), { sites: {} }, [{ name: 'A', url: 'https://a' }], NOW, { historyDays: 7 });
  assert.deepEqual(summary.windows, ['24h', '7d']);
});
