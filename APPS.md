# Band tools: no new app

This is the consolidation map for Jeff's music software. **Jeff talks to Bob.**
BandDuder is the customer-facing band-business engine. The repository and
package names remain StoryBoard pending cutover. BandDuder does **not** become
a second song catalog, a promo publisher, or a rehearsal room.

| Tool | Role | Do |
| --- | --- | --- |
| **[Bob](https://github.com/rupret007/bob-ops-dashboard)** | Front door / status board | See what is live. Bob does not own catalog or booking records. |
| **[BandDuder](https://github.com/rupret007/StoryBoard)** | Band-business OS (the engine) | Booking, setlists, invoices, Duder / Manager chat, approvals. Consume Vault. Repo name remains StoryBoard. |
| **[AI-Music-Vault](https://github.com/rupret007/AI-Music-Vault)** | Sole song catalog | Scores, rights, keys, what's alive. Private. Do not commit it here. |
| **[Show Night](https://github.com/rupret007/rad-dad-show-night)** | Live run sheet | Optional setlist import onto the current artist. Not a fourth band. |
| **[StoryLiner](https://github.com/rupret007/StoryLiner)** | Promo | Stays separate and is not archived. BandDuder Phase 1 can approve-and-post with ported adapters; it never auto-posts. |
| **[WebJam](https://github.com/rupret007/webjam)** | Making room | Stays separate. Bounces stay in Vault / local workbench. |

## Consolidated path: Vault to BandDuder

1. In Vault, keep `data/master_catalog.json` as the spine. Regenerate the slim
   BandDuder feed with `python3 scripts/export_app_api.py` into `data/app_api.json`.
   BandDuder rejects the spine as an import file. The Vault JSON still uses the
   internal `storyboard` field map.
2. On a machine that already has those **local** files, dry-run then apply. Replace
   `example-band` with the target workspace's artist slug.

   ```bash
   pnpm catalog:import -- --source /path/to/app_api.json --artist example-band
   pnpm catalog:import -- --source /path/to/app_api.json --apply --artist example-band
   pnpm catalog:import -- --source /path/to/app_api.json --show-night /path/to/show.json --apply --artist example-band
   ```

   Seed skips catalog import when `VAULT_CATALOG_PATH` is unset. Set it to the
   local `data/app_api.json` feed to preview, and set `VAULT_CATALOG_APPLY=true`
   to write. In Band operations, paste or choose the same local JSON in
   **Music & setlists** (`POST /songs/import`, `dryRun` defaults true). Show Night accepts a local
   `show.json` or official-set dump; public suggestions are not the official
   set. The Band operations preview names planned titles and parked / cover /
   Travis skips. Remote catalog URLs are rejected.
3. BandDuder then has Vault songs plus Vault `setlist_ready_default_import`
   (the published `default_live` planner slice) for Band operations and
   Manager chat. It maps the live Vault honesty fields: `title` / `key` →
   `musicalKey` / `bpm_int` / `notes` ← `vault_ref` / `active` ←
   `is_original !== false`. Duration and lead vocalist stay null. It will
   not invent titles, write captions, auto-post, auto-pitch Travis, or
   create another artist.

Default import is Vault's published `setlist_ready_default_import` /
`import_scope=default_live` slice. Live repertoire is Rad Dad + Jeff Story
+ recorded Rad Dad plays, gated by `setlist_ready`. Hybrid labels in that
slice stay on the current artist, not a fourth live band. A Stalemate
row Vault already marked `default_live` (for example Everyday) stays here
too; that is still not a fourth live band. An empty published slice stays
   empty, including when a Show Night running order is also supplied. Show
   Night binds planned Vault titles only and does not mint covers or unknown
   songs. A local official-set dump is the same bind; public suggestions are
   not the official set. **Travis books**. He is the human booker, not a pitch target.
Stalemate, Trailer Swift, and Something Dirty catalogs stay parked unless
`--include-parked`. Guest sets stay off unless
`--include-guest-sets`, and they still land on the current artist.
HTTP `POST /songs/import` and `VAULT_CATALOG_PATH` accept the local
`data/app_api.json` feed only; the Vault spine and remote catalog URLs are
rejected. `SEED_DEMO_OPS` practice rows, Show Night
running-order imports, and Band operations one-offs keep their own
provenance; Manager and `GET /songs/status` never call them a Vault import,
including when a Show Night running-order setlist sits on Vault-titled songs.
Music keeps the Vault-slice song-library intro when those song rows are
Vault and only the official set is Show Night.

Details: [`docs/catalog-import.md`](docs/catalog-import.md).

## Deprecated language

Do not describe BandDuder as a parallel catalog, a place to re-enter the 150
songs by hand, or a replacement for Vault scores/rights. An empty song table
after seed is an explicit missing import, not a second catalog.

Do not archive StoryLiner or fold WebJam into this repo. StoryLiner posting
adapters were ported into BandDuder Social; the StoryLiner repo remains the
original promo tool.
