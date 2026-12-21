import test from "node:test";
import assert from "node:assert/strict";
import { festivalResults, festivalLink, tripMiles } from "../dist/index.js";

const center = { lat: 0, lng: 1 };
const row = miles => ({
  name: "Festival " + miles, city: "River", source: "Band record",
  point: { lat: miles / 3958.8 * 180 / Math.PI, lng: 1 }
});
test("radius precedes display rounding and unknowns stay separate", () => {
  const rows = [199,200,200.1,201].map(row);
  assert.equal(tripMiles(center, rows[2].point), 200);
  const result = festivalResults([...rows,{...row(9),point:null}],center,200,"original");
  assert.deepEqual(result.nearby.map(r=>r.name), ["Festival 199","Festival 200"]);
  assert.equal(result.unknown[0].miles,null);
  assert.deepEqual(festivalResults([],center,200,null), {nearby:[],unknown:[]});
});
test("alias grouping retains submission, contradictory years and closed calls", () => {
  const a = {...row(4), name:"River Music Festival", originalsOnly:true, closed:true, year:2027};
  const b = {...a,name:"River Music Fest!",submitted:true,year:2026};
  for (const [mode,pattern] of [["cover_event",/mismatch/i],["original",/musical match/i],["hybrid",/original set/i]]) {
    const {nearby} = festivalResults([a,b],center,200,mode);
    assert.equal(nearby.length,1);
    assert.match(nearby[0].fit,pattern);
    assert.match(nearby[0].status,/submitted/i);
    assert.match(nearby[0].status,/closed/i);
    assert.match(nearby[0].status,/verify/i);
  }
});
test("unsafe evidence cannot become links",()=>{
  for(const url of ["https://127.1","https://[::1]","https://a.local","https://u@site.org","javascript:alert(1)","https://169.254.169.254"]) assert.equal(festivalLink(url),null);
});
test("conflicting points stay unknown and old form dates do not imply an open call",()=>{
  const a={...row(20),year:2027,formYear:2026};
  const b={...a,point:row(30).point};
  const r=festivalResults([a,b],center,200,"original");
  assert.equal(r.nearby.length,0);
  assert.equal(r.unknown.length,1);
  assert.match(r.unknown[0].status,/Verify the form/);
  assert.match(r.unknown[0].status,/Locations disagree/);
  assert.doesNotMatch(r.unknown[0].status,/submitted/i);
});

test("state names and city abbreviations preserve a submission without merging distinct markets",()=>{
  const saved = {...row(70), name:"River Festival", city:"Ft. Worth", region:"Texas", submitted:true};
  const listing = {...row(70), name:"River Fest", city:"Fort Worth", region:"TX", source:"Ticketmaster"};
  const {nearby} = festivalResults([listing,saved,{...listing,region:"OK"}],center,200,null);
  assert.equal(nearby.length,2);
  assert.equal(nearby[0].sources.length,2);
  assert.match(nearby[0].status,/No repeat pitch/);
  assert.doesNotMatch(nearby[1].status,/submitted/);
});

test("distinct international city names keep separate submission history",()=>{
  const saved = {...row(30),city:"\u6771\u4eac",submitted:true};
  const other = {...row(30),city:"\u4eac\u90fd"};
  assert.equal(festivalResults([saved,other],center,100,null).nearby.length,2);
});
