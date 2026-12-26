import {setupGalaxy} from './milkyway.js?v=mw261226a';
import {cpuGalaxy} from './fallback.js?v=mw261226a';
import {skySample,skyShader} from './sky.js?v=12';
export {skySample,skyWeight} from './sky.js?v=12';
import {clamp,pitchPc} from './geo.js?v=mw261226a';
import {bayScale,bayWarp,joinPc,extended} from './extent.js?v=9';
// Knots are differential A0 in mag/kpc and display RGB. Colours encode
// extinction and are not the physical colours of the emitting material.
export const rose=[
  [0,[38,49,111]],[.5,[73,95,182]],[1,[109,125,218]],[2,[162,130,236]],
  [4,[221,126,200]],[8,[250,137,122]],[16,[255,184,96]],[32,[255,236,181]]
];
export const amber=[
  [0,[38,49,111]],[.5,[74,102,177]],[1,[131,136,221]],[2,[211,139,207]],
  [4,[251,142,124]],[8,[255,191,102]],[16,[255,245,201]]
];
const rgb=a=>'vec3('+a.map(n=>(n/255).toFixed(5)).join(',')+')';
const palette=stops=>stops.slice(1).map(([d,col],i)=>
  'color=mix(color,'+rgb(col)+',clamp((d-'+stops[i][0].toFixed(1)+')/'+(d-stops[i][0]).toFixed(1)+',0.,1.));').join('\n');
const vertex=`#version 300 es
void main() {
 vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);
 gl_Position=vec4(p*2.-1.,0.,1.);
}`;
const fragment=`#version 300 es
precision highp float;
precision highp sampler3D;
layout(location=0) out vec4 outColor;
layout(location=1) out vec4 nearT;
layout(location=2) out vec4 farT;
uniform bool absorb;
uniform sampler2D panorama;
uniform sampler3D field,localField;
uniform bool combined;
uniform vec3 eye,forward,side,up,fieldScale;
uniform vec2 resolution,center,viewport;
uniform bool useRose;
uniform float warp,focal,scale,ortho,showSky,radius,cut,gain,stepSize,innerPc,maxZ;
uniform bool bayestar;
const float pi=3.14159265;
float hash(vec2 p) {
 return fract(52.982*fract(dot(p,vec2(.06711056,.00583715))));
}
void main(){
 vec2 uv=gl_FragCoord.xy/resolution;
 vec2 plane=vec2(uv.x,1.-uv.y)*viewport-center;
 vec3 offset=side*plane.x-up*plane.y;
 vec3 skyDir=normalize(forward+offset/focal);
 vec3 dir=mix(skyDir,forward,ortho);
 vec3 pos=eye+ortho*offset/scale;
 nearT=vec4(1.);farT=vec4(1.);
 float b=dot(pos,dir);
 vec3 closest=pos-b*dir;
 float disc=radius*radius-dot(closest,closest);
 vec3 light=vec3(0.);
 float trans=1.;
 if(disc>0.&&gain>0.){
   float h=sqrt(disc);
   float jitter=hash(gl_FragCoord.xy);
   float t=max(0.,-b-h),endT=h-b;
   float startT=t,invT=1./max(.001,endT-t);
   for(int i=0;i<1010;i++){
     if(t>endT||trans<.005)break;
     // Bound the physical step by local voxel size on the warped grid.
     float ds=warp>0.?min(endT-t,stepSize*radius/1000.):bayestar?min(endT-t,stepSize*(1.+length(pos+t*dir)/210.)):min(endT-t,stepSize);
     if(ds<.001)break;
     vec3 p=pos+(t+jitter*ds)*dir;
     float physical=ds;
     if(warp>0.){
       float r=max(length(p),.001),q=r*warp;
       float radial=300.*warp*cosh(q),lat=300.*sinh(q)/r;
       float c=clamp(dot(p/r,dir),-1.,1.);
       physical*=sqrt(mix(lat*lat,radial*radial,c*c));
       p*=lat;
     }
     if(abs(p.z)>maxZ||dot(p,p)<innerPc*innerPc){t+=ds;continue;}
     vec3 uv=.5+(bayestar?asinh(p/${bayScale.toFixed(1)})*(.5/${bayWarp.toFixed(10)}):p*fieldScale);
     float encoded=combined&&length(p)<=${joinPc.toFixed(9)}
        ?texture(localField,.5+p*(.5/${joinPc.toFixed(9)})).r:texture(field,uv).r;
     float d=exp(encoded*4.17438727)-1.;
     if(d>cut) {
       vec3 color=${rgb(amber[0][1])};
       if(useRose){${palette(rose)}}else{${palette(amber)}}
       float v=d-cut;
       if(!absorb&&useRose)v/=1.+.055*v;
       float a=1.-exp(-gain*physical*v);
       float lost=trans*a;
       float fraction=(t+ds*.5-startT)*invT;
       nearT-=lost*step(vec4(fraction),vec4(.125,.25,.375,.5));
       farT-=lost*step(vec4(fraction),vec4(.625,.75,.875,1.));
       light+=color*lost;
       trans*=1.-a;
     }
     t+=ds;
   }
 }
 vec3 result=light*1.18;
 outColor=vec4(result,1.);
}`;
const gain=s=>s.absorb?(.4*Math.LN10/1000)*(s.opacity/.68)**1.85:(s.palette==='rose'?.00195:.00165)*(s.opacity/.68)**1.85;
function shader(gl,type,text) {
  const sh=gl.createShader(type);
  gl.shaderSource(sh,text);gl.compileShader(sh);
  if(!gl.getShaderParameter(sh,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(sh));
  return sh;
}
function hardware(gl,canvas,vox,n,image,inner,model) {
  const program=gl.createProgram();
  gl.attachShader(program,shader(gl,gl.VERTEX_SHADER,vertex));
  gl.attachShader(program,shader(gl,gl.FRAGMENT_SHADER,fragment));
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const U=k=>gl.getUniformLocation(program,k);
  const tri=gl.TEXTURE_3D,flat=gl.TEXTURE_2D;
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(tri,gl.createTexture());
  for(const key of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T,gl.TEXTURE_WRAP_R])gl.texParameteri(tri,key,gl.CLAMP_TO_EDGE);
  gl.texParameteri(tri,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(tri,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT,1);
  let width=n,depth=vox.length/(n*n);
  gl.texImage3D(tri,0,gl.R8,n,n,depth,0,gl.RED,gl.UNSIGNED_BYTE,vox);
  gl.uniform1i(U('field'),0);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(tri,gl.createTexture());
  for(const key of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T,gl.TEXTURE_WRAP_R])gl.texParameteri(tri,key,gl.CLAMP_TO_EDGE);
  gl.texParameteri(tri,gl.TEXTURE_MIN_FILTER,gl.LINEAR);
  gl.texParameteri(tri,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  function local(data,size){
    gl.activeTexture(gl.TEXTURE2);
    const k=data?size:1;
    gl.texImage3D(tri,0,gl.R8,k,k,k,0,gl.RED,gl.UNSIGNED_BYTE,data||null);
  }
  local(inner,n);
  gl.uniform1i(U('localField'),2);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(flat,gl.createTexture());
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
  gl.texParameteri(flat,gl.TEXTURE_WRAP_S,gl.REPEAT);
  gl.texParameteri(flat,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texParameteri(flat,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(flat,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texImage2D(flat,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);
  gl.generateMipmap(flat);
  gl.uniform1i(U('panorama'),1);
  if(gl.getError()!==gl.NO_ERROR)throw new Error('Texture allocation failed');
  const galaxy=setupGalaxy(gl,vertex,shader,skyShader,model);
  const draw=(f,state,active,rotating=false)=>{
    gl.useProgram(program);
    // A slow orbit has room for finer sampling than a drag or pinch.
    const large=state.sky==='model'&&state.radius*f.scale<.29*f.h;
    const pixels=rotating?(large?1800000:1000000):active?(large?820000:415000):3000000;
    const ratio=Math.min(devicePixelRatio||1,rotating?1.35:active?1:1.8,
                   Math.sqrt(pixels/(f.w*f.h)));
    const w=Math.round(f.w*ratio),h=Math.round(f.h*ratio);
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    galaxy.begin(w,h);
    gl.viewport(0,0,w,h);
    gl.uniform1i(U('absorb'),+state.absorb);
    gl.uniform2f(U('resolution'),w,h);
    gl.uniform2f(U('viewport'),f.w,f.h);
    gl.uniform1i(U('useRose'),+(state.palette==='rose'));
    gl.uniform1i(U('bayestar'),+extended(state.map));
    gl.uniform1i(U('combined'),+(state.map==='combined'));
    const pitch=pitchPc(state.map,width);
    gl.uniform3f(U('fieldScale'),1/(pitch*width),1/(pitch*width),1/(pitch*depth));
    gl.uniform2f(U('center'),f.cx,f.cy);
    for(const [k,v] of Object.entries({eye:f.eye,side:f.right,up:f.up,forward:f.dir}))gl.uniform3fv(U(k),v);
    for(const [k,v] of Object.entries({warp:f.warp,focal:f.f,scale:f.scale,ortho:+f.ortho,showSky:+(state.sky==="photo"),
       radius:state.radius,innerPc:state.innerPc,maxZ:state.maxZ,cut:state.cut,gain:gain(state),stepSize:extended(state.map)?(rotating?5:active?8:3):(rotating?6:active?10:3)}))gl.uniform1f(U(k),v);
    gl.drawArrays(gl.TRIANGLES,0,3);
    galaxy.finish(f,state,active,rotating);
  };
  draw.refine=(data,size,inside)=>{
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false);
    if(size>gl.getParameter(gl.MAX_3D_TEXTURE_SIZE))throw Error('Volume exceeds device limit');
    const layers=data.length/(size*size);
    gl.texImage3D(tri,0,gl.R8,size,size,layers,0,gl.RED,gl.UNSIGNED_BYTE,data);
    local(inside,size);
    if(gl.getError()!==gl.NO_ERROR)throw Error('Texture allocation failed');
    width=size;depth=layers;
  };
  return draw;
}
// Same rays and transfer function on devices without WebGL 2. Use a coarser
// buffer during interaction, then refine on release.
function software(canvas,vox,n,image,inner,model) {
  const tmp=document.createElement('canvas');
  tmp.width=image.naturalWidth;tmp.height=image.naturalHeight;
  const sc=tmp.getContext('2d',{willReadFrequently:true});
  sc.drawImage(image,0,0);
  const sw=tmp.width,sh=tmp.height,pixels=sc.getImageData(0,0,sw,sh).data;
  const ctx=canvas.getContext('2d',{alpha:false});
  const dist=new Float32Array(256);
  const table=stops=>{
    const rgb=new Float32Array(1024);
    for(let i=0;i<256;i++){
    const d=dist[i]=Math.exp(i/255*Math.log(65))-1;
    let j=1;
    while(j<stops.length-1&&d>stops[j][0])j++;
    const [a,x]=stops[j-1],[b,y]=stops[j],u=Math.min(1,(d-a)/(b-a));
    for(let k=0;k<3;k++)rgb[i*4+k]=1.18*(x[k]*(1-u)+y[k]*u);
    }
    return rgb;
  };
  const tables={rose:table(rose),amber:table(amber)};
  const sky=new Float32Array(3);
  const background=cpuGalaxy(model);
  const draw=(f,state,active)=>{
    const ratio=Math.min(1,Math.sqrt((active?43000:600000)/(f.w*f.h)));
    const w=canvas.width=Math.round(f.w*ratio),h=canvas.height=Math.round(f.h*ratio);
    const buf=ctx.createImageData(w,h),data=buf.data;
    const bay=extended(state.map),step=bay?(active?11:4):(active?16:5),s=1/pitchPc(state.map,n),alpha=gain(state)*step;
    const depth=vox.length/(n*n);
    const outer=bay?x=>n*(.5+.5*Math.asinh(x/bayScale)/bayWarp):x=>x*s+n/2;
    const core=x=>n*(.5+.5*x/joinPc);
    const rgb=tables[state.palette];
    for(let i=0;i<256;i++){
      const v=Math.max(0,dist[i]-state.cut);
      rgb[i*4+3]=1-Math.exp(-alpha*v/(!state.absorb&&state.palette==='rose'?1+.055*v:1));
    }
    for(let y=0;y<h;y++){
      const v=f.cy-(y+.5)*f.h/h;
      for(let x=0;x<w;x++){
        const u=(x+.5)*f.w/w-f.cx;
        const ox=f.right[0]*u+f.up[0]*v,oy=f.right[1]*u+f.up[1]*v,oz=f.right[2]*u+f.up[2]*v;
        const inv=1/Math.sqrt(f.f*f.f+u*u+v*v);
        let dx=(f.dir[0]*f.f+ox)*inv,dy=(f.dir[1]*f.f+oy)*inv,dz=(f.dir[2]*f.f+oz)*inv;
        let red=3,green=6,blue=13;
        if(state.sky==="photo"){
          skySample(pixels,sw,sh,dx,dy,dz,sky);
          red=sky[0];green=sky[1];blue=sky[2];
        }
        let px=f.eye[0],py=f.eye[1],pz=f.eye[2];
        if(f.ortho){
          px+=ox/f.scale;py+=oy/f.scale;pz+=oz/f.scale;dx=f.dir[0];dy=f.dir[1];dz=f.dir[2];
        }
        const b=px*dx+py*dy+pz*dz,det=b*b-(px*px+py*py+pz*pz)+state.radius**2;
        let T=1,R=0,G=0,B=0;
        if(det>0&&alpha>0){
          const l=Math.sqrt(det),end=l-b;
          for(let pos=Math.max(0,-b-l);pos<end&&T>.006;){
            const ds=f.warp?Math.min(end-pos,step*state.radius/1000):bay?Math.min(end-pos,step*(1+Math.sqrt(Math.max(0,pos*pos+2*b*pos+px*px+py*py+pz*pz))/210)):step;
            if(ds<.001)break;
            const t=pos+.45*ds;
            pos+=ds;
            let factor=1,physical=ds;
            if(f.warp){
              const r=Math.sqrt(Math.max(1e-6,t*t+2*b*t+px*px+py*py+pz*pz));
              const q=r*f.warp,c=clamp((b+t)/r,-1,1);
              factor=300*Math.sinh(q)/r;
              const grad=300*f.warp*Math.cosh(q);
              physical*=Math.sqrt((1-c*c)*factor**2+(c*grad)**2);
            }
            if(Math.abs((pz+t*dz)*factor)>state.maxZ||(t*t+2*b*t+px*px+py*py+pz*pz)*factor**2<state.innerPc**2)continue;
            const inside=inner&&(t*t+2*b*t+px*px+py*py+pz*pz)*factor**2<=joinPc**2;
            const coord=inside?core:outer;
            const i=clamp(Math.floor(coord((px+t*dx)*factor)),0,n-1);
            const j=clamp(Math.floor(coord((py+t*dy)*factor)),0,n-1);
            const k=clamp(Math.floor(coord((pz+t*dz)*factor)+(depth-n)/2),0,depth-1);
            const c=(inside?inner:vox)[(k*n+j)*n+i]*4,m=(bay&&rgb[c+3]?1-(1-rgb[c+3])**(physical/step):rgb[c+3])*T;
            R+=m*rgb[c];G+=m*rgb[c+1];B+=m*rgb[c+2];T-=m;
          }
        }
        if(state.sky==='model'){
          background(sky,px,py,pz,dx,dy,dz,f,state,active);
          red=sky[0];green=sky[1];blue=sky[2];
        }
        if(state.absorb){R=G=B=0;red*=T**.83;green*=T;blue*=T**1.22;}
        const idx=4*(y*w+x),faint=state.absorb?1:.13+.87*T;
        data[idx]=red*faint+R;data[idx+1]=green*faint+G;data[idx+2]=blue*faint+B;data[idx+3]=255;
      }
    }
    ctx.putImageData(buf,0,0);
    if(state.sky==='model')background.points(ctx,f,state,active,w,h);
  };
  draw.refine=(data,size,inside)=>{vox=data;n=size;inner=inside;};
  return draw;
}
export function renderer(canvas,vox,n,image,inner,model) {
  try{
    const gl=location.search.includes('software=1')?null:canvas.getContext('webgl2',{alpha:false,depth:false,antialias:false,preserveDrawingBuffer:true});
    if(gl) {
      const draw=hardware(gl,canvas,vox,n,image,inner,model);
      canvas.dataset.engine='webgl2';
      canvas.addEventListener('webglcontextrestored',()=>location.reload());
      return draw;
    }
  }catch(e){
    console.warn('Switching to software rendering.',e);
    const replacement=canvas.cloneNode(false);
    canvas.replaceWith(replacement);canvas=replacement;
  }
  canvas.dataset.engine='cpu';
  return software(canvas,vox,n,image,inner,model);
}
