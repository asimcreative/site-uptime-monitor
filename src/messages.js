import { formatDuration, formatTime } from './format.js';

const LABEL = { down: 'DOWN', recovered: 'RECOVERED', reminder: 'STILL DOWN' };

function describeEvent(e, timeZone) {
  const lines = [`${LABEL[e.type]}  ${e.site.name}`, `URL: ${e.site.url}`];
  const since = formatTime(e.downSince, timeZone);

  if (e.type === 'down') {
    lines.push(`Reason: ${e.error}`);
    lines.push(`Failing since: ${since} (${e.consecutiveFailures} failed check${e.consecutiveFailures === 1 ? '' : 's'})`);
  } else if (e.type === 'recovered') {
    lines.push(`Downtime: ${formatDuration(e.downtimeMs)} (down since ${since})`);
    if (e.statusCode) lines.push(`Now: HTTP ${e.statusCode} in ${e.responseTime} ms`);
  } else if (e.type === 'reminder') {
    lines.push(`Down for: ${formatDuration(e.downtimeMs)} (since ${since})`);
    lines.push(`Reason: ${e.error}`);
  }
  return lines.join('\n');
}

/** Builds one notification for all state changes of a run. */
export function formatAlert(events, { timeZone = 'UTC' } = {}) {
  if (events.length === 0) return null;

  let title;
  if (events.length === 1) {
    title = `${LABEL[events[0].type]}: ${events[0].site.name}`;
  } else {
    const counts = {};
    for (const e of events) counts[e.type] = (counts[e.type] || 0) + 1;
    const parts = ['down', 'recovered', 'reminder']
      .filter((t) => counts[t])
      .map((t) => `${counts[t]} ${t === 'reminder' ? 'still down' : t}`);
    title = `${events.length} site status changes: ${parts.join(', ')}`;
  }

  return {
    kind: 'alert',
    title,
    text: events.map((e) => describeEvent(e, timeZone)).join('\n\n'),
    data: { events },
  };
}

export function formatTestMessage({ timeZone = 'UTC', now = Date.now(), siteCount = 0 } = {}) {
  return {
    kind: 'test',
    title: 'site-uptime-monitor test notification',
    text: `If you can read this, alerts will reach you here.\nMonitoring ${siteCount} site${siteCount === 1 ? '' : 's'}. Sent ${formatTime(now, timeZone)}.`,
    data: { siteCount },
  };
}
