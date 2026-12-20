import "reflect-metadata";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const reminders = require("../dist/workflow-automation/show-day-reminders.js");
const { ShowDayReminderService } = require("../dist/workflow-automation/show-day-reminder.service.js");
const { WorkflowTelegramService } = require("../dist/workflow-automation/workflow-telegram.service.js");
const readiness = require("../dist/calendar-feed/show-day-readiness.js");

const ARTIST = "artist-show";
const EVENT = "event-show";

test("show day copy stays free of dashes and contact details", () => {
  for (const kind of ["preshow", "load_in", "set", "settlement"]) {
    const text = reminders.showDayAlertCopy(kind, { calendarFeedCurrent: false, showPacketCurrent: true });
    assert.doesNotMatch(text, /[\u2010-\u2015\u2212-]/);
    assert.doesNotMatch(text, /@/);
    reminders.assertCleanAlertCopy(text);
  }
});

test("calendar feed and offline packet currentness stay band scoped", () => {
  const now = new Date("2026-12-20T18:00:00.000Z");
  assert.equal(readiness.calendarFeedIsCurrent({
    activeTokenCount: 1,
    eventStartsAt: now,
    eventArtistId: ARTIST,
    expectedArtistId: ARTIST,
    now
  }), true);
  assert.equal(readiness.calendarFeedIsCurrent({
    activeTokenCount: 0,
    eventStartsAt: now,
    eventArtistId: ARTIST,
    expectedArtistId: ARTIST,
    now
  }), false);
  assert.equal(readiness.showPacketIsCurrent({
    eventArtistId: ARTIST,
    expectedArtistId: ARTIST,
    eventUpdatedAt: now,
    setlistId: "set-1",
    setlistArtistId: "other-band",
    setlistUpdatedAt: now
  }), false);
});

test("persisted dedupe survives a simulated worker restart and never double sends", async () => {
  const dedupe = new Map();
  const sends = [];
  const prisma = {
    client: {
      artist: {
        findUnique: async () => ({
          id: ARTIST,
          name: "Secret Band Name",
          telegramUrgentEnabled: true,
          telegramChatId: "12345",
          telegramNotifyCategories: { approvals: false, overdueTasks: false, staleFollowUps: false, showDay: true }
        })
      },
      bandEvent: {
        findMany: async () => [{
          id: EVENT,
          startsAt: new Date("2026-12-20T20:00:00.000Z"),
          loadInAt: new Date("2026-12-20T18:10:00.000Z"),
          setAt: new Date("2026-12-20T21:00:00.000Z"),
          endsAt: new Date("2026-12-20T23:00:00.000Z"),
          curfewAt: null,
          timezone: "UTC",
          updatedAt: new Date("2026-12-20T12:00:00.000Z"),
          setlistId: "set-1",
          settlement: null
        }]
      },
      calendarFeedToken: { count: async () => 1 },
      setlist: { findFirst: async () => ({ artistId: ARTIST, updatedAt: new Date("2026-12-20T12:00:00.000Z") }) },
      telegramUrgentDedupe: {
        create: async ({ data }) => {
          const key = `${data.artistId}:${data.dedupeKey}`;
          if (dedupe.has(key)) {
            const error = new Error("Unique constraint failed");
            error.code = "P2002";
            throw error;
          }
          dedupe.set(key, { ...data });
          return data;
        },
        update: async ({ where, data }) => {
          const key = `${where.artistId_dedupeKey.artistId}:${where.artistId_dedupeKey.dedupeKey}`;
          Object.assign(dedupe.get(key), data);
          return dedupe.get(key);
        }
      }
    }
  };
  const telegram = new WorkflowTelegramService(prisma, { log: async () => {} }, { get: () => undefined });
  telegram.useSendAdapters({
    sendReal: async () => { throw new Error("real adapter"); },
    sendMock: async (input) => {
      sends.push(input.text);
      return { mode: "mock", messageId: sends.length };
    }
  });
  const first = new ShowDayReminderService(prisma, telegram);
  const now = new Date("2026-12-20T18:00:00.000Z");
  const firstScan = await first.scanArtist(ARTIST, now);
  assert.ok(firstScan.sends >= 1);
  const afterFirst = sends.length;
  const restarted = new ShowDayReminderService(prisma, telegram);
  const secondScan = await restarted.scanArtist(ARTIST, now);
  assert.equal(secondScan.sends, 0);
  assert.equal(sends.length, afterFirst);
  for (const text of sends) {
    assert.doesNotMatch(text, /Secret Band Name|12345|@/);
    assert.doesNotMatch(text.split("\n").slice(2).join("\n"), /[\u2010-\u2015\u2212-]/);
  }
});
