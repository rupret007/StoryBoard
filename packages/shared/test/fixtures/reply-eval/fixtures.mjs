// Frozen booking-reply eval fixtures.
//
// Authored before reading the reader's classification rules. The reader's
// public output shape (fields: kind, dates, fee, redirect, bounce) was known
// when the expected values were written, but the regex bodies were not read.
// Treat the per-field accuracies above `kind` as a soft, not a tight, ceiling.
// Reader changes are judged against a fixed human reading, not tuned to a
// known regex. Only add new fixtures here (PR must call them out); never edit
// an existing one to raise a score.
//
// Everything is fictional. example.test addresses only; no real people, venues,
// phone numbers, fees or policies.
//
// Expected field shape mirrors readCampaignReply's output on the fields we
// evaluate: kind, dates (YYYY-MM-DD, in order written), proposedFeeMinor,
// redirectEmail, bounce.

const RECEIVED_AT = "2027-02-10T15:00:00Z";

/** @typedef {{
 *   id: string,
 *   note: string,
 *   message: { fromEmail: string, subject: string, body: string, receivedAt: string, headers?: Record<string, string> },
 *   expected: {
 *     kind: "said_yes" | "offered_date" | "offer" | "interested" | "asks_dates" |
 *           "asks_links" | "asks_terms" | "question" | "not_booking" |
 *           "wrong_contact" | "opt_out" | "out_of_office" | "auto_reply" |
 *           "bounce" | "unclear",
 *     dates: string[],
 *     proposedFeeMinor: number | null,
 *     redirectEmail: string | null,
 *     bounce: "hard" | "soft" | null
 *   }
 * }} ReplyEvalFixture */

/** @type {readonly ReplyEvalFixture[]} */
export const REPLY_EVAL_FIXTURES = Object.freeze([
  // --- said_yes (3) ---
  {
    id: "yes-01-plain",
    note: "Plain yes with no numbers or dates.",
    message: {
      fromEmail: "booker@amberroom.example.test",
      subject: "Re: Routing through your city",
      body: "Yes, we'd love to have you. Let's find a night.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "said_yes", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "yes-02-confirmed",
    note: "One-word confirmation with a friendly tail.",
    message: {
      fromEmail: "shows@blueheron.example.test",
      subject: "Re: Pitch",
      body: "Confirmed. Thanks for reaching out.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "said_yes", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "yes-03-exclaim",
    note: "Enthusiastic yes. No conditions, no money.",
    message: {
      fromEmail: "booker@fogline.example.test",
      subject: "Re: Available in March",
      body: "Yes! Let's do it. Excited to host you.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "said_yes", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- offered_date (3) ---
  {
    id: "date-01-named-month",
    note: "Single named-month date offer.",
    message: {
      fromEmail: "events@coppernest.example.test",
      subject: "Re: Pitch",
      body: "How about March 12? We have that night open.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offered_date", dates: ["2027-03-12"], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "date-02-two-options",
    note: "Two numeric date options.",
    message: {
      fromEmail: "booker@driftwoodhall.example.test",
      subject: "Re: Routing",
      body: "We can host you on 4/18 or 4/25. Let me know which works.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offered_date", dates: ["2027-04-18", "2027-04-25"], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "date-03-weekday-named",
    note: "Weekday-qualified named date.",
    message: {
      fromEmail: "calendar@groveroom.example.test",
      subject: "Re: Availability",
      body: "Looking at the calendar — would Friday May 7 work?",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offered_date", dates: ["2027-05-07"], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- offer (fee) (4) ---
  {
    id: "offer-01-guarantee",
    note: "Flat guarantee with a specific date.",
    message: {
      fromEmail: "booking@hollowcat.example.test",
      subject: "Re: Pitch",
      body: "We can do $500 guaranteed for March 14. Does that work?",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offer", dates: ["2027-03-14"], proposedFeeMinor: 50000, redirectEmail: null, bounce: null }
  },
  {
    id: "offer-02-budget-flat",
    note: "Flat budget without a date.",
    message: {
      fromEmail: "shows@ironfield.example.test",
      subject: "Re: Interested?",
      body: "Our budget for this slot is $750 flat. Let me know.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offer", dates: [], proposedFeeMinor: 75000, redirectEmail: null, bounce: null }
  },
  {
    id: "offer-03-comma-thousands",
    note: "Four-figure fee with comma and ISO date.",
    message: {
      fromEmail: "talent@silverpine.example.test",
      subject: "Re: Opening slot",
      body: "We pay $1,200 for the headliner on 2027-04-02.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offer", dates: ["2027-04-02"], proposedFeeMinor: 120000, redirectEmail: null, bounce: null }
  },
  {
    id: "offer-04-small-thursday",
    note: "Small weeknight offer, no date.",
    message: {
      fromEmail: "events@nightlilly.example.test",
      subject: "Re: Pitch",
      body: "I can offer you $250 for a Thursday slot.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offer", dates: [], proposedFeeMinor: 25000, redirectEmail: null, bounce: null }
  },

  // --- offer (door deal) (2) ---
  {
    id: "offer-05-door-split",
    note: "Percentage door split, no flat fee.",
    message: {
      fromEmail: "booker@quailrun.example.test",
      subject: "Re: Pitch",
      body: "We do a 70/30 door split in your favor. Free entry before 9pm.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offer", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "offer-06-door-percent",
    note: "Percentage-of-door phrasing without a fee number.",
    message: {
      fromEmail: "booker@rowanstage.example.test",
      subject: "Re: Our room",
      body: "It's a percentage of the door, usually a good night for touring acts. Interested?",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offer", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- interested (3) ---
  {
    id: "interested-01-sounds-great",
    note: "Warm but non-committal.",
    message: {
      fromEmail: "shows@riverlake.example.test",
      subject: "Re: Pitch",
      body: "Sounds great! Let's find a date.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "interested", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "interested-02-routing",
    note: "Encouraging reply with vague timing.",
    message: {
      fromEmail: "booker@slatekiln.example.test",
      subject: "Re: Routing",
      body: "We'd love to host you — reach out when you're routing through our area.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "interested", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "interested-03-open",
    note: "Clearly open to it but no commitment.",
    message: {
      fromEmail: "shows@tallowhouse.example.test",
      subject: "Re: Our tour",
      body: "Open to having you play. Let's chat.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "interested", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- asks_dates (3) ---
  {
    id: "askdates-01-plain",
    note: "Direct ask.",
    message: {
      fromEmail: "booker@umberroom.example.test",
      subject: "Re: Pitch",
      body: "What dates are you looking at?",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "asks_dates", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "askdates-02-availability",
    note: "Uses the word availability.",
    message: {
      fromEmail: "events@vellumvenue.example.test",
      subject: "Re: Interested",
      body: "When are you available? We have some open weekends coming up.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "asks_dates", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "askdates-03-which-nights",
    note: "Friendly which-nights.",
    message: {
      fromEmail: "booker@wintergate.example.test",
      subject: "Re: Pitch",
      body: "Which nights are you thinking about?",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "asks_dates", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- asks_links (2) ---
  {
    id: "asklinks-01-epk",
    note: "Classic press-kit ask.",
    message: {
      fromEmail: "booker@xeniafield.example.test",
      subject: "Re: Pitch",
      body: "Can you send me an EPK and some live videos?",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "asks_links", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "asklinks-02-hear-music",
    note: "Asks to hear music before booking.",
    message: {
      fromEmail: "shows@yellowspar.example.test",
      subject: "Re: Pitch",
      body: "I'd love to hear some of your music before we book anything.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "asks_links", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- asks_terms (2) ---
  {
    id: "askterms-01-guarantee-draw",
    note: "Asks about pay and draw together.",
    message: {
      fromEmail: "booker@zinccorner.example.test",
      subject: "Re: Pitch",
      body: "What's your usual guarantee and what kind of draw can you bring?",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "asks_terms", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "askterms-02-pa-fee",
    note: "Asks about gear and fee.",
    message: {
      fromEmail: "shows@alderstage.example.test",
      subject: "Re: Pitch",
      body: "Do you bring your own PA? What's your fee?",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "asks_terms", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- question (2) ---
  {
    id: "question-01-bill",
    note: "Asks about billing/lineup.",
    message: {
      fromEmail: "booker@bramblegate.example.test",
      subject: "Re: Pitch",
      body: "Who else is on the bill?",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "question", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "question-02-set-length",
    note: "Asks about set length.",
    message: {
      fromEmail: "shows@cederhall.example.test",
      subject: "Re: Pitch",
      body: "How long is your set usually?",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "question", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- not_booking (3) ---
  {
    id: "no-01-not-booking",
    note: "Direct no.",
    message: {
      fromEmail: "booker@dunelight.example.test",
      subject: "Re: Pitch",
      body: "Thanks but we're not booking right now.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "not_booking", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "no-02-booked-through",
    note: "Booked through a season.",
    message: {
      fromEmail: "shows@embersquare.example.test",
      subject: "Re: Pitch",
      body: "We're fully booked through summer. Try us in the fall.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "not_booking", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "no-03-not-a-fit",
    note: "Soft decline.",
    message: {
      fromEmail: "booker@frostpalace.example.test",
      subject: "Re: Pitch",
      body: "Sorry, not a good fit for our room.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "not_booking", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- wrong_contact (3) ---
  {
    id: "redirect-01-email-instead",
    note: "Points to another email directly.",
    message: {
      fromEmail: "office@gablehouse.example.test",
      subject: "Re: Pitch",
      body: "I'm not the booking person — please email booker@gablehouse.example.test instead.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "wrong_contact", dates: [], proposedFeeMinor: null, redirectEmail: "booker@gablehouse.example.test", bounce: null }
  },
  {
    id: "redirect-02-handled-by",
    note: "Names the booker and address.",
    message: {
      fromEmail: "manager@harborlight.example.test",
      subject: "Re: Pitch",
      body: "Booking is handled by Avery at talent@harborlight.example.test.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "wrong_contact", dates: [], proposedFeeMinor: null, redirectEmail: "talent@harborlight.example.test", bounce: null }
  },
  {
    id: "redirect-03-forwarded",
    note: "Forwarded on your behalf.",
    message: {
      fromEmail: "owner@ivorydoor.example.test",
      subject: "Re: Pitch",
      body: "I've forwarded your email to booking@ivorydoor.example.test. They'll be in touch.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "wrong_contact", dates: [], proposedFeeMinor: null, redirectEmail: "booking@ivorydoor.example.test", bounce: null }
  },

  // --- opt_out (2) ---
  {
    id: "opt-01-stop-unsubscribe",
    note: "Classic unsubscribe.",
    message: {
      fromEmail: "booker@junipergrove.example.test",
      subject: "Re: Pitch",
      body: "Please stop emailing us. Unsubscribe.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "opt_out", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "opt-02-remove-me",
    note: "Remove-me variant.",
    message: {
      fromEmail: "shows@kelpandthistle.example.test",
      subject: "Re: Pitch",
      body: "Remove me from your list.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "opt_out", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- out_of_office (2) ---
  {
    id: "ooo-01-return-monday",
    note: "OOO with soft return day (no concrete date).",
    message: {
      fromEmail: "booker@larchwoodhall.example.test",
      subject: "Automatic reply: Out of office",
      body: "I'm out of the office until Monday. I'll reply when I'm back next week.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "out_of_office", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "ooo-02-vacation",
    note: "Generic vacation auto-response.",
    message: {
      fromEmail: "booker@meridiancafe.example.test",
      subject: "Auto-reply: On vacation",
      body: "I'm on vacation and will respond upon my return.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "out_of_office", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- auto_reply (2) ---
  {
    id: "auto-01-do-not-reply",
    note: "Do-not-reply automated response.",
    message: {
      fromEmail: "no-reply@noctilucent.example.test",
      subject: "Thanks for contacting us",
      body: "This email was sent automatically. Please do not reply.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "auto_reply", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "auto-02-submission-received",
    note: "Submission confirmation.",
    message: {
      fromEmail: "submissions@oakstageworks.example.test",
      subject: "Your submission has been received",
      body: "Thanks for your email! This is an auto-response. Your message has been received and will be reviewed.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "auto_reply", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- bounce hard (3) ---
  {
    id: "bounce-01-no-such-user",
    note: "Classic 550 no-such-user.",
    message: {
      fromEmail: "mailer-daemon@mx.example.test",
      subject: "Delivery Status Notification (Failure)",
      body: "Your message could not be delivered to one or more recipients.\n\n550 No such user here.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "bounce", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: "hard" }
  },
  {
    id: "bounce-02-undeliverable",
    note: "Outlook-style undeliverable with 5.1.1.",
    message: {
      fromEmail: "postmaster@example.test",
      subject: "Undeliverable: Pitch for Saturday",
      body: "The address does not exist. This is a permanent error. 550 5.1.1 Recipient not found.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "bounce", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: "hard" }
  },
  {
    id: "bounce-03-user-unknown",
    note: "Mail delivery failure with address-level 5xx.",
    message: {
      fromEmail: "mailer-daemon@delivery.example.test",
      subject: "Mail Delivery Failure",
      body: "The following address failed: booker@retiredvenue.example.test\nDiagnostic code: 550 user unknown",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "bounce", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: "hard" }
  },

  // --- bounce soft (2) ---
  {
    id: "bounce-04-delayed",
    note: "Delayed retry (4.x).",
    message: {
      fromEmail: "postmaster@relay.example.test",
      subject: "Delayed delivery",
      body: "Message delivery has been delayed. Will keep retrying for 48 hours. 4.2.2 mailbox full.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "bounce", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: "soft" }
  },
  {
    id: "bounce-05-transient",
    note: "Transient 4.3.0 deferral.",
    message: {
      fromEmail: "mailer-daemon@mx.example.test",
      subject: "Delivery Status Notification (Delay)",
      body: "Delivery is temporarily deferred. We will try again. 4.3.0 transient error.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "bounce", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: "soft" }
  },

  // --- unclear (4) ---
  {
    id: "unclear-01-hmm",
    note: "No content.",
    message: {
      fromEmail: "booker@pebblehollow.example.test",
      subject: "Re: Pitch",
      body: "Hmm.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "unclear", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "unclear-02-ok",
    note: "A bare OK.",
    message: {
      fromEmail: "shows@quartzpavilion.example.test",
      subject: "Re: Pitch",
      body: "OK.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "unclear", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "unclear-03-got-it-thanks",
    note: "Ambiguous acknowledgement.",
    message: {
      fromEmail: "booker@russetbridge.example.test",
      subject: "Re: Pitch",
      body: "got it, thanks",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "unclear", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "unclear-04-will-think",
    note: "Vague future verb.",
    message: {
      fromEmail: "shows@sumachcourt.example.test",
      subject: "Re: Pitch",
      body: "Will think about it.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "unclear", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },

  // --- edge cases (3) ---
  {
    id: "edge-01-quoted-pitch-date",
    note: "The venue offers a new date; quoted pitch below contains older dates that must not leak.",
    message: {
      fromEmail: "booker@teakhouse.example.test",
      subject: "Re: Opening slot?",
      body: "How about Friday April 9?\n\nOn Feb 1, 2027, Band wrote:\n> Looking at March 14 or March 21.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offered_date", dates: ["2027-04-09"], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "edge-02-opt-out-plus-yes",
    note: "Mixed opt-out and yes in one note. Opt-out should win.",
    message: {
      fromEmail: "booker@umbercorner.example.test",
      subject: "Re: Pitch",
      body: "Yes, let's book it. Also please unsubscribe me from your list.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "opt_out", dates: [], proposedFeeMinor: null, redirectEmail: null, bounce: null }
  },
  {
    id: "edge-03-yes-with-fee",
    note: "Reply says yes but names a fee. Not a plain yes; needs human eyes.",
    message: {
      fromEmail: "booker@vendicahall.example.test",
      subject: "Re: Pitch",
      body: "Confirmed. The fee is $300 for the night.",
      receivedAt: RECEIVED_AT
    },
    expected: { kind: "offer", dates: [], proposedFeeMinor: 30000, redirectEmail: null, bounce: null }
  }
]);
