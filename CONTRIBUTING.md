# Contributing to Paparazzi

Thanks for helping. Paparazzi is a small volunteer project, so please open an issue
before starting anything larger than a bug fix. It saves you writing something that will
not be merged. There are no promises about response times or about merging anything.

## Setup

Follow "Run it locally" in the [README](README.md). The unit tests need no Cloudflare
account and no secrets. Docker is only needed to run the converter image.

## Before you open a pull request

- `npm run check` passes (format, lint and types). `npm run fix` fixes formatting.
- `npm test` passes.
- New behaviour has a test.
- A database change comes with its migration (`npm run db:generate`), committed.
- A non-obvious choice gets one short entry at the bottom of `docs/DECISIONS.md`.

## Style

- Simple and readable beats clever and fast: small functions, clear names, comments that
  explain why.
- Business logic lives in `server/services/`. Routes, queues and crons stay thin.
- Paparazzi theming belongs in UI copy and docs only. Code uses plain names.
- TypeScript everywhere. Please ask before adding a dependency, and check that its
  licence is compatible with the AGPL.
- Programs run inside the sandbox are always called with an argument array. Never build
  a shell string and never use `sh -c`.
- Input files are untrusted. Sniff their type from bytes, keep the sandbox's internet
  access off, and serve outputs as attachments with `nosniff`.
- Never commit credentials, and never print tokens in logs or in an issue.

## The rules for AI coding agents

[AGENTS.md](AGENTS.md) is written for AI coding agents, and the maintainer uses them. In
plain words it says:

- Work on one milestone at a time and do not build ahead.
- State the plan briefly and the checks you will run before writing code.
- Read the official docs for a feature before using it, and trust them over the spec
  where they disagree.
- If a change seems to need a new dependency, a clever optimisation or a design change,
  stop and ask.
- When simplicity and correctness conflict, say so in a comment and in the pull request.
- At the end, update `docs/DECISIONS.md` and `docs/TODO.md`.

Human contributors can follow the same rules. Parts of AGENTS.md about the maintainer's
own sessions do not apply to you.

## Licence of contributions

By contributing you agree that your contribution is licensed under
AGPL-3.0-or-later, like the rest of the project.
