# Sold-out show previews

Both shows are titled “Lake Street Echoes live” and have the same ticket URL. Social leads with the recorded venue, Cedar Hall, and the local date. The sold-out preview puts **Sold out** next and keeps the venue-permission reminder between the caption and **Copy caption**.

| 390 × 844 | Sold out | Tickets available |
| --- | --- | --- |
| Promote this show | ![Sold-out Facebook announcement with doors and music times](announcement-sold-out.png) | ![Available Facebook announcement with ticket URL](announcement-available.png) |
| Social after approval | ![Cedar Hall, date and Sold out above the caption](social-sold-out.png) | ![Verified ticket link and Facebook caption](social-available.png) |

These Chromium captures use the app’s React components, styles and campaign services with in-memory fixtures. Both Social previews use **Share ticket details**.

The [Playwright test](../../../apps/web/e2e/sold-out-announcement.spec.ts) creates both shows, checks Facebook, Instagram, X and newsletter announcements, approves each promotion and checks the Facebook preview in Social. It attaches all four views. With a disposable test database and the E2E environment configured, run `node scripts/run-e2e.mjs sold-out-announcement.spec.ts`.
