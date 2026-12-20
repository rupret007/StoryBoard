import type { BandAutomationView } from "./automation-policy";

export type HomeMetric =
  | {
      state: "available";
      value: number;
    }
  | {
      state: "not_tracked";
    }
  | {
      state: "not_connected";
    }
  | {
      state: "unavailable";
    };

export type HomeScorecard = {
  artistId: string;
  asOf: string;
  period: "all_time";
  workspace: "live" | "sample";
  venuesResearched: HomeMetric;
  pitchesSent: HomeMetric;
  bookingReplies: HomeMetric;
  showsBooked: HomeMetric;
  postsScheduled: HomeMetric;
  postsPublished: HomeMetric;
};

export type HomeAutomationSummary = Pick<
  BandAutomationView,
  | "artistId"
  | "settings"
  | "canEdit"
  | "today"
  | "inQuietHours"
>;
