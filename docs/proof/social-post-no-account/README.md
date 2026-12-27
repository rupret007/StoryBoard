# Approving captions without a connected account

[Social immediately after Approve & post at 390 × 844](social-390x844.png)

In Chromium, an Admin opened a four-platform drop, edited the Facebook caption and tapped **Approve & post**. The receipt and **Download CSV** were visible together. Selecting the approval month and downloading the file returned four rows, including the edited caption. The local test used the Next.js Social page and the API services with an in-memory database fixture and a test session. There were zero provider calls.

## Fail-first check

Use the branch tests on both revisions. In a clean checkout with dependencies installed and Prisma generated, build the shared package and API for each revision before running the tests. The API tests load compiled JavaScript.

```bash
pnpm --filter @storyboard/shared build
pnpm --filter @storyboard/api exec nest build -b swc
node --test --test-reporter=spec apps/api/test/{social-execution-safety,social-approve-behavior}.test.mjs apps/web/test/{approvals-one-tap,social-composer-speed}.test.mjs
```

| Production sources | Passed | Failed | Observation |
| --- | ---: | ---: | --- |
| Main at `f6bd74bc` | 99 | 4 | Both routes saved a failed approval. Both web assertions received generic messages. |
| Repair at `5efc8329` | 103 | 0 | Both routes confirmed the approval, retained the CSV caption and recorded zero sends. |

The two API regressions also failed on `69c80a9d`. The publisher rejected both with “The approved account is unavailable or changed. Nothing was sent.” Connected-account tests cover one provider call under concurrent execution, simulated delivery, existing receipts and unknown outcomes.
