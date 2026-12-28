# Rejected show save on Deals

In Chromium at 390 × 844, the test holds the River Night edit until Deals is selected, then returns HTTP 409. On main (`89dce778`), no alert appeared. The repair shows “Show not saved” with the attempted time of 8:00 PM CDT, even though the phone is in Los Angeles. Dismissing the alert and reopening Shows reveals the original empty start field.

| Main after the 409 | Repaired after the 409 | Deals before the first offer |
| --- | --- | --- |
| ![Deals with no warning](before-390x844.png) | ![River Night conflict and Dismiss above the bottom navigation](show-conflict-on-deals.png) | ![Deals and Record offer visible together](deals-first-offer.png) |

Playwright attaches both repaired views. The first-offer check also tests whether both controls can receive a click. Shows retains the booking reminder when the band has no gigs or bookings.

With a fresh seeded test database, the E2E environment and production builds ready, these six browser checks passed, including the previously failing booking workflow.

```sh
pnpm --filter @storyboard/web exec playwright test e2e/show-zone-editors.spec.ts e2e/booking-flow.spec.ts -g 'after leaving Shows|Deals keeps the offer|confirmed event logistics move'
```
