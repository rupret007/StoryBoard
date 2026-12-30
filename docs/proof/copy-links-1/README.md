# Lineup on a phone

Chromium at 390 × 844, with the production web build, Nest API, PostgreSQL 17 and Redis. The left column shows `origin/main` at `883be0a3`. The right shows the repair at `57be1579`. Each run used fresh test bands.

| Before | After |
| --- | --- |
| ![Shows action with an arrow](shows-before.png) | ![Shows action for the confirmed Harbor Night gig](shows-after.png) |
| ![Band profile opens at booking facts](band-before.png) | ![Band members and Add member visible above the bottom bar](band-after.png) |
| ![Duder gives workload guidance for an empty band](manager-empty-before.png) | ![Duder directs an empty band to add people on Band profile](manager-empty-after.png) |
| ![Duder treats an inactive band like an empty one](manager-inactive-before.png) | ![Duder directs the band to reactivate existing people](manager-inactive-after.png) |

The Shows test creates a confirmed gig with no performers and taps **Add people on Band profile**. The landing screenshot follows that tap without scrolling the destination. The test checks the fragment, unobscured heading and button, and page width. Run `pnpm --filter @storyboard/web exec playwright test e2e/start-choice.spec.ts -g 'Shows opens Band members'` against a built, seeded E2E environment to capture both screens in `apps/web/e2e-artifacts/mobile-390/`.

For the two Duder comparisons, the operator asked “Who is available?” in Manager. One band had no recorded people. For the other, the operator added a performer and deactivated that performer before asking.

## Home and Duder on the repaired branch

These 390 × 844 Chromium captures use the production web build and a local API with fresh test bands. On Home, the confirmed gig has no lineup. In Duder, the band has no recorded members.

| Home · Today | Duder · Member accounts |
| --- | --- |
| ![Today offers Open Band profile for Harbor Night](home-today-390x844.png) | ![Member accounts opens with the Band profile instruction above the access disclaimer](duder-accounts-390x844.png) |

Run `pnpm --filter @storyboard/web exec playwright test e2e/start-choice.spec.ts -g 'Shows opens Band members|Member accounts sends'` in the built, seeded E2E environment. The tests save `lineup-home.png` and `lineup-accounts.png` in `apps/web/e2e-artifacts/mobile-390/` before following each link.

### Ask Duder

The first question box on Duder and the saved band chat use separate routes. These 390 × 844 captures show the first box after asking “Who is available?” The second capture follows adding two people and deactivating both. Each Band profile link opens the Band members card.

| Nobody recorded | Everyone inactive |
| --- | --- |
| ![Ask Duder directs the bandleader to add each person who plays](ask-duder-empty-390x844.png) | ![Ask Duder directs the bandleader to reactivate existing people](ask-duder-inactive-390x844.png) |

### Member accounts with records or a failed load

| Two recorded people | Account request unavailable |
| --- | --- |
| ![Both account selectors and save buttons precede the access note](duder-records-390x844.png) | ![The error and focused Reload accounts button appear before the access note](duder-recovery-390x844.png) |

The recovery capture used a local HTTP 503 for the memberships request. After service returned, **Reload accounts** showed the empty band's **Open Band profile** link. Following it opened **Band members** with **Add member** visible.
