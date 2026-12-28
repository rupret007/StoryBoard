# Rejected show save on Deals

Chromium at 390 × 844. The test holds the River Night edit until Deals is selected, then returns a date conflict (HTTP 409). The alert shows the attempted date in the show's time zone. Dismissing it and reopening Shows reveals the original empty start field.

| Main after the 409 | Repaired after the 409 |
| --- | --- |
| ![Deals selected with no save warning](before-390x844.png) | ![Deals selected with the River Night “Show not saved” alert and Dismiss button above the bottom navigation](show-conflict-on-deals.png) |

The repaired view is also attached to the Playwright result. To repeat the check with the E2E environment and production builds prepared, run

```sh
pnpm --filter @storyboard/web exec playwright test e2e/show-zone-editors.spec.ts -g 'after leaving Shows|Deals keeps the offer'
```

On main (`ca037431`), the delayed date conflict reached HTTP 409 on Deals and the test timed out waiting for the alert. The empty summary also pushed Record offer below the viewport. With the repair, all five checks passed, including returning to Shows before the response, a stale edit, switching bands without reloading the document, and seeing the full Record offer button on a phone.
