# Rejected show save on Deals

Chromium at 390 × 844. The test holds the River Night edit until Deals is selected, then returns a date conflict (HTTP 409). The alert shows the attempted date in the show's time zone. Dismissing it and reopening Shows reveals the original empty start field.

| Main after the 409 | Repaired after the 409 |
| --- | --- |
| ![Deals selected with no save warning](before-390x844.png) | ![Deals selected with the River Night “Show not saved” alert and Dismiss button above the bottom navigation](show-conflict-on-deals.png) |

The repaired view is also attached to the Playwright result. To repeat the check with the E2E environment and production builds prepared, run

```sh
pnpm --filter @storyboard/web exec playwright test e2e/show-zone-editors.spec.ts -g 'after leaving Shows'
```

On main (`350e6189`), all four cases reached the 409 and failed to find the alert. On the repair (`b774681e`), all four passed, including returning to Shows before the response, a stale edit, and switching bands without reloading the document.
