import { parseArgs } from 'node:util';
import { loadConfig, collectSecrets, ConfigError, VERSION } from './config.js';
import { createLogger } from './logger.js';
import { createNotifier, notifyAll } from './notifiers.js';
import { runChecks, loadSummary } from './runner.js';
import { acquireLock } from './store.js';
import { formatSummary } from './history.js';
import { formatTestMessage } from './messages.js';
import { table } from './format.js';

export const EXIT = Object.freeze({ OK: 0, DOWN: 1, ERROR: 2 });

export const HELP = `site-uptime-monitor ${VERSION}

Checks a list of websites and alerts only when one goes DOWN or RECOVERS.

Usage:
  site-uptime-monitor [--config sites.json] [options]

Options:
  -c, --config <file>     Config file (default: ./sites.json)
      --once              Run a single check pass and exit (default)
  -w, --watch <seconds>   Keep running, checking every <seconds> (min 5)
      --json              Print machine-readable JSON to stdout
                          (one JSON object per line in --watch mode)
  -q, --quiet             Do not print the results table
      --summary           Print uptime % per site from the history file
      --notify            With --summary: also send it to the notifiers
      --test-notify       Send a test message to every notifier and exit
  -h, --help              Show this help
  -v, --version           Show the version

Exit codes:
  0  all sites are up (or still within their failure threshold)
  1  at least one site is DOWN
  2  configuration, usage or runtime error, or another run holds the lock

Docs: https://github.com/asimcreative/site-uptime-monitor
`;

const OPTIONS = {
  config: { type: 'string', short: 'c', default: 'sites.json' },
  once: { type: 'boolean', default: false },
  watch: { type: 'string', short: 'w' },
  json: { type: 'boolean', default: false },
  quiet: { type: 'boolean', short: 'q', default: false },
  summary: { type: 'boolean', default: false },
  notify: { type: 'boolean', default: false },
  'test-notify': { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h', default: false },
  version: { type: 'boolean', short: 'v', default: false },
};

function parse(argv) {
  const { values } = parseArgs({ args: argv, options: OPTIONS, strict: true, allowPositionals: false });
  if (values.watch !== undefined) {
    const seconds = Number(values.watch);
    if (!Number.isInteger(seconds) || seconds < 5) throw new Error('--watch needs a whole number of seconds (at least 5)');
    values.watchSeconds = seconds;
    if (values.once) throw new Error('--once and --watch cannot be combined');
  }
  if (values.summary && values.watchSeconds) throw new Error('--summary cannot be combined with --watch');
  if (values.notify && !values.summary) throw new Error('--notify is only used together with --summary');
  return values;
}

function renderResults(result) {
  const rows = result.sites.map((s) => [
    s.label,
    s.statusCode ?? '-',
    `${s.responseTime} ms`,
    s.name,
    s.name === s.url ? '' : s.url,
    s.error ?? '',
  ]);
  const t = result.totals;
  const parts = [`${t.up} up`];
  if (t.failing) parts.push(`${t.failing} failing`);
  if (t.down) parts.push(`${t.down} down`);
  const footer = `${t.sites} site${t.sites === 1 ? '' : 's'}: ${parts.join(', ')} (checked in ${(result.durationMs / 1000).toFixed(1)}s)`;
  return `${table(rows, { align: [null, 'right', 'right'] })}\n${footer}\n`;
}

const sleepUntil = (ms, signal) =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });

/**
 * CLI entry point. Returns the exit code instead of exiting so it can be tested.
 * `io.signal` (an AbortSignal) stops --watch mode; SIGINT/SIGTERM do the same.
 */
export async function main(argv, io = {}) {
  const { stdout = process.stdout, stderr = process.stderr, env = process.env, fetchImpl = fetch } = io;

  let args;
  try {
    args = parse(argv);
  } catch (err) {
    stderr.write(`error: ${err.message}\nRun with --help for usage.\n`);
    return EXIT.ERROR;
  }
  if (args.help) {
    stdout.write(HELP);
    return EXIT.OK;
  }
  if (args.version) {
    stdout.write(`${VERSION}\n`);
    return EXIT.OK;
  }

  let config;
  try {
    config = await loadConfig(args.config, { env });
  } catch (err) {
    stderr.write(`error: ${err instanceof ConfigError ? err.message : err.stack}\n`);
    return EXIT.ERROR;
  }

  const logger = createLogger({ secrets: collectSecrets(config), stream: stderr, quiet: args.quiet || args.json });
  // Alerts printed by the console notifier must not corrupt JSON on stdout.
  const consoleStream = args.json ? stderr : stdout;
  const notifiers = config.notifiers.map((n) => createNotifier(n, { fetchImpl, stream: consoleStream }));

  try {
    if (args['test-notify']) {
      const outcome = await notifyAll(notifiers, formatTestMessage({ timeZone: config.timezone, siteCount: config.sites.length }), { logger });
      for (const name of outcome.sent) stderr.write(`sent: ${name}\n`);
      return outcome.failed.length ? EXIT.ERROR : EXIT.OK;
    }

    if (args.summary) {
      const summary = await loadSummary(config, { logger });
      const message = formatSummary(summary, { timeZone: config.timezone });
      if (args.json) stdout.write(JSON.stringify(summary, null, 2) + '\n');
      else stdout.write(`${message.title}\n\n${message.text}\n`);
      if (args.notify) {
        // The summary is already on stdout, so skip the console notifier.
        const remote = notifiers.filter((n) => n.name !== 'console');
        if (remote.length === 0) logger.warn('--notify: no remote notifiers configured');
        const outcome = await notifyAll(remote, message, { logger });
        if (outcome.failed.length) return EXIT.ERROR;
      }
      return EXIT.OK;
    }

    const lockFile = `${config.stateFile}.lock`;
    const runOnce = async ({ compactJson = false } = {}) => {
      const release = await acquireLock(lockFile);
      if (!release) {
        logger.warn(`another run is still in progress (${lockFile}); skipping this run`);
        return EXIT.ERROR;
      }
      let result;
      try {
        result = await runChecks(config, { fetchImpl, logger, notifiers });
      } finally {
        await release();
      }
      if (args.json) stdout.write(JSON.stringify(result, null, compactJson ? 0 : 2) + '\n');
      else if (!args.quiet) stdout.write(renderResults(result));
      return result.totals.down > 0 ? EXIT.DOWN : EXIT.OK;
    };

    if (!args.watchSeconds) return await runOnce();

    const controller = new AbortController();
    io.signal?.addEventListener('abort', () => controller.abort(), { once: true });
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    logger.info(`Watching ${config.sites.length} site(s) every ${args.watchSeconds}s. Press Ctrl+C to stop.`);
    try {
      while (!controller.signal.aborted) {
        const started = Date.now();
        try {
          await runOnce({ compactJson: true });
        } catch (err) {
          logger.error(`check pass failed: ${err.message}`);
        }
        const wait = Math.max(0, args.watchSeconds * 1000 - (Date.now() - started));
        await sleepUntil(wait, controller.signal);
      }
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
    }
    return EXIT.OK;
  } catch (err) {
    logger.error(err.message);
    return EXIT.ERROR;
  }
}
