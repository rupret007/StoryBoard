# Venue change beside a saved caption

The promoter saved the Winter showcase caption at Maple Hall. After the show moved to Cedar Theater, the warning names both venues and the saved caption still says Maple Hall.

![Social at 390 × 844 showing the venue warning, original caption and Open show campaign button](social-campaign-venue-390x844.png)

The [Playwright test](../../../apps/web/e2e/social-campaign-venue.spec.ts) attaches this view at 390 × 844. It also checks the original Instagram caption in Compose and verifies that saving the updated campaign draft clears the warning.
