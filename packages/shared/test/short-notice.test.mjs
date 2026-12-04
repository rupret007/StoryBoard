import test from "node:test";
import assert from "node:assert/strict";
import {
  SHORT_NOTICE_BODY, SHORT_NOTICE_SUBJECT, bookingCopyLintViolations, sameMarket, shortNoticeCampaignName, shortNoticeCreateSchema,
  shortNoticeFollowUpDays, shortNoticeQuerySchema, shortNoticeWindow, templateVariableErrors
} from "../dist/index.js";

test("the window runs to the coming Sunday, plus whole weeks", () => {
  assert.deepEqual(shortNoticeWindow("2026-12-04", 1), { start: "2026-12-04", end: "2026-12-06", days: 2 }, "Friday: this weekend");
  assert.deepEqual(shortNoticeWindow("2026-12-04", 3), { start: "2026-12-04", end: "2026-12-20", days: 16 });
  assert.equal(shortNoticeWindow("2026-12-06", 1).end, "2026-12-13", "on a Sunday, the next weekend");
  assert.equal(shortNoticeWindow("2026-12-07", 1).end, "2026-12-13");
  assert.equal(shortNoticeWindow("2026-12-04", 99).end, shortNoticeWindow("2026-12-04", 8).end, "capped");
});

test("follow-ups come quickly, names read plainly, and markets match loosely", () => {
  assert.deepEqual([1, 2, 3, 8].map(shortNoticeFollowUpDays), [1, 2, 3, 3]);
  assert.equal(shortNoticeCampaignName("Oklahoma City", ["2026-12-05", "2026-12-12"]), "Oklahoma City short notice: Dec 5 to Dec 12");
  assert.equal(shortNoticeCampaignName("Oklahoma City", ["2026-12-05"]), "Oklahoma City short notice: Dec 5");
  assert.equal(shortNoticeCampaignName("Oklahoma City", []), "Oklahoma City short notice");
  assert.equal(sameMarket(" Oklahoma  City", "oklahoma city"), true);
  assert.equal(sameMarket("Norman", "Oklahoma City"), false);
  assert.equal(sameMarket(null, "Oklahoma City"), false);
});

test("templates use known variables and pass the copy lint; inputs are strict", () => {
  assert.deepEqual(templateVariableErrors(SHORT_NOTICE_SUBJECT), []);
  assert.deepEqual(templateVariableErrors(SHORT_NOTICE_BODY), []);
  assert.deepEqual(bookingCopyLintViolations(`${SHORT_NOTICE_SUBJECT}\n${SHORT_NOTICE_BODY}`), []);
  assert.doesNotMatch(SHORT_NOTICE_BODY, /—/);
  assert.equal(shortNoticeQuerySchema.parse({ weeks: "2" }).weeks, 2);
  assert.equal(shortNoticeQuerySchema.safeParse({ city: "x", weeks: "0" }).success, false);
  assert.equal(shortNoticeCreateSchema.safeParse({ city: "x", weeks: 1, prospectIds: [] }).success, false);
  assert.equal(shortNoticeCreateSchema.safeParse({ city: "x", weeks: 1, prospectIds: Array.from({ length: 26 }, (_, i) => `p${i}`) }).success, false);
  assert.equal(shortNoticeCreateSchema.safeParse({ city: "x", weeks: 1, prospectIds: ["p1"], deliveryMode: "send" }).success, false);
});
