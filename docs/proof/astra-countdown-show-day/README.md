# Show-day captions at 390 × 844

| Show morning | Saved draft in Compose |
| --- | --- |
| ![Instagram draft reading “The show is tonight.” for an 8 PM show at Maple Hall](show-morning.png) | ![Reopened Facebook caption showing Maple Hall on January 15, 2035 at 8 PM CST](show-compose.png) |

[Playwright](../../../apps/web/e2e/social-show-preview.spec.ts) froze the browser clock at 9 AM venue time for the evening show. Instagram, Facebook and X each said “tonight” and none said “zero days away” or “0 days away.”

The separate Compose check reopened a future show draft after a reload. Facebook, Instagram and YouTube kept the Chicago show time with the browser set to Tokyo.
