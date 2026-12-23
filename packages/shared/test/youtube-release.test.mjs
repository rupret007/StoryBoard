import test from "node:test";
import assert from "node:assert/strict";
import { resolveYouTubeRelease, socialTargetEditSchema } from "../dist/index.js";

const future = { visibility: "schedule", local: "2030-12-23T17:00", timeZone: "America/Chicago" };
const now = Date.parse("2030-01-01T00:00Z");
test("legacy targets stay private and immediate publication requires explicit intent", () => {
  assert.deepEqual(resolveYouTubeRelease(undefined, now), {visibility:"private"});
  for (const visibility of ["private","unlisted","public"]) {
    assert.deepEqual(resolveYouTubeRelease({visibility}, now), {visibility});
    assert.throws(() => resolveYouTubeRelease({...future,visibility}, now));
  }
  assert.throws(() => resolveYouTubeRelease(null,now));
  assert.throws(() => resolveYouTubeRelease({visibility:"schedule"},now));
});
test("future local time must resolve uniquely at both review and execution", () => {
  const {publishAt} = resolveYouTubeRelease(future,now);
  assert.equal(publishAt,"2030-12-23T23:00:00.000Z");
  for (const local of ["2030-03-10T02:30","2030-11-03T01:30","2030-01-01T00:00Z"]) {
    assert.throws(() => resolveYouTubeRelease({...future,local},now));
  }
  for (const timeZone of ["", "  ", "Bad/Zone"]) assert.throws(() => resolveYouTubeRelease({...future,timeZone},now));
  assert.throws(() => resolveYouTubeRelease(future,Date.parse(publishAt)));
  assert.throws(() => resolveYouTubeRelease(future,Date.parse(publishAt)+1));
});
test("accept a scoped prior receipt reference, never a pasted provider video ID", () => {
  const edit = {id:"target",enabled:true,caption:"Test",youtubeRelease:{...future,sourceTargetId:"prior"}};
  assert.deepEqual(socialTargetEditSchema.parse(edit),edit);
  assert.equal(socialTargetEditSchema.safeParse({...edit,youtubeRelease:{...future,videoId:"other"}}).success,false);
});
