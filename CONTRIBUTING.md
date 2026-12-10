# Contributing

Thanks for looking. The factory is one person's tool, built in the open, so changes that fit its direction are welcome. Please open an issue before a large change, so we can agree on the shape first.

## Set up

```sh
npm ci
npm test        # compiles, then runs the suites on a fake Agent SDK and a fake gh: no model, no GitHub
npm run demo    # the board with sample data at http://localhost:4410
```

[docs/development.md](docs/development.md) covers the code layout, the checks, the visual baselines and releases. The design decisions are in [docs/decisions/](docs/decisions/), and the artifact formats are in [docs/format/](docs/format/).

## A change

- One change per pull request, with a test that fails without it. The suites run on fakes, so a test never calls a real model or GitHub.
- `npm run lint` must pass with no warnings. It runs ESLint's strict type-checked rules and Prettier.
- A change to how the board looks needs the `refresh-baselines` label on the PR. Review the changed images before merging.
- Add a line under `## [Unreleased]` in `CHANGELOG.md`.
- Write docs and UI text in plain, short sentences.

## Licence

By contributing you agree that your work is released under the [MIT licence](LICENSE).
