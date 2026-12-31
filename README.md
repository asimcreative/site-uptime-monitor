# Site Uptime Monitor: self-hosted website uptime monitoring with Telegram, Slack and Discord alerts

Site Uptime Monitor is a free, open-source Node.js command-line tool for freelancers, agencies and developers that checks a list of websites from cron, alerts you on Telegram, Slack, Discord or a webhook when a site goes down, and tells you the downtime when it comes back. Built by [Muhammad Asim Saleem](https://www.asimsaleem.dev).

```bash
npm install -g @asimcreative/site-uptime-monitor
```

[![CI](https://github.com/asimcreative/site-uptime-monitor/actions/workflows/ci.yml/badge.svg)](https://github.com/asimcreative/site-uptime-monitor/actions/workflows/ci.yml) [![npm](https://img.shields.io/npm/v/@asimcreative/site-uptime-monitor.svg)](https://www.npmjs.com/package/@asimcreative/site-uptime-monitor) [![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE) ![Node.js 20+](https://img.shields.io/badge/node-%3E%3D20-339933?logo=node.js&logoColor=white) ![Dependencies: 0](https://img.shields.io/badge/dependencies-0-brightgreen)

**Keep an eye on dozens of client websites from one small config file. Get a message when a site goes down and another when it comes back, with the downtime. Nothing in between, so the alerts stay worth reading.**

```text
[2 site status changes: 2 down]
DOWN  Slow API
URL: https://httpbin.org/delay/1
Reason: Timed out after 500 ms
Failing since: 2026-12-17 14:45:52 GMT+5 (2 failed checks)

DOWN  Broken API
URL: https://httpbin.org/status/500
Reason: HTTP 500 (expected 200)
Failing since: 2026-12-17 14:45:52 GMT+5 (2 failed checks)

[RECOVERED: Slow API]
RECOVERED  Slow API
URL: https://httpbin.org/delay/1
Downtime: 36s (down since 2026-12-17 14:45:52 GMT+5)
Now: HTTP 200 in 1727 ms
```

Real alerts from the [public sample run](#public-sites): two sites go down, then one comes back.

## Features

- **Alerts on state changes only.** One `DOWN` message, one `RECOVERED` message with the downtime. A site that stays down for six hours does not send 360 messages. Optional reminders if you want them.
- **No false alarms from one slow request.** Failed checks are retried within the run, and a site is only marked down after N failed runs in a row.
- **More than "is it 200?"**: expected status codes or ranges, a `contains` keyword that must be on the page, and a `notContains` check that catches the "Error establishing a database connection" page your host serves with status 200.
- **Built for cron.** One run per minute. State lives in a JSON file between runs, and a lock file stops overlapping runs. A `--watch` loop is there if you would rather keep a process running.
- **Notifiers:** console, Telegram, Slack, Discord and any JSON webhook, several at once. If several sites change state in the same run, you get one digest message.
- **Daily summary**: `--summary` lists uptime % (24h / 7d / 30d), average response time and incidents per site. The history file is a rolling, size-bounded set of hourly buckets.
- **Scriptable**: `--json` output and documented exit codes.
- **Secrets stay out of logs.** Use `${ENV_VAR}` placeholders in the config. Bot tokens, webhook URLs and header values are redacted from every log line.
- **Zero dependencies.** It uses only what ships with Node.js 20+ (`fetch`, `node:test`).

---

## Contents

- [Features](#features)
- [Quick start](#quick-start)
- [Sample output](#sample-output)
- [How it works](#how-it-works)
- [Command line](#command-line)
- [Configuration reference](#configuration-reference)
- [Notifiers](#notifiers)
- [Examples](#examples)
- [Running it on a schedule](#running-it-on-a-schedule)
- [Files it writes](#files-it-writes)
- [Using it as a library](#using-it-as-a-library)
- [Troubleshooting](#troubleshooting)
- [FAQ](#faq)
- [Development](#development)
- [License](#license)

---

## Quick start

Requires **Node.js 20 or newer**.

```bash
# 1. Get the code (or install the command, see below)
git clone https://github.com/asimcreative/site-uptime-monitor.git
cd site-uptime-monitor

# 2. Create your config from the example and edit the site list
cp sites.example.json sites.json

# 3. Put secrets in the environment, not in the file
export TELEGRAM_BOT_TOKEN="123456789:AA..."
export TELEGRAM_CHAT_ID="-1001234567890"

# 4. Check the notifiers work, then run a check pass
node bin/monitor.js --config sites.json --test-notify
node bin/monitor.js --config sites.json
```

Output of a check pass (run 1 of the [public sample run](#public-sites)):

```text
UP        200  2407 ms  Example Domain        https://example.com/
UP        200  1020 ms  IANA                  https://www.iana.org/
UP        301  1082 ms  Bare domain redirect  https://iana.org/
UP        200  2385 ms  Portfolio             https://asimcreative.github.io/
FAIL 1/2    -   503 ms  Slow API              https://httpbin.org/delay/1      Timed out after 500 ms
FAIL 1/2  500   196 ms  Broken API            https://httpbin.org/status/500   HTTP 500 (expected 200)
6 sites: 4 up, 2 failing (checked in 5.4s)
```

`FAIL 1/2` means the check failed once. The site is reported `DOWN` only if the next run fails too, because the default `failureThreshold` is 2.

To get a `site-uptime-monitor` command instead of `node bin/monitor.js`, install it from npm:

```bash
npm install -g @asimcreative/site-uptime-monitor
site-uptime-monitor --config sites.json
# or run it once without installing
npx @asimcreative/site-uptime-monitor --config sites.json
```

The package name is scoped, `@asimcreative/site-uptime-monitor`; the command it installs is `site-uptime-monitor`.

## Sample output

### Public sites

The alerts at the top of this README, the check pass in [Quick start](#quick-start), and the JSON output, webhook payload and summary under [Examples](#examples) come from three runs one after another on a Windows machine on 2026-12-17, against public sites, with the console notifier and a generic webhook pointed at a local receiver. The defaults were used otherwise (`retries` 1, `failureThreshold` 2). Run 1 printed the table, run 2 used `--json`, and before run 3 the `timeoutMs` of "Slow API" was raised from 500 to 5000, standing in for a fix. The config:

```json
{
  "timezone": "Asia/Karachi",
  "sites": [
    { "name": "Example Domain", "url": "https://example.com/", "contains": "Example Domain" },
    { "name": "IANA", "url": "https://www.iana.org/" },
    { "name": "Bare domain redirect", "url": "https://iana.org/", "method": "HEAD", "followRedirects": false, "expectedStatus": 301 },
    { "name": "Portfolio", "url": "https://asimcreative.github.io/" },
    { "name": "Slow API", "url": "https://httpbin.org/delay/1", "timeoutMs": 500 },
    { "name": "Broken API", "url": "https://httpbin.org/status/500", "expectedStatus": 200 }
  ],
  "notifiers": [
    { "type": "console" },
    { "type": "webhook", "url": "http://127.0.0.1:8751/uptime" }
  ]
}
```

Run 3 (exit code `1`, Broken API is still down):

```text
[RECOVERED: Slow API]
RECOVERED  Slow API
URL: https://httpbin.org/delay/1
Downtime: 36s (down since 2026-12-17 14:45:52 GMT+5)
Now: HTTP 200 in 1727 ms

UP    200   840 ms  Example Domain        https://example.com/
UP    200   265 ms  IANA                  https://www.iana.org/
UP    301   655 ms  Bare domain redirect  https://iana.org/
UP    200   252 ms  Portfolio             https://asimcreative.github.io/
UP    200  1727 ms  Slow API              https://httpbin.org/delay/1
DOWN  500   207 ms  Broken API            https://httpbin.org/status/500   HTTP 500 (expected 200)
6 sites: 5 up, 1 down (checked in 3.8s)
```

### Local servers

Real output from three runs one after another on a Windows machine, against a local static server on port 8970 and a port with nothing listening (8971), using the console notifier and the default `failureThreshold` of 2. Between run 2 and run 3 a server was started on port 8971. The sites in the config were:

```json
"sites": [
  { "name": "Local shop", "url": "http://127.0.0.1:8970/", "contains": "Add to cart", "notContains": "Error establishing a database connection" },
  { "name": "Local API health", "url": "http://127.0.0.1:8970/health.json", "expectedStatus": 200, "contains": "\"status\":\"ok\"" },
  { "name": "Missing page", "url": "http://127.0.0.1:8970/old-page", "expectedStatus": 200 },
  { "name": "Stopped service", "url": "http://127.0.0.1:8971/" }
]
```

Run 1 (exit code `0`, both failures are below the threshold):

```text
UP        200  89 ms  Local shop        http://127.0.0.1:8970/
UP        200  41 ms  Local API health  http://127.0.0.1:8970/health.json
FAIL 1/2  404   4 ms  Missing page      http://127.0.0.1:8970/old-page     HTTP 404 (expected 200)
FAIL 1/2    -   2 ms  Stopped service   http://127.0.0.1:8971/             Connection refused (ECONNREFUSED)
4 sites: 2 up, 2 failing (checked in 0.6s)
```

Run 2 (exit code `1`, one digest alert for both sites):

```text
[2 site status changes: 2 down]
DOWN  Missing page
URL: http://127.0.0.1:8970/old-page
Reason: HTTP 404 (expected 200)
Failing since: 2026-12-17 12:05:57 GMT+5 (2 failed checks)

DOWN  Stopped service
URL: http://127.0.0.1:8971/
Reason: Connection refused (ECONNREFUSED)
Failing since: 2026-12-17 12:05:57 GMT+5 (2 failed checks)

UP    200  92 ms  Local shop        http://127.0.0.1:8970/
UP    200  51 ms  Local API health  http://127.0.0.1:8970/health.json
DOWN  404   7 ms  Missing page      http://127.0.0.1:8970/old-page     HTTP 404 (expected 200)
DOWN    -   3 ms  Stopped service   http://127.0.0.1:8971/             Connection refused (ECONNREFUSED)
4 sites: 2 up, 2 down (checked in 0.6s)
```

Run 3, after the service on port 8971 was started (exit code `1`, one site is still down):

```text
[RECOVERED: Stopped service]
RECOVERED  Stopped service
URL: http://127.0.0.1:8971/
Downtime: 6s (down since 2026-12-17 12:05:57 GMT+5)
Now: HTTP 200 in 32 ms

UP    200  75 ms  Local shop        http://127.0.0.1:8970/
UP    200  32 ms  Local API health  http://127.0.0.1:8970/health.json
DOWN  404   5 ms  Missing page      http://127.0.0.1:8970/old-page     HTTP 404 (expected 200)
UP    200  32 ms  Stopped service   http://127.0.0.1:8971/
4 sites: 3 up, 1 down (checked in 0.6s)
```

Then `--summary` on the history of those three runs:

```text
Uptime summary: 3/4 sites up

Site              Now      24h      7d     30d  Avg 24h  Incidents 24h
Local shop        UP      100%    100%    100%    85 ms              0
Local API health  UP      100%    100%    100%    41 ms              0
Missing page      DOWN   0.00%   0.00%   0.00%        -              1
Stopped service   UP    33.33%  33.33%  33.33%    32 ms              1

Overall 24h uptime: 58.33%
Currently DOWN: Missing page (HTTP 404 (expected 200))
Downtime in last 24h: Missing page 6s, Stopped service 6s
Report time: 2026-12-17 12:06:03 GMT+5
```

## How it works

Each site moves through a small state machine. Only the rows marked "alert" send a notification:

```text
 UNKNOWN --(first ok run)----------------------> UP         no alert
 UP / UNKNOWN --(failureThreshold failed runs)-> DOWN       alert: DOWN
 DOWN --(still failing)------------------------> DOWN       silent (or STILL DOWN reminder)
 DOWN --(first ok run)-------------------------> UP         alert: RECOVERED + downtime
```

- A **check** is one HTTP request. A check fails on a network error, a timeout, an unexpected status code, or a failed `contains`/`notContains` test.
- Within one **run**, a failed check is retried `retries` times, waiting `retryDelayMs` in between. The run counts as failed only if every attempt fails.
- After `failureThreshold` failed runs in a row the site becomes `DOWN` and you get one alert. Downtime is measured from the **first** failed run, not from when the alert went out.
- The first successful run after that sends `RECOVERED` with the total downtime.
- With `remindEveryMinutes` set, a site that stays down sends a `STILL DOWN` reminder at that interval.

If notifications fail (for example Telegram is unreachable), each one is retried once and the error is logged. State is saved after the notification attempt, so if the process is killed in between, the alert is sent again on the next run instead of being lost.

## Command line

```text
site-uptime-monitor [--config sites.json] [options]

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
```

### Exit codes

| Code | Meaning |
| ---- | ------- |
| `0`  | Every site is up. A site that has failed fewer than `failureThreshold` times in a row still counts as up. |
| `1`  | At least one site is `DOWN` (confirmed, i.e. past its failure threshold). |
| `2`  | Config, usage or runtime error, a notifier failed during `--test-notify` or `--summary --notify`, or the run was skipped because another run holds the lock. |

So you can chain it in shell scripts:

```bash
site-uptime-monitor --config sites.json --quiet || echo "something is down"
```

## Configuration reference

The config is a JSON file. Relative paths in it are resolved against the directory of the config file, not the current directory. Any string can contain `${VAR}` placeholders, which are filled in from the environment. If a referenced variable is missing, that is a config error.

All validation problems are reported together, with their location. For example, a config whose third site has `"expectedStatus": "ok"` and whose Telegram notifier uses `${TELEGRAM_BOT_TOKEN}` and `${TELEGRAM_CHAT_ID}` while neither variable is set (exit code `2`):

```text
error: Invalid configuration in C:\monitor\sites.json:
  - config.notifiers[1].botToken: environment variable TELEGRAM_BOT_TOKEN is not set
  - config.notifiers[1].chatId: environment variable TELEGRAM_CHAT_ID is not set
  - sites[2] (Broken API).expectedStatus: invalid status spec "ok" (use 200, "200-399" or "2xx")
```

### Top level

| Key | Type | Default | Description |
| --- | ---- | ------- | ----------- |
| `sites` | array | **required** | Sites to check. Each entry is a site object or just a URL string. |
| `notifiers` | array | `[{"type":"console"}]` | Where alerts go. See [Notifiers](#notifiers). Use `[]` for none. |
| `defaults` | object | `{}` | Default values for every site option below. |
| `concurrency` | integer | `5` | Maximum number of sites checked at the same time (1-100). |
| `timezone` | string | `"UTC"` | IANA time zone for times in messages, e.g. `"Asia/Karachi"`. |
| `stateFile` | string | `.uptime-state.json` | Current state per site. |
| `historyFile` | string | `.uptime-history.json` | Rolling history used by `--summary`. |
| `historyDays` | integer | `30` | How many days of history to keep (1-366). |
| `userAgent` | string | `site-uptime-monitor/<version> (+repo URL)` | User-Agent header sent with checks. |

### Site options

These can go on each site, or in `defaults` to apply them to every site.

| Key | Type | Default | Description |
| --- | ---- | ------- | ----------- |
| `url` | string | **required** | `http://` or `https://` URL. `https://user:pass@host/` becomes a Basic auth header; the user name and password are left out of the URL shown in alerts, the console, `--json` and the history file. |
| `name` | string | the URL | Display name. It also identifies the site in the state file, so names must be unique. |
| `method` | string | `"GET"` | `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` or `OPTIONS`. |
| `headers` | object | `{}` | Extra request headers. Merged with `defaults.headers`; a header set here replaces the default or built-in one, also when the letter case differs. |
| `body` | string | none | Request body for `POST`/`PUT`/`PATCH`/`DELETE`. |
| `expectedStatus` | number, string or array | `"200-399"` | Accepted status codes: `200`, `"200-399"`, `"2xx"` or a mix, e.g. `[200, "3xx"]`. |
| `contains` | string | none | Text that must appear in the response body. Case-sensitive. The first 2 MB are searched. |
| `notContains` | string | none | Text that must **not** appear in the response body. |
| `followRedirects` | boolean | `true` | Set to `false` to check the redirect response itself, e.g. `expectedStatus: 301`. |
| `timeoutMs` | integer | `10000` | Time allowed per attempt, including reading the body (100-300000). |
| `retries` | integer | `1` | Extra attempts within one run before the run counts as failed (0-10). |
| `retryDelayMs` | integer | `2000` | Pause between attempts (0-60000). |
| `failureThreshold` | integer | `2` | Failed runs in a row before the site is marked `DOWN` (1-100). |
| `remindEveryMinutes` | integer | `0` | Send a `STILL DOWN` reminder at this interval. `0` turns reminders off. |

> **Picking values for cron every minute:** `retries: 1` with `failureThreshold: 2` means a site must fail 4 requests over about 2 minutes before you are alerted. Use `failureThreshold: 1` for sites where every minute counts, and `3` or more for flaky shared hosting.

## Notifiers

You can list as many notifiers as you like. Every notifier also accepts `timeoutMs` (default `10000`).

| `type` | Required keys | Optional keys | What is sent |
| ------ | ------------- | ------------- | ------------ |
| `console` | none | none | Prints alerts to stdout (stderr when `--json` is used). |
| `telegram` | `botToken`, `chatId` | `apiBase`, `messageThreadId`, `disableNotification` | Bot API `sendMessage` with `parse_mode: "HTML"`. |
| `slack` | `webhookUrl` | none | Incoming webhook, JSON `{ "text": ... }`. |
| `discord` | `webhookUrl` | `username` | Webhook, JSON `{ "content": ... }` with mentions disabled, trimmed to 2000 characters. |
| `webhook` | `url` | `headers` | Generic JSON POST, see the payload below. |

### Telegram

1. Talk to [@BotFather](https://t.me/BotFather), send `/newbot`, and copy the token (`123456789:AA...`).
2. Add the bot to your group or channel, or send it a direct message.
3. Open `https://api.telegram.org/bot<token>/getUpdates` in a browser and copy `chat.id` from the response. Group IDs start with `-100`.
4. Set it up and test:

```json
{ "type": "telegram", "botToken": "${TELEGRAM_BOT_TOKEN}", "chatId": "${TELEGRAM_CHAT_ID}" }
```

```bash
node bin/monitor.js --config sites.json --test-notify
```

For forum-style groups, `messageThreadId` posts into a specific topic. `apiBase` lets you point at a self-hosted Bot API server.

### Slack

Create an app with **Incoming Webhooks** enabled, add a webhook to a channel, and use its URL:

```json
{ "type": "slack", "webhookUrl": "${SLACK_WEBHOOK_URL}" }
```

### Discord

In the channel settings, open **Integrations > Webhooks > New Webhook** and copy the URL:

```json
{ "type": "discord", "webhookUrl": "${DISCORD_WEBHOOK_URL}", "username": "Uptime" }
```

### Generic webhook

```json
{ "type": "webhook", "url": "https://hooks.example.com/uptime", "headers": { "X-Api-Key": "${HOOK_API_KEY}" } }
```

Every message is a `POST` with `Content-Type: application/json`. This is the alert from run 2 of the [public sample run](#public-sites), pretty-printed:

```json
{
  "source": "site-uptime-monitor",
  "kind": "alert",
  "title": "2 site status changes: 2 down",
  "text": "DOWN  Slow API\nURL: https://httpbin.org/delay/1\nReason: Timed out after 500 ms\nFailing since: 2026-12-17 14:45:52 GMT+5 (2 failed checks)\n\nDOWN  Broken API\nURL: https://httpbin.org/status/500\nReason: HTTP 500 (expected 200)\nFailing since: 2026-12-17 14:45:52 GMT+5 (2 failed checks)",
  "data": {
    "events": [
      {
        "site": {
          "name": "Slow API",
          "url": "https://httpbin.org/delay/1"
        },
        "at": "2026-12-17T09:46:08.546Z",
        "type": "down",
        "downSince": "2026-12-17T09:45:52.007Z",
        "error": "Timed out after 500 ms",
        "statusCode": null,
        "consecutiveFailures": 2
      },
      {
        "site": {
          "name": "Broken API",
          "url": "https://httpbin.org/status/500"
        },
        "at": "2026-12-17T09:46:08.546Z",
        "type": "down",
        "downSince": "2026-12-17T09:45:52.007Z",
        "error": "HTTP 500 (expected 200)",
        "statusCode": 500,
        "consecutiveFailures": 2
      }
    ]
  },
  "sentAt": "2026-12-17T09:46:08.969Z"
}
```

`kind` is `alert`, `summary` (in that case `data` is the summary object from `--summary --json`) or `test`. Event `type` is `down`, `recovered` (with `downtimeMs`, `statusCode`, `responseTime` and `previousError`) or `reminder`. Any response other than 2xx counts as a failed delivery.

## Examples

### WordPress / WooCommerce site

A homepage can return 200 and still be broken. Checking for content catches that:

```json
{
  "name": "Client shop",
  "url": "https://shop.example.com/",
  "contains": "Add to cart",
  "notContains": "Error establishing a database connection"
}
```

### JSON health endpoint with a token

```json
{
  "name": "API",
  "url": "https://api.example.com/health",
  "expectedStatus": 200,
  "contains": "\"status\":\"ok\"",
  "headers": { "Authorization": "Bearer ${API_HEALTH_TOKEN}" }
}
```

### Make sure an old domain still redirects

```json
{ "name": "Old domain", "url": "http://old.example.com/", "method": "HEAD", "followRedirects": false, "expectedStatus": [301, 308] }
```

### Lots of sites, same settings

```json
{
  "defaults": { "failureThreshold": 3, "timeoutMs": 15000 },
  "sites": [
    "https://client-one.example",
    "https://client-two.example",
    "https://client-three.example"
  ]
}
```

### JSON output for scripts

```bash
node bin/monitor.js --config sites.json --json
node bin/monitor.js --config sites.json --json | jq '.sites[] | select(.ok | not) | .name'   # names of failing sites
```

Output of run 2 of the [public sample run](#public-sites). The four sites that were up are left out of `sites` here; everything else is as printed:

```json
{
  "timestamp": "2026-12-17T09:46:08.546Z",
  "durationMs": 5513,
  "totals": {
    "sites": 6,
    "up": 4,
    "failing": 0,
    "down": 2
  },
  "sites": [
    {
      "name": "Slow API",
      "url": "https://httpbin.org/delay/1",
      "ok": false,
      "status": "DOWN",
      "label": "DOWN",
      "statusCode": null,
      "responseTime": 655,
      "error": "Timed out after 500 ms",
      "attempts": 2,
      "consecutiveFailures": 2,
      "downSince": "2026-12-17T09:45:52.007Z",
      "event": "down"
    },
    {
      "name": "Broken API",
      "url": "https://httpbin.org/status/500",
      "ok": false,
      "status": "DOWN",
      "label": "DOWN",
      "statusCode": 500,
      "responseTime": 341,
      "error": "HTTP 500 (expected 200)",
      "attempts": 2,
      "consecutiveFailures": 2,
      "downSince": "2026-12-17T09:45:52.007Z",
      "event": "down"
    }
  ],
  "events": [
    {
      "site": {
        "name": "Slow API",
        "url": "https://httpbin.org/delay/1"
      },
      "at": "2026-12-17T09:46:08.546Z",
      "type": "down",
      "downSince": "2026-12-17T09:45:52.007Z",
      "error": "Timed out after 500 ms",
      "statusCode": null,
      "consecutiveFailures": 2
    },
    {
      "site": {
        "name": "Broken API",
        "url": "https://httpbin.org/status/500"
      },
      "at": "2026-12-17T09:46:08.546Z",
      "type": "down",
      "downSince": "2026-12-17T09:45:52.007Z",
      "error": "HTTP 500 (expected 200)",
      "statusCode": 500,
      "consecutiveFailures": 2
    }
  ],
  "notifications": {
    "sent": [
      "console",
      "webhook"
    ],
    "failed": []
  }
}
```

### Daily summary

```bash
node bin/monitor.js --config sites.json --summary            # print it
node bin/monitor.js --config sites.json --summary --notify   # and send it
node bin/monitor.js --config sites.json --summary --json     # raw numbers
```

Output after the three runs of the [public sample run](#public-sites). The history only covers a few minutes, so 24h, 7d and 30d show the same numbers:

```text
Uptime summary: 5/6 sites up

Site                  Now      24h      7d     30d  Avg 24h  Incidents 24h
Example Domain        UP      100%    100%    100%  1865 ms              0
IANA                  UP      100%    100%    100%   771 ms              0
Bare domain redirect  UP      100%    100%    100%  1022 ms              0
Portfolio             UP      100%    100%    100%  1116 ms              0
Slow API              UP    33.33%  33.33%  33.33%  1727 ms              1
Broken API            DOWN   0.00%   0.00%   0.00%        -              1

Overall 24h uptime: 72.22%
Currently DOWN: Broken API (HTTP 500 (expected 200))
Downtime in last 24h: Slow API 36s, Broken API 50s
Report time: 2026-12-17 14:46:42 GMT+5
```

Uptime is the share of successful runs. It is calculated from whole hourly buckets, so "24h" means the current hour plus the previous 23. Percentages are rounded down, so a site that missed checks never shows `100%`.

## Running it on a schedule

### cron (Linux, macOS, most VPS and cPanel servers)

```cron
# Secrets can be defined at the top of the crontab
TELEGRAM_BOT_TOKEN=123456789:AA...
TELEGRAM_CHAT_ID=-1001234567890

# Check every minute
* * * * * cd /opt/site-uptime-monitor && /usr/bin/node bin/monitor.js --config sites.json --quiet >> monitor.log 2>&1

# Daily summary at 09:00
0 9 * * * cd /opt/site-uptime-monitor && /usr/bin/node bin/monitor.js --config sites.json --summary --notify >> monitor.log 2>&1
```

Use the full path to `node` (`which node`), because cron runs with a minimal `PATH`. If you use nvm, that path looks like `/home/you/.nvm/versions/node/v22.x/bin/node`. On cPanel, add the same commands under **Cron Jobs**.

### Windows Task Scheduler

Create a small wrapper, for example `C:\monitor\run-monitor.cmd`:

```bat
@echo off
set TELEGRAM_BOT_TOKEN=123456789:AA...
set TELEGRAM_CHAT_ID=-1001234567890
cd /d C:\monitor\site-uptime-monitor
"C:\Program Files\nodejs\node.exe" bin\monitor.js --config sites.json --quiet >> monitor.log 2>&1
```

Then register it to run every minute. In an elevated Command Prompt:

```bat
schtasks /Create /TN "Site uptime monitor" /SC MINUTE /MO 1 /TR "C:\monitor\run-monitor.cmd" /RU SYSTEM
```

Add a second task with `/SC DAILY /ST 09:00` that runs the wrapper with `--summary --notify` for the daily report. Keep the `.cmd` file somewhere only administrators can read, because it contains your token.

### pm2 (long-running process)

```bash
# Check every 60 seconds in a single long-lived process
pm2 start bin/monitor.js --name uptime -- --config sites.json --watch 60 --quiet

# Daily summary at 09:00 (pm2 starts it on schedule, then it exits)
pm2 start bin/monitor.js --name uptime-summary --cron-restart "0 9 * * *" --no-autorestart -- --config sites.json --summary --notify

pm2 save
```

pm2 passes your shell environment to the process when you run `pm2 start`, so export the secrets first, or put them in an ecosystem file.

**Don't run cron and `--watch` with the same state file at the same time.** Pick one. If they do overlap, the lock file makes one of them skip its run (exit code 2), so nothing gets corrupted.

## Files it writes

| File | Contents | Size |
| ---- | -------- | ---- |
| `.uptime-state.json` | Current status, failure streak and last result for each site. | About 400 bytes per site. |
| `.uptime-history.json` | Hourly buckets `[checks, up, totalMs, timedChecks]` plus the last 100 incidents per site. | Bounded: at most `24 x historyDays` buckets per site (about 25 KB per site for 30 days). |
| `.uptime-state.json.lock` | Exists only while a run is in progress. Locks older than 10 minutes are treated as stale. | Tiny. |

The files are written atomically (temp file plus rename). A corrupt state or history file is reported as a warning and started fresh, so monitoring keeps running. Sites removed from the config are also removed from both files.

## Using it as a library

```js
import { validateConfig, runChecks, createNotifier } from '@asimcreative/site-uptime-monitor';

const config = validateConfig({ sites: ['https://example.com'], notifiers: [] });
const result = await runChecks(config, {
  notifiers: [{ name: 'mine', send: async (msg) => console.log(msg.title) }],
});
console.log(result.totals);
```

## Troubleshooting

**"another run is still in progress"**: the previous run is still going. This is likely when many sites time out with retries, since one run can then take longer than a minute. Raise `concurrency`, lower `timeoutMs` or `retries`, or schedule less often. A lock left behind by a crashed run is taken over automatically after 10 minutes.

**`fetch failed: bad port`**: Node's `fetch` refuses some ports that browsers also block, such as 25 and 6000. Check the service on a web port instead.

**`TLS certificate is self-signed` / `missing intermediate certificate`**: the site's certificate chain is broken, and browsers will complain too. Fix the certificate (AutoSSL / Let's Encrypt) rather than the monitor. [ssl-expiry-checker](https://github.com/asimcreative/ssl-expiry-checker) warns you before certificates expire.

**`Timed out after 10000 ms` but the site loads fine in the browser**: some firewalls (Cloudflare bot fight mode, Wordfence, Imunify360) slow down or block unknown clients. Allow-list the monitor's IP, or set a custom `userAgent`.

**Keyword not found, but the text is on the page**: `contains` is case-sensitive and matches the raw HTML, so `&amp;` and markup between words count. Content added later by JavaScript is not in the HTML that was fetched.

**No Telegram messages**: run `--test-notify`. `HTTP 401: Unauthorized` means the token is wrong. `HTTP 400: Bad Request: chat not found` means the bot has not been added to that chat, or the chat ID is missing the `-100` prefix. Make sure the environment variables are set in the environment cron or Task Scheduler runs with, not only in your shell.

**I changed a site's name**: the name is the key in the state file, so the renamed site starts fresh as `UNKNOWN`.

**Starting over**: delete `.uptime-state.json` and `.uptime-history.json`.

## FAQ

### Is Site Uptime Monitor free?

Yes. It is open source under the MIT licence, has zero npm dependencies and only needs Node.js 20 or newer. You host it yourself, so there are no per-site limits or subscriptions.

### Which alert channels does it support?

Console, Telegram, Slack, Discord and any JSON webhook, several at once. When several sites change state in the same run you get one digest message.

### How does it avoid false alarms?

A failed check is retried within the run, and a site is only marked `DOWN` after `failureThreshold` failed runs in a row (2 by default). You then get one `DOWN` alert and one `RECOVERED` alert with the downtime, not a message every minute.

### Can it detect a WordPress database error page that returns HTTP 200?

Yes. Use `contains` for text that must be on the page (for example "Add to cart") and `notContains` for text that must not be there (for example "Error establishing a database connection").

### How do I run it every minute?

Add a cron job that runs it once per minute, which works on most VPS and cPanel servers, use Windows Task Scheduler, or keep one process running with `--watch` (for example under pm2). A lock file stops overlapping runs. See [Running it on a schedule](#running-it-on-a-schedule).

### Can it report uptime percentages?

Yes. `--summary` prints uptime for 24 hours, 7 days and 30 days, average response time and incidents per site from the history file, and `--summary --notify` sends that report to your notifiers.

## Development

```bash
npm test          # node --test, no install step needed
```

The tests run against local HTTP servers started on random ports. They never touch the internet.

## License

[MIT](LICENSE) © 2026 Muhammad Asim Saleem. Built in Karachi by [Muhammad Asim Saleem](https://www.asimsaleem.dev).
