import layers from './light-layers.js';
import * as THREE from './vendor/three.module.js';

export function lightUniforms(){
  return {nightMix:{value:0},nightMap:{value:null},nightBounds:{value:new THREE.Vector4(0,0,1,1)}};
}
export function attachNight(material,uniforms){
  const before=material.onBeforeCompile;
  material.onBeforeCompile=shader=>{
    before(shader);
    Object.assign(shader.uniforms,uniforms);
    shader.fragmentShader='uniform sampler2D nightMap; uniform vec4 nightBounds; uniform float nightMix;\n'+shader.fragmentShader;
    shader.fragmentShader=shader.fragmentShader.replace('#include <fog_fragment>',`
      vec2 uvNight=(flightMerc-nightBounds.xy)/nightBounds.zw;
      if(nightMix>.0 && all(greaterThanEqual(uvNight,vec2(0.))) && all(lessThanEqual(uvNight,vec2(1.)))){
        vec3 city=texture2D(nightMap,vec2(uvNight.x,1.-uvNight.y)).rgb;
        // Preserve the intensity envelope from VIIRS. Subpixel sparkle is
        // illustrative, fixed to terrain, and filtered out toward the horizon.
        vec2 grid=flightMerc*290000.;
        vec2 key=floor(grid);
        vec3 seed=fract(vec3(key.xyx)*.1031);
        seed+=dot(seed,seed.yzx+33.33);
        float variation=fract((seed.x+seed.y)*seed.z);
        vec2 jitter=fract(vec2(seed.y,seed.z)*17.3)-.5;
        float core=1.-smoothstep(.01,.365,length(fract(grid)-.5-jitter*.55));
        float resolved=1.-smoothstep(.65,3.,length(fwidth(grid)));
        float detail=mix(.18,.028+core*variation*variation*3.1,resolved);
        float brightness=pow(max(0.,city.r-.08),2.1);
        vec3 lightColor=mix(vec3(1.,.52,.21),vec3(1.,.89,.7),variation*.63);
        vec3 lit=lightColor*(.045*city.r+brightness*(.145+detail))
                 +vec3(.008,.025,.055)*city.b;
        gl_FragColor.rgb+=lit*nightMix;
      }
      #include <fog_fragment>
    `);
  };
}
export async function lightMap(root,world,signal){
  const layer=layers[world?1:0],url=new URL('world/'+layer.path,root);
  const cache=await caches.open('letadlo-flight-data-v1');
  let file=await cache.match(url);
  if(!file){
    const response=await fetch(url,{signal,cache:'no-store'});
    if(!response.ok)throw Error('Světla měst nejsou dostupná.');
    const data=await response.arrayBuffer();
    const hash=[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(x=>x.toString(16).padStart(2,'0')).join('');
    if(hash!==layer.sha256)throw Error('Chyba při ověřování světel měst.');
    file=new Response(data,{headers:{'Content-Type':'image/webp'}});
    await cache.put(url,file.clone());
  }
  const image=new Image(),src=URL.createObjectURL(await file.blob());
  try{image.src=src;await image.decode()}finally{URL.revokeObjectURL(src)}
  return {image,rect:world?[0,0,1,1]:[66/128,41/128,6/128,10/128]};
}
export function paintLights(ctx,layer,sky,scale,center,w,h){
  if(!sky)return;
  const fade=Math.max(sky.dark,.24*sky.warm);
  if(fade<.005)return;
  ctx.save();
  ctx.globalAlpha=fade*.88;
  ctx.fillStyle='#06132d';ctx.fillRect(0,0,w,h);
  if(layer){
    const [x,y,a,b]=layer.rect;
    ctx.globalCompositeOperation='screen';ctx.globalAlpha=fade;
    ctx.drawImage(layer.image,w/2+(x-center[0])*scale,h/2+(y-center[1])*scale,a*scale,b*scale);
  }
  ctx.restore();
}
