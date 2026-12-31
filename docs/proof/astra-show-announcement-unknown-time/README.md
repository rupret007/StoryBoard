# Show announcements at 390 × 844

Summer session is confirmed at Maple Hall for June 15, 2027. The venue has not given the band a start time.

| Home | Shows | Live Run |
| --- | --- | --- |
| ![Home asks for the missing start time and keeps June 15](home-390x844.png) | ![Shows keeps the gig confirmed, Maple Hall selected and the start blank](shows-390x844.png) | ![Live Run recognizes the confirmed gig and asks for start and end times](show-390x844.png) |

The band then saves 7 AM in Chicago with no end time. This is noon UTC, the same instant used to store the booking day.

| Before saving a start | After saving 7 AM |
| --- | --- |
| ![The announcement shows June 15 without a time](preview-390x844.png) | ![The announcement shows June 15 at 7 AM CDT](recorded-start-390x844.png) |

[Playwright phone checks](../../../apps/web/e2e/social-show-preview.spec.ts) also cover an explicitly saved midnight start.
