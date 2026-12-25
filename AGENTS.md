# Guidance for coding agents (StoryBoard)

StoryBoard is a pnpm monorepo: **Next.js** (`apps/web`) + **NestJS** (`apps/api`) + **PostgreSQL** + **Redis/BullMQ**. Product name is **StoryBoard**.

Cursor loads [`.cursor/rules/storyboard.mdc`](.cursor/rules/storyboard.mdc) on every turn (`alwaysApply: true`).

## Read first

1. **[docs/codex-handoff.md](docs/codex-handoff.md)** — current delivery state, file map, quality gate, boundaries.
2. **[docs/developer-runbook.md](docs/developer-runbook.md)** — clone, env, Prisma, run, API tables.
3. **[README.md](README.md)** — product overview, current features, workspace commands.
4. **[DESIGN.md](DESIGN.md)** — before any UI, layout, or styling change. Tokens, type, 390px tap targets, and controlled-automation outreach defaults. Do not invent colors.
5. **[GUARDRAILS.md](GUARDRAILS.md)** — permanent mistake-to-guardrail ledger.

## Stack pins

Next.js 16 (`16.4.6`), Tailwind CSS 4 (`4.2.2`), NestJS 11 (`11.2.7`), Prisma 7 (`7.6.0`), Zod 4 (`4.6.6`), Playwright 1 (`1.57.0`). These are the `package.json` pins. Do not guess another major.

## Rules of engagement

- Prefer **additive** changes; preserve **adapters** (real vs mock), **session auth**, **membership roles**, and **audit** logging.
- **Owner-only:** Telegram settings, registration tokens, escalation PATCH; do not bypass in HTTP or jobs.
- **Telegram:** Outbound = `sendMessage` + dedupe; inbound = **`/start`** registration only (no command bot).
- After schema edits: **`pnpm db:generate`** and a **migration**; never commit `.env` or secrets.

## Guardrails

- **Controlled Automation (Approve First by default).** Every band defaults to `APPROVE_FIRST` across all channels so nothing goes out unsolicited. Band owners may opt into `AUTO_WITHIN_RULES` per channel (booking email replies, social posts, social replies) subject to hard guardrails: daily caps, band-local quiet hours (default 22:00 to 08:00), minimum confidence score (default 85/100), mandatory human escalation holds (financial offers, contracts, disputes, negative sentiment, opt-outs), full audit logging, and one-tap Pause All.
- **Licenses.** Add dependencies only under permissive OSS licenses: MIT, BSD, Apache-2.0, or ISC.
- **UI.** Follow `DESIGN.md` tokens. Primary actions, inputs, selects, and phone chrome stay at least 44×44px (`min-h-11`, and `min-w-11` when the control is icon-sized).
- **Stage Mode.** Persistent shell chrome uses `data-app-chrome`. `[data-stage-view]` hides those nodes and locks body scroll; do not cover the stage with unmarked chrome.
- **Before opening a PR:**

```bash
pnpm typecheck && pnpm lint && pnpm test && pnpm build && pnpm manager:eval
```

UI changes also run `pnpm test:e2e:mobile-visual` and review gitignored `apps/web/e2e-artifacts/mobile-390/`.

## Repo

[https://github.com/rupret007/StoryBoard](https://github.com/rupret007/StoryBoard)
