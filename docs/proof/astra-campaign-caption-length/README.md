# Campaign caption limits

The [Playwright test](../../../apps/web/e2e/social-campaign-caption.spec.ts) checks the platform limits at 375×812 and captures these 390×844 views. The fixture allows 24 characters on Facebook and 25 on Instagram. Adding one exclamation mark puts the Facebook draft over its limit while the same text still fits on Instagram.

| At the Facebook limit | One character over |
| --- | --- |
| ![24 of 24 characters with Save draft enabled](social-campaign-caption-at-limit.png) | ![25 of 24 characters with a warning and Save draft disabled](social-campaign-caption-over-limit.png) |
