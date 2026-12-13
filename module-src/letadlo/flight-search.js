import records from './airports.js';
import {km} from './detail-geo.js';
import {parseJSON} from './tracks.js';
import {routes,flightId,validId} from './history.js';

const folded=s=>s.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'');
const checkedZones=new Map();
function validZone(zone){
  if(!zone)return 'UTC';
  if(!checkedZones.has(zone)){
    try{new Intl.DateTimeFormat('cs',{timeZone:zone});checkedZones.set(zone,zone)}
    catch{checkedZones.set(zone,'UTC')}
  }
  return checkedZones.get(zone);
}
const index=records.map(([id,icao,name,country,lon,lat,metres,zone])=>({
  id,icao,name,country,lon,lat,alt:metres/1000,zone:validZone(zone),international:true
}));
export function airportIndex(local){
  const map=new Map(index.map(a=>[a.id,a]));
  for(const a of local)map.set(a.id,{...map.get(a.id),...a,alias:map.get(a.id)?.name,international:false});
  return [...map.values()].map(a=>({...a,search:folded([a.id,a.icao,a.name,a.alias,a.country].join(' '))}));
}
export const examples=[...routes,{number:'FR214',from:'VIE',to:'MXP',call:'RYR21CB'}];
export function suggestions(airports,text){
  const key=folded(text.trim());
  const rank=a=>a.id===key||a.icao===key?0:a.id.startsWith(key)?1:
    [a.name,a.alias].some(v=>v&&folded(v).startsWith(key))?2:3;
  return airports.filter(a=>a.search.includes(key)).sort((a,b)=>rank(a)-rank(b)).slice(0,20);
}
export function localDate(stamp,zone){
  return new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).format(stamp);
}
export function utcFromLocal(date,time,zone){
  const value=Date.parse(date+'T'+time+':00Z');
  if(!Number.isFinite(value))throw Error('Zkontroluj datum a čas odletu.');
  const formatter=new Intl.DateTimeFormat('sv-SE',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
  let utc=value;
  for(let i=0;i<3;i++){
    const parts=Object.fromEntries(formatter.formatToParts(utc).map(p=>[p.type,+p.value]));
    const wall=Date.UTC(parts.year,parts.month-1,parts.day,parts.hour,parts.minute);
    if(wall===value)return utc;
    utc+=value-wall;
  }
  throw Error('Tento místní čas neexistuje. Zkontroluj posun na letní čas.');
}

async function request(url,signal,body){
  const controller=new AbortController(),abort=()=>controller.abort();
  const timer=setTimeout(abort,24000);
  signal.addEventListener('abort',abort,{once:true});
  if(signal.aborted)abort();
  try{
    const r=await fetch(url,{signal:controller.signal,credentials:'omit',referrerPolicy:'no-referrer',
      ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    if(r.status===429)throw Error('Archiv dočasně omezuje počet dotazů. Zkus to později.');
    if(r.status===404)return null;
    if(!r.ok)throw Error('Zdroj letů momentálně neodpovídá (HTTP '+r.status+').');
    if(Number(r.headers.get('Content-Length'))>12000000)throw Error('Příliš velká odpověď archivu.');
    return await r.json();
  } catch(e){
    if(signal.aborted)throw e;
    if(e.name==='AbortError'||e.name==='TypeError')throw Error('Nepodařilo se připojit ke zdroji letů.');
    throw e;
  } finally{clearTimeout(timer);signal.removeEventListener('abort',abort)}
}

export async function resolveNumber(number,airports,signal){
  if(!validId(number))throw Error('Zadej číslo letu (např. FR214) nebo vyber letiště.');
  const known=examples.find(r=>r.number===number);
  if(known)return known;
  const data=await request('https://api.adsbdb.com/v0/callsign/'+encodeURIComponent(number),signal);
  const route=data?.response?.flightroute;
  const from=route?.origin?.iata_code,to=route?.destination?.iata_code;
  if(!from||!to||from===to||![from,to].every(id=>airports.some(a=>a.id===id)))
    throw Error('Číslo letu se nepodařilo přiřadit. Vyber odletové a cílové letiště.');
  return {number,from,to,call:route.callsign_icao||number};
}

function endpoint(mode,a){
  return {endpoint_within:{mode,geometry:{type:'Circle',coordinates:[a.lon,a.lat],radius:10000}}};
}
// Radio identifiers often differ from ticket numbers. Preserve the observed
// identity, and make any airport-pair fallback explicit in the results.
export function trajectories(data,query,from,to,now=Date.now()){
  const result=[];
  for(const f of data?.flights||[]){
    const start=Date.parse(f.start_ts),end=Date.parse(f.end_ts);
    if(!(end>start&&end<=now)||f.path?.type!=='MultiLineString')continue;
    const date=localDate(start,from.zone);
    if(date>=query.date)continue;
    const path=f.path.coordinates.flat().map(([lon,lat])=>[lat,lon]);
    if(path.length<4||path.length>15000)continue;
    let length=0,gaps=f.path.coordinates.length>1,prev,invalid=false;
    for(const [lat,lon] of path){
      if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>84||Math.abs(lon)>180){invalid=true;break}
      const p={lat,lon};
      if(prev){
        const d=km(p,prev);
        if(d>Math.max(300,km(from,to)*.38)||Math.abs(lon-prev.lon)>180){invalid=true;break}
        if(d>100)gaps=true;
        length+=d;
      }else if(km(p,from)>10.1){invalid=true;break}
      prev=p;
    }
    const direct=km(from,to);
    if(invalid||km(prev,to)>10.1||length<direct*.75||length>direct*1.6+100)continue;
    const call=flightId(f.callsign||'');
    const exact=!!query.number&&!!call&&[query.call,query.number].includes(call);
    result.push({...query,date,path,gaps,reg:f.registration||'',observed:call,exact,
      remote:true,start,duration:(end-start)/1000});
  }
  return result.sort((a,b)=>Number(b.exact)-Number(a.exact)||b.start-a.start);
}
export async function searchArchive(query,from,to,signal){
  const cutoff=Math.min(Date.now(),utcFromLocal(query.date,'00:00',from.zone));
  const body={match:{and:[endpoint('start',from),endpoint('end',to)]},
    end_date:new Date(cutoff).toISOString(),limit:35,include_path:true,window_days:7};
  const data=await request('https://adsb.aero/api/v1/query',signal,body);
  return trajectories(data,query,from,to);
}
export function selectFlights(query,rows){
  const filtered=rows.filter(r=>r.date<query.date&&r.from===query.from&&r.to===query.to&&r.number===query.number);
  const exact=filtered.filter(r=>!r.remote||r.exact);
  const list=exact.length?exact:filtered;
  const seen=new Set(),matches=[];
  for(const row of list.sort((a,b)=>b.date.localeCompare(a.date)||Number(!!a.remote)-Number(!!b.remote))){
    if(seen.has(row.date))continue;
    seen.add(row.date);
    const track=row.track||parseJSON({type:'LineString',coordinates:row.path.map(([lat,lon])=>[lon,lat])},row.observed);
    matches.push({...row,track});if(matches.length===5)break;
  }
  return matches;
}
export function directEstimate(q,from,to,G){
  const points=Array.from({length:201},(_,i)=>G.interpolate(from,to,i/200));
  if(points.some((p,i)=>!Number.isFinite(p.lat+p.lon)||Math.abs(p.lat)>84||i&&Math.abs(points[i-1].lon-p.lon)>180))
    throw Error('Trasa překračuje datovou hranici nebo polární oblast mimo pokrytí mapy.');
  const track=parseJSON({type:'LineString',coordinates:points.map(p=>[p.lon,p.lat])},q.from+' → '+q.to);
  return {...track,name:q.from+' → '+q.to,source:'Přímá trasa',forecast:{...q,direct:true,dates:[],paths:[points],divergent:[],side:'both'}};
}
