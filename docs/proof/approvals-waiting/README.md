# Returning to four requests on a phone

Chromium, 390 × 844 CSS pixels, touch enabled. This local run used the production web build, the Nest API, a disposable PostgreSQL database and mock providers. All eight images show the viewport at the time of the tap or result.

| Home before scrolling | After approving the hold | After rejecting the folder |
| --- | --- | --- |
| ![Home shows four waiting requests and Review approvals above setup](02-home.png) | ![Approval saved below the header, with the hold ready to carry out](05-approved.png) | ![Set aside below the header, with the contact still waiting](07-rejected.png) |

1. [Sign in locally](01-sign-in.png) and select Juniper Creek. Home shows **4 requests are waiting for you**.
2. Tap **Review approvals**. [Needs a decision](03-review.png) opens at the six-day-old pitch. The other requests are a four-day-old calendar hold, a three-day-old folder and a two-day-old venue contact.
3. Scroll to [the hold at The Pet Shop](04-hold.png) and tap **Approve**. The hold moves to **Approved - ready to carry out**. The owner leaves it there.
4. Tap **Reject** on the folder. The previous receipt clears. Leave the reason blank and tap [Confirm reject](06-confirm-reject.png).
5. Tap [Home](08-home.png). Two decisions remain. The header counts three items because it also includes the approved hold awaiting execution.

PostgreSQL recorded the hold as approved and the folder as rejected. The pitch and contact stayed pending. None of the four requests had an execution attempt.

With the repository’s disposable test database configured, run `pnpm test:e2e e2e/approvals-waiting.spec.ts`. The test refreshes the PNGs under `apps/web/e2e-artifacts/mobile-390/approvals-waiting/`. A second case checks that a member sees only requests they can decide.
