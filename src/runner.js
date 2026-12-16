import { checkSite } from './check.js';
import { applyResult, statusLabel, STATUS } from './state.js';
import { loadState, saveState, readJson, writeJsonAtomic } from './store.js';
import { emptyHistory, recordCheck, recordEvent, pruneHistory, buildSummary } from './history.js';
import { formatAlert } from './messages.js';
import { notifyAll } from './notifiers.js';

/** Runs `fn` over `items` with at most `limit` calls in flight, preserving order. */
export async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

async function loadHistory(file, logger) {
  return readJson(file, emptyHistory, {
    onCorrupt: (err) => logger?.warn(`History file ${file} is unreadable (${err.message}); starting a new history.`),
  });
}

/**
 * One monitoring pass: check every site, apply state transitions, send one
 * digest notification for any changes, then persist state and history.
 *
 * State is saved after notifying, so if the process dies mid-way the alert is
 * repeated on the next run rather than silently lost.
 */
export async function runChecks(config, { fetchImpl = fetch, now = Date.now, logger, notifiers = [], sleep, notifyRetryDelayMs } = {}) {
  const started = now();
  const results = await mapLimit(config.sites, config.concurrency, (site) =>
    checkSite(site, { fetchImpl, userAgent: config.userAgent, sleep }),
  );
  const t = now();

  const stateDoc = await loadState(config.stateFile, logger);
  const history = await loadHistory(config.historyFile, logger);
  const names = new Set(config.sites.map((s) => s.name));
  const events = [];
  const sites = [];

  config.sites.forEach((site, i) => {
    const result = results[i];
    const { state, event } = applyResult(stateDoc.sites[site.name], result, site, t);
    stateDoc.sites[site.name] = state;
    recordCheck(history, site.name, result, t);
    if (event) {
      events.push(event);
      recordEvent(history, event);
    }
    sites.push({
      name: site.name,
      url: site.url,
      ok: result.ok,
      status: state.status,
      label: statusLabel(state, site),
      statusCode: result.statusCode,
      responseTime: result.responseTime,
      error: result.error,
      attempts: result.attempts,
      consecutiveFailures: state.consecutiveFailures,
      downSince: state.downSince,
      event: event?.type ?? null,
    });
  });

  for (const name of Object.keys(stateDoc.sites)) {
    if (!names.has(name)) delete stateDoc.sites[name];
  }
  pruneHistory(history, t, { historyDays: config.historyDays, siteNames: [...names] });

  let notifications = null;
  if (events.length && notifiers.length) {
    const message = formatAlert(events, { timeZone: config.timezone });
    notifications = await notifyAll(notifiers, message, { logger, retryDelayMs: notifyRetryDelayMs });
  }

  await saveState(config.stateFile, stateDoc, t);
  await writeJsonAtomic(config.historyFile, history);

  const down = sites.filter((s) => s.status === STATUS.DOWN).length;
  const failing = sites.filter((s) => !s.ok && s.status !== STATUS.DOWN).length;
  return {
    timestamp: new Date(t).toISOString(),
    durationMs: t - started,
    totals: { sites: sites.length, up: sites.length - down - failing, failing, down },
    sites,
    events,
    notifications,
  };
}

/** Builds the uptime summary from the saved state and history files. */
export async function loadSummary(config, { now = Date.now, logger } = {}) {
  const stateDoc = await loadState(config.stateFile, logger);
  const history = await loadHistory(config.historyFile, logger);
  return buildSummary(history, stateDoc, config.sites, now(), { historyDays: config.historyDays });
}
