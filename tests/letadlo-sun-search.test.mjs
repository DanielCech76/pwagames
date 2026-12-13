import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {sunPosition} from '../module-src/letadlo/sun.js';
import {airportIndex,utcFromLocal,suggestions,selectFlights,directEstimate,trajectories,resolveNumber,searchArchive} from '../module-src/letadlo/flight-search.js';
import {estimate} from '../module-src/letadlo/history.js';
import {forecastPlan} from '../module-src/letadlo/detail-geo.js';
import layers from '../module-src/letadlo/light-layers.js';
import '../module-src/letadlo/engine.js';

const airports=airportIndex([{id:'VIE',name:'Vídeň'}]);
const station=id=>airports.find(a=>a.id===id);
const a=station('VIE'),b=station('MXP');
assert.ok(airports.length>4000);
assert.equal(a.zone,'Europe/Vienna');
assert.equal(suggestions(airports,'viden')[0].id,'VIE');
assert.equal(suggestions(airports,'jfk')[0].id,'JFK');
assert.equal(utcFromLocal('2026-12-26','18:10',station('BTS').zone),Date.parse('2026-12-26T17:10Z'));
assert.equal(utcFromLocal('2026-07-26','18:10',a.zone),Date.parse('2026-07-26T16:10Z'));
assert.throws(()=>utcFromLocal('2026-03-29','02:30',a.zone),/letní čas/);
assert.equal(utcFromLocal('2026-12-26','00:00','Asia/Kathmandu'),Date.parse('2026-12-25T18:15Z'));
const equator={lon:0,lat:0,alt:0},at=(hour,point=equator,mode)=>sunPosition(Date.parse('2026-03-20T'+hour+':00Z'),point,mode);
assert.ok(at('12').elevation>87);
assert.ok(Math.abs(at('06').azimuth-90)<1);
assert.ok(Math.abs(at('18').azimuth-270)<1);
assert.equal(at('00').phase,'Noc');
assert.equal(at('12').day,1);
assert.equal(at('06').phase,'Svítání');
const high={...equator,alt:10.6};
assert.ok(at('06',high).dip>3.2&&at('06',high).dip<3.4);
assert.equal(at('06',high).phase,'Východ');
assert.equal(at('12',high,'dusk').phase,'Západ');
assert.equal(at('00',high,'day').phase,'Den');
assert.equal(at('12',high,'night').dark,1);
assert.equal(sunPosition(Date.parse('2026-12-26T17:10Z'),station('BTS')).phase,'Noc');
const q={number:'FR214',call:'RYR21CB',from:'VIE',to:'MXP',date:'2026-12-26'};
const line=[[a.lon,a.lat],[14.4,47.6],[12.4,46.6],[10.5,46],[b.lon,b.lat]];
const row=(day,callsign,path=line)=>({start_ts:day+'T05:30Z',end_ts:day+'T06:48Z',callsign,path:{type:'MultiLineString',coordinates:[path]}});
const now=Date.parse('2026-12-13T10:00Z');
const rows=trajectories({flights:[row('2026-12-11','OTHER'),row('2026-12-10',q.call),row('2026-12-09','OTHER'),row('2026-12-26',q.call),row('2026-12-12',q.call,[...line].reverse()),row('2026-12-11',q.call,[line[0],line[1],[160,2],line[4]])]},q,a,b,now);
assert.equal(rows.length,3);
assert.equal(selectFlights(q,rows).length,1);
assert.equal(selectFlights(q,rows)[0].observed,q.call);
const pair=selectFlights(q,rows.filter(r=>!r.exact));
assert.ok(pair.every(r=>!r.exact)&&pair.length===2);
assert.equal(estimate(q,pair).forecast.paths.length,2);
const direct=directEstimate({...q,number:''},a,b,globalThis.FlightGeo);
assert.equal(direct.forecast.direct,true);
assert.ok(direct.distance>620&&direct.distance<700);
assert.ok(forecastPlan(direct.forecast,{nearKm:10,midKm:80}).tiles.length>10);
assert.throws(()=>directEstimate({},station('NRT'),station('LAX'),globalThis.FlightGeo),/datovou/);
const savedFetch=globalThis.fetch;
try{
  const {signal}=new AbortController();
  globalThis.fetch=async(url,init)=>{
    if(url.endsWith('/callsign/OS513')){
      return Response.json({response:{flightroute:{origin:{iata_code:'VIE'},destination:{iata_code:'BLQ'},callsign_icao:'AUA513'}}});
    }
    const query=JSON.parse(init.body);
    assert.equal(query.window_days,7);
    assert.equal(query.include_path,true);
    assert.deepEqual(query.match.and.map(x=>x.endpoint_within.mode),['start','end']);
    return Response.json({flights:[]});
  };
  assert.deepEqual(await resolveNumber('OS513',airports,signal),{number:'OS513',call:'AUA513',from:'VIE',to:'BLQ'});
  assert.deepEqual(await searchArchive(q,a,b,signal),[]);
}finally{globalThis.fetch=savedFetch}
const dir='flight-data/v1/world/',world=JSON.parse(readFileSync(dir+'manifest.json'));
for(const f of [...layers,...world.files]){
  const buf=readFileSync(dir+f.path);
  assert.equal(buf.length,f.size);
  assert.equal(createHash('sha256').update(buf).digest('hex'),f.sha256);
}
const region=JSON.parse(readFileSync(dir+'region.json'));
assert.equal(region.n*region.n*2,readFileSync(dir+'terrain.bin').length);
assert.equal((region.n-1)*region.step,64*256);
console.log('PASS worldwide flight planning, historical matching, daylight, time zones, night and global map integrity');
