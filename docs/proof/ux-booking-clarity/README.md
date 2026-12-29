# Booking on a phone

Playwright captured the same fictional offer on both pages at 390 × 844 in Chromium, with touch enabled and the browser in America/Chicago. The before views use `origin/main` at `89f51914`. Both versions use the Next.js app with local API fixtures for a band member.

| Screen | Before | After |
| --- | --- | --- |
| Booking | [Before](booking-before-390x844.png) | [After](booking-after-390x844.png) |
| Shows | [Before](shows-before-390x844.png) | [After](shows-after-390x844.png) |

On both screens, **Review offer** opened and focused the same pitch. The buttons were 44 CSS pixels tall. Neither page scrolled sideways.

[Shows with two bookings](shows-mixed-after-390x844.png) keeps the open pitch first and shows the booked date that still needs a start time. [A show without a readiness check](shows-missing-after-390x844.png) has a different message from [a show assessed as ready](shows-ready-after-390x844.png).

## An offer and a scheduled show

When the offer is the next step, **Review offer** now appears beside its own date and above the scheduled gig. Compare [before the repair](shows-scheduled-before-390x844.png) at `99ccc8e0` with [after the repair](shows-scheduled-after-390x844.png) at `bcac35f0`. The booked gig keeps its local start time, readiness and setlist.

When [a gig needs a setlist](shows-action-after-390x844.png) or [the band has a show to wrap up](shows-overdue-after-390x844.png), that task keeps the single button. The Booking section starts with the pitch name and shows the offer date and next step.

## A room parked under Maybe later

[Booking with only a parked room](booking-later-after-390x844.png) leads with that room, its stage and date. It used to say "No open bookings" and ask for a new title. This picture and [Shows with two bookings](shows-mixed-after-390x844.png), which now offers **Add start time** beside the booked date, come from the full app with a made-up band at `e58c1438`.

[Shows for the same kind of band](shows-later-after-390x844.png) names the parked room below the empty show prompt, with **View booking** opening its card. It used to stop after **Add an event** and leave the room out. The picture comes from the full app with a made-up band at `273e19dc`.
