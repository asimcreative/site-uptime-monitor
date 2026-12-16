/**
 * Per-site state machine.
 *
 *   UNKNOWN --ok--> UP                      (first run, no alert)
 *   UP/UNKNOWN --N consecutive failures--> DOWN       => "down" event
 *   DOWN --ok--> UP                         => "recovered" event with downtime
 *   DOWN --still failing, remind interval passed-->   => "reminder" event
 *
 * Only transitions produce events, so a site that stays down is reported once
 * (plus optional reminders) instead of on every run.
 */

export const STATUS = Object.freeze({ UNKNOWN: 'UNKNOWN', UP: 'UP', DOWN: 'DOWN' });

export function createSiteState() {
  return {
    status: STATUS.UNKNOWN,
    consecutiveFailures: 0,
    failingSince: null,
    downSince: null,
    lastChange: null,
    lastCheck: null,
    lastError: null,
    lastStatusCode: null,
    lastResponseTime: null,
    lastReminder: null,
  };
}

/**
 * Applies one check result to the previous state.
 *
 * @param {object|undefined} prev   previous state for this site (or undefined)
 * @param {object} result           output of checkSite()
 * @param {object} site             normalized site config
 * @param {number} now              epoch milliseconds
 * @returns {{ state: object, event: object|null }}
 */
export function applyResult(prev, result, site, now) {
  const nowIso = new Date(now).toISOString();
  const state = {
    ...createSiteState(),
    ...prev,
    lastCheck: nowIso,
    lastStatusCode: result.statusCode ?? null,
    lastResponseTime: result.responseTime ?? null,
  };

  const base = { site: { name: site.name, url: site.url }, at: nowIso };
  let event = null;

  if (result.ok) {
    if (state.status === STATUS.DOWN) {
      const since = state.downSince ?? state.failingSince ?? nowIso;
      event = {
        ...base,
        type: 'recovered',
        downSince: since,
        downtimeMs: Math.max(0, now - Date.parse(since)),
        statusCode: result.statusCode ?? null,
        responseTime: result.responseTime ?? null,
        previousError: state.lastError,
      };
    }
    if (state.status !== STATUS.UP) {
      state.status = STATUS.UP;
      state.lastChange = nowIso;
    }
    state.consecutiveFailures = 0;
    state.failingSince = null;
    state.downSince = null;
    state.lastError = null;
    state.lastReminder = null;
    return { state, event };
  }

  state.consecutiveFailures += 1;
  state.lastError = result.error;
  if (!state.failingSince) state.failingSince = nowIso;

  if (state.status !== STATUS.DOWN) {
    if (state.consecutiveFailures >= site.failureThreshold) {
      state.status = STATUS.DOWN;
      state.downSince = state.failingSince;
      state.lastChange = nowIso;
      state.lastReminder = nowIso;
      event = {
        ...base,
        type: 'down',
        downSince: state.downSince,
        error: result.error,
        statusCode: result.statusCode ?? null,
        consecutiveFailures: state.consecutiveFailures,
      };
    }
    return { state, event };
  }

  // Already down: stay quiet unless a reminder interval is configured and due.
  const remindMs = (site.remindEveryMinutes || 0) * 60_000;
  if (remindMs > 0) {
    const last = Date.parse(state.lastReminder ?? state.downSince ?? nowIso);
    if (now - last >= remindMs) {
      state.lastReminder = nowIso;
      event = {
        ...base,
        type: 'reminder',
        downSince: state.downSince,
        downtimeMs: Math.max(0, now - Date.parse(state.downSince)),
        error: result.error,
        statusCode: result.statusCode ?? null,
      };
    }
  }
  return { state, event };
}

/** Label used in the console table, e.g. "UP", "DOWN", "FAIL 1/3". */
export function statusLabel(state, site) {
  if (state.status !== STATUS.DOWN && state.consecutiveFailures > 0) {
    return `FAIL ${state.consecutiveFailures}/${site.failureThreshold}`;
  }
  return state.status;
}
