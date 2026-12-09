# 0002. The server is strict TypeScript, compiled on install

- **Status:** Accepted, 2026-12-09 (owner approved the recommendation)
- **Tickets:** FND-03 (#9), PR #90

## Context

The server started as one plain `server.mjs`. It is growing into a pipeline with stops, budgets, a state store and many GitHub calls, where a misspelled field or an unchecked `undefined` fails at run time in the middle of a card. The repo is also a portfolio piece, so the code has to read as carefully engineered.

The factory is run with `npx github:GuilhermeCampano/factory`, which installs from git: there is no published package with a prebuilt `dist/`.

## Decision

- The server is TypeScript in `src/`, with `strict` and `noUncheckedIndexedAccess`, compiled by `tsc` to `dist/`.
- `prepare` runs the build, so an install from git (and `npm ci` in a checkout) produces `dist/`; `bin` points at `dist/server.js`.
- Lint is typescript-eslint `strictTypeChecked`, plus Prettier. CI runs the typecheck, lint and tests on every PR.
- Tests and the browser page stay JavaScript (`.mjs`, inline scripts); they test the built output.

## Consequences

- Data crossing a boundary (GitHub JSON, request bodies, agent answers) is typed and checked before use.
- `typescript` stays a dev dependency: npm installs dev dependencies to run `prepare` when it installs from git, then leaves only what the package needs.
- `dist/` is never committed; a stale build is avoided because `npm test` and `npm run e2e` compile first.

## Options considered

- **Plain JavaScript with JSDoc types.** No build, but weaker checks and noisier code.
- **Run TypeScript directly** (Node's type stripping or `tsx`). No build step, but no type check at run time, and type stripping does not cover every construct.
- **Commit `dist/`.** Makes installs faster, but every PR then carries generated code.
