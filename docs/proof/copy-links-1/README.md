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
