import { densifyRecoveredScan } from './scan-recovery.mjs';

const passes=[
  {longEdge:322,step:5,agreement:.13,shift:1,neighbors:4},
  {longEdge:350,step:4,agreement:.12,shift:2,neighbors:4},
  {longEdge:392,step:4,agreement:.10,shift:0,neighbors:5}
];

self.onmessage=({data:{model,frames,extent}})=>{
  try {
    const existing=model.refinement?.passes??[];
    model.refinement={passes:existing};
    const poses=model.poses.filter(pose=>pose.verified).slice().sort((a,b)=>a.index-b.index);
    const stride=Math.max(1,Math.floor(poses.length/6));
    for(let index=existing.length;index<passes.length;index++){
      const pass=passes[index];
      const indices=poses.filter((_,i)=>i%stride===pass.shift%stride).slice(0,8).map(pose=>pose.index);
      const before=model.samples.length,surfaceBefore=model.triangles.length;
      densifyRecoveredScan(model,frames,(anchor,total)=>self.postMessage({
        type:'progress',pass:index+1,anchor,total
      }),{...pass,indices,voxel:extent*.0025});
      const added=model.samples.length-before, triangles=model.triangles.length-surfaceBefore;
      existing.push({added,triangles});
      self.postMessage({type:'pass',model,before,pass:index+1,added,triangles});
    }
    self.postMessage({type:'complete'});
  } catch(error) {
    self.postMessage({type:'error',message:error.message});
  }
};
