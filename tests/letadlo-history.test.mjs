import assert from 'node:assert/strict';
import {readFileSync as read} from 'node:fs';
import {createHash} from 'node:crypto';
import {routes, lookup, catalogue, flightId, estimate, historyEntry} from '../module-src/letadlo/history.js';
import {forecastPlan, tileKey, tileCenter, km} from '../module-src/letadlo/detail-geo.js';
import {parseJSON, at, fractionAtDistance} from '../module-src/letadlo/tracks.js';
import '../module-src/letadlo/engine.js';

const airports=[{id:'BTS',lon:17.2127,lat:48.1702},{id:'MLA',lon:14.4775,lat:35.8575}];
const q={...routes[0],date:'2026-12-26'}, now='2026-12-13';
const rows=lookup(q,[],now), reverse=lookup({...q,...routes[1]},[],now);
assert.equal(flightId(' fr 15-29 '),'FR1529');
assert.equal(rows.length,5);assert.equal(reverse.length,5);
assert.ok(rows.every(r=>km(r.track.points[0],airports[0])<3 && km(r.track.points.at(-1),airports[1])<3));
assert.ok(reverse.every(r=>km(r.track.points[0],airports[1])<3 && km(r.track.points.at(-1),airports[0])<3));
assert.deepEqual(lookup({...q,date:'2026-12-11'},[],now).map(r=>r.date),['2026-12-09','2026-12-06','2026-12-05']);
assert.equal(lookup(q,[],'2026-12-05').length,1);
assert.deepEqual(lookup({...q,number:'XY123'},[],now),[]);
assert.deepEqual(lookup({...q,to:'PRG'},[],now),[]);
assert.throws(()=>lookup({...q,date:'2026-02-31'},[],now),/datum/);
assert.throws(()=>estimate(q,[]),/Vyber/);
assert.throws(()=>estimate(q,[reverse[0]]),/směru/);
assert.throws(()=>estimate({...q,date:rows[0].date},rows),/směru/);
const full=estimate(q,rows),pair=estimate(q,[rows[3],rows[1]]),single=estimate(q,[rows[0]]);
assert.equal(pair.forecast.reference,rows[1].date,'newer tie break');
assert.equal(single.forecast.reference,rows[0].date);
assert.deepEqual(full.forecast.divergent,['2026-12-09']);
assert.equal(full.forecast.reference,estimate(q,rows.toReversed()).forecast.reference);
assert.ok(rows.some(r=>r.track.distance===full.distance),'select one historical geometry');
for(const f of [0,.01,.5,.95,1]) assert.ok(Math.abs(at(full,fractionAtDistance(full,f)).distance-full.distance*f)<.0001);
assert.equal(full.forecast.paths.length,5);
const imported=historyEntry(rows[0].track,{...q,number:'EX90'},'2026-12-01',airports,now);
assert.equal(lookup({...q,number:'EX90'},[imported,imported],now).length,1);
assert.throws(()=>historyEntry(reverse[0].track,q,'2026-11-01',airports,now),/směru/);
assert.throws(()=>historyEntry(reverse[0].track,q,'2026-12-14',airports,now),/datum/);
assert.throws(()=>historyEntry(parseJSON({type:'LineString',coordinates:[[17.21,48.17],[14.5,36],[14.48,35.85]]}),q,'2026-11-11',airports,now),/mezeru/);
const both=forecastPlan(full.forecast,{}),justOne=forecastPlan(single.forecast,{});
const keys=new Set(both.tiles.map(tileKey));
assert.equal(keys.size,both.tiles.length);
assert.ok(justOne.tiles.every(t=>keys.has(tileKey(t))));
assert.ok(both.estimate>justOne.estimate);
for (const side of ['left','right']){
  const half=forecastPlan({...full.forecast,side},{});
  assert.ok(half.estimate<both.estimate);
  assert.ok(half.tiles.every(t=>keys.has(tileKey(t))));
  const route=forecastPlan({side,paths:[[{lon:16,lat:43},{lon:16,lat:41}]]},{});
  const mid=route.tiles.filter(t=>t.z===12).map(tileCenter).filter(p=>Math.abs(p.lat-42)<.05);
  assert.ok(mid.some(p=>side==='left'?p.lon>16.2:p.lon<15.8));
  assert.ok(mid.every(p=>side==='left'?p.lon>15.8:p.lon<16.2));
}
const dir='flight-data/v1/mediterranean/';
const meta=JSON.parse(read(dir+'region.json')), dem=new Int16Array(Uint8Array.from(read(dir+'terrain.bin')).buffer);
for(const entry of JSON.parse(read(dir+'manifest.json')).files)
  assert.equal(createHash('sha256').update(read(dir+entry.path)).digest('hex'),entry.sha256);
assert.equal(dem.length,meta.n*meta.n);
for(const row of catalogue)for(const [lat,lon] of row.path)
  assert.notEqual(globalThis.FlightGeo.sample(meta,dem,lon,lat),null);
console.log('PASS flight history: dates, direction, representative selection, imports, divergent branch, left/right corridor and Mediterranean terrain coverage');
