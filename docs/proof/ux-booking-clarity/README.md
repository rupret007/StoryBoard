# Booking on a phone

Playwright captured the same fictional offer on both pages at 390 × 844 in Chromium, with touch enabled and the browser in America/Chicago. The before views use `origin/main` at `89f51914`. Both versions use the Next.js app with local API fixtures for a band member.

| Screen | Before | After |
| --- | --- | --- |
| Booking | [Before](booking-before-390x844.png) | [After](booking-after-390x844.png) |
| Shows | [Before](shows-before-390x844.png) | [After](shows-after-390x844.png) |

On both screens, **Review offer** opened and focused the same pitch. The buttons were 44 CSS pixels tall. Neither page scrolled sideways.

[Shows with two bookings](shows-mixed-after-390x844.png) keeps the offer first and shows the booked date that still needs a start time. [A show without a readiness check](shows-missing-after-390x844.png) has a different message from [a show assessed as ready](shows-ready-after-390x844.png).
