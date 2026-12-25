# Contributing to appmetrics-dash-hapi

## Setup

```bash
git clone https://github.com/juninmd/appmetrics-dash-hapi.git
cd appmetrics-dash-hapi
pnpm install
```

Use pnpm only: `pnpm-lock.yaml` is the lockfile. The native `appmetrics` addon is not built during the install, and it is not needed.

## Before opening a pull request

```bash
pnpm lint             # ESLint, errors fail
pnpm test             # lint and every Mocha suite
pnpm test:coverage    # at least 80% of lines, branches, functions and statements
```

- Branch from `master` and open the pull request against `master`.
- Unit tests go in `test/unit/`. A change in how Hapi is called needs a test in `test/integration/`, which starts a real server.
- Name test files `*.test.js`.
- To look at the page with data, run `node example/shop.js`.

## Releases

A push to `master` publishes nothing. The npm publish job of `ci.yml` only runs on a `main` branch, which does not exist.
