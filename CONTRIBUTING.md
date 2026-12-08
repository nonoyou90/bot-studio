# Contributing

This is a private, source-available product, not a library. Read [LICENSE](LICENSE) before you do
anything with the code, and open an issue before starting a large change.

## Before you start

- Node 22 (see `.nvmrc`). Run `npm install` once.
- `npm test` should be green before you change anything. If it is not, say so in the issue.
- Branch from `main`: `feature/<topic>`, `fix/<topic>`, `docs/<topic>`. Never commit to `main`;
  open a pull request instead.

## Making a change

- CommonJS, no build step, no template engine, no ORM. Match the layout that is already there:
  rules in `src/lib/`, screens in `src/routes/` and `src/views/`.
- Nothing in `src/lib` renders HTML except `src/views`.
- Every row that belongs to a clinic carries `business_id`. Read through the scope function rather
  than writing your own filter.
- Permissions live in `src/lib/permissions.js`. A new screen needs its row there; the route guard
  and the navigation both read that table, so they cannot disagree.
- One concern per pull request. If you need a new dependency, say why in the pull request: the app
  ships with three.

## Tests

- `npm test` runs everything with `node:test`. No framework, no network.
- Add a file per area under `test/`. Screens are tested by rendering them, and by checking that the
  wrong role is refused.
- For a bug, the test that fails first is the one to add.
- Continuous integration runs the same suite on every push and pull request. The workflow lives in
  `docs/ci-workflow.yml` and is added to `.github/workflows/` by the owner on the repository settings
  side, so do not add it yourself.

## Screens and docs

- The UI is Arabic (RTL) first, with English strings alongside. The code, this file and `docs/` are
  English, so anyone opening the repository can read them.
- If a screen changes, update its line in `docs/SCREENS.md` and re-shoot the screenshot.

## Commits and pull requests

- Imperative subject on one line, no trailing period. The body says why, not what.
- Fill in the pull request template, including how you tested the change.
