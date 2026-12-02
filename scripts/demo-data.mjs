export const DEMO_ARTIST_SLUG = "demo-band";

const venueExamples = [
  ["Example Hall", 250],
  ["Sample Tavern", 90],
  ["Mock Lantern Room", 140],
  ["Placeholder Pavilion", 300],
  ["Example Courtyard", 180],
  ["Sample Listening Room", 75],
  ["Mock Paper Stage", 120],
  ["Placeholder Loft", 100],
  ["Example Garden Stage", 220],
  ["Sample Brick Room", 160],
  ["Mock Marquee", 200],
  ["Placeholder Studio", 80]
];

export function buildDemoWorkspace(now) {
  function futureDay(days) {
    const date = new Date(now);
    date.setUTCHours(12, 0, 0, 0);
    date.setUTCDate(date.getUTCDate() + days);
    return date;
  }
  const city = "Example Junction";
  const region = "Sample Valley";
  const minFeeMinor = 45000;

  return {
    artist: { name: "Demo Band", slug: DEMO_ARTIST_SLUG },
    bookingProfile: {
      homeCity: city,
      homeRegion: region,
      genres: ["Paper Lantern Pop", "Cardboard Groove"],
      targetCapacityMin: 75,
      targetCapacityMax: 300,
      bookingPitch: "Fictional press-kit draft. Demo Band plays an upbeat Paper Lantern Pop set for imaginary rooms in Sample Valley.",
      pressKitUrl: "https://example.com/demo-band/press-kit",
      liveVideoUrl: "https://example.org/demo-band/live-video"
    },
    lineup: [
      { name: "Example Performer", roles: ["Vocals", "Keys"] },
      { name: "Sample Performer", roles: ["Drums"] }
    ],
    bookingAgentSettings: {
      enabled: false,
      killSwitchEngaged: true,
      autonomyLevel: "draft_only",
      minFeeMinor,
      blackoutDates: [21, 35].map((days) => futureDay(days).toISOString().slice(0, 10))
    },
    venues: venueExamples.map(([name, capacity], index) => {
      const ref = name.toLowerCase().replaceAll(" ", "-");
      return {
        ref,
        venue: { name, city, region, capacity, notes: "Fictional demo venue." },
        contact: {
          fullName: `Sample booking desk at ${name}`,
          contactKind: "venue_staff",
          role: "Booking desk",
          email: `booking+${ref}@example.com`,
          notes: "Fictional demo contact."
        },
        prospect: {
          kind: "venue",
          status: index < 4 ? "converted" : index < 8 ? "qualified" : "discovered",
          websiteUrl: `https://example.com/venues/${ref}`,
          sourceSystem: "demo",
          sourceRef: ref
        }
      };
    }),
    opportunities: [
      {
        venueRef: "example-hall",
        title: "Example Hall headline set",
        stage: "target",
        targetDate: futureDay(14),
        task: { title: "Review the sample venue fit", status: "todo", dueAt: futureDay(3) }
      },
      {
        venueRef: "sample-tavern",
        title: "Sample Tavern early show",
        stage: "outreach",
        targetDate: futureDay(28),
        task: { title: "Review the sample first pitch", status: "in_progress", dueAt: futureDay(5) }
      },
      {
        venueRef: "mock-lantern-room",
        title: "Mock Lantern Room listening set",
        stage: "conversation",
        targetDate: futureDay(42),
        task: { title: "Compare fictional date options", status: "todo", dueAt: futureDay(7) }
      },
      {
        venueRef: "placeholder-pavilion",
        title: "Placeholder Pavilion showcase",
        stage: "offer",
        targetDate: futureDay(56),
        proposedFeeMinor: 60000,
        proposedCurrency: "USD",
        task: { title: "Review the sample offer terms", status: "todo", dueAt: futureDay(10) }
      }
    ],
    templates: [
      {
        kind: "pitch_first",
        name: "Sample first pitch",
        active: true,
        bodyTemplate: "Subject: [Fictional sample] Booking inquiry from {{artistName}}\n\nHi {{contactName}},\n\n{{bookingPitch}}\n\nWould you consider a sample show at {{prospectName}}?\n{{pressKitUrl}}"
      },
      {
        kind: "pitch_followup",
        name: "Sample follow-up pitch",
        active: true,
        bodyTemplate: "Subject: [Fictional sample] Following up from {{artistName}}\n\nHi {{contactName}},\n\nDo any imaginary dates suit {{prospectName}}?\n\nThanks,\n{{artistName}}"
      }
    ]
  };
}
