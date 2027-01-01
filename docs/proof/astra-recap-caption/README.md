# Post-show recap on a phone

The [360×800 Playwright test](../../../apps/web/e2e/social-composer.spec.ts) creates two past shows, selects River Room and then Cedar Hall, and checks that Facebook, Instagram and YouTube thank the Cedar Hall crowd. It also checks that a five-line edit fits in the caption field.

## Current composer

These Playwright captures use the Social composer and shared caption helper with fixture shows and a simulated API. They omit the app shell.

| 360×800 · Selected show | 360×800 · Draft |
| --- | --- |
| ![Cedar Hall selected](composer/selected-360x800.png) | ![Cedar Hall thank-you](composer/drafted-360x800.png) |

| 390×844 · Five-line edit | 390×844 · Remaining platforms |
| --- | --- |
| ![Five visible lines in Facebook](composer/edited-390x844.png) | ![Instagram and YouTube thank Cedar Hall](composer/youtube-390x844.png) |

## Original full-page captures

The [390×844 mobile visual test](../../../apps/web/e2e/mobile-visual.spec.ts) covers the [empty state](empty-390x844.png), [selection](selected-390x844.png), [draft](drafted-390x844.png) and [YouTube review](youtube-390x844.png). These captures predate the merge with main and the change to automatically sized caption fields.
