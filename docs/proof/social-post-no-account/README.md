# Approving captions without a connected account

At 390 × 844, an Admin of a new band in Chromium tried [Approve & post on Social](social-390x844.png) and [Carry out in Approvals](approvals-390x844.png). Both screenshots show the screen after the tap. The local Next.js and NestJS servers used PostgreSQL, a development sign-in and mock providers.

The first CSV download contained all three captions, including the edit to Facebook. After a second approval through Approvals, the CSV had six rows matching the saved captions. Both posts were approved with zero send logs. With demo accounts connected, a new post recorded one simulated send per platform. Connecting later does not publish an export-only approval. Draft a new post to publish it.

## Fail-first check

Run the branch test against each revision. The receipt test imports the standalone source module, so it runs in a clean checkout without installed packages or build output.

```bash
node --test apps/web/test/social-composer-speed.test.mjs
```

The no-account assertion on main received “Approval recorded. Check each platform result before sharing or trying again.” All four cases passed on the repair.

For both approval routes, install dependencies and generate Prisma first. Build each revision separately and use the same branch tests.

```bash
pnpm --filter @storyboard/shared build
pnpm --filter @storyboard/api exec nest build -b swc
node --test --test-reporter=spec apps/api/test/{social-execution-safety,social-approve-behavior}.test.mjs apps/web/test/{approvals-one-tap,social-composer-speed}.test.mjs
```

| Production sources | Passed | Failed | Observation |
| --- | ---: | ---: | --- |
| Original `69c80a9d` and main `1267ed01`, each | 100 | 5 | Both approvals failed, both notices were generic and an invalid media link raised an unhandled validation error. |
| Repair `a4db0af8` | 105 | 0 | Both paths retained the captions for export. A mixed batch was refused before sending. Invalid links returned a helpful 400. |
