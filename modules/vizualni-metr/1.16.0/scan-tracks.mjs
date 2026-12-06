const margin=5;
const template=[[-3,-3],[0,-3],[3,-3],[-2,-1],[2,-1],[-3,0],[0,0],[3,0],[-2,1],[2,1],[-3,3],[0,3],[3,3]];
const channels=template.length;
const maxTracks=140;
const space=8;

function descriptors(frame) {
  const {width,height,gray}=frame;
  const vectors=new Float32Array(gray.length*channels);
  const usable=new Uint8Array(gray.length);
  const offsets=template.map(([x,y])=>x+y*width);
  for (let y=margin;y<height-margin;y++) {
    for (let x=margin;x<width-margin;x++) {
      const index=y*width+x;
      let sum=0,squares=0;
      for (const delta of offsets) {
        const value=gray[index+delta];
        sum+=value;
        squares+=value*value;
      }
      const energy=squares-sum*sum/channels;
      if (energy<390) continue;
      const mean=sum/channels, inverse=1/Math.sqrt(energy);
      for (let i=0;i<channels;i++) vectors[index*channels+i]=(gray[index+offsets[i]]-mean)*inverse;
      usable[index]=1;
    }
  }
  return {...frame,vectors,usable};
}

function findPatch(from,to,point,near,radius) {
  const start=(point.y*from.width+point.x)*channels;
  if (!from.usable[start/channels]) return null;
  let best=-1, next=null;
  const candidates=[];
  for (let y=Math.max(margin,near.y-radius);y<=Math.min(to.height-margin-1,near.y+radius);y++) {
    for (let x=Math.max(margin,near.x-radius);x<=Math.min(to.width-margin-1,near.x+radius);x++) {
      const i=y*to.width+x;
      if (!to.usable[i]) continue;
      let score=0, offset=i*channels;
      for (let j=0;j<channels;j++) score+=from.vectors[start+j]*to.vectors[offset+j];
      if (score<.76) continue;
      candidates.push({x,y,score});
      if (score>best) {best=score;next=candidates.at(-1);}
    }
  }
  if (!next || best<.88 || candidates.some(p=>p.score>best-.047 && Math.hypot(p.x-next.x,p.y-next.y)>2.6)) return null;
  return next;
}

function cornerStrength(frame,x,y) {
  const {width,gray}=frame;
  let a=0,b=0,c=0;
  for (const dy of [-2,0,2]) for (const dx of [-2,0,2]) {
    const i=(y+dy)*width+x+dx;
    const gx=gray[i+1]-gray[i-1], gy=gray[i+width]-gray[i-width];
    a+=gx*gx;
    b+=gx*gy;
    c+=gy*gy;
  }
  return (a+c-Math.hypot(a-c,2*b))/2;
}

export function createScanTracker() {
  let previous, active=[], nextId=1;
  return {
    add(frame) {
      const current=descriptors(frame);
      const points=[];
      let lost=active.length;
      let dx=0,dy=0;
      function spaced(point) {
        return !points.some(item=>Math.abs(point.x-item.x)<space &&
          Math.abs(point.y-item.y)<space && Math.hypot(point.x-item.x,point.y-item.y)<space);
      }
      if (previous?.width===current.width && previous.height===current.height) {
        for (const track of active) {
          const predict={x:Math.round(track.x+track.dx*.6),y:Math.round(track.y+track.dy*.6)};
          const hit=findPatch(previous,current,track,predict,13);
          if (!hit || !spaced(hit)) continue;
          const back=findPatch(current,previous,hit,track,5);
          if (!back || Math.hypot(back.x-track.x,back.y-track.y)>1.5) continue;
          const mx=hit.x-track.x,my=hit.y-track.y;
          points.push({id:track.id,x:hit.x,y:hit.y,age:track.age+1,dx:mx,dy:my});
          dx+=mx;dy+=my;lost--;
        }
      }
      const retained=points.length;
      const picks=[];
      // A regular grid replenishes features across the image instead of filling one textured object.
      for (let baseY=margin;baseY<current.height-margin;baseY+=space) {
        for (let baseX=margin;baseX<current.width-margin;baseX+=space) {
          let best=null, strength=150;
          for (let y=baseY;y<Math.min(baseY+space,current.height-margin);y+=2) {
            for (let x=baseX;x<Math.min(baseX+space,current.width-margin);x+=2) {
              if (!current.usable[y*current.width+x]) continue;
              const score=cornerStrength(current,x,y);
              if (score>strength) {strength=score;best={x,y,score};}
            }
          }
          if (best) picks.push(best);
        }
      }
      picks.sort((a,b)=>b.score-a.score);
      for (const pick of picks) {
        if (points.length>=maxTracks) break;
        if (spaced(pick)) points.push({id:nextId++,x:pick.x,y:pick.y,age:1,dx:0,dy:0});
      }
      active=points.sort((a,b)=>b.age-a.age);
      previous=current;
      return {tracked:retained,added:points.length-retained,lost,
        motion:retained?[dx/retained/current.width,dy/retained/current.height]:null,
        points:points.map(p=>({id:p.id,x:(p.x+.5)/current.width,y:(p.y+.5)/current.height,age:p.age}))};
    }
  };
}
