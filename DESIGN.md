---
version: alpha
name: BandDuder
description: Dark band-operations UI. Every color below is a custom property already declared in apps/web/src/app/globals.css, or a print override in the EPK sheet. Spacing and type are the Tailwind utilities those components already apply. Do not add a second palette.
omitted:
  - section: motion
    reason: "globals.css declares no duration, delay, or easing. Controls only add Tailwind's transition-colors utility."
colors:
  primary: "#22d3ee"
  primary-hover: "#67e8f9"
  on-primary: "#042f2e"
  primary-muted: "rgba(34, 211, 238, 0.12)"
  primary-glow: "rgba(34, 211, 238, 0.08)"
  secondary: "#a78bfa"
  secondary-muted: "rgba(167, 139, 250, 0.14)"
  success: "#34d399"
  warning: "#fbbf24"
  danger: "#f87171"
  dark:
    canvas: "#090b10"
    surface-0: "#0c0f16"
    surface-subtle: "#10141c"
    surface-1: "#131722"
    surface-2: "#1a1f2e"
    surface-3: "#222838"
    border: "rgba(148, 163, 184, 0.1)"
    border-strong: "rgba(148, 163, 184, 0.18)"
    control-border: "#7a889e"
    text-primary: "#f1f5f9"
    text-secondary: "#9baabf"
    text-muted: "#98a8c0"
  print:
    sheet: "#fff"
    ink: "#161616"
    border: "#ccc"
    accent: "#161616"
    text-secondary: "#404040"
typography:
  body:
    fontFamily: Plus Jakarta Sans
    fontSize: 1rem
    fontWeight: 400
    lineHeight: 1.5
    fontFeature: "\"cv02\", \"cv03\", \"cv04\", \"cv11\""
  body-relaxed:
    fontFamily: Plus Jakarta Sans
    fontSize: 1rem
    fontWeight: 400
    lineHeight: 1.625
  body-sm:
    fontFamily: Plus Jakarta Sans
    fontSize: 0.875rem
    fontWeight: 400
    lineHeight: 1.25rem
  control:
    fontFamily: Plus Jakarta Sans
    fontSize: 0.875rem
    fontWeight: 500
    lineHeight: 1.25rem
  control-strong:
    fontFamily: Plus Jakarta Sans
    fontSize: 0.875rem
    fontWeight: 600
    lineHeight: 1.25rem
  page-title:
    fontFamily: Plus Jakarta Sans
    fontSize: 1.875rem
    fontWeight: 600
    lineHeight: 2.25rem
    letterSpacing: "-0.025em"
  card-title:
    fontFamily: Plus Jakarta Sans
    fontSize: 1.125rem
    fontWeight: 600
    lineHeight: 1.75rem
  section-title:
    fontFamily: Plus Jakarta Sans
    fontSize: 1.5rem
    fontWeight: 600
    lineHeight: 2rem
    letterSpacing: "-0.025em"
  metric:
    fontFamily: Plus Jakarta Sans
    fontSize: 1.875rem
    fontWeight: 600
    lineHeight: 2.25rem
    letterSpacing: "-0.025em"
  eyebrow:
    fontFamily: Plus Jakarta Sans
    fontSize: 11px
    fontWeight: 600
    letterSpacing: 0.2em
  kicker:
    fontFamily: Plus Jakarta Sans
    fontSize: 11px
    fontWeight: 500
    letterSpacing: 0.025em
  label:
    fontFamily: Plus Jakarta Sans
    fontSize: 0.75rem
    fontWeight: 500
    lineHeight: 1rem
    letterSpacing: 0.025em
  badge:
    fontFamily: Plus Jakarta Sans
    fontSize: 0.75rem
    fontWeight: 600
    lineHeight: 1rem
  command-badge:
    fontFamily: Plus Jakarta Sans
    fontSize: 10px
    fontWeight: 500
    letterSpacing: 0.05em
  md:
    page-title:
      fontFamily: Plus Jakarta Sans
      fontSize: 2.25rem
      fontWeight: 600
      lineHeight: 2.5rem
      letterSpacing: "-0.025em"
rounded:
  md: 0.375rem
  lg: 12px
  xl: 16px
spacing:
  badge-y: 2px
  unit: 4px
  tight: 6px
  inline: 8px
  control-y: 10px
  stack: 12px
  page-x: 16px
  card-md: 20px
  card-lg: 24px
  section: 32px
  page-bottom: 40px
  tap-target: 44px
  empty-y: 56px
  mobile-header: 64px
  scroll-padding: 4.5rem
  content-max: 72rem
  mobile-drawer-max: 340px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    rounded: "{rounded.lg}"
    height: "{spacing.tap-target}"
    typography: "{typography.control-strong}"
  button-primary-hover:
    backgroundColor: "{colors.primary-hover}"
    textColor: "{colors.on-primary}"
  button-secondary:
    backgroundColor: "{colors.dark.surface-2}"
    textColor: "{colors.dark.text-primary}"
    rounded: "{rounded.lg}"
    height: "{spacing.tap-target}"
    typography: "{typography.control}"
  button-secondary-hover:
    backgroundColor: "{colors.dark.surface-3}"
    textColor: "{colors.dark.text-primary}"
  button-ghost:
    textColor: "{colors.dark.text-secondary}"
    rounded: "{rounded.lg}"
    height: "{spacing.tap-target}"
    typography: "{typography.control}"
  button-ghost-hover:
    backgroundColor: "{colors.dark.surface-2}"
    textColor: "{colors.dark.text-primary}"
  input:
    backgroundColor: "{colors.dark.surface-0}"
    textColor: "{colors.dark.text-primary}"
    rounded: "{rounded.lg}"
    height: "{spacing.tap-target}"
    typography: "{typography.body-sm}"
  surface-card:
    backgroundColor: "{colors.dark.surface-1}"
    rounded: "{rounded.xl}"
    padding: "{spacing.card-md}"
  surface-card-elevated:
    backgroundColor: "{colors.dark.surface-2}"
    rounded: "{rounded.xl}"
    padding: "{spacing.card-md}"
  page-header:
    textColor: "{colors.dark.text-primary}"
    typography: "{typography.page-title}"
  badge:
    rounded: "{rounded.md}"
    typography: "{typography.badge}"
---

# BandDuder

Read this before changing UI. The normative values are the YAML tokens. They match `@apps/web/src/app/globals.css`, `@apps/web/src/app/layout.tsx`, and `@packages/ui/src/index.ts`. `html` does not set a font size, so `rem` values below assume the 16px browser default.

## Overview

BandDuder should feel like a quiet desk for a working band: dark, dense enough to scan on a phone, and explicit about what a person still has to do. The canvas is near-black with a cyan accent glow and a faint violet wash. Accent is for the one next action and for focus, not for decoration. Surfaces step from `--canvas` through `--surface-0` to `--surface-3`. Text has three jobs only: primary, secondary, and muted. Brand assets live under `apps/web/public/brand/` and are documented in [`docs/BRANDING.md`](docs/BRANDING.md).

The live app sets `color-scheme: dark` on `:root` and does not ship a light theme. The only light colors in the repo are the print rules for the electronic press kit.

Personality: operational, calm, and specific. Hierarchy comes from type size, surface steps, and one accent, not from extra palettes or motion.

## Colors

CSS custom properties on `:root` in `@apps/web/src/app/globals.css`. Token names in the front matter use `primary` for the accent role so tools can find it. In CSS the same values are `--accent`, `--accent-hover`, `--on-accent`, `--accent-muted`, and `--accent-glow`.

| Token | CSS property | Use |
| --- | --- | --- |
| `primary` `#22d3ee` | `--accent` | Primary button fill, links that are the next action, focus ring, kickers, eyebrows |
| `primary-hover` `#67e8f9` | `--accent-hover` | Primary button hover |
| `on-primary` `#042f2e` | `--on-accent` | Text and icons on a primary fill |
| `primary-muted` | `--accent-muted` | Input focus ring (`0 0 0 3px`) and accent chips |
| `primary-glow` | `--accent-glow` | Top canvas radial glow |
| `secondary` `#a78bfa` | `--secondary` | Secondary accent. Not a second primary button |
| `secondary-muted` | `--secondary-muted` | Corner canvas wash |
| `success` `#34d399` | `--success` | Positive status when a component uses the token |
| `warning` `#fbbf24` | `--warning` | Caution status when a component uses the token |
| `danger` `#f87171` | `--danger` | Destructive or failing status when a component uses the token |
| `dark.canvas` `#090b10` | `--canvas` | Page background |
| `dark.surface-0` `#0c0f16` | `--surface-0` | Inputs, inset panels |
| `dark.surface-subtle` `#10141c` | `--surface-subtle` | Quiet inset |
| `dark.surface-1` `#131722` | `--surface-1` | Default cards, mobile drawer |
| `dark.surface-2` `#1a1f2e` | `--surface-2` | Secondary buttons, elevated cards, hover |
| `dark.surface-3` `#222838` | `--surface-3` | Secondary button hover |
| `dark.border` | `--border` | Hairline card and header borders |
| `dark.border-strong` | `--border-strong` | Emphasized card borders, dashed empty states |
| `dark.control-border` `#7a889e` | `--control-border` | Inputs, selects, secondary button borders |
| `dark.text-primary` `#f1f5f9` | `--text-primary` | Titles and body |
| `dark.text-secondary` `#9baabf` | `--text-secondary` | Supporting copy |
| `dark.text-muted` `#98a8c0` | `--text-muted` | Labels, placeholders, meta |

The body background is `--canvas` plus two radials: accent glow at `50% -30%`, secondary muted at `100% 0%`.

`Badge` in `@packages/ui/src/badge.tsx` does not use `--success`, `--warning`, or `--danger`. Its variants use Tailwind utilities: neutral (`--border-strong`, `--surface-2`, `--text-secondary`), accent (`border-cyan-500/25`, `--accent-muted`, `--accent`), warning (`border-amber-500/30`, `bg-amber-500/10`, `text-amber-200`), success (`border-emerald-500/25`, `bg-emerald-500/10`, `text-emerald-300`), danger (`border-red-500/25`, `bg-red-500/10`, `text-red-300`), violet (`border-violet-500/30`, `--secondary-muted`, `text-violet-200`). New status UI should prefer the declared tokens.

Print only, `@media print` on `.epk-sheet` in `@apps/web/src/app/(app)/band/epk/epk-print.css`: sheet `#fff`, ink `#161616`, and the same semantic names `--border: #ccc`, `--accent: #161616`, `--text-secondary: #404040`. That sheet is not a light theme for the app.

## Typography

Plus Jakarta Sans is loaded in `@apps/web/src/app/layout.tsx` (`next/font/google`, CSS variable `--font-app`) and applied on `body` with `antialiased`. `body` also sets `font-feature-settings: "cv02", "cv03", "cv04", "cv11"`. There is no second family.

| Role | Classes already in the UI | Token |
| --- | --- | --- |
| Page title | `text-3xl font-semibold tracking-tight`, `md:text-4xl` | `page-title`, `md.page-title` |
| Card title (Today, Offers and deals, Advance packet) | `text-lg font-semibold` | `card-title` |
| Show-control next line, command-center title | `text-2xl font-semibold tracking-tight` | `section-title` |
| Metric value | `text-3xl font-semibold tabular-nums tracking-tight` | `metric` |
| Page description | `text-base leading-relaxed` | `body-relaxed` |
| Body and controls | `text-sm` | `body-sm`, `control`, `control-strong` |
| Eyebrow | `text-[11px] font-semibold uppercase tracking-[0.2em]` in accent | `eyebrow` |
| Kicker | `text-[11px] font-medium uppercase tracking-wide` in accent | `kicker` |
| Field label | `text-xs font-medium uppercase tracking-wide` | `label` |
| Badge | `text-xs font-semibold` | `badge` |
| Command chip | `text-[10px] font-medium uppercase tracking-wider` | `command-badge` |

`tracking-tight` is `-0.025em`, `tracking-wide` is `0.025em`, `tracking-wider` is `0.05em`. Metric values use `tabular-nums`. Labels and kickers are uppercase. Page titles and buttons are sentence case.

## Layout

There is no custom `@theme` screen map. Breakpoints are Tailwind's: `sm` 40rem (640px), `md` 48rem (768px), `lg` 64rem (1024px).

The shell (`@apps/web/src/components/app-shell.tsx`) uses a 260px sidebar from `lg` up. The band switcher sits at the top. Below `lg`, the sticky header (`min-h-16`, `px-4`) uses the selected band as its title, followed by the Approvals badge and Menu. Menu opens a modal drawer with Search, grouped tools, Settings and sign-out. Search and Cmd/Ctrl+K open the same palette. Owners and members can pass a question to Ask Duder for review.

`main` padding is `px-4 py-5 pb-[calc(5rem+env(safe-area-inset-bottom))]` (16px, 20px, room for phone tabs), then `sm:px-6 sm:pt-8`, `md:px-10`, `lg:px-12 lg:pb-10`. Content is `mx-auto max-w-6xl` (72rem). Below 64rem, `scroll-padding-top` is `4.5rem` so anchored headings clear the phone header.

At 390px (under `sm`):

- Page headers stack (`flex-col`); the row starts at `sm`.
- Dashboard metrics are `grid-cols-2` with `gap-3` (12px). Three columns start at `sm`, five at `lg`.
- The booking board shows one stage. The stage picker is `sm:hidden`; other columns are `hidden sm:flex`.
- The phone tab bar and desktop sidebar share five direct links in `@packages/shared/src/app-nav.ts`, ordered Home, Booking, Shows, Social, Duder. The phone bar clears the device safe area.

Cards use `p-4` (16px), `p-5` (20px, `SurfaceCard` default), or `p-6` (24px). Section stacks use `space-y-8` (32px) or `gap-5` (20px). Empty states use `px-8 py-14`.

## Elevation & Depth

Depth is a surface step plus a hairline, not a large drop shadow.

- Resting cards: `shadow-[var(--shadow-sm)]`, which is `0 1px 2px rgba(0, 0, 0, 0.45)`.
- Elevated cards (`SurfaceCard elevated`, show-control section): `shadow-[var(--shadow-md)]`, which is `0 8px 30px rgba(0, 0, 0, 0.4)`.
- Mobile drawer: Tailwind `shadow-2xl`, which is `0 25px 50px -12px rgb(0 0 0 / 0.25)` (`--shadow-2xl` is not overridden). Backdrop is `backdrop:bg-black/65`.
- Focus: `outline: 2px solid var(--accent)` with `outline-offset: 2px` on links, buttons, inputs, selects, textareas, summary, and `[tabindex]`.
- Input focus also sets `box-shadow: 0 0 0 3px var(--accent-muted)` and border `--accent`.

Disabled controls use `opacity-45` (`0.45`). Primary and ghost disabled controls also set `pointer-events-none`.

## Shapes

`--radius-lg` is 12px and `--radius-xl` is 16px on `:root`. Those names are also Tailwind theme variables (`0.5rem` and `0.75rem` in the imported theme). BandDuder's unlayered `:root` block wins, so `rounded-lg` and `rounded-xl` resolve to 12px and 16px. Buttons, inputs, selects, nav rows, and the ghost button use `rounded-lg`. `SurfaceCard`, `EmptyState`, `MetricStat`, and `CommandCenterCard` use `rounded-[var(--radius-xl)]`. Badges use `rounded-md` (`--radius-md` stays Tailwind's `0.375rem`) with `px-2 py-0.5`. Pills such as the command-center "Structured actions" chip use `rounded-full`, which BandDuder does not override. Empty-state icons sit in a 48px `rounded-xl` tile. The same override applies to `--shadow-sm` and `--shadow-md`: the values in Colors / Elevation are the ones that win, not Tailwind's defaults.

## Voice & Content Strategy

- **Tone.** Direct and concrete. Say what happened and what is left. The product copy in `@packages/shared/src/operator-copy.ts` is the model: "This creates a draft. Nothing is sent." and "BandDuder will not send a pitch; a person still books." Duder is the AI band manager. Voice rules live in [`docs/DUDER_PERSONALITY.md`](docs/DUDER_PERSONALITY.md).
- **Capitalization.** Sentence case for page titles, buttons, and headings ("Command center", "Offers and deals", "Create venue"). Uppercase is only for eyebrows, kickers, and field labels.
- **Terminology.** BandDuder is the product name. Duder is the AI band manager. Bands are bands or workspaces, not projects. A pitch, counter, advance email, or settlement note is a draft until a person approves it. Do not call a draft a send.
- **Actions.** Button labels name the outcome ("Create venue", "Save event details", "Check for replies"). The primary button is the single next step on that block.
- **Empty, loading, and error.** Empty copy says what is missing and where it comes from ("No open offers. Start a deal from an offer in Needs you."). Errors say the load failed and that a missing list is not an empty band. Do not invent a zero, a fee, or a sent message.
- **Numbers and dates.** Money is entered as currency and stored in cents. Calendar due dates use the shared UTC calendar label (`describeTaskDueDate`), not `toLocaleDateString()`. Show times use the recorded IANA zone.

## Components

Shared primitives live in `@packages/ui`. Pages should use them instead of new card, badge, or header markup.

- **Buttons.** `.sb-btn-primary`, `.sb-btn-secondary`, and `.sb-btn-ghost` in `@apps/web/src/app/globals.css`. All are `inline-flex`, `min-h-11` (44px), `rounded-lg`, `text-sm`, `gap-2` on primary and secondary. Primary is `px-4 py-2.5 font-semibold`. Secondary is the same padding with a `--control-border` border. Ghost is `px-3 py-2`. Hover shifts the fill only. Do not add a fourth button style.
- **Inputs.** `.sb-input` and `.sb-select` are `min-h-11 w-full rounded-lg px-3 py-2.5 text-sm` on `--surface-0` with `--control-border`. Selects add `pr-9` and `appearance-none`. Placeholders use `--text-muted` at full opacity. Labels use `.sb-label`.
- **Page header.** `PageHeader`: accent eyebrow (default "BandDuder"), `h1`, optional description (`max-w-2xl`), optional actions. Stacks until `sm`, then the actions sit at the end. Bottom border is `--border`, padding-bottom 32px.
- **Cards.** `SurfaceCard` padding `none | sm | md | lg` (`p-4`, `p-5`, `p-6`). Default is resting `--surface-1` with `--shadow-sm`. `elevated` uses `--surface-2`, `--border-strong`, and `--shadow-md`. `MetricStat` is a surface card that links when `href` is set; the value is the metric style. `EmptyState` is a dashed `--border-strong` stack, centered, with an optional 48px icon and an action slot. `CommandCenterCard` is a fixed four-step explainer (Intent resolution, Dry run, Approval gate, Audit trail), not a generic panel.
- **Badge.** `inline-flex rounded-md border px-2 py-0.5 text-xs font-semibold tabular-nums`. Pass `variant`. Do not recolor it with a one-off hex.
- **Phone chrome.** Approvals and **Menu** are `min-h-11 min-w-11`. Nav rows are `min-h-11` with `px-3 py-2.5`.

`.sb-card` is used in a few pages and has no rule in `globals.css`. New surfaces use `SurfaceCard`.

## Do's and Don'ts

- Do read this file and `@apps/web/src/app/globals.css` before styling. Use the CSS variables and `packages/ui` primitives.
- Do keep outreach, counters, advance mail, and settlement notes as drafts. A person approves and sends. BandDuder does not auto-pitch.
- Do keep one primary action per block. Secondary and ghost carry the rest.
- Do keep a scannable stack: eyebrow or kicker, one title, one short description, then the control. Do not add a second heading size to a card that already has `text-lg` or `text-2xl`.
- Do keep 390×844 layouts inside the viewport. `document.documentElement.scrollWidth` must be less than or equal to `clientWidth`. Long titles wrap (`overflow-wrap` / `min-w-0`). A tab row may scroll inside itself; it must not widen the page.
- Do keep primary actions, inputs, selects, and phone chrome at least 44×44px (`min-h-11`, and `min-w-11` when the control is icon-sized).
- Do use the same semantic variable names if a surface needs a different treatment. The print sheet reassigns `--border`, `--accent`, and `--text-secondary`. It does not invent parallel names.
- Don't add hex values, new custom properties, or a light palette for the app shell. `--border-subtle` is referenced in a few components and is not declared on `:root`. Use `--border` or `--border-strong` until that property exists in `globals.css`.
- Don't introduce a font other than Plus Jakarta Sans, a radius other than `rounded-md`, `rounded-lg`, `rounded-xl`, or `rounded-full`, or a shadow other than `--shadow-sm`, `--shadow-md`, and the drawer `shadow-2xl`.
- Don't hide overflow on `body` or `main` to mask a wide child. Stage mode (`[data-stage-view]`) is the existing exception: it hides app chrome and locks body scroll on purpose.
- Don't treat a green screenshot as permission to send, pay, or post. Before a UI pull request, run `pnpm test:e2e:mobile-visual` and look at the full-page PNGs in gitignored `apps/web/e2e-artifacts/mobile-390/`.
