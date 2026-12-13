const R=6371,D=Math.PI/180;
export const clamp=(x,a,b)=>Math.min(b,Math.max(a,x));
export function merc(lon,lat){return [(lon+180)/360,(1-Math.asinh(Math.tan(clamp(lat,-85,85)*D))/Math.PI)/2]}
export function lonlat(x,y){return {lon:x*360-180,lat:Math.atan(Math.sinh(Math.PI*(1-2*y)))/D}}
export function km(a,b){const p=a.lat*D,q=b.lat*D,dl=(b.lon-a.lon)*D,db=q-p;return 2*R*Math.asin(Math.min(1,Math.sqrt(Math.sin(db/2)**2+Math.cos(p)*Math.cos(q)*Math.sin(dl/2)**2)))}
export function settings(s={}){const n=+s.nearKm,m=+s.midKm;return {nearKm:clamp(Number.isFinite(n)?n:30,5,80),midKm:clamp(Number.isFinite(m)?m:200,80,300),nearZoom:[11,12,13].includes(+s.nearZoom)?+s.nearZoom:12,buildings:s.buildings!==false,contours:s.contours!==false,labels:s.labels!==false,interval:[50,100,200].includes(+s.interval)?+s.interval:100,profile:['eco','balanced','detail'].includes(s.profile)?s.profile:'balanced',adaptive:s.adaptive!==false}}
export function tileCenter(t){const n=2**t.z;return lonlat((t.x+.5)/n,(t.y+.5)/n)}
export function tileRadius(t){return km(tileCenter(t),lonlat(t.x/2**t.z,t.y/2**t.z))}
export const tileKey=t=>`${t.z}/${t.x}/${t.y}`;
export function corridor(points,z,radius){const filtered=[];for(let i=0;i<points.length;i++)if(!filtered.length||i===points.length-1||km(points[i],filtered.at(-1))>=8)filtered.push(points[i]);points=filtered;const tiles=new Map(),n=2**z;for(let k=0;k<points.length;k++){const p=points[k],prev=points[Math.max(0,k-1)],steps=Math.max(1,Math.ceil(km(p,prev)/10));for(let j=0;j<=steps;j++){const q={lon:prev.lon+(p.lon-prev.lon)*j/steps,lat:prev.lat+(p.lat-prev.lat)*j/steps},[u,v]=merc(q.lon,q.lat),span=radius/(40030*Math.cos(q.lat*D))*n+2,cx=Math.floor(u*n),cy=Math.floor(v*n);for(let x=Math.floor(cx-span);x<=Math.ceil(cx+span);x++)for(let y=Math.floor(cy-span);y<=Math.ceil(cy+span);y++){if(x<0||y<0||x>=n||y>=n)continue;const t={z,x,y},key=tileKey(t);if(!tiles.has(key)&&km(tileCenter(t),q)<=radius+tileRadius(t)+6){tiles.set(key,t);if(tiles.size>12000)throw Error("Příliš velká oblast; sniž dosah nebo podrobnost.")}}}}return [...tiles.values()]}
export function plan(points,input){const s=settings(input),mid=corridor(points,8,s.midKm),near=corridor(points,s.nearZoom,s.nearKm);if(mid.length+near.length>12000)throw Error('Oblast je příliš velká. Sniž dosah nebo úroveň detailu.');const map=new Map();for(const t of [...mid,...near])map.set(tileKey(t),t);const dem=new Map();for(const t of map.values()){const z=Math.min(10,t.z),d={z,x:Math.floor(t.x/2**(t.z-z)),y:Math.floor(t.y/2**(t.z-z))};dem.set(tileKey(d),d)}return {tiles:[...map.values()],dem:[...dem.values()],estimate:map.size*35000+dem.size*70000}}
export function candidates(p,s){const near=corridor([p],s.nearZoom,s.nearKm),mid=corridor([p],8,s.midKm);return [...near,...mid].map(t=>({...t,distance:Math.hypot(Math.max(0,km(tileCenter(t),p)-tileRadius(t)),Math.max(0,p.alt||0))})).filter(t=>t.distance<=(t.z===8?s.midKm:s.nearKm))}

// Build one union for all selected flights. Full-detail tiles on the other side
// are retained if they straddle the path or lie in the departure/arrival zones.
function sideTiles(points, tiles, side, radius) {
  if (side==='both') return tiles;
  const line=[points[0]];
  for(const p of points) if(km(line.at(-1),p)>5) line.push(p);
  line.push(points.at(-1));
  return tiles.filter(tile=>{
    const c=tileCenter(tile), buffer=tileRadius(tile)+3, cos=Math.cos(c.lat*D);
    if(km(c,line[0])<radius+buffer || km(c,line.at(-1))<radius+buffer) return true;
    const sign=side==='left'?1:-1;
    for(let i=1;i<line.length;i++) {
      const a=line[i-1], b=line[i];
      if(Math.max(Math.min(a.lat,b.lat)-c.lat,c.lat-Math.max(a.lat,b.lat))*111>radius+2*buffer) continue;
      const x=(c.lon-a.lon)*cos*111, y=(c.lat-a.lat)*111;
      const dx=(b.lon-a.lon)*cos*111, dy=(b.lat-a.lat)*111;
      const length=Math.hypot(dx,dy);
      if (!length) continue;
      const t=(dx*x+dy*y)/length, across=sign*(dx*y-dy*x)/length;
      if(t>=-buffer && t<=length+buffer && across>=-buffer && across<=radius+buffer) return true;
    }
    return false;
  });
}

export function forecastPlan(forecast,input) {
  const s=settings(input), tiles=new Map(), dem=new Map();
  for(const path of forecast.paths) {
    const near=sideTiles(path,corridor(path,s.nearZoom,s.nearKm),forecast.side,s.nearKm);
    for(const t of [...near,...corridor(path,8,s.midKm)]) {
      tiles.set(tileKey(t),t);
      if(tiles.size>12000) throw Error('Oblast je příliš velká. Sniž dosah nebo úroveň detailu.');
      const z=Math.min(10,t.z), scale=2**(t.z-z);
      const d={z,x:Math.floor(t.x/scale),y:Math.floor(t.y/scale)};
      dem.set(tileKey(d),d);
    }
  }
  return {tiles:[...tiles.values()],dem:[...dem.values()],estimate:tiles.size*35000+dem.size*70000};
}
