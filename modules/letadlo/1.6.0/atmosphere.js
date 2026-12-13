import * as THREE from './vendor/three.module.js';

// Angles are evaluated in the local tangent frame of the observer. Rendering
// at infinity avoids parallax and does not compete with the terrain depth.
const vertexShader=`
varying vec3 ray;
void main(){
  ray=position;
  vec4 clip=projectionMatrix*vec4(mat3(viewMatrix)*position,1.);
  gl_Position=clip.xyww;
}`;
const fragmentShader=`
varying vec3 ray;
uniform vec3 up;
uniform vec3 sun;
uniform float heightAngle;
uniform float day;
uniform float warm;
uniform float dark;
uniform float morning;
float hash(vec2 p){
  vec3 p3=fract(vec3(p.xyx)*.1031);
  p3+=dot(p3,p3.yzx+33.33);
  return fract((p3.x+p3.y)*p3.z);
}
float noise(vec2 p){
  vec2 i=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
}
void main(){
  vec3 d=normalize(ray);
  float h=max(0.,asin(clamp(dot(d,up),-1.,1.))+heightAngle);
  float mu=clamp(dot(d,sun),-1.,1.);
  float sep=sqrt(max(0.,2.-2.*mu));
  float facing=pow(.5+.5*mu,5.);
  float air=exp(-h*5.7);
  float low=exp(-h*20.);
  vec3 zen=mix(vec3(.021,.043,.115),vec3(.045,.274,.583),day);
  vec3 haze=mix(vec3(.13,.21,.33),vec3(.75,.876,.953),day);
  vec3 color=mix(zen,haze,air);
  float dusk=warm*(.36+.64*facing);
  vec3 pink=mix(vec3(.96,.27,.15),vec3(.97,.57,.61),morning);
  vec3 high=mix(vec3(.064,.091,.215),vec3(.12,.29,.52),morning);
  vec3 mid=mix(vec3(.52,.35,.47),vec3(.58,.55,.72),morning);
  vec3 sky=mix(high,mid,exp(-h*4.5));
  sky=mix(sky,pink,exp(-h*9.));
  sky+=vec3(.51,.25,.07)*exp(-h*6.)*facing;
  sky=mix(sky,mix(vec3(1.,.45,.075),vec3(1.,.73,.34),morning),low*facing);
  color=mix(color,sky,dusk);
  float aureole=exp(-sep*14.)*.46+exp(-sep*60.)*.57;
  color+=mix(vec3(.83,.88,1.),vec3(1.,.63,.19),warm)*aureole*(1.-dark);
  vec2 dir=vec2(dot(d,normalize(cross(up,vec3(.56,.74,.36)))),h);
  vec2 uv=dir*vec2(6.,62.);
  uv.y+=1.8*noise(dir*4.);
  float cirrus=.52*noise(uv)+.29*noise(uv*2.15)+.15*noise(uv*4.1)+.04*noise(uv*11.);
  float veil=smoothstep(.47,.80,cirrus)*exp(-h*3.1)*smoothstep(.01,.08,h);
  color=mix(color,mix(vec3(.95,.96,1.),vec3(1.,.67,.53),warm),veil*.56*(1.-dark));
  float disk=1.-smoothstep(.0041,.0055,sep);
  color=mix(color,vec3(1.,1.,.88),disk*(1.-dark));
  vec2 stars=vec2(atan(d.x,d.z),asin(d.y))*310.;
  float star=hash(floor(stars));
  color+=vec3(.78,.89,1.)*smoothstep(.994,1.,star)*dark*smoothstep(.015,.36,h)*(1.-smoothstep(.02,.38,length(fract(stars)-.5)));
  color+=(hash(gl_FragCoord.xy)-.5)/256.;
  gl_FragColor=vec4(color,1.);
}`;

export class Atmosphere {
  constructor(scene,cabin,lights){
    this.scene=scene;this.cabin=cabin;
    this.fill=scene.children.find(o=>o.isHemisphereLight);
    this.direct=scene.children.find(o=>o.isDirectionalLight);
    this.colors=cabin.children[0].children.map(o=>o.material.color.clone());
    this.uniforms={up:{value:new THREE.Vector3()},sun:{value:new THREE.Vector3()}};
    for(const k of ['heightAngle','day','warm','dark','morning'])this.uniforms[k]={value:0};
    const material=new THREE.ShaderMaterial({uniforms:this.uniforms,vertexShader,fragmentShader,side:THREE.BackSide,depthWrite:false,depthTest:false});
    const sky=new THREE.Mesh(new THREE.SphereGeometry(1,32,20),material);
    sky.frustumCulled=false;sky.renderOrder=-9999;scene.add(sky);
    this.lights=lights;
  }
  update(s,{e,n,u},mode){
    const uniforms=this.uniforms, a=s.azimuth*Math.PI/180, el=s.elevation*Math.PI/180;
    uniforms.up.value.copy(u);
    const v=uniforms.sun.value.copy(e).multiplyScalar(Math.sin(a)*Math.cos(el)).addScaledVector(n,Math.cos(a)*Math.cos(el)).addScaledVector(u,Math.sin(el));
    uniforms.heightAngle.value=s.dip*Math.PI/180;
    for(const key of ['day','warm','dark'])uniforms[key].value=s[key];
    uniforms.morning.value=mode==='dawn'||s.phase==='Svítání'||s.phase==='Východ'?1:0;
    this.fill.intensity=.27+s.day*1.84;
    this.fill.color.set(0x5d75ae).lerp(new THREE.Color(0xffffff),s.day);
    this.fill.groundColor.set(0x15213c).lerp(new THREE.Color(0x63765c),s.day);
    this.direct.position.copy(v).multiplyScalar(250);
    this.direct.color.set(0xfff9f0).lerp(new THREE.Color(0xff8a41),s.warm);
    this.direct.intensity=1.4*s.day+Math.max(0,Math.min(1,s.above/2))*.65*s.warm;
    const fog=this.scene.fog;
    fog.color.set(0x13233e).lerp(new THREE.Color(0xc3deed),s.day).lerp(new THREE.Color(0xc77a68),s.warm*.85);
    fog.near=15+75*s.day;fog.far=286+92*s.day;
    this.lights.nightMix.value=Math.max(s.dark,s.warm*.24);
    this.cabin.children[0].children.forEach((o,i)=>{
      o.material.color.copy(this.colors[i]).lerp(new THREE.Color(0xd0784e),.21*s.warm).multiplyScalar(.03+.97*s.day);
    });
  }
}
