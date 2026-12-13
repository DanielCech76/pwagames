const D=Math.PI/180;
const wrap=a=>(a%360+360)%360;
const saturate=x=>Math.min(1,Math.max(0,x));
const smooth=x=>saturate(x)**2*(3-2*saturate(x));

// Low precision apparent solar position. All times are UTC milliseconds,
// longitudes positive east. Angles returned in degrees clockwise from north.
export function sunPosition(ms,p,mode='auto'){
  const days=ms/86400000-10957.5;
  const g=wrap(357.529+0.98560028*days)*D;
  const lambda=(wrap(280.459+0.98564736*days)+1.915*Math.sin(g)+.020*Math.sin(2*g))*D;
  const tilt=(23.439-.00000036*days)*D;
  const decl=Math.asin(Math.sin(tilt)*Math.sin(lambda));
  const ra=Math.atan2(Math.cos(tilt)*Math.sin(lambda),Math.cos(lambda))/D;
  const angle=(wrap(280.46061837+360.98564736629*days+p.lon-ra+180)-180)*D;
  const lat=p.lat*D;
  const dip=Math.acos(6371/(6371+Math.max(0,p.alt||0)))/D;
  let elevation=Math.asin(Math.sin(decl)*Math.sin(lat)+Math.cos(decl)*Math.cos(lat)*Math.cos(angle))/D;
  let azimuth=wrap(Math.atan2(Math.sin(angle),Math.cos(angle)*Math.sin(lat)-Math.tan(decl)*Math.cos(lat))/D+180);
  if(mode==='dawn'||mode==='dusk'){
    elevation=1.05-dip;
    const c=(Math.sin(decl)-Math.sin(lat)*Math.sin(elevation*D))/(Math.cos(lat)*Math.cos(elevation*D));
    const a=Math.acos(Math.max(-1,Math.min(1,c)))/D;
    azimuth=mode==='dawn'?a:360-a;
  }else if(mode==='day'){elevation=38;azimuth=p.lat<0?8:172}
  else if(mode==='night'){elevation=-38}
  const above=elevation+dip;
  const day=smooth((above+6)/17);
  const dark=1-smooth((above+10)/12);
  const warm=Math.exp(-((above-1.3)**2)/41);
  const rising=mode==='dawn'||(mode!=='dusk'&&angle<0);
  const phase=above<-10?'Noc':above<-1?(rising?'Svítání':'Soumrak'):above<5?(rising?'Východ':'Západ'):'Den';
  return {elevation,azimuth,dip,above,day,dark,warm,phase,ms};
}
