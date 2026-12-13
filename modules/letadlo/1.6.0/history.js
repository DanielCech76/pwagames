import sample from './history-data.js';
import {km, clamp} from './detail-geo.js';
import {parseJSON, at} from './tracks.js';

export const routes = [
  {number:'FR1529', from:'BTS', to:'MLA', call:'RYR6LC'},
  {number:'FR1528', from:'MLA', to:'BTS', call:'RYR82SZ'}
];
export const catalogue = sample.map(row => ({...routes.find(r => r.call === row.call), ...row}));
export const flightId = text => text.toUpperCase().replace(/[\s-]/g, '');
export const validId = text => /^[A-Z0-9]{2,3}\d{1,4}[A-Z]?$/.test(text) && /[A-Z]/.test(text.slice(0,3));
export function today(d = new Date()) {
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
}
export function displayDate(date) {
  return new Date(date+'T12:00:00').toLocaleDateString('cs-CZ');
}
function validDate(date) {
  const d = new Date(date+'T12:00Z');
  return Number.isFinite(+d) && d.toISOString().slice(0,10) === date;
}
export function sameRoute(a, b) {
  return a.number === b.number && a.from === b.from && a.to === b.to;
}
const coords = row => row.path.map(([lat,lon])=>({lat,lon}));
function makeTrack(row) {
  return parseJSON({type:'LineString',coordinates:row.path.map(([lat,lon])=>[lon,lat])},row.number);
}
export function lookup(query, imports=[], now=today()) {
  if (!validDate(query.date)) throw Error('Vyber platné datum letu.');
  const dates = new Set(), matches=[];
  const rows = [...catalogue, ...imports].filter(r=>sameRoute(r,query) && validDate(r.date) &&
    r.date < query.date && r.date <= now).sort((a,b)=>b.date.localeCompare(a.date));
  for (const row of rows) {
    if (dates.has(row.date)) continue;
    const track=makeTrack(row);
    dates.add(row.date);
    matches.push({...row,track});
    if (matches.length===5) break;
  }
  return matches;
}

// Imports are user-assigned. For a day-long trace select the matching leg only.
export function historyEntry(track, query, date, airports, now=today()) {
  const {number, from, to}=query;
  if (!validId(number)) throw Error('Zadej číslo letu, například FR1529.');
  if (from===to) throw Error('Vyber různá letiště.');
  if (!validDate(date) || date>now || date>=query.date) throw Error('Vyber datum uskutečněného letu před plánovaným odletem.');
  const a=airports.find(p=>p.id===from), b=airports.find(p=>p.id===to);
  if (!a || !b) throw Error('Zkontroluj letiště.');
  const limit=Math.min(25,km(a,b)*.18);
  const legs=(track.legs || [track]).filter(({points:p})=>km(a,p[0])<limit && km(b,p.at(-1))<limit);
  if (legs.length!==1) throw Error(legs.length?'Soubor má více vhodných úseků. Vyber soubor jediného letu.':'Stopa neodpovídá letištím a směru '+from+' → '+to+'.');
  const leg=legs[0];
  if (leg.timed && new Date(leg.points[0].time*1000).toLocaleDateString('sv-SE',{timeZone:a.zone||'Europe/Prague'})!==date)
    throw Error('Datum záznamu nesouhlasí s vybraným dnem odletu.');
  if (leg.distance>km(a,b)*1.8+100 || leg.points.length<3)
    throw Error('Záznam je příliš odchýlený nebo má málo bodů.');
  let gaps=false;
  const path=[];
  let last;
  for (const [i,p] of leg.points.entries()) {
    if (Math.abs(p.lat)>84 || (i && Math.abs(leg.points[i-1].lon-p.lon)>180)) throw Error('Tato stopa překračuje pokrytí mapy nebo datovou hranici.');
    if (i) {
      const prev=leg.points[i-1], length=km(prev,p);
      if (length>Math.max(150,leg.distance*.25)) throw Error('Záznam má příliš velkou mezeru.');
      if (length>35 || p.stale || (leg.timed && p.time-prev.time>120)) gaps=true;
    }
    if (!last || km(last,p)>.5 || i===leg.points.length-1) {
      path.push([+p.lat.toFixed(5),+p.lon.toFixed(5)]);
      last=p;
    }
  }
  return {number,from,to,date,path,gaps,custom:true};
}

// Compare geometry rather than timestamps. Approximate a symmetric mean point-to-line
// distance in km, sampling equal distances along each candidate, even around turns.
function deviation(track, other) {
  let total=0;
  for(let i=0;i<=100;i++) {
    const p=at(track,i/100), cos=Math.cos(p.lat*Math.PI/180);
    let best=Infinity, a=other.points[0];
    for(let j=1;j<other.points.length;j++) {
      const b=other.points[j], x=(a.lon-p.lon)*cos, y=a.lat-p.lat;
      const dx=(b.lon-a.lon)*cos, dy=b.lat-a.lat;
      const t=clamp(-(x*dx+y*dy)/(dx*dx+dy*dy||1),0,1);
      best=Math.min(best,(x+t*dx)**2+(y+t*dy)**2);
      a=b;
    }
    total+=Math.sqrt(best)*111.195;
  }
  return total/101;
}

export function estimate(query, rows, side='both') {
  if (!rows.length || rows.length>5 || rows.some(r=>!sameRoute(query,r)||r.date>=query.date))
    throw Error('Vyber 1 až 5 předchozích letů ve stejném směru.');
  const sorted=[...rows].sort((a,b)=>b.date.localeCompare(a.date));
  const scores=sorted.map(r=>r.gaps?10:0);
  const differences=sorted.map(()=>[]);
  for(let i=0;i<sorted.length;i++) for(let j=0;j<i;j++) {
    const a=sorted[i].track,b=sorted[j].track;
    const d=(deviation(a,b)+deviation(b,a))/2;
    scores[i]+=d; scores[j]+=d;
    differences[i][j]=differences[j][i]=d;
  }
  const best=scores.indexOf(Math.min(...scores)), representative=sorted[best];
  const divergent=sorted.filter((r,i)=>differences[best][i]>30).map(r=>r.date);
  const forecast={...query, side, divergent, dates:sorted.map(r=>r.date), reference:representative.date,
    gaps:sorted.some(r=>r.gaps), paths:sorted.map(coords)};
  // Keep the selected geometry immutable. Build an artificial clock in seconds
  // with a gradual speed change over the first and last 100 km of the route.
  const length=representative.track.distance;
  let clock=0;
  const points=representative.track.points.map((p,i,list)=>{
    if(i){
      const midpoint=(p.distance+list[i-1].distance)/2;
      const speed=245+605*Math.sqrt(Math.min(1,midpoint/100,(length-midpoint)/100));
      clock+=(p.distance-list[i-1].distance)*3600/speed;
    }
    return {...p,time:clock};
  });
  return {...representative.track,points, timed:true, duration:clock, forecast, name:query.number+' · '+query.from+' → '+query.to,
    source:'Odhad podle historie · '+displayDate(query.date)};
}
