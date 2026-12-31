# Sold-out show previews

Both Cedar Hall fixtures have a ticket URL. The sold-out announcement keeps the doors and music times and omits the sales link. After approval, Social shows the same status even when the band chooses **Share ticket details**.

| Promote this show | Social campaign |
| --- | --- |
| ![Facebook announcement before approval](announcement-sold-out.png) | ![Facebook campaign caption after approval](social-sold-out.png) |

Playwright captured both 390 × 844 views in Chromium using demo accounts. The [test](../../../apps/web/e2e/sold-out-announcement.spec.ts) also checks that the available show keeps its ticket link in Facebook, X, the fan newsletter and the Social Facebook preview. It attaches both states for each screen.

With a disposable test database and the local E2E environment configured, run `node scripts/run-e2e.mjs sold-out-announcement.spec.ts`.
