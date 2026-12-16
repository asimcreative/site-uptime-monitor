import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseExpectedStatus } from '../src/status-range.js';

test('default range 200-399 accepts success and redirects only', () => {
  const s = parseExpectedStatus('200-399');
  assert.equal(s.label, '200-399');
  assert.ok(s.matches(200));
  assert.ok(s.matches(301));
  assert.ok(s.matches(399));
  assert.ok(!s.matches(404));
  assert.ok(!s.matches(503));
});

test('single numbers, numeric strings and classes', () => {
  assert.ok(parseExpectedStatus(204).matches(204));
  assert.ok(!parseExpectedStatus(204).matches(200));
  assert.ok(parseExpectedStatus('301').matches(301));
  const twoxx = parseExpectedStatus('2XX');
  assert.equal(twoxx.label, '2xx');
  assert.ok(twoxx.matches(299));
  assert.ok(!twoxx.matches(300));
});

test('arrays combine parts', () => {
  const s = parseExpectedStatus([200, '401', '3xx']);
  assert.equal(s.label, '200, 401, 3xx');
  assert.ok(s.matches(401));
  assert.ok(s.matches(302));
  assert.ok(!s.matches(500));
});

test('rejects invalid specs with a useful message', () => {
  assert.throws(() => parseExpectedStatus(42), /100-599/);
  assert.throws(() => parseExpectedStatus('400-200'), /invalid status range/);
  assert.throws(() => parseExpectedStatus('ok'), /invalid status spec/);
  assert.throws(() => parseExpectedStatus([]), /empty/);
  assert.throws(() => parseExpectedStatus(true), /invalid status spec/);
});
