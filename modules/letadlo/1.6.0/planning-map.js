import cities from './cities.js';
import land from './planning-land.js';
import {merc,lonlat} from './detail-geo.js';

export const colors=['#ffc652','#d393ff','#68caff','#ff8186','#b0e975'];
const labels=[
  ['Vídeň',16.37,48.21],['Záhřeb',15.98,45.81],['Split',16.44,43.51],['Neapol',14.27,40.85],
  ['Sicílie',14.15,37.53],['Řím',12.49,41.9],['Bari',16.87,41.12],['Budapešť',19.04,47.5],
  ['Benátky',12.34,45.44],['Praha',14.43,50.09],['Mnichov',11.58,48.14],['Milán',9.19,45.46],
  ['Tunis',10.18,36.8],['Sarajevo',18.41,43.85],['Bělehrad',20.46,44.82],['Lublaň',14.5,46.06],
  ['Palermo',13.36,38.12],['Catania',15.09,37.51],['Bratislava',17.11,48.14],['Valletta',14.51,35.9],
  ['Győr',17.64,47.69],['Nitra',18.09,48.31],['Gozo',14.24,36.04],['Pozzallo',14.85,36.73]
];
// Avoid duplicates with the hand translated place names on the original routes.
const extra=cities.filter(([,lon,lat])=>!labels.some(([,x,y])=>Math.abs(x-lon)<.12&&Math.abs(y-lat)<.12));
labels.push(...extra);
const polygons=land.map(ring=>{
  const points=ring.map(([lon,lat])=>merc(lon,lat));
  const x=points.map(p=>p[0]),y=points.map(p=>p[1]);
  return {points,left:Math.min(...x),right:Math.max(...x),top:Math.min(...y),bottom:Math.max(...y)};
});

export function drawPlan(canvas,track,{mode='estimate',focus='all',plan,selected=-1,nearKm=30}={}) {
  const {width:w,height:h}=canvas.getBoundingClientRect();
  if (!track || !w || !h) return;
  const pixel=Math.min(devicePixelRatio,2);
  canvas.width=Math.round(w*pixel);
  canvas.height=Math.round(h*pixel);
  const ctx=canvas.getContext('2d');
  ctx.scale(pixel,pixel);
  const {paths,from,to}=track.forecast;
  const projected=paths.flat().map(p=>merc(p.lon,p.lat));
  const bounds=[0,1].map(i=>[Math.min(...projected.map(p=>p[i])),Math.max(...projected.map(p=>p[i]))]);
  let [cx,cy]=bounds.map(([a,b])=>(a+b)/2);
  let metre=1/(40030*Math.cos(lonlat(cx,cy).lat*Math.PI/180));
  const margin=(mode==='offline'?385:45)*metre;
  let scale=Math.min(...bounds.map(([a,b],i)=>((i?h:w)-72)/(b-a+margin*2)));
  if(focus!=='all') {
    const p=focus==='from'?track.points[0]:track.points.at(-1);
    [cx,cy]=merc(p.lon,p.lat);
    metre=1/(40030*Math.cos(p.lat*Math.PI/180));
    scale=Math.min(w,h)/(140*metre);
  }
  const screen=([x,y])=>[w/2+(x-cx)*scale,h/2+14+(y-cy)*scale];
  const xy=p=>screen(merc(p.lon,p.lat));
  const sea=ctx.createLinearGradient(0,0,w,h);
  sea.addColorStop(0,'#051529');sea.addColorStop(1,'#0a2840');
  ctx.fillStyle=sea;ctx.fillRect(0,0,w,h);
  ctx.lineJoin=ctx.lineCap='round';
  ctx.strokeStyle='#628199';ctx.lineWidth=.75;ctx.fillStyle='#19354e';
  for(const {points:polygon,left,right,top,bottom} of polygons) {
    if(left>cx+w/(2*scale)||right<cx-w/(2*scale)||top>cy+h/(2*scale)||bottom<cy-(h/2+14)/scale)continue;
    ctx.beginPath();
    for(const point of polygon)ctx.lineTo(...screen(point));
    ctx.closePath();ctx.fill();ctx.stroke();
  }
  function line(path,color,width) {
    ctx.strokeStyle=color;ctx.lineWidth=width;ctx.beginPath();
    for(const p of path)ctx.lineTo(...xy(p));
    ctx.stroke();
  }
  const px=scale*metre;
  if(mode==='offline') {
    // The thin outer band is the geometric horizon at approx. 10.6 km.
    line(track.points,'#8dc6ef28',2*367*px);
    if(plan) {
      for(const mid of [true,false]) {
        ctx.fillStyle=mid?'#2586b66e':'#03e7cf91';
        ctx.beginPath();
        for(const t of plan.tiles) {
          if((t.z===8)!==mid) continue;
          const n=2**t.z, [x,y]=screen([t.x/n,t.y/n]);
          ctx.rect(x,y,scale/n+.2,scale/n+.2);
        }
        ctx.fill();
      }
    }
  } else if(mode!=='compare') {
    ctx.globalAlpha=.21;
    ctx.beginPath();
    for (const path of paths) {
      ctx.moveTo(...xy(path[0]));
      for(const p of path)ctx.lineTo(...xy(p));
    }
    ctx.lineWidth=Math.max(7,nearKm*2*px);ctx.strokeStyle='#14ffc7';ctx.stroke();ctx.globalAlpha=1;
  }
  if(mode==='compare') {
    // Keep distinct branches continuous and use coloured segments where paths overlap.
    ctx.globalAlpha=selected===-1?.82:.35;
    paths.forEach((path,i)=>line(path,colors[i],2.2));
    paths.forEach((path,i)=>{
      if(i===selected)return;
      ctx.globalAlpha=selected===-1?1:.27;
      ctx.setLineDash([9,9*(paths.length-1)]);
      ctx.lineDashOffset=-9*i;
      line(path,colors[i],3);
    });
    ctx.setLineDash([]);ctx.globalAlpha=1;
    if(selected>=0)line(paths[selected],colors[selected],3.2);
  } else {
    line(track.points,'#002637',6);
    line(track.points,'#23f4d0',3.6);
  }
  const occupied=[];
  const samples=track.points.map(xy);
  function label(x,y,name,major=false) {
    if(x<0||y<0||x>w||y>h)return;
    ctx.font=major?'800 16px system-ui':'500 12px system-ui';
    const width=ctx.measureText(name).width;
    let left=x>w/2?x-10-width:x+10;
    if(!major&&occupied.length>Math.min(30,w*h/8200))return;
    if(!major) {
      if(y<56||y>h-32)return;
      const blocked=l=>samples.some(([u,v])=>Math.abs(v-y)<10&&u>l-6&&u<l+width+6);
      if(blocked(left)) left=x>w/2?x+10:x-10-width;
      if(blocked(left))return;
    }
    if(left<3||left+width>w-3||y<12||y>h-15)return;
    if(!major && occupied.some(([l,r,t])=>l<left+width+8 && r>left-8 && Math.abs(y-t)<26))return;
    occupied.push([left,left+width,y]);
    ctx.fillStyle=major?'white':'#cedfeb';
    ctx.strokeStyle='#0a1c30';ctx.lineWidth=4;
    ctx.textBaseline='middle';ctx.strokeText(name,left,y);ctx.fillText(name,left,y);
    ctx.beginPath();ctx.arc(x,y,major?5.4:2.3,0,Math.PI*2);ctx.fill();
    if(major){ctx.strokeStyle='#12e6ce';ctx.lineWidth=2.5;ctx.stroke()}
  }
  label(...xy(track.points[0]),from,true);
  label(...xy(track.points.at(-1)),to,true);
  for(const [name,lon,lat] of labels)label(...xy({lon,lat}),name);
  if(w>245 && h>140) {
    const km=[2,5,10,20,50,100,200,500].filter(d=>d*px<80).at(-1)||1;
    ctx.fillStyle='#ccdde9';ctx.font='10px system-ui';ctx.textBaseline='bottom';
    ctx.fillText(km+' km',14,h-14);ctx.fillRect(14,h-13,px*km,1.5);
    ctx.textAlign='right';ctx.fillText('Natural Earth',w-12,h-9);
  }
}
