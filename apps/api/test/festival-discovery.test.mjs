import "reflect-metadata";
import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
const require = createRequire(import.meta.url);
const {FestivalDiscoveryService} = require("../dist/booking/festival-discovery.service.js");
const {FestivalDiscoveryController} = require("../dist/booking/festival-discovery.controller.js");
const {classifyManagerAssistant} = require("../dist/manager/manager-assistant-route.js");
const {AskStoryBoardService} = require("../dist/manager/ask-storyboard.service.js");

function withSyntheticLicense(t) {
  const original=process.env.TICKETMASTER_FESTIVAL_LICENSED;
  process.env.TICKETMASTER_FESTIVAL_LICENSED="true";
  t.after(()=>{
    if(original===undefined) delete process.env.TICKETMASTER_FESTIVAL_LICENSED;
    else process.env.TICKETMASTER_FESTIVAL_LICENSED=original;
  });
}

function fixture(plan="pro",search=async()=>{throw Error("429")}) {
  let calls=0;
  const venue={id:"v",artistId:"a",name:"Hall",city:"DFW",lat:32,lng:-97};
  const client={
    artist:{findUniqueOrThrow:async()=>({name:"Synthetic"})},
    artistPlan:{findUnique:async()=>({artistId:"a",plan})},
    artistBookingProfile:{findUnique:async()=>({artistId:"a",homeCity:"DFW"})},
    artistOperatingProfile:{findUnique:async()=>({artistId:"a",bandMode:"cover_event"})},
    venue:{findMany:async()=>[venue]},
    bookingProspect:{findMany:async({where})=>{
      assert.deepEqual(where,{artistId:"a",kind:"festival"});
      return [{...venue,venue,sourceMetadata:{originalsOnly:true,submitted:true},websiteUrl:"https://127.1"},
        {...venue,artistId:"b",name:"Foreign"}];
    }}
  };
  const service=new FestivalDiscoveryService({client},{resolveForArtist:async id=>{
    assert.equal(id,"a");calls++;return {ticketmaster:{mode:"real",searchFestivals:search}};
  }},{allow:async()=>true},{captureFor:()=>{}});
  return {service,client,calls:()=>calls};
}
test("consent, membership and plan precede provider access",async t=>{
  withSyntheticLicense(t);
  const f=fixture("free");
  const controller=new FestivalDiscoveryController(f.service,{resolveArtistId:async()=>{throw Error("denied")}});
  await assert.rejects(controller.search({radius:200,consent:true},{id:"op"},{},"b"),/denied/);
  const r=await f.service.search("a",{id:"op"},{radius:200,consent:true});
  assert.equal(r.partial,true);
  assert.equal(f.calls(),0);
  assert.equal(r.nearby.length,1);
  assert.match(r.nearby[0].status,/submitted/i);
  assert.equal(r.nearby[0].sources[0].url,null);
});
test("outage preserves saved data and Ask uses no adapter, model or writes",async t=>{
  withSyntheticLicense(t);
  const f=fixture();
  const question="Find festivals within 200 miles of DFW";
  assert.equal(classifyManagerAssistant(question).route,"ask");
  const ask=new AskStoryBoardService({client:f.client},{},{},{},{},undefined,f.service);
  const answer=await ask.ask("a",{id:"op"},question);
  assert.match(answer.answer,/Hall/);
  assert.match(answer.citations[0].href,/festivalRadius=200/);
  assert.equal(f.calls(),0);
  const result=await f.service.search("a",{id:"op"},{radius:200,consent:true});
  assert.equal(result.partial,true);
  assert.equal(result.nearby.length,1);
  assert.equal(f.calls(),1);
});

test("strict consent, override scope and rechecking the plan before cached results",async t=>{
  withSyntheticLicense(t);
  const f=fixture("pro",async()=>[{
    name:"River Fest",city:"DFW",source:"Ticketmaster event listing only",point:null,
    checked:"2026-01-01",url:"https://www.ticketmaster.com/events/river"
  }]);
  const controller=new FestivalDiscoveryController(f.service,{resolveArtistId:async()=>"a"},{assertCanMutateWorkflow:async()=>{}});
  const search = body=>controller.search(body,{id:"op"},{},"a");
  await assert.rejects(search({radius:200,consent:"false"}));
  await assert.rejects(search({radius:200,consent:true,confirmedVenueId:"foreign"}));
  await search({radius:200,consent:false});
  assert.equal(f.calls(),0);
  for(let i=0;i<2;i++){
    const result=await search({radius:200,consent:true});
    assert.equal(result.unknown.length,1);
    assert.match(result.unknown[0].fit,/unknown/);
  }
  assert.equal(f.calls(),1);
  f.client.artistPlan.findUnique=async()=>({artistId:"a",plan:"pro",integrationsPaused:true});
  assert.equal((await search({radius:200,consent:true})).unknown.length,0);
  assert.equal((await search({radius:200,consent:false})).unknown.length,0);
});

test("a missing center never consumes quota or manufactures a distance",async t=>{
  withSyntheticLicense(t);
  const f=fixture();
  f.client.venue.findMany=async()=>[];
  const r=await f.service.search("a",{id:"op"},{radius:200,consent:true});
  assert.equal(r.nearby.length,0);
  assert.equal(r.unknown[0].miles,null);
  assert.equal(f.calls(),0);
});

const {festivalListings,RealTicketmasterAdapter} = require("../dist/integrations/adapters/ticketmaster/real-ticketmaster.adapter.js");
test("only identifiable festival listings survive and bad coordinates stay unknown",()=>{
  const venue={city:{name:"River"},location:{latitude:"",longitude:"-96"}};
  const event={id:"123",name:"River Festival",url:"https://www.ticketmaster.com/river",_embedded:{venues:[venue]}};
  const rows=festivalListings({_embedded:{events:[{},event,{...event,name:"Concert"},{...event,url:"https://192.168.0.1"}]}});
  assert.equal(rows.length,1);
  assert.equal(rows[0].point,null);
  assert.equal(rows[0].submitted,undefined);
  venue.location.latitude="32.25";
  assert.deepEqual(festivalListings({_embedded:{events:[event]}})[0].point,{lat:32.25,lng:-96});
});

test("fixed provider transport rejects mixed DNS, redirects, 429, timeout and byte overflow",async t=>{
  const {EventEmitter}=require("node:events");
  const {Readable}=require("node:stream");
  let scenario;
  t.mock.method(require("node:dns"),"lookup",(_host,_opts,callback)=>{
    callback(null,[{address:"93.184.216.34"},{address:"10.0.0.1"}]);
  });
  t.mock.method(require("node:https"),"get",(url,options,respond)=>{
    assert.equal(url.hostname,"app.ticketmaster.com");
    assert.equal(url.searchParams.get("unit"),"miles");
    assert.equal(url.searchParams.get("radius"),"200");
    assert.equal(url.searchParams.get("size"),"20");
    assert.match(url.searchParams.get("geoPoint"),/^[0-9a-z]{9}$/);
    assert.ok(options.signal);
    const request=new EventEmitter();
    queueMicrotask(()=>{
      if(scenario==="dns") return options.lookup(url.hostname,{},error=>{
        assert.ok(error);
        request.emit("error",error);
      });
      if(scenario==="timeout") return request.emit("error",new Error("timeout"));
      const response=Readable.from([Buffer.alloc(512001)]);
      response.statusCode=scenario;
      response.headers={location:"https://127.0.0.1"};
      respond(response);
    });
    return request;
  });
  const adapter=new RealTicketmasterAdapter("synthetic");
  for(scenario of ["dns",302,429,"timeout",200]){
    await assert.rejects(adapter.searchFestivals({lat:32,lng:-97},200),/Festival listings unavailable/);
  }
});

test("generic ticket events, cross-band venues and prior performances never establish eligibility",async()=>{
  const f=fixture();
  const venue={artistId:"b",lat:32,lng:-97,city:"River"};
  const row={artistId:"a",city:"River",venue,sourceSystem:"ticketmaster",sourceMetadata:{originalsOnly:true,performed:true}};
  f.client.bookingProspect.findMany=async()=>[{...row,name:"A concert"},{...row,name:"River Festival"}];
  const r=await f.service.search("a",{id:"op"},{radius:200,consent:false});
  assert.equal(r.nearby.length,0);
  assert.equal(r.unknown.length,1);
  assert.match(r.unknown[0].fit,/unknown/);
  assert.doesNotMatch(r.unknown[0].status,/submitted/i);
});

test("home and festival venues resolve city and state aliases while rejecting different markets",async()=>{
  const f=fixture();
  const venue={artistId:"a",name:"Hall",city:"Ft. Worth",region:"Texas",country:"US",lat:32,lng:-97,id:"v"};
  f.client.artistBookingProfile.findUnique=async()=>({homeCity:"Fort Worth",homeRegion:"TX",homeCountry:"US"});
  f.client.venue.findMany=async()=>[venue,{...venue,region:"TX",id:"other"}];
  f.client.bookingProspect.findMany=async()=>[{...venue,name:"River Fest",city:"Fort Worth",region:"TX",venue}];
  const search=()=>f.service.search("a",{id:"op"},{radius:200,consent:false});
  assert.equal((await search()).nearby.length,1);
  f.client.venue.findMany=async()=>[{...venue,region:"OK"}];
  assert.equal((await search()).nearby.length,0);
});

test("a one-sided region for a linked venue leaves the distance unknown",async()=>{
  const f=fixture();
  const venue={artistId:"a",name:"Hall",city:"Springfield",lat:32,lng:-97,id:"v"};
  for (const [region,linkedRegion] of [["IL",null],[null,"MO"],["IL","MO"]]) {
    f.client.bookingProspect.findMany=async()=>[{
      ...venue,name:"River Fest",region,venue:{...venue,region:linkedRegion}
    }];
    const result=await f.service.search("a",{id:"op"},{radius:200,consent:false});
    assert.equal(result.nearby.length,0);
    assert.equal(result.unknown[0].miles,null);
  }
});

test("Pro and consent cannot unlock a provider without explicit deployment authorization, even after a cache hit", async t=>{
  const key="TICKETMASTER_FESTIVAL_LICENSED";
  const original=process.env[key];
  t.after(()=>{ if(original===undefined) delete process.env[key]; else process.env[key]=original; });
  const f=fixture("pro",async()=>[{name:"Lake Fest", city:"DFW", source:"Ticketmaster", point:null, checked:null, url:null}]);
  const request=()=>f.service.search("a",{id:"op"},{radius:200,consent:true});
  for (const flag of [undefined,"false","1","TRUE"]) {
    if(flag===undefined) delete process.env[key]; else process.env[key]=flag;
    assert.equal((await request()).unknown.length,0);
    assert.equal(f.calls(),0);
  }
  process.env[key]="true";
  assert.equal((await request()).unknown.length,1);
  delete process.env[key];
  const local=await request();
  assert.equal(local.unknown.length,0);
  assert.equal(local.nearby.length,1);
  assert.equal(f.calls(),1);
});

test("festival requests share a per-artist and operator budget without exposing query data",async()=>{
  const f=fixture();
  const captured=[];
  const keys=[];
  const rates={allow:async key=>{keys.push(key);return keys.length<2;}};
  const analytics={captureFor:(actor,artist,name,properties)=>{
    captured.push([actor.id,artist,name,properties]);
    throw Error("outcome transport offline");
  }};
  const service=new FestivalDiscoveryService({client:f.client},{},rates,analytics);
  const operator={id:"op",email:"sensitive@example.test"};
  const controller=new FestivalDiscoveryController(service,{resolveArtistId:async()=>"a"},{assertCanMutateWorkflow:async()=>{}});
  const input={radius:200,consent:false};
  assert.equal((await controller.search(input,operator,{})).nearby.length,1);
  const ask=new AskStoryBoardService({client:f.client},{},{},{},{},undefined,service);
  await assert.rejects(ask.ask("a",operator,"Find festivals within 200 miles of DFW"),e=>e.getStatus()===429);
  assert.deepEqual(keys,["a:op","a:op"]);
  assert.deepEqual(captured,[
    ["op","a","festival_search_started",{}],
    ["op","a","festival_search_outcome",{outcome:"nearby"}]
  ]);
  assert.equal(f.calls(),0);
});

test("lookup failure and empty results report only finite outcomes",async()=>{
  const f=fixture();
  const events=[];
  const service=new FestivalDiscoveryService({client:f.client},{},{allow:async()=>true},
    {captureFor:(_actor,_artist,name,props)=>events.push([name,props])});
  const controller=new FestivalDiscoveryController(service,{resolveArtistId:async()=>"a"},{assertCanMutateWorkflow:async()=>{}});
  const run=()=>controller.search({radius:200,consent:false},{id:"op"},{});
  f.client.bookingProspect.findMany=async()=>[];
  assert.equal((await run()).nearby.length,0);
  f.client.bookingProspect.findMany=async()=>{throw Error("private sentinel")};
  await assert.rejects(run(),/private sentinel/);
  assert.deepEqual(events,[["festival_search_started",{}],["festival_search_outcome",{outcome:"empty"}],
    ["festival_search_started",{}],["festival_search_outcome",{outcome:"failed"}]]);
});
