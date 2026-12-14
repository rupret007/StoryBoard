/**
 * Every take-off repro from rounds 1–4, plus hostile list and schedule variants.
 * Unit tests and manager evals both call failingOptOutFixtures().
 */
import { classifyBookingAgentReply, readTakeOff, type TakeOffRead } from "./booking-agent-replies";
import { readCampaignReply } from "./campaign-reply-read";
import { readLoggedReply } from "./logged-reply";

export type OptOutFixture = {
  id: string;
  text: string;
  takeOff: Exclude<TakeOffRead, "none"> | "none";
};

const row = (id: string, text: string, takeOff: OptOutFixture["takeOff"]): OptOutFixture => ({ id, text, takeOff });

export const optOutFixtures: readonly OptOutFixture[] = [
  // Round 3. A list or the end of a clause opts out. A date, hold or guest list does not.
  row("bare-off", "Take us off.", "opt_out"),
  row("bare-off-bang", "Take us off!", "opt_out"),
  row("bare-question", "can you take us off?", "ambiguous"),
  row("please-the-list", "Please take us off the list.", "opt_out"),
  row("please-your-list", "Please take me off your list.", "opt_out"),
  row("mailing-list", "take us off your mailing list", "opt_out"),
  row("the-list-upper", "TAKE US OFF THE LIST", "opt_out"),
  row("email-list", "take me off your email list", "opt_out"),
  row("our-newsletter", "take us off our newsletter list", "opt_out"),
  row("thanks", "take us off, thanks", "opt_out"),
  row("try-again-later", "Take us off. Try again later", "opt_out"),
  row("list-then-june", "Please take me off your list. How about June 8?", "ambiguous"),
  row("move-the-date", "can you take us off the 12th and move us to the 19th?", "schedule"),
  row("hold-list", "take us off the hold list for the 18th", "ambiguous"),
  row("friday-double", "Please take us off Friday, we double booked", "schedule"),
  row("the-12th", "TAKE US OFF THE 12TH", "schedule"),
  row("monday", "take us off Monday", "schedule"),
  row("the-18th", "take us off the 18th", "schedule"),
  row("dec-12", "please take me off Dec 12", "schedule"),
  row("calendar-saturday", "take us off the calendar for Saturday", "schedule"),
  row("the-show", "take us off the show on the 19th", "schedule"),
  row("the-booking", "take us off the booking", "schedule"),
  row("off-hold", "Take us off hold", "schedule"),
  row("third-and-tenth", "take me off the 3rd and add the 10th", "schedule"),
  row("slash-date", "can you take us off 12/19?", "schedule"),
  row("next-friday", "take us off next Friday", "schedule"),
  row("the-bill", "Take us off the bill", "schedule"),
  row("june-8", "please take me off June 8", "schedule"),
  row("our-hold-friday", "take us off our hold for Friday the 18th", "schedule"),
  row("twelfth-then-later", "take us off the 12th. Try again later", "schedule"),
  row("the-gig", "take us off the gig", "schedule"),
  row("saturday", "TAKE US OFF SATURDAY", "schedule"),
  row("roster", "take us off the roster", "ambiguous"),
  row("off-now", "take me off now", "ambiguous"),
  row("something", "please take us off something", "ambiguous"),
  row("guest-list", "Take me off the guest list", "ambiguous"),
  row("for-a-while", "take us off for a while", "ambiguous"),
  row("rotation", "take us off the rotation", "ambiguous"),
  row("list-and-friday", "take us off the list and take us off Friday", "ambiguous"),
  row("guest-list-upper", "TAKE ME OFF THE GUEST LIST", "ambiguous"),
  row("wait-guest-list", "take us off?? wait, the guest list", "ambiguous"),
  row("their-roster", "take us off their roster.", "ambiguous"),
  row("friday-next-sentence", "Take us off. Can you do Friday?", "ambiguous"),
  row("not-a-take-off", "We can do June 8.", "none"),

  // Round 4. A mailing list stays an opt-out when future or schedule words follow.
  // The word immediately before "list" can still block it.
  row("list-all-future-shows", "Please take us off the list for all future shows", "opt_out"),
  row("list-future-bookings", "Please take us off your list for future bookings", "opt_out"),
  row("mailing-no-longer-shows", "Take us off your mailing list, we no longer host shows", "opt_out"),
  row("list-future-gigs", "take us off the list for future gigs", "opt_out"),
  row("this-list-future-dates", "TAKE US OFF THIS LIST FOR ALL FUTURE DATES", "opt_out"),
  row("email-list-future-shows", "please take me off the email list for all future shows", "opt_out"),
  row("newsletter-no-longer", "take us off the newsletter list, we no longer do live music", "opt_out"),
  row("contact-list-forward", "take us off your contact list going forward", "opt_out"),
  row("our-list-future-shows", "take us off our list — all future shows", "opt_out"),
  row("list-on-friday", "Please take us off the list on Friday", "schedule"),
  row("list-no-longer-bookings", "take us off your list, no longer interested in bookings", "opt_out"),
  row("mailing-18th-and-future", "take us off the mailing list for the 18th and all future", "opt_out"),
  row("this-email-list-no-longer", "Please take us off this email list. We no longer book bands.", "opt_out"),
  row("newsletter-next-friday", "take us off our newsletter list for next Friday", "schedule"),
  row("list-all-future-no-longer", "TAKE US OFF THE LIST, all future, no longer", "opt_out"),
  row("e-mail-list", "please take me off your e-mail list for all future shows", "opt_out"),
  row("hold-list-future", "take us off the hold list for all future shows", "ambiguous"),
  row("friday-no-longer", "take us off Friday, we no longer need the 18th", "schedule"),
  row("future-shows-without-list", "take us off all future shows", "opt_out"),
  row("guest-list-future", "take us off the guest list for future shows", "ambiguous"),
  row("waiting-list", "take us off the waiting list", "ambiguous"),
  row("wait-list", "take us off the wait list", "ambiguous"),
  row("roster-future", "take us off the roster for future shows", "ambiguous"),

  // Red team. List removal that does not say "take us off", on every reader.
  row("this-list", "Take us off this list.", "opt_out"),
  row("your-contact-list", "Take us off your contact list.", "opt_out"),
  row("this-mailing-list", "Please take me off this mailing list.", "opt_out"),
  row("get-us-off", "Please get us off your list", "opt_out"),
  row("get-off-mailing", "Can we get off your mailing list?", "ambiguous"),
  row("drop-us-off", "Please drop us off the mailing list", "opt_out"),
  row("want-off", "We want off your list", "opt_out"),
  row("this-address", "Take this address off your list", "opt_out"),
  row("drop-off-friday", "Please drop us off Friday", "none"),
  row("get-off-hold-list", "Please get us off the hold list", "ambiguous"),

  // Red team, second pass. "off of" is the list. A named thing taken off the list is too.
  // A hold list is for a person, not a reschedule.
  row("off-of-your-list", "Please take us off of your list.", "opt_out"),
  row("our-bar", "Take our bar off your list.", "opt_out"),
  row("our-venue", "Take our venue off your list.", "opt_out"),
  row("my-name", "Take my name off your list.", "opt_out"),
  row("this-email", "Take this email off your list.", "opt_out"),
  row("your-hold-list", "Take us off your hold list.", "ambiguous"),

  // Logistics. "drop off" and a bare "take off" are not an opt-out.
  row("well-drop-off", "We'll drop off.", "none"),
  row("where-drop-off", "Great, where do we drop off?", "none"),
  row("where-drop-off-load-in", "Where should we drop off? Load-in details please", "none"),
  row("drop-off-hyphen", "Please use the drop-off.", "none"),
  row("dropping-gear", "We're dropping off the gear at noon.", "none"),
  row("get-off-exit", "We get off at exit 12.", "none"),
  row("where-get-off", "Where do we get off?", "none"),
  row("take-off-at-9", "We take off at 9.", "none"),
  row("take-off-after-load-in", "We take off after load-in.", "none"),
  row("well-take-off", "We'll take off.", "none"),

  // A date or show after "for" qualifies that list removal. It is not a global opt-out.
  // "for future shows", "for good", "permanently" and "for all future booking" still are.
  row("list-for-18th", "take us off the list for the 18th", "schedule"),
  row("list-for-18th-dot", "Take us off the list for the 18th.", "schedule"),
  row("please-list-for-18th", "Please take us off the list for the 18th", "schedule"),
  row("list-for-friday", "take us off the list for Friday", "schedule"),
  row("list-for-dec-20", "take us off the list for Dec 20", "schedule"),
  row("list-for-that-show", "take us off the list for that show", "schedule"),
  row("list-for-this-weekend", "take us off the list for this weekend", "schedule"),
  row("list-for-friday-night", "take us off the list for Friday night", "schedule"),
  row("list-for-saturday-night", "take us off the list for Saturday night", "schedule"),
  row("list-for-friday-thanks", "take us off the list for Friday, thanks", "schedule"),
  row("list-for-friday-please", "take us off the list for Friday please", "schedule"),
  row("list-for-18th-thanks", "take us off the list for the 18th, thanks", "schedule"),
  row("list-for-tonight-thanks", "take us off the list for tonight, thanks", "schedule"),
  row("list-for-fridays-show", "take us off the list for Friday's show", "schedule"),
  row("list-for-this-fridays-show", "take us off the list for this Friday's show", "schedule"),
  row("list-for-friday-night-comma", "take us off the list for Friday night, we double booked", "schedule"),
  row("list-for-weekend-of-18th", "take us off the list for the weekend of the 18th", "schedule"),
  row("list-for-3rd", "take us off the list for the 3rd", "schedule"),
  row("list-for-december-20th", "take us off the list for December 20th", "schedule"),
  row("list-for-numeric", "take us off the list for 12/20", "schedule"),
  row("list-for-tonight", "take us off the list for tonight", "schedule"),
  row("list-for-tomorrow", "take us off the list for tomorrow", "schedule"),
  row("list-for-next-weekend", "take us off the list for next weekend", "schedule"),
  row("list-for-this-show", "take us off the list for this show", "schedule"),
  row("list-for-the-gig", "take us off the list for the gig", "schedule"),
  row("list-for-the-night", "take us off the list for the night", "schedule"),
  row("list-for-the-date", "take us off the list for the date", "schedule"),
  row("your-list-future-shows", "take us off your list for future shows", "opt_out"),
  row("list-for-good", "take us off the list for good", "opt_out"),
  row("list-permanently", "take us off the list permanently", "opt_out"),
  row("list-all-future-booking", "take us off the list for all future booking", "opt_out"),
  row("your-list-for-shows", "Take us off your list for shows.", "opt_out"),
  row("list-for-shows", "take us off the list for shows", "opt_out"),
  row("list-for-gigs", "take us off the list for gigs", "opt_out"),
  row("list-for-the-shows", "take us off the list for the shows", "opt_out"),
  row("list-for-the-gigs", "take us off the list for the gigs", "opt_out"),
  row("list-for-booking", "take us off the list for booking", "opt_out"),
  // Temporary. A person reads these. They are not a global opt-out.
  row("list-for-now", "take us off the list for now", "ambiguous"),
  row("list-for-a-while", "take us off the list for a while", "ambiguous"),
  row("list-for-the-season", "take us off the list for the season", "ambiguous"),
  row("list-for-the-year", "take us off the list for the year", "ambiguous"),

  // Permanence is read on the whole message, before any comma or explanation is cut.
  // A negated removal is not an opt-out.
  row("dates-we-discussed", "Can you take us off the list for the dates we discussed? We'll circle back in spring", "ambiguous"),
  row("shows-march-full", "take us off the list for the shows, March is full", "ambiguous"),
  row("saturday-closed-permanently", "take us off the list for Saturday, we closed permanently", "opt_out"),
  row("friday-all-future-dates", "Take us off the list for Friday as well as all future dates", "opt_out"),
  row("friday-bar-closing", "take us off the list for Friday - the bar is closing permanently", "opt_out"),
  row("eighteenth-closing-for-good", "take us off the list for the 18th; we're closing for good", "opt_out"),
  row("dont-take-us-off", "Please don't take us off your list, we just can't do Friday", "ambiguous"),
  row("do-not-take-us-off", "Do not take us off your list", "ambiguous"),
  row("dont-remove-us", "don't remove us from your list", "ambiguous"),
  row("never-unsubscribe", "We will never unsubscribe", "ambiguous"),

  // A weekday or a kitchen "closed" is one night. A later "for good" is permanent.
  // Only a negator sitting on the verb cancels a removal.
  row("closed-mondays", "we're closed Mondays, take us off the list for Monday", "schedule"),
  row("kitchen-closed", "take us off the list for Friday, the kitchen is closed that night", "schedule"),
  row("never-mind-friday", "Never mind the Friday slot, take us off the list", "opt_out"),
  row("friday-then-for-good", "Take us off the list for Friday. Actually take us off for good.", "opt_out"),
  row("dont-hesitate", "don't hesitate to take us off the list", "ambiguous"),
  row("dont-care", "I don't care, just take us off the list", "opt_out"),
  row("not-sure-fee", "Not sure about the fee, but please take us off your list", "opt_out"),
  row("not-too-much-trouble", "If it's not too much trouble, take us off the list", "ambiguous"),

  // Quoted mail is not the sender. "for good" only at the end of a clause.
  // A later sentence can take a removal back, or escalate it.
  row("quote-unsubscribe", "Sounds good.\n\nOn Tue, Dec 1, 2026 The Band <band@example.com> wrote:\n> Reply unsubscribe and we will take you off our list.", "none"),
  row("quote-stop", "Please keep us posted.\n\nOn Tue, Dec 1, 2026 The Band <band@example.com> wrote:\n> Reply STOP to unsubscribe.", "none"),
  row("quote-remove", "Yes, Friday works!\n\nOn Tue, Dec 1, 2026 The Band <band@example.com> wrote:\n> reply remove us.", "none"),
  row("for-good-measure-move", "take us off the list for Friday, and for good measure move us to the 19th", "schedule"),
  row("for-good-measure", "take us off the list for Friday for good measure", "schedule"),
  row("for-good-vibes", "We're all for good vibes, take us off the list for the 18th", "schedule"),
  row("for-good-music", "We're all for good music, take us off the list for Friday", "schedule"),
  row("for-good-communication", "Thanks for good communication, take us off the list for Friday", "schedule"),
  row("closed-every-monday", "we're closed every Monday, take us off the list for Monday", "schedule"),
  row("shut-down-early", "take us off the list for Friday, we shut down early that night", "schedule"),
  row("good-vibes-night", "take us off the list for good vibes night", "ambiguous"),
  row("for-good-thanks", "take us off the list for good, thanks", "opt_out"),
  row("were-closed-list", "we're closed, take us off the list", "opt_out"),
  row("keep-us-on-friday", "Take us off the list. Actually, keep us on for Friday.", "ambiguous"),
  row("just-kidding-play", "Please take us off your list. Just kidding, we'd love to play!", "ambiguous"),
  row("for-good-then-friday", "Take us off the list for good. Actually just for Friday.", "ambiguous"),
  row("never-mind-keep-on", "Take us off the list for Friday. Never mind, keep us on.", "ambiguous"),
  row("second-thought-for-good", "Keep us on the list. On second thought, take us off for good.", "opt_out"),
  row("dont-not-take", "Don't not take us off the list", "opt_out"),
  row("why-not-take", "Why not take us off the list?", "ambiguous"),
  row("not-that-we-dont", "It's not that we don't want off your list", "ambiguous"),
  row("cant-say-we-dont", "We can't say we don't want to be removed from your list", "ambiguous"),
  row("closed-sundays", "We're closed Sundays, take us off the list for Sunday night", "schedule"),
  row("not-booking-friday", "We are not booking right now, take us off the list for Friday", "ambiguous"),
  row("shows-on-friday", "take us off the list for shows on Friday", "schedule"),
  row("friday-or-saturday", "take us off the list for Friday or Saturday", "schedule"),

  // A later one-night correction, an empty sender, and a short signature.
  row("no-just-friday", "take us off the list for good?\nNo, just Friday.", "ambiguous"),
  row("no-only-friday", "take us off the list for good. No, only Friday", "ambiguous"),
  row("just-friday", "take us off the list. Just Friday.", "ambiguous"),
  row("i-mean-this-friday", "Please take us off your list. I mean just this Friday", "ambiguous"),
  row("only-for-18th", "take us off the list for good. Only for the 18th", "ambiguous"),
  row("outlook-header", "From: The Band\nSent: Tuesday\nSubject: Booking\n\nPlease take us off your list.", "ambiguous"),
  row("sig-dash-removal", "Thanks for reaching out.\n--\nDana\nBooking Manager\nPlease take us off your list", "ambiguous"),
  row("for-good-dash", "take us off the list for good - we are done", "opt_out"),
  row("for-good-emdash", "take us off the list for good — we are done", "opt_out"),
  row("sig-question", "Sure.\n\nDana\nOwner\nRemove me from list? No longer needed", "ambiguous"),
  row("on-friday-we-wrote", "On Friday we wrote: please take us off your list. We meant it.", "opt_out"),
  row("on-monday-we-wrote", "On Monday we wrote: take us off the list for good", "opt_out"),

  // Any later occasion narrows a global removal. A header block is not the sender,
  // unless the From line is their own sentence. Pitch boilerplate is not a removal.
  row("no-friday-and-saturday", "take us off the list for good. No, just Friday and Saturday.", "ambiguous"),
  row("only-18th-and-19th", "take us off the list for good. Only the 18th and 19th.", "ambiguous"),
  row("i-meant-this-weekend", "Take us off the list. I meant just this weekend.", "ambiguous"),
  row("actually-only-three-days", "take us off for good. Actually only Friday, Saturday, and Sunday.", "ambiguous"),
  row("header-mid-removal", "Friday is fine.\n\nFrom: Dana <dana@venue.example>\nSent: Monday\nSubject: Re: Booking\n\nPlease take us off your list.", "ambiguous"),
  row("header-boilerplate", "Sounds good.\n\nFrom: The Band\nSent: Monday\n\nReply STOP to unsubscribe and we will take you off our list.", "none"),
  row("from-our-team", "From: our booking team: please remove us", "opt_out"),

  // Opt-out is only a global removal, or permanence on that removal.
  // A scope, a hope, a hedge, or a sign-off stays with a person.
  row("friday-love-future", "take us off the list for Friday, we'd love future dates though", "ambiguous"),
  row("eighteenth-other-dates", "take us off the list for the 18th, every other date works", "ambiguous"),
  row("eighteenth-no-longer-that-night", "take us off the list for the 18th, the room is no longer available that night", "schedule"),
  row("friday-hope-future", "Please take us off the list for Friday. We hope to work with you in the future!", "ambiguous"),
  row("saturday-patio", "Take us off the list for Saturday. We shut down the patio for a private event.", "schedule"),
  row("dates-discussed-spring", "Can you take us off the list for the dates we discussed? We'd love future shows in spring", "ambiguous"),
  row("dont-think-should", "I don't think you should take us off the list", "ambiguous"),
  row("not-asking-remove", "we're not asking you to remove us", "ambiguous"),
  row("well-just-march", "Take us off your list. Well, just for March.", "ambiguous"),
  row("thanks-dana-removal", "Thanks,\nDana\nPlease take us off your list", "ambiguous"),
  row("dont-hesitate-if-prefer", "don't hesitate to remove us from the list if you prefer", "ambiguous"),
  row("bare-stop", "STOP", "opt_out"),
  row("remove-permanently", "Remove us permanently", "opt_out"),
  row("closing-for-good-please", "We're closing for good, please take us off your list", "opt_out"),
  row("never-mind-booking-for-good", "Never mind the booking, take us off for good", "opt_out"),
  row("sent-from-iphone", "Sent from my iPhone\nPlease take us off your list", "ambiguous"),

  // A quantifier scope is global. One specific night is not. A hope clause blocks the global read.
  row("for-all-future-dates", "take us off for all future dates", "opt_out"),
  row("all-future-bookings", "take us off all future bookings", "opt_out"),
  row("take-me-all-future-shows", "take me off all future shows", "opt_out"),
  row("any-future-shows", "Please take us off any future shows", "opt_out"),
  row("all-future-shows-period", "Please take us off all future shows.", "opt_out"),
  row("future-shows", "take us off future shows", "opt_out"),
  row("all-shows", "take us off all shows", "opt_out"),
  row("for-future-bookings", "take us off for future bookings", "opt_out"),
  row("remove-all-future-bookings", "remove us from all future bookings", "opt_out"),
  row("friday-and-forever", "take us off the list for Friday and forever", "opt_out"),
  row("friday-every-other-night", "take us off the list for Friday, and every other night too", "opt_out"),
  row("rest-of-the-year", "take us off the list for the rest of the year", "opt_out"),
  row("kitchen-closed-permanently", "take us off the list for Friday, the kitchen is closed permanently but the stage is open", "schedule"),
  row("maybe-take-us-off", "Maybe take us off the list", "ambiguous"),
  row("thanks-please-remove", "Thanks,\nPlease remove me.", "opt_out"),
  row("on-dec-1-we-wrote", "On Dec 1 we wrote: please take us off your list", "opt_out"),
  row("on-dec-1-2026-we-wrote", "On Dec 1, 2026 we wrote: please take us off your list", "opt_out"),

  // A quantifier with a time limit is one set of dates. An exception or a reversal is for a person.
  row("all-shows-this-weekend", "take us off all shows this weekend", "schedule"),
  row("all-shows-on-saturday", "take us off all shows on Saturday", "schedule"),
  row("all-shows-this-friday", "remove us from all shows this Friday", "schedule"),
  row("shows-discussed-march", "take us off all the shows we discussed for March", "schedule"),
  row("all-future-shows-18th", "take us off all future shows for the 18th", "schedule"),
  row("all-future-dates-this-month", "take us off all future dates this month", "schedule"),
  row("list-all-future-dates-this-month", "take us off the list for all future dates this month", "schedule"),
  row("all-future-shows-december", "remove us from all future shows in December", "schedule"),
  row("every-future-except-18th", "remove us from every future booking except the 18th", "ambiguous"),
  row("all-nights-except-friday", "take us off all nights except Friday", "ambiguous"),
  row("list-all-shows-next-week", "take us off the list for all shows next week", "schedule"),
  row("forever-but-not-friday", "take us off the list forever, but not for Friday", "ambiguous"),
  row("list-just-kidding", "take us off your list, just kidding", "ambiguous"),
  row("all-future-just-kidding", "take us off all future shows, just kidding", "ambiguous"),
  row("upstairs-bar-closed", "take us off the list for Friday, the upstairs bar is closed permanently", "schedule"),
  row("patio-closed-for-good", "take us off the list for Friday, the patio is closed for good", "schedule"),
  row("shut-down-kitchen", "take us off the list for Friday, we shut down the kitchen permanently", "schedule"),
  row("closed-upstairs-bar", "take us off the list for Friday, we closed the upstairs bar permanently", "schedule"),
  row("venue-closed-permanently", "the venue is closed permanently", "opt_out"),
  row("thanks-please-take-off", "Thanks,\nPlease take us off your list", "opt_out"),
  row("on-dec-1-we-wrote-quote", "On Dec 1 we wrote:\n> please take us off your list", "opt_out"),
  row("on-dec-1-you-wrote-quote", "On Dec 1 you wrote:\n> please take us off your list", "none"),
  row("name-wrote-quote", "On Tue, Dec 1, 2026 The Band <band@example.com> wrote:\n> please take us off your list", "none"),

  // A limiter counts only on the removal clause. A later clause does not scope it.
  // An exception or a reversal, in any of these wordings, stays with a person.
  row("austin-next-month", "Take us off all future shows, we are moving to Austin next month.", "opt_out"),
  row("season-close-december-20", "Remove us from your list. We close for the season on December 20.", "opt_out"),
  row("all-shows-coming-weekend", "take us off all shows this coming weekend", "schedule"),
  row("all-shows-weekend-of-18th", "take us off all shows for the weekend of the 18th", "schedule"),
  row("all-shows-next-weekend", "take us off all shows next weekend", "schedule"),
  row("all-shows-that-weekend", "take us off all shows that weekend", "schedule"),
  row("all-shows-over-holidays", "take us off all shows over the holidays", "schedule"),
  row("all-shows-during-range", "take us off all shows during the 18th-20th", "schedule"),
  row("apart-from-18th", "remove us from all future bookings apart from the 18th", "ambiguous"),
  row("ha-kidding", "take us off all future shows. Ha, kidding.", "ambiguous")
];

/**
 * Ids that disagree with the locked take-off, or that opt out (or fail to)
 * on the logged and Gmail readers. Empty means the table passed.
 */
export function failingOptOutFixtures(today: string): string[] {
  const failures: string[] = [];
  for (const fixture of optOutFixtures) {
    const takeOff = readTakeOff(fixture.text);
    if (takeOff !== fixture.takeOff) failures.push(`${fixture.id}:take:${takeOff}`);
    const classified = classifyBookingAgentReply("", fixture.text, today, { checkAutomated: false });
    if (fixture.takeOff === "opt_out" && classified.kind !== "opt_out") failures.push(`${fixture.id}:classify:${classified.kind}`);
    if (fixture.takeOff !== "opt_out" && classified.kind === "opt_out") failures.push(`${fixture.id}:classify-blocked`);
    const logged = readLoggedReply(fixture.text, today);
    const gmail = readCampaignReply({
      fromEmail: "booker@example-hall.test",
      subject: "Re: Booking",
      body: fixture.text,
      receivedAt: `${today}T18:00:00.000Z`
    });
    if (fixture.takeOff === "opt_out") {
      if (!logged.optOut || logged.intent !== "decline" || logged.repitch !== null) failures.push(`${fixture.id}:logged`);
      if (gmail.kind !== "opt_out" || gmail.repitch !== null) failures.push(`${fixture.id}:gmail`);
    } else if (logged.optOut || gmail.kind === "opt_out") {
      failures.push(`${fixture.id}:blocked`);
    }
    if (fixture.takeOff === "ambiguous" && (gmail.kind !== "unclear" || !/Read it yourself/.test(gmail.recommendedNextAction))) {
      failures.push(`${fixture.id}:person`);
    }
    if ((fixture.takeOff === "schedule" || fixture.takeOff === "ambiguous") && (logged.intent === "interested" || gmail.intent === "interested")) {
      failures.push(`${fixture.id}:interested`);
    }
  }
  return failures;
}
