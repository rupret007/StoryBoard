# Deciding requests from Home on a phone

A returning owner signed in locally and selected Juniper Creek. The band had a six-day-old pitch, a four-day-old calendar hold, a three-day-old show folder and a two-day-old venue contact. The walkthrough used touch in Chromium at 390 × 844 CSS pixels, a production web build, the Nest API, disposable PostgreSQL and mock providers.

| 1. Sign in | 2. Open Review approvals on Home |
| --- | --- |
| ![Local sign-in screen](01-sign-in.png) | ![Home shows four waiting requests and names the oldest pitch to The Pet Shop](02-home.png) |
| **3. Review the oldest pitch** | **4. Scroll to the hold and tap Approve** |
| ![Needs a decision opens at the six-day-old pitch](03-review.png) | ![The March 14 hold includes the venue, time, Approve and Reject](04-hold.png) |
| **5. Tap Ready to carry out to check the approved hold** | **6. Tap Reject on the folder, then Confirm reject** |
| ![Approval saved sits below the phone header](05-approved.png) | ![The old receipt has cleared and the reason is optional](06-confirm-reject.png) |
| **7. Check the rejection receipt** | **8. Tap Home** |
| ![Set aside appears below the header and the contact still waits](07-rejected.png) | ![Two requests need a decision and one is approved, accounting for the header total of three](08-home.png) |

The test reads back all four requests through the API. The calendar hold was approved, the folder was rejected, and the pitch and contact stayed pending. None had an execution attempt.

A second case compares all six counts on Home, in the header and in Approvals for an owner and a member. It checks that the member sees the proposed folder without seeing the older owner-only social post.

With a disposable test database configured, run `pnpm test:e2e e2e/approvals-waiting.spec.ts`. The eight viewport captures are written to `apps/web/e2e-artifacts/mobile-390/approvals-waiting/`.
