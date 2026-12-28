<div align="center">

# appmetrics-dash-hapi

**A live dashboard of your Node.js process, served by the Hapi server you already have.**<br/>
One `await monitor({ server })`, and CPU, memory, heap, event loop and HTTP charts update every 2 seconds.

[![npm version](https://img.shields.io/npm/v/appmetrics-dash-hapi.svg?style=flat-square)](https://www.npmjs.com/package/appmetrics-dash-hapi)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue?style=flat-square)](LICENSE)

<img src=".github/assets/screenshots/home.png" alt="Dashboard of the Shop API example: CPU, memory, heap and event loop on the left, HTTP response times and throughput on the right" width="860" />

</div>

A [Hapi](https://hapi.dev) adapter for [`appmetrics-dash`](https://github.com/RuntimeTools/appmetrics-dash). It adds the dashboard page as a route, opens a Socket.IO channel on the same port and streams the metrics to the browser.

> [!WARNING]
> The dashboard has no login. Whoever reaches the route sees the metrics, so keep it on an internal address or behind your own authentication. See [Security behavior](#security-behavior).

> [!NOTE]
> Since this branch targets Hapi 17 and later, `monitor()` is asynchronous: it returns a Promise that resolves once the dashboard route is registered. Await it before `server.start()`. See [Compatibility](#compatibility).

## See it with traffic

`example/shop.js` is a small shop API that sends requests to itself. The two screenshots on this page come from it.

```sh
git clone https://github.com/juninmd/appmetrics-dash-hapi.git
cd appmetrics-dash-hapi
pnpm install
node example/shop.js      # PORT=8080 to change the port
```

```text
appmetrics-dash-hapi: native appmetrics addon not available, using Node.js built-in metrics
Dashboard: http://127.0.0.1:3000/appmetrics-dash/
```

The **Summary** tab lists hits, average and longest time per URL:

<img src=".github/assets/screenshots/summary.png" alt="Summary tab: hits, average and longest response time of each shop route, next to the environment and the average CPU use" width="860" />

## How it works

```mermaid
flowchart LR
    App["Your Hapi server"] -->|"monitor({ server })"| Index["index.js"]
    Index --> Route["GET /appmetrics-dash/<br/>page of appmetrics-dash"]
    Index --> Socket["Socket.IO on the same port"]
    Native["appmetrics addon"] -->|when it loads| Index
    Builtin["lib/node-metrics.js"] -->|otherwise| Index
    Socket -->|every 2 seconds| Browser["Browser"]
    Route --> Browser
```

## Install

```sh
npm install appmetrics-dash-hapi
```

The npm registry serves version `1.0.5`, which targets `hapi@16.0.0` and `inert@4.2.1`. It is not the same code as this branch, which works with `@hapi/hapi` 21 and Hapi 18. See [Compatibility](#compatibility).

## Usage

```js
const Hapi = require('@hapi/hapi');
const { monitor } = require('appmetrics-dash-hapi');

const server = Hapi.server({ port: 3000 });

server.route({
  method: 'GET',
  path: '/',
  handler: () => 'ok'
});

(async () => {
  await monitor({ server });
  await server.start();
  console.log(`Dashboard: ${server.info.uri}/appmetrics-dash/`);
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
```

The bundled `example/app.js` uses the same async setup: it registers `monitor()`, starts the server on port 3000, and serves `GET /batata` plus the dashboard at `/appmetrics-dash/`. Run it with `node example/app.js` after `pnpm install`; the native addon is not needed (see [Where the metrics come from](#where-the-metrics-come-from)).

## Compatibility

| Declared | Value |
|---|---|
| Hapi of the application | `@hapi/hapi` 21 (recommended) or `hapi@18.1.0` |
| Static file plugin | `inert@5.1.3` (exact pin) |
| Node.js | `engines: { "node": ">=20" }` (nyc@18 requires 20 or newer) |
| Node.js used in CI | 20 and 22 (test matrix); `NODE_VERSION`, `.node-version` and `validate.yml` are 22 |

The application creates the server and passes it to `monitor()`, so it chooses the Hapi version. Use `@hapi/hapi`: the old `hapi` package is deprecated, and on Node.js 22 and 24 `hapi@18.1.0` never answers a request to a path without a route, so the client waits until it times out. The dashboard itself works on both.

Hapi 17+ changes the adapter relies on, now applied:

1. **Registration returns a Promise.** `monitor()` calls `server.register(Inert)` and returns the Promise. Hapi 18 rejects a callback passed as the second argument, so the old `register(plugin, callback)` form threw before any route was added.
2. **The response hook uses the toolkit.** `addSecurityHeaders()` registers `server.ext('onPreResponse', (request, h) => h.continue)`. Since Hapi 17 the second argument is `h`, not `reply`.

Behavior change for callers: `monitor()` now returns a Promise, and the dashboard route exists only after it resolves. Callers that start the server must await it.

The mock-based suites pass mock servers, so they cannot catch Hapi-version drift. `test/integration/hapi.test.js` runs the adapter against real `@hapi/hapi` 21 and `hapi` 18 servers with a stubbed `appmetrics`, and it is the check to watch for regressions.

The published `1.0.5` tarball is a different file: it pins `hapi@16.0.0`, `inert@4.2.1` and `appmetrics-dash@^3.4.0`, and uses callback-style calls. Treat the repository and the npm package as separate artifacts.

## Where the metrics come from

The adapter uses the native `appmetrics` addon when it loads. Its last release does not compile with the `node-gyp` that comes with Node.js 20 and 22, so when it is missing the adapter falls back to what Node.js itself reports (`lib/node-metrics.js`) and says so once on `stderr`:

| | Native `appmetrics` | Built-in fallback |
|---|---|---|
| CPU, memory, heap (GC), event loop | yes | yes |
| HTTP and HTTPS, inbound and outbound | yes | yes, without query strings; outbound covers `http`/`https`, not `fetch` |
| Database probes (MongoDB, Redis, MySQL, ...) | yes | no |
| Profiling, heap dump, node report | yes | no |

npm aborts the whole install when the addon fails to compile. Skip the build with `npm install --ignore-scripts`; pnpm 10 already skips it unless you approve it.

## Options

| Option | Required | Default | Meaning |
|---|---|---|---|
| `server` | yes | — | Hapi server instance. Needs `register`, `route`, `ext` and `listener`. |
| `url` | no | `/appmetrics-dash/{param*}` | Route path for the dashboard. Sanitized: `..` or characters outside `A-Z a-z 0-9 - _ . / { } * @ : ~` fall back to the default. |
| `title` | no | `Application Metrics for Node.js` | Title sent to the dashboard over the socket. |
| `docs` | no | `https://developer.ibm.com/node/application-metrics-node-js/` | Documentation link sent to the dashboard. |
| `socketIo` | no | `require('socket.io')` | Factory called as `socketIo(server.listener, { path, cors })`; the page looks for Socket.IO at `path`; inject a compatible implementation in tests or when you already own the Socket.IO server. |
| `appmetrics` | no | `require('appmetrics')` | Module with `monitor()` and `writeSnapshot()`; useful for stubbing the native addon. |

`monitor()` returns a Promise that resolves once the dashboard route is registered. It throws synchronously when the options object or `server` is missing:

```text
A valid options object with a server property is required
```

An application that already registered `inert` needs no change: the plugin is registered once per server. If registering it fails for another reason, the error is printed with `console.log` and the Promise resolves without a dashboard route.

If the dashboard itself fails to start, the Promise also resolves, so your application keeps running, and the reason goes to `stderr`:

```text
appmetrics-dash-hapi: dashboard not started: Cannot find module './appmetrics'
```

The usual cause is the native `appmetrics` addon not being built for the current Node.js version. Set `DEBUG=appmetrics-dash` for the full stack.

## What it serves

- **Dashboard route.** A single `GET` route (default `/appmetrics-dash/{param*}`) using inert's directory handler pointed at `public/` inside the installed `appmetrics-dash` package. Directory listing is disabled, so only real asset paths are served. The dashboard is `index.html` plus its JS/CSS assets.
- **Socket.IO.** Attached to `server.listener` at `<dashboard>/socket.io`, so it does not collide with a Socket.IO of your own.
- **Static data on connect.** The socket receives the title/docs pair, the current profiling status, and a filtered environment summary (command line, hostname, OS architecture, number of processors).
- **Live metrics every 2000 ms.** CPU (with running means), memory, event loop, GC duration and max heap, aggregate HTTP/HTTPS inbound and outbound timings, per-URL average/longest response times, and probe events for MongoDB, Express, Socket.IO, Redis, MySQL, Postgres, Riak and Leveldown.
- **Controls.** The dashboard can toggle profiling, request a Node report (when `appmetrics` exposes `getNodeReport()`) and write a heap snapshot through `appmetrics.writeSnapshot()`; the reported location is built from `process.cwd()` and the filename returned by appmetrics.

## Security behavior

The adapter adds its own guards on top of whatever your Hapi server already does:

- **Response headers.** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY` and `X-XSS-Protection: 1; mode=block` are added on both normal responses and Boom errors — via the `onPreResponse` hook described in [Compatibility](#compatibility).
- **Socket connection limit.** 20 connections per client IP per 60-second window; above that the socket receives an error and is disconnected. The map is cleaned up on the same interval with `unref()`.
- **Event allowlist.** Incoming socket events are limited to `connected`, `enableprofiling`, `disableprofiling`, `nodereport` and `heapdump`; anything else is dropped before reaching a handler.
- **Route path sanitization.** `sanitizeUrlPath()` rejects traversal sequences and unsafe characters by falling back to the default path.

There is **no authentication and no authorization** on the dashboard or the socket. Anyone who can reach the route can read process metrics, toggle profiling and request heap dumps. Put it behind your auth proxy or bind it to an internal interface; do not expose it on a public listener.

The module also exports helpers: `sanitizeUrlPath`, `socketPath`, `sanitizeError`, `isRateLimited`, `ALLOWED_SOCKET_EVENTS`, `CONNECTION_RATE_LIMIT`, `CONNECTION_WINDOW_MS`, `buildCorsOptions` and `getSecurityHeaders`. `buildCorsOptions()` normalizes a Socket.IO `cors` option (including rejecting a wildcard origin with credentials); the adapter itself does not attach CORS middleware to your Hapi routes.

## Development

```sh
pnpm install
pnpm lint             # eslint index.js test/
pnpm format:check     # prettier --check '**/*.js' '**/*.json' '**/*.md'
pnpm test             # pretest = lint, then mocha 'test/**/*.test.js' --timeout 10000
pnpm test:coverage    # nyc with 80% branch/line/function/statement gate on index.js
pnpm build            # no-op: echo 'No build step required'
```

CI installs with `pnpm` (the repository commits `pnpm-lock.yaml` and declares `packageManager: pnpm@10.34.5`). The coverage gate applies to `index.js` only (`test/`, `example/` and `coverage/` are excluded). `pnpm format:check` currently fails on pre-existing files, so CI reports it without blocking.

## Tests and CI

| Workflow | Trigger | What it does |
|---|---|---|
| `ci.yml` | push on `master`/`develop`, PR on `master` | Lint, non-blocking Prettier check and `pnpm audit`; tests with coverage gate on Node 20/22 with Codecov; Snyk scan (blocks on critical findings, skipped without a token); `pnpm build` plus artifact upload; `npm publish` only on a push to a `main` branch (never reached on `master`, so nothing is published automatically) |
| `validate.yml` | PR, push on `master` | Shared validation from `juninmd/base-actions` with `node-version: '22'` |
| `codeql.yml` | push on `master`/`develop`, PR on `master` | CodeQL for JavaScript |
| `sast.yml` | push on `main`/`master`, manual | Shared SAST with `fail-semgrep: false` |
| `security.yml` | push on `master`, manual | Shared security scan |
| `comments-scan.yml` | issues, PRs, reviews, comments, manual | Shared scan for secrets in issues, PRs and comments |

The `deploy` job in `ci.yml` is guarded by `github.ref == 'refs/heads/main'`; the default branch is `master`, so publishing stays manual.

## Limitations

- **`@hapi/hapi` 21 and Hapi 18 only.** Other versions are not tested. The adapter depends on `server.listener`, which both expose.
- **No auth layer.** Metrics, profiling and heap dumps are available to anyone who reaches the route.
- **Live only.** No history, retention or persistence; buffers live in process memory and are reset on restart.
- **Module-level state.** `io`, the latest events, aggregation buffers, the rate-limit map and the profiling flag are module variables, so two `monitor()` calls in one process share aggregation state.
- **Bounded per-URL tracking.** Per-URL timing data (`httpURLData`) keeps at most `MAX_TRACKED_URLS` (500) distinct URLs and evicts the least-hit entry first. The map is not reset between emit intervals, so `http-urls` reports cumulative stats since process start or entry eviction. Probe aggregates reset after each 2-second emit; CPU and GC summary totals accumulate for the process lifetime.
- **Native dependency.** `appmetrics` is a native addon that no longer builds out of the box; without it the dashboard runs on the built-in metrics.
- **Node coverage.** `engines` declares `>=20`; CI tests Node 20 and 22, and `.node-version` pins local development to Node 22. Node 24 is not in the matrix.

## Links

- [Repository](https://github.com/juninmd/appmetrics-dash-hapi)
- [Issues](https://github.com/juninmd/appmetrics-dash-hapi/issues)
- [appmetrics-dash upstream](https://github.com/RuntimeTools/appmetrics-dash)

## License

[Apache-2.0](LICENSE), as declared in `package.json`. The dashboard page comes from `appmetrics-dash`, Copyright IBM Corp., also Apache-2.0. The npm metadata of the published `1.0.5` says ISC instead.
