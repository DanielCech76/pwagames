const rad=Math.PI/180;
const identity=[1,0,0,0,1,0,0,0,1];
const maxLag=200;
const maxGyroGap=150;
const finite=value=>Number.isFinite(value)?value:null;
const vector=(source,keys)=>keys.map(key=>finite(source?.[key]));
const complete=values=>values.every(Number.isFinite);
const transpose=m=>[m[0],m[3],m[6],m[1],m[4],m[7],m[2],m[5],m[8]];
function multiplyRotations(a,b) {
  return a.map((_,i)=>{
    const row=Math.floor(i/3)*3, col=i%3;
    return a[row]*b[col]+a[row+1]*b[col+3]+a[row+2]*b[col+6];
  });
}
function rotateX(a) {
  return [1,0,0,0,Math.cos(a),-Math.sin(a),0,Math.sin(a),Math.cos(a)];
}
function rotateY(a) {
  return [Math.cos(a),0,Math.sin(a),0,1,0,-Math.sin(a),0,Math.cos(a)];
}
function rotateZ(a) {
  return [Math.cos(a),-Math.sin(a),0,Math.sin(a),Math.cos(a),0,0,0,1];
}
function orientationRotation([alpha,beta,gamma]) {
  return multiplyRotations(multiplyRotations(rotateZ(alpha*rad),rotateX(beta*rad)),rotateY(gamma*rad));
}
function gyroStep([alpha,beta,gamma],seconds) {
  const x=beta*rad*seconds,y=gamma*rad*seconds,z=alpha*rad*seconds;
  const angle=Math.hypot(x,y,z);
  if (!(angle>1e-8)) return identity;
  const [u,v,w]=[x,y,z].map(value=>value/angle);
  const c=Math.cos(angle),s=Math.sin(angle),d=1-c;
  return [c+u*u*d,u*v*d-w*s,u*w*d+v*s,v*u*d+w*s,c+v*v*d,v*w*d-u*s,
    w*u*d-v*s,w*v*d+u*s,c+w*w*d];
}

export function createScanSensors(host=window,clock=()=>performance.now()) {
  let orientation=[],motion=[],rot=identity,epoch=0,active=false,request=0,segment=0,orientationStart=0,motionStart=0,permissions={};
  const angle=()=>finite(host.screen?.orientation?.angle)??finite(host.orientation)??0;
  function eventTime(event) {
    const now=clock(), timestamp=event.timeStamp;
    return Number.isFinite(timestamp) && timestamp>=0 && Math.abs(now-timestamp)<10000?timestamp:now;
  }
  function onOrientation(event) {
    const angles=vector(event,['alpha','beta','gamma']);
    if (!angles.some(Number.isFinite)) return;
    orientation.push({time:eventTime(event),angles,absolute:Boolean(event.absolute),screenAngle:angle(),segment});
  }
  function onMotion(event) {
    const rate=vector(event.rotationRate,['alpha','beta','gamma']);
    const acceleration=vector(event.acceleration,['x','y','z']);
    const includingGravity=vector(event.accelerationIncludingGravity,['x','y','z']);
    if (![...rate,...acceleration,...includingGravity].some(Number.isFinite)) return;
    const time=eventTime(event), previous=motion.at(-1), dt=previous?time-previous.time:0, screenAngle=angle();
    if (complete(rate) && previous?.rotation && previous.epoch===epoch && dt>0 && dt<=maxGyroGap && previous.screenAngle===screenAngle) {
      const midpoint=rate.map((value,i)=>(value+previous.rate[i])/2);
      rot=multiplyRotations(rot,gyroStep(midpoint,dt/1000));
    } else {
      epoch++;
      rot=identity;
    }
    motion.push({time,rate,acceleration,includingGravity,interval:finite(event.interval),screenAngle,
      rotation:complete(rate)?rot:null,epoch,segment});
  }
  function detach() {
    host.removeEventListener('deviceorientation',onOrientation);
    host.removeEventListener('devicemotion',onMotion);
    active=false;
  }
  function stop() {
    request++;
    detach();
    epoch++;
    rot=identity;
  }
  async function start() {
    stop();
    const id=request;
    segment++;
    orientationStart=orientation.length;
    motionStart=motion.length;
    async function ask(eventClass) {
      if (!eventClass) return 'unavailable';
      if (typeof eventClass.requestPermission!=='function') return 'available';
      try { return await eventClass.requestPermission(); } catch { return 'denied'; }
    }
    permissions={};
    const listen=async (key,eventClass,event,listener)=>{
      const state=await ask(eventClass);
      if (id!==request) return;
      permissions[key]=state;
      if (state==='available'||state==='granted') {
        host.addEventListener(event,listener);
        active=true;
      }
    };
    await Promise.all([
      listen('orientation',host.DeviceOrientationEvent,'deviceorientation',onOrientation),
      listen('motion',host.DeviceMotionEvent,'devicemotion',onMotion)
    ]);
  }

  function sample(time) {
    const o=orientation.at(-1), m=motion.at(-1), screenAngle=angle();
    const fresh=event=>event && time>=event.time && time-event.time<=maxLag;
    const orientationIndex=orientation.length>orientationStart && fresh(o)?orientation.length-1:null;
    const motionIndex=motion.length>motionStart && fresh(m)?motion.length-1:null;
    if (orientationIndex===null && motionIndex===null) return null;
    return {
      orientationIndex,motionIndex,screenAngle,time,segment,
      orientation:orientationIndex!==null && complete(o.angles) && o.screenAngle===screenAngle?orientationRotation(o.angles):null,
      absolute:orientationIndex!==null?o.absolute:null,
      gyro:motionIndex!==null && m.screenAngle===screenAngle?m.rotation:null,
      gyroEpoch:motionIndex!==null?m.epoch:null,
      angularSpeed:motionIndex!==null && complete(m.rate)?Math.hypot(...m.rate):null,
      acceleration:motionIndex!==null && complete(m.acceleration)?Math.hypot(...m.acceleration):null,
      hasAcceleration:motionIndex!==null && [...m.acceleration,...m.includingGravity].some(Number.isFinite)
    };
  }
  function snapshot(origin) {
    const timed=({time,...entry})=>({timeMs:time-(origin??time),...entry});
    return {permissions:{...permissions},orientation:orientation.map(timed),
      motion:motion.map(({rotation,epoch,...entry})=>timed(entry))};
  }
  return {start,stop,sample,snapshot,get active(){return active;},
    restore(data,origin,lastSegment) {
      stop();
      const retime=({timeMs,...entry})=>({time:origin+timeMs,...entry});
      orientation=(data?.orientation??[]).map(retime);
      motion=(data?.motion??[]).map(retime);
      permissions=data?.permissions??{};
      orientationStart=orientation.length;
      motionStart=motion.length;
      segment=lastSegment;
    },
    reset(){
      stop();orientation=[];motion=[];permissions={};
      orientationStart=motionStart=segment=0;
    }
  };
}

export function isSensorShake(sample) {
  return sample?.angularSpeed>=120 && sample.acceleration>=8;
}

export function sensorOrientationCandidates(first,second,firstExtrinsics) {
  if (!first || !second || first.screenAngle!==second.screenAngle || first.segment!==second.segment) return [];
  let a,b,source;
  if (first.orientation && second.orientation && first.absolute===second.absolute) {
    a=first.orientation;b=second.orientation;source='deviceorientation';
  } else if (first.gyro && second.gyro && first.gyroEpoch===second.gyroEpoch &&
      second.time>first.time && second.time-first.time<=4000) {
    a=first.gyro;b=second.gyro;source='gyroscope';
  } else return [];
  const firstRotation=[0,4,8].flatMap(index=>Array.from(firstExtrinsics.slice(index,index+3)));
  const angles=first.screenAngle%180===0?[first.screenAngle]:[first.screenAngle,-first.screenAngle];
  return angles.map(mountAngle=>{
    // Rear camera: image right/down/forward is device right/down/away from the screen.
    const mount=multiplyRotations(rotateZ(mountAngle*rad),[1,0,0,0,-1,0,0,0,-1]);
    const reference=multiplyRotations(a,mount), current=multiplyRotations(b,mount);
    const relative=multiplyRotations(transpose(current),reference);
    return {rotation:multiplyRotations(relative,firstRotation),source,mountAngle};
  });
}
