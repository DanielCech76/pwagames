import { MODULE_VERSION } from './depth-config.mjs';

function framePath(frame) {
  return 'snimky/'+String(frame.index+1).padStart(3,'0')+'.jpg';
}

async function jpeg(canvas) {
  const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.9));
  if (!blob) throw new Error('Záběr se nepodařilo uložit.');
  return new Uint8Array(await blob.arrayBuffer());
}

export function scanPly(model,unitScale=1) {
  const points=model?.samples??[], faces=model?.triangles??[];
  const header=['ply','format ascii 1.0','comment camera x right y down z forward',
    'element vertex '+points.length,'property float x','property float y','property float z',
    'property uchar red','property uchar green','property uchar blue','property uchar support',
    'element face '+faces.length,'property list uchar int vertex_indices','end_header'];
  return [...header,...points.map(point=>{
    const tone=Math.max(0,Math.min(255,Math.round(point.tone??120)));
    return [...point.xyz.map(value=>value*unitScale),tone,tone,tone,point.support??0].join(' ');
  }),...faces.map(face=>'3 '+face.join(' '))].join('\n')+'\n';
}

export async function scanExportEntries({sequence,model,poses,observations,references,factor,settings,sensors,details,note}) {
  const files={};
  const utf8=new TextEncoder();
  const unit=factor?'m':'relative';
  const unitScale=factor??1;
  const scaleVector=v=>v.map(n=>n*unitScale);
  const cameraPose=p=>p?{...p,position:scaleVector(p.position),
    extrinsics:p.extrinsics.map((n,i)=>i%4===3?n*unitScale:n)}:null;
  const frames=[];
  for (const frame of sequence) {
    const path=framePath(frame);
    files[path]=await jpeg(frame.image);
    frames.push({index:frame.index,timeMs:frame.timeMs,path,width:frame.image.width,height:frame.image.height,
      selectedForGeometry:frame.geometryIndex!=null,geometryIndex:frame.geometryIndex,
      source:frame.source,qualityDecision:frame.decision,
      sensor:frame.sensor?{orientationIndex:frame.sensor.orientationIndex,motionIndex:frame.sensor.motionIndex,
        screenAngle:frame.sensor.screenAngle,segment:frame.sensor.segment}:null,pose:cameraPose(poses.get(frame.geometryIndex)??null)});
  }
  const detailFrames=[];
  for (const pose of model?.texturePoses??[]) {
    const image=details?.get(pose.textureKey);
    if (!image) continue;
    const path='detaily/'+pose.textureKey+'.jpg';
    files[path]=await jpeg(image);
    detailFrames.push({path,pose:cameraPose(pose)});
  }
  files['prulet.json']=utf8.encode(JSON.stringify({
    schema:1,moduleVersion:MODULE_VERSION,exportedAt:new Date().toISOString(),note,settings,unit,
    sensorTelemetry:sensors?'senzory.json':null,
    poseConvention:'World to camera, row-major 3x4. Camera X right, Y down, Z forward. Origin at reconstruction reference camera (first selected camera by default). Intrinsics and observations refer to pose width/height; JPEG has same field of view.',
    frames,detailFrames,referenceCalibration:{factor,pointsUnit:'relative',references},geometry:model?{
      samples:model.samples.length,triangles:model.triangles.length,pruned:model.pruned,joined:model.joined,skipped:model.skipped,
      ...(model.method?{method:model.method,referenceIndex:model.referenceIndex}:{}),
      ...(model.refinement?{refinement:model.refinement}:{})
    }:null
  },null,2));
  files['sledovane-body.json']=utf8.encode(JSON.stringify(sequence.map(frame=>({index:frame.index,tracked:frame.track?.tracked??0,
    added:frame.track?.added??0,lost:frame.track?.lost??0,motion:frame.track?.motion??null,points:frame.track?.points??[]}))));
  files['pozorovani-3d.json']=utf8.encode(JSON.stringify([...observations].map(([geometryIndex,points])=>({geometryIndex,
    index:sequence.find(frame=>frame.geometryIndex===geometryIndex)?.index??null,points}))));
  if (sensors) files['senzory.json']=utf8.encode(JSON.stringify({
    schema:1,timeOrigin:'First captured frame, same monotonic clock as prulet.json; negative sensor times precede the first frame.',
    orientationUnits:'degrees [alpha, beta, gamma]',
    rotationRateUnits:'degrees per second [alpha, beta, gamma]',
    accelerationUnits:'m/s² [x, y, z], device coordinates',
    screenAngleUnits:'degrees',
    ...sensors
  }));
  files['mracno.ply']=utf8.encode(scanPly(model,unitScale));
  return files;
}
