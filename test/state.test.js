import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyResult, createSiteState, statusLabel, STATUS } from '../src/state.js';
import { formatDuration, formatTime, table } from '../src/format.js';
import { makeSite } from './helpers.js';

const T0 = Date.parse('2026-12-16T10:00:00Z');
const MIN = 60_000;
const ok = { ok: true, statusCode: 200, responseTime: 120, error: null };
const fail = { ok: false, statusCode: 503, responseTime: 40, error: 'HTTP 503 (expected 200-399)' };

/** Feeds a sequence of [result, minuteOffset] pairs and collects events. */
function run(site, steps, initial) {
  let state = initial;
  const events = [];
  for (const [result, minute] of steps) {
    const out = applyResult(state, result, site, T0 + minute * MIN);
    state = out.state;
    if (out.event) events.push(out.event);
  }
  return { state, events };
}

test('first successful check moves UNKNOWN to UP without an alert', () => {
  const site = makeSite({ url: 'https://a.example' });
  const { state, events } = run(site, [[ok, 0]]);
  assert.equal(state.status, STATUS.UP);
  assert.equal(state.lastResponseTime, 120);
  assert.deepEqual(events, []);
});

test('UP -> DOWN only after failureThreshold consecutive failures', () => {
  const site = makeSite({ url: 'https://a.example', failureThreshold: 3 });
  const { state, events } = run(site, [
    [ok, 0],
    [fail, 1],
    [fail, 2],
  ]);
  assert.equal(state.status, STATUS.UP);
  assert.equal(state.consecutiveFailures, 2);
  assert.equal(statusLabel(state, site), 'FAIL 2/3');
  assert.deepEqual(events, []);

  const third = applyResult(state, fail, site, T0 + 3 * MIN);
  assert.equal(third.state.status, STATUS.DOWN);
  assert.equal(third.event.type, 'down');
  assert.equal(third.event.error, 'HTTP 503 (expected 200-399)');
  assert.equal(third.event.consecutiveFailures, 3);
  // Downtime is counted from the first failed check, not from the alert.
  assert.equal(third.event.downSince, new Date(T0 + 1 * MIN).toISOString());
});

test('a failure streak broken by a success resets the counter', () => {
  const site = makeSite({ url: 'https://a.example', failureThreshold: 2 });
  const { state, events } = run(site, [
    [ok, 0],
    [fail, 1],
    [ok, 2],
    [fail, 3],
  ]);
  assert.equal(state.status, STATUS.UP);
  assert.equal(state.consecutiveFailures, 1);
  assert.equal(state.failingSince, new Date(T0 + 3 * MIN).toISOString());
  assert.deepEqual(events, []);
});

test('a site that stays down alerts once, not on every run', () => {
  const site = makeSite({ url: 'https://a.example', failureThreshold: 1 });
  const steps = [[ok, 0]];
  for (let m = 1; m <= 120; m++) steps.push([fail, m]);
  const { state, events } = run(site, steps);
  assert.equal(state.status, STATUS.DOWN);
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'down');
});

test('DOWN -> UP sends a recovery event with downtime duration', () => {
  const site = makeSite({ url: 'https://a.example', failureThreshold: 2 });
  const { state, events } = run(site, [
    [ok, 0],
    [fail, 5],
    [fail, 6],
    [fail, 7],
    [ok, 17.5],
  ]);
  assert.equal(state.status, STATUS.UP);
  assert.equal(state.downSince, null);
  assert.equal(state.consecutiveFailures, 0);
  assert.deepEqual(events.map((e) => e.type), ['down', 'recovered']);

  const recovered = events[1];
  assert.equal(recovered.downtimeMs, 12.5 * MIN);
  assert.equal(formatDuration(recovered.downtimeMs), '12m 30s');
  assert.equal(recovered.previousError, 'HTTP 503 (expected 200-399)');
  assert.equal(recovered.statusCode, 200);
});

test('a site that is already down on the very first run is reported', () => {
  const site = makeSite({ url: 'https://a.example', failureThreshold: 2 });
  const { events } = run(site, [
    [fail, 0],
    [fail, 1],
  ]);
  assert.deepEqual(events.map((e) => e.type), ['down']);
});

test('optional reminders while a site stays down', () => {
  const site = makeSite({ url: 'https://a.example', failureThreshold: 1, remindEveryMinutes: 60 });
  const steps = [[ok, 0]];
  for (let m = 1; m <= 130; m++) steps.push([fail, m]);
  const { events } = run(site, steps);
  assert.deepEqual(events.map((e) => e.type), ['down', 'reminder', 'reminder']);
  assert.equal(events[1].at, new Date(T0 + 61 * MIN).toISOString());
  assert.equal(formatDuration(events[2].downtimeMs), '2h');
});

test('state from an older version is merged with defaults', () => {
  const site = makeSite({ url: 'https://a.example' });
  const { state } = applyResult({ status: 'UP' }, fail, site, T0);
  assert.equal(state.consecutiveFailures, 1);
  assert.deepEqual(Object.keys(state).sort(), Object.keys(createSiteState()).sort());
});

test('formatDuration', () => {
  assert.equal(formatDuration(0), '0s');
  assert.equal(formatDuration(45_000), '45s');
  assert.equal(formatDuration(60_000), '1m');
  assert.equal(formatDuration(750_000), '12m 30s');
  assert.equal(formatDuration(2 * 3600_000 + 5 * MIN), '2h 5m');
  assert.equal(formatDuration(3 * 86400_000 + 4 * 3600_000), '3d 4h');
  assert.equal(formatDuration(-1), 'unknown');
});

test('formatTime renders in the configured time zone', () => {
  assert.equal(formatTime(T0), '2026-12-16 10:00:00 UTC');
  assert.match(formatTime(T0, 'Asia/Karachi'), /^2026-12-16 15:00:00 /);
  assert.equal(formatTime('nope'), 'unknown');
});

test('table aligns columns', () => {
  const out = table(
    [
      ['A', '1', 'x'],
      ['Longer', '200', 'y'],
    ],
    { align: [null, 'right'] },
  );
  assert.equal(out, 'A         1  x\nLonger  200  y');
});
