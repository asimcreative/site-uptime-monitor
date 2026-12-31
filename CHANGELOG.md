# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## 1.0.5 - 2026-12-31

Published from GitHub Actions with npm provenance, so npm shows where and how this version was built.

## 1.0.4 - 2026-12-21

Published to npm as `@asimcreative/site-uptime-monitor`.

### Security

- A site URL with credentials (`https://user:pass@host/`) put the password into every alert sent to Telegram, Slack, Discord and webhooks, into the console table and `--json` output, and into the history and state files (an unnamed site is named after its URL). The credentials are now used only for the request's Basic auth header and left out of every URL that is shown or stored. An unnamed site with credentials gets a new name (its URL without them), so its state starts fresh once.

### Fixed

- A `User-Agent` or `Accept` header in `headers` was sent together with the built-in one (`site-uptime-monitor/1.0.3 (...), my-agent`) instead of replacing it. The same happened to `Content-Type` and `User-Agent` of a `webhook` notifier, and to a header set in both `defaults` and a site with different letter case. Header names are now compared without case and the most specific value wins.
- A `%` that is not part of an escape in the user name or password of a site URL (`https://user:50%off@host/`) stopped the whole monitor with `URI malformed` before any site was checked. It is now used as it is.

## 1.0.3 - 2026-12-17

### Fixed

- A notifier field set from a missing `${VAR}` was reported twice: once as "environment variable … is not set" and again as "is required". It is now reported once, as the missing variable. The README's validation example is the output of a new run.

## 1.0.2 - 2026-12-17

### Changed

- README: the example outputs that did not come from a real run (the alerts at the top, the check pass in Quick start, the config validation error, the webhook payload, the `--json` output and the `--summary` report) are replaced with the output of a real run against public sites (example.com, iana.org, httpbin.org and asimcreative.github.io). The new "Public sites" part of Sample output lists the config and how the runs were done.
- README: the default `userAgent` is documented as `site-uptime-monitor/<version>` instead of a fixed `1.0.0`, and the `recovered` webhook event lists `previousError`.

## 1.0.1 - 2026-12-16

### Security

- README: the install instructions pointed at `npm install -g site-uptime-monitor` and `npx site-uptime-monitor`, a name this project does not own on the npm registry. Anyone could publish a package under it. The README now installs from GitHub (`npm install -g github:asimcreative/site-uptime-monitor`) and warns against the bare name.

### Changed

- README: the static "tests" badge is removed; `npm test` is documented under Development.

## 1.0.0 - 2026-12-16

First public release.

### Added

- CLI `site-uptime-monitor` (`bin/monitor.js`) with `--config`, `--once`, `--watch <seconds>`, `--json`, `--quiet`, `--summary`, `--notify`, `--test-notify`, `--help` and `--version`.
- HTTP checks using the built-in `fetch`: method, headers, body, expected status codes/ranges/classes, `contains` and `notContains` keyword checks, redirect control, per-attempt timeout that also covers the body, and retries within a run.
- State machine that alerts only on transitions: `DOWN` after `failureThreshold` failed runs in a row, `RECOVERED` with downtime, and optional `STILL DOWN` reminders.
- State persisted between runs with atomic writes, plus a lock file against overlapping cron runs.
- Notifiers: console, Telegram (Bot API `sendMessage`), Slack and Discord incoming webhooks, and a generic JSON webhook. Several changes in one run are sent as a single digest message. Failed deliveries are retried once.
- Rolling, size-bounded hourly history and `--summary` report with uptime % over 24h / 7d / 30d, average response time, incidents and downtime.
- `${ENV_VAR}` expansion in the config, and redaction of tokens, webhook URLs and header values in all log output.
- Config validation that reports every problem at once, with its location.
- Exit codes: `0` all up, `1` a site is down, `2` error.
- Test suite with `node --test` against local HTTP servers.
