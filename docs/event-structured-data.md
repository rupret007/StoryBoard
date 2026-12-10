# Show and band structured data

Open a confirmed show in Show Control and expand **Export show structured data**.
Record its public name, start time, venue timezone, venue name and full address
first. Check the recorded start time for shows that came from a date-only
booking. A canceled show's export keeps its recorded date and location and
changes its event status.

Add the organizer, ticket link and public admission price if known. For a free
event enter 0 with the currency. Add the ticket link if one exists. These optional fields apply to
the current export only. Copy the HTML snippet or download the JSON-LD file.

Open **Band → Press kit → Export band structured data** for the active band's
MusicGroup. Switch bands to export the other profile.

## API

Use the StoryBoard session and, optionally, the `x-artist-id` header to select a
band you belong to. Successful responses are private, uncached JSON-LD.

- `GET /exports/music-group.jsonld`
- `GET /exports/events/:id/music-event.jsonld`

A missing event or a tentative booking returns 404. Missing required facts
return 422. The event endpoint also accepts public details as optional query
parameters. Use `organizerName`, `organizerUrl`, `ticketUrl`, `price`, and
`currency`. The price is public admission in major currency units. These
values apply to this export only.

Use one public page per event, matching the text people see on that page.
After adding the snippet to the public page, check it with Google's Rich
Results Test. [Google Search Central event markup guide](https://developers.google.com/search/docs/appearance/structured-data/event).
