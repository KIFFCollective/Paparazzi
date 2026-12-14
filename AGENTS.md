# Working agreement for coding agents

Project: Paparazzi. Read `docs/SPEC.md` first, then the roadmap file the maintainer
names. Check `docs/TODO.md` for open items flagged **[Agent]** or **[Operator]**.

Milestone names: M0 is called "the Test shot" (the foundation spike). For any
milestone the maintainer names, read its section in `docs/roadmap/v1.md` and begin there.

## Where things live

- `docs/SPEC.md`: the stable contract.
- `docs/roadmap/v1.md`: milestones and checklists (M0 to M3).
- `docs/roadmap/v2.md`: asset pipeline milestones (M4 to M6), after M2's safety items.
- `docs/research/`: research reports behind roadmap decisions.
- `docs/DECISIONS.md`: one entry per non-obvious choice, newest at the bottom.
- `docs/TODO.md`: open work, flagged [Operator] (needs the maintainer) or [Agent].
- `docs/REFERENCES.md`: docs, sources, and upstream issues behind the spec.
- `docs/ISSUES.md`: upstream bugs being tracked.
- `docs/TECH_STACK.md`: the shared KIFF stack description.
- `container/Dockerfile`: the converter image (ctt, basisu, libvips).
- `infra/r2/`: R2 lifecycle rule files, generated from `server/services/results/retention.ts`
  by `scripts/r2-lifecycle.ts` and applied with wrangler.

## Session rules

- One milestone per session. Do not build ahead.
- Before writing code, restate the plan in under 10 lines and list the VERIFY items
  you will check. Wait for a go-ahead if an open decision from SPEC section 11 is
  involved.
- Read the relevant Void guide page (the version-matched copy in
  `node_modules/void/docs/`) before using any Void feature. If the docs and SPEC
  disagree, trust the docs and report the difference.
- Check every VERIFY, [UNVERIFIED] or [?] item you rely on against current official
  docs or a test. Report where the spec was wrong.
- If a task seems to need a new dependency, a clever optimization, or a design change,
  stop and ask.
- Tools inside the sandbox are always called with an argument array. Never build a
  shell string, never use `sh -c`.

## Style

- Simple and readable beats clever and fast. Code should read like a good tutorial:
  small functions, clear names, comments that explain why. No jokes in comments.
- Paparazzi theming lives in UI copy and docs only. Code uses plain names (see the
  vocabulary table in SPEC 1.1).
- TypeScript everywhere. Business logic only in `server/services/`. Read
  `server/services/README.md` before adding a file there.
- When simplicity and correctness conflict, flag the tradeoff in a comment and in your
  reply. Never silently pick either side. No lock-free or clever concurrency.

## Safety

- Never commit credentials. Never log tokens. Never echo secrets in tool results.
- Input files are untrusted. Sniff their type from bytes, keep the sandbox's internet
  access off, and serve outputs as attachments with `nosniff`.

## End of session

- Update `docs/DECISIONS.md` (one short entry per non-obvious choice), tick the milestone
  checklist, and update `docs/TODO.md`. Summarize what is done, what is blocked, and
  what you recommend next.

<!-- The block below is maintained by Void (`void init` / `void prepare`). Leave the
markers in place so Void can update it. -->

<!--injected-by-void-v1.2.1-->
## Void

- This project uses [Void](https://void.cloud), a full-stack Vite framework for Cloudflare Workers with file-based API routing, server-rendered pages, and typed backend services.
- Use Void's CLI and typed APIs. Before working with Void, read the relevant Markdown docs in `node_modules/void/docs/`; start with `guide/quickstart.md` for setup and `reference/cli.md` for commands.

<!--/injected-by-void-->
