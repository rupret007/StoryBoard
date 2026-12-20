# BandDuder branding

Customer-facing identity for the band operations app. Runtime origins,
callbacks, cookies, and package names stay on the StoryBoard identifiers
listed in [`DOMAIN_MIGRATION_PLAN.md`](DOMAIN_MIGRATION_PLAN.md).

## Identity

| Item | Value |
| --- | --- |
| Platform | BandDuder |
| AI band manager | Duder |
| Primary domain | bandduder.com |
| Tagline | Every band needs a Duder. |
| Description | Your all-in-one AI band management platform. |
| Previous name | StoryBoard |

Constants live in `packages/shared/src/branding.ts`. Do not use the research
domains as allowed origins or redirects.

## Palette

Use only the tokens already declared in `apps/web/src/app/globals.css` and
[`DESIGN.md`](../DESIGN.md). Do not invent a second palette.

| Role | Token | Hex |
| --- | --- | --- |
| Accent | `--accent` | `#22d3ee` |
| Accent hover | `--accent-hover` | `#67e8f9` |
| On accent | `--on-accent` | `#042f2e` |
| Secondary | `--secondary` | `#a78bfa` |
| Canvas | `--canvas` | `#090b10` |
| Surface 1 | `--surface-1` | `#131722` |
| Surface 2 | `--surface-2` | `#1a1f2e` |
| Text primary | `--text-primary` | `#f1f5f9` |
| Text secondary | `--text-secondary` | `#9baabf` |

The live app is dark. Wordmark-light is for light backgrounds such as print
or a light document, not for a new app theme.

## Typography

Plus Jakarta Sans is the only app family. Wordmark SVGs request that family
and fall back to Arial.

## Logo and avatar

The mark is a geometric **D** on a rounded dark tile, cyan fill, violet cap
on the stem. It is not a musical note, guitar, or robot.

| Asset | Use |
| --- | --- |
| `bandduder-mark.svg` | App icon, compact chrome, favicon source |
| `bandduder-wordmark-dark.svg` | Dark backgrounds |
| `bandduder-wordmark-light.svg` | Light backgrounds |
| `duder-avatar.svg` | Duder in Ask Duder, Manager, and onboarding |

Rules:

- Keep clear space of at least one quarter of the mark width.
- Do not recolor the mark outside the palette above.
- Do not stretch, outline, or add drop shadows beyond the existing tile.
- Compact chrome uses the mark. Full lockups use the wordmark.
- Duder is a modernist badge: approachable, slightly wry, not clipart.

React components:

- `apps/web/src/components/brand/BandDuderLogo.tsx` (`variant` light/dark, `compact`)
- `apps/web/src/components/brand/DuderAvatar.tsx` (`sm` / `md` / `lg`)

## Light and dark

- Dark UI: wordmark-dark (`#f1f5f9` type) on canvas or surface.
- Light surfaces: wordmark-light (`#090b10` type).
- The mark tile stays dark in both lockups so the cyan D keeps contrast.

## Asset inventory

| Path | Size / type |
| --- | --- |
| `apps/web/public/brand/bandduder-mark.svg` | SVG mark |
| `apps/web/public/brand/bandduder-wordmark-dark.svg` | SVG wordmark |
| `apps/web/public/brand/bandduder-wordmark-light.svg` | SVG wordmark |
| `apps/web/public/brand/duder-avatar.svg` | SVG avatar |
| `apps/web/src/app/icon.svg` | App icon, same mark |
| `apps/web/src/app/favicon.ico` | 16x16 and 32x32 PNG frames |
| `apps/web/public/apple-touch-icon.png` | 180x180 |
| `apps/web/public/icons/icon-192.png` | 192x192 |
| `apps/web/public/icons/icon-512.png` | 512x512 |
| `apps/web/public/og-bandduder.png` | 1200x630 Open Graph card |
| `apps/web/public/manifest.webmanifest` | PWA manifest |

PWA `theme_color` and `background_color` are `#090b10`. Display is
`standalone`.
