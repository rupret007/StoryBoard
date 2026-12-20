# Demo workspace

Demo Band (`demo-band`) is an opt-in, read-only BandDuder workspace for exploring
fictional venue research, CRM contacts, booking stages, tasks, and a press-kit
preview. Every sample address and link uses `example.com` or `example.org`.

The local database and seed commands still use StoryBoard infrastructure names.
See [`DOMAIN_MIGRATION_PLAN.md`](DOMAIN_MIGRATION_PLAN.md).

## Create and open it

1. Set up a local BandDuder database and apply the migrations. Use the existing
   local operator from `pnpm db:seed`, or sign in first and set
   `SEED_OPERATOR_EMAIL` to your existing operator's sign-in email. The seed uses
   `dev@localhost` to find the local operator when `SEED_OPERATOR_EMAIL` is unset.
   [Developer runbook](developer-runbook.md)
2. From the repository root, run `pnpm demo:seed`. It creates the sample workspace
   and a viewer membership for the configured operator in one transaction.
3. Sign in as that operator and choose **Demo Band** in the band switcher.
   The **Demo workspace** banner confirms the active workspace. Open **Band profile, then Preview press kit**
   to see the EPK draft assembled from the sample booking profile and lineup.

## Remove or refresh it

Run `pnpm demo:reset` to delete the seeded workspace and its associated records,
including its viewer membership. Switch to another workspace or sign in again
after resetting. Run `pnpm demo:seed` again for fresh target dates, task deadlines,
and blackout dates relative to that run. Repeating the seed without a reset
leaves the existing workspace intact. Both commands refuse to operate on a
workspace that already claimed `demo-band` outside the demo seed.

## Safety boundaries

The regular seed, startup, and CI never invoke these commands. Both demo commands
refuse to run with `NODE_ENV=production` unless `DEMO_SEED_FORCE=true`.

The seed creates sample records and a viewer membership only. It never creates
accounts, integration connections, credentials, queue jobs, approvals, or outbound
messages. It leaves the booking agent disabled with the kill switch engaged and
autonomy set to `draft_only`. The sample minimum fee and blackout dates are stored
in the booking agent's existing booking-limit fields. The CLI targets only Demo
Band and leaves the operator, other artists, and their memberships untouched.
