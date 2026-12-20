# BandDuder documentation

Use this page to choose the smallest document that answers your question. The
root [`README.md`](../README.md) is the product overview and quickest way to
start BandDuder. This directory holds the operational and implementation
detail.

The customer-facing product name is **BandDuder**. The AI band manager is
**Duder**. Repository, package, env, and Docker identifiers remain
**StoryBoard** until a phased cutover. See
[`DOMAIN_MIGRATION_PLAN.md`](DOMAIN_MIGRATION_PLAN.md).

## Start by task

| I want to... | Read |
| --- | --- |
| Run a band day to day (Today, venue pipeline, offer check, show day, stage) | [`band-manager-quickstart.md`](band-manager-quickstart.md) |
| Start BandDuder on a laptop (Postgres 16, Redis 7, demo seed) | [`../README.md`](../README.md), [`developer-runbook.md`](developer-runbook.md) |
| Meet Duder and the brand system | [`BRANDING.md`](BRANDING.md), [`DUDER_PERSONALITY.md`](DUDER_PERSONALITY.md) |
| See what is operational versus planned | [`ROADMAP.md`](ROADMAP.md) |
| Plan domain, OAuth, and identifier cutover | [`DOMAIN_MIGRATION_PLAN.md`](DOMAIN_MIGRATION_PLAN.md) |
| Turn on optional error reporting or page-view analytics | [`../README.md`](../README.md#privacy-first-observability), [`.env.example`](../.env.example) |
| Prepare the named two-band pilot | [`band-pilot.md`](band-pilot.md), [`pilot-hosting-choice.md`](pilot-hosting-choice.md), [`pilot-evidence.md`](pilot-evidence.md) |
| Back up and verify database recovery | [`backup-restore.md`](backup-restore.md) |
| Handle a pilot incident, pause a band, or check the readiness gate | [`incident-runbook.md`](incident-runbook.md) |
| Run BandDuder locally | [`developer-runbook.md`](developer-runbook.md) |
| Understand the current shipped state | [`codex-handoff.md`](codex-handoff.md) |
| Read permanent repository guardrails | [`../GUARDRAILS.md`](../GUARDRAILS.md) |
| Take over development and reduce reliance on external AI | [Grok Bot development handoff](grok-development.md) |
| See how Vault, Bob, BandDuder, StoryLiner, and WebJam split | [`../APPS.md`](../APPS.md) |
| Understand system boundaries | [`architecture.md`](architecture.md) |
| Understand records and relationships | [`domain-model.md`](domain-model.md) |
| Find a package or code entry point | [`package-map.md`](package-map.md) |
| Configure local infrastructure and environment variables | [`environment-setup-plan.md`](environment-setup-plan.md) |
| Configure Google OAuth and connected Google tools | [`integrations-google-oauth.md`](integrations-google-oauth.md) |
| Track Google app verification for Gmail restricted scopes | [`google-oauth-verification-checklist.md`](google-oauth-verification-checklist.md) |
| Rotate the integration secrets key or disconnect a band's login | [`developer-runbook.md`](developer-runbook.md#rotate-the-integration-secrets-key) |
| Reconnect Gmail on a booking morning | [`MORNING.md`](MORNING.md) |
| Review a Grok Bot handoff or send a structured result | [`grok-bot-handoff.md`](grok-bot-handoff.md) |
| Understand provider and adapter limits | [`integration-plan.md`](integration-plan.md) |
| Run band social approve-and-post | [`SOCIAL_MANAGER_PLAN.md`](SOCIAL_MANAGER_PLAN.md) |
| Understand operator sign-in, sessions, and roles | [`auth-operators.md`](auth-operators.md) |
| Invite operators or onboard an artist | [`invitations.md`](invitations.md) |
| Populate songs (default: local Vault import) | [`catalog-import.md`](catalog-import.md) |
| Operate notifications and background jobs | [`workflow-automation.md`](workflow-automation.md) |
| Configure Telegram alerts and registration | [`telegram-alerts.md`](telegram-alerts.md) |

## Sources of truth

- [`../README.md`](../README.md) describes the current product and supported
  workspace commands.
- [`developer-runbook.md`](developer-runbook.md) is authoritative for setup,
  validation, and release procedures.
- [`codex-handoff.md`](codex-handoff.md) is the concise current-delivery
  snapshot for coding agents.
- [`../MODERNIZATION_PLAN.md`](../MODERNIZATION_PLAN.md) is the chronological
  engineering record and remaining-priority list. It is intentionally detailed.
- [`.cursor/plans/storyboard-master-plan.md`](../.cursor/plans/storyboard-master-plan.md)
  is historical context, not the current implementation contract.

When documentation and code disagree, verify the current implementation and
correct the documentation in the same change. Do not infer permissions or
provider capabilities from an old roadmap.
