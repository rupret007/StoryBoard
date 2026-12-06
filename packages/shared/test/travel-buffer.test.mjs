import test from "node:test";
import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const { travelBufferProblems } = await import(pathToFileURL(join(dir, "../dist/index.js")).href);

test("an out-of-town date next to a show in another out-of-town city is flagged, with which side", () => {
  const problems = travelBufferProblems({ date: "2027-03-12", city: "Austin" },
    [{ date: "2027-03-11", city: "Houston" }, { date: "2027-03-13", city: " houston " }, { date: "2027-03-15", city: "Tulsa" }], "Dallas");
  assert.deepEqual(problems.map(({ date, label }) => [date, label]), [
    ["2027-03-11", "Travel day: show in Houston the night before"],
    ["2027-03-13", "Travel day: show in houston the night after"]
  ]);
});

test("home dates, the same city, the same night, missing cities and no home city never trigger it", () => {
  const booked = [{ date: "2027-03-11", city: "Houston" }, { date: "2027-03-11", city: "Dallas" }, { date: "2027-03-12", city: "Houston" }, { date: "2027-03-13", city: null }];
  assert.deepEqual(travelBufferProblems({ date: "2027-03-12", city: "DALLAS" }, booked, "Dallas"), []);
  assert.deepEqual(travelBufferProblems({ date: "2027-03-12", city: "Houston" }, booked, "Dallas"), []);
  assert.deepEqual(travelBufferProblems({ date: "2027-03-12", city: null }, booked, "Dallas"), []);
  assert.deepEqual(travelBufferProblems({ date: "2027-03-12", city: "Austin" }, booked, null), []);
  assert.deepEqual(travelBufferProblems({ date: "2027-03-12", city: "Austin" }, [{ date: "2027-03-10", city: "Houston" }], "Dallas"), []);
  assert.equal(travelBufferProblems({ date: "2027-03-12", city: "Austin" }, [{ date: "2027-03-10", city: "Houston" }], "Dallas", 2).length, 1);
});
