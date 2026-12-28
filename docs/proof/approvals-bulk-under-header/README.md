# Approvals with five pitches selected

Playwright measured a 390 × 844 CSS pixel viewport in Chromium. On main (`89f51914`), scrolling to the last card put the bulk button at y = 8, behind the 64 px header. In both queues the repaired button starts at y = 72 and measures 358 × 44 px. The page stays 390 px wide.

| Approvals at the last card | Quick Review at the last card |
| --- | --- |
| ![Approve and send 5 selected below the Approvals header](approvals-bulk-selected.png) | ![The same action below the Quick Review header](approvals-bulk-quick.png) |

Rejecting the sixth, unselected pitch leaves five selected. The “Set aside.” receipt ends at y = 116 and the button starts at y = 124.

| Scrolled to the last remaining card | After tapping “Needs a decision” |
| --- | --- |
| ![Set aside above the button with five pitches still selected](approvals-bulk.png) | ![The heading at y = 192 below the button ending at y = 168](approvals-bulk-summary.png) |

## Wrapped error

The test simulates HTTP 503 on the next rejection. With the previous fixed margin, the heading started at y = 184 behind the button, which ended at y = 210. After the repair, the three-line error ends at y = 156, the button spans y = 164–208 and the heading starts at y = 232.

![The entire error, bulk action and Needs a decision heading after the summary jump](approvals-bulk-error.png)

With a disposable test database configured, run `pnpm test:e2e e2e/pitch-no-gmail.spec.ts -g 'five selected pitches'`. The test attaches the five PNGs to its Playwright result and saves them in `apps/web/e2e-artifacts/mobile-390/`. No email is sent.
