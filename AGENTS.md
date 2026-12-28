# AGENTS.md

`appmetrics-dash-hapi` serves the `appmetrics-dash` page from a Hapi server and streams process metrics to it over Socket.IO. It is a library: `index.js` is the only entry point, and `monitor()` is the public API.

## Commands

pnpm only (`packageManager` pins the version, `pnpm-lock.yaml` is the lockfile). Node 22 locally, 20 and 22 in CI.

```bash
pnpm install                 # the native appmetrics addon is not built, and is not needed
pnpm lint                    # ESLint; warnings are old, errors fail
pnpm test                    # lint, then every Mocha suite
pnpm test:coverage           # same suites with nyc; below 80% fails
node example/shop.js         # dashboard with traffic at http://127.0.0.1:3000/appmetrics-dash/
```

`pnpm format:check` fails on files that were never formatted. CI reports it without blocking; do not reformat the repository inside another change.

## Where things are

- `index.js`: route, socket, aggregation and security helpers.
- `lib/node-metrics.js`: metrics from Node.js itself, used when the native addon does not load.
- `example/app.js`: smallest integration. `example/shop.js`: demo behind the README screenshots.
- `test/unit/`, `test/index.test.js`, `test/security.test.js`: suites with mocks.
- `test/integration/`: real `@hapi/hapi` 21 and `hapi` 18 servers. A change in how Hapi is called is only proven here.
- `.github/assets/screenshots/`: README images, captured from `example/shop.js`.

## Rules

- Do not make `monitor()` reject or throw when the dashboard fails to start: the host application must keep running.
- `monitor()` returns a Promise. Do not go back to the Hapi 16 callback style.
- Do not add an event outside `ALLOWED_SOCKET_EVENTS`, and do not send request headers, query strings or environment variables to the browser. The dashboard has no login.
- State in `index.js` is per process, not per `monitor()` call. New state needs a limit, like `MAX_TRACKED_URLS`.
- The adapter accepts a server from `@hapi/hapi` 21 or from `hapi` 18; keep both green. Keep `hapi` and `inert` on their exact versions: `@hapi/inert` 7 refuses Hapi 18 and would break who still uses it (issue 40).
- Never publish. `ci.yml` publishes to npm only from a `main` branch, which does not exist on purpose.

## Style

Four spaces, single quotes, semicolons, `const`/`let` in new code. Tests use Mocha, Chai `expect` and Sinon:

```js
it('should accept valid path with wildcard', function () {
    const result = sanitizeUrlPath('/my-dash/{param*}');
    expect(result).to.equal('/my-dash/{param*}');
});
```

<!-- base-actions-main-policy -->
## GitHub Actions — padrão obrigatório (@main)

- Referencie as actions internas sempre pelo branch, nunca por SHA:
  - `uses: juninmd/base-actions/<action>@main`
  - `uses: juninmd/base-actions/.github/workflows/<arquivo>.yml@main`
- Não fixe `@<sha>` em `juninmd/base-actions`: a atualização é centralizada no
  `main` e passa a valer no próximo run.
- PRs cujos checks não iniciam por billing/spending limit são mesclados pelo bot central
  `juninmd/base-actions/.github/workflows/auto-merge-billing-blocked.yml`.
  Para impedir o merge automático de um PR, aplique a label `do-not-merge`.
