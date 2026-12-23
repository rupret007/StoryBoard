import assert from "node:assert/strict";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { loadWebModule } from "./component-harness.mjs";

test("calendar links verify the plan band against current access and reject stale or ambiguous scopes", async () => {
  const session = { currentArtistId:"first", memberships:[
    {artistId:"first", artistName:"First band",role:"member"},
    {artistId:"second",artistName:"Second band",role:"owner"},
    {artistId:"third",artistName:"Third band",role:"viewer"}
  ]};
  let reads = 0;
  const { bookingSource } = loadWebModule("../src/components/booking-source.tsx", { imports: {
    "@/lib/api-server": { serverSession: async () => { reads++; return session; } }
  }});
  assert.equal(await bookingSource(undefined),null);
  assert.equal(reads,0);
  assert.equal((await bookingSource("first")).session,session);
  const other = await bookingSource("second");
  assert.equal(other.session,undefined);
  assert.match(renderToStaticMarkup(other.notice),/Choose <strong>Second band/);
  for (const source of ["third", "missing", "", ["first","second"]]) {
    const denied = await bookingSource(source);
    assert.equal(denied.session,undefined);
    assert.match(renderToStaticMarkup(denied.notice),/Booking details unavailable/);
    assert.doesNotMatch(renderToStaticMarkup(denied.notice),/Third band|missing/);
  }
  assert.equal(session.currentArtistId,"first");
});
