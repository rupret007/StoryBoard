# Approving captions without a connected account

Playwright captured [Approve & post on Social](social-390x844.png) and [Carry out in Approvals](approvals-390x844.png) immediately after each tap at 390 × 844 in Chromium. The run used production sources at `36c83475`, local Next.js and NestJS development servers, PostgreSQL, Redis, a new band with an Admin, and mock providers.

The first CSV contained three captions, including the Facebook edit. After Carry out, the next CSV contained all six captions. Both posts stayed approved with zero send logs. Connecting demo accounts later left those approvals unchanged. A new drop recorded one simulated send per platform.

## Regression checks

With dependencies installed and Prisma generated, keep the tests from `36c83475` and build the production sources of each revision separately.

```bash
pnpm --filter @storyboard/shared build
pnpm --filter @storyboard/api exec nest build -b swc
node --test --test-reporter=spec apps/api/test/{social-execution-safety,social-approve-behavior,social-recorded-show}.test.mjs apps/web/test/{approvals-one-tap,social-composer-speed,social-month-export}.test.mjs
```

| Production sources | Checks | Passed | Failed |
| --- | --- | ---: | ---: |
| Original `69c80a9d` | Both API cases matching `with no account keeps` | 0 | 2 |
| Main `ceedd604` | Six files above | 109 | 7 |
| Repair `36c83475` | Same six files | 116 | 0 |

On the original revision both routes threw “The approved account is unavailable or changed. Nothing was sent.” On main, both approvals failed, three notice assertions failed and two input errors lacked a 400 response. The earlier four-file check, excluding `social-recorded-show` and `social-month-export`, also passed all 109 cases when rerun on `890bf91a`.

The Playwright case in `apps/web/e2e/social-approval.spec.ts` checks the downloaded rows and tests both edges of each notice for overlap. With three other approvals waiting, the Carry out notice started 8 px from the top, behind the 64 px phone header. At `36c83475` it starts below the header. The no-account case and the connected-account lost-response replay both passed. API and web `tsc --noEmit` passed.
