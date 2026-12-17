'use strict';

// Heliocentric Galactic Cartesian coordinates in pc. Panorama © ESO / S. Brunier.
// https://www.eso.org/public/images/eso0932a/
// The rectangular photo has north at the top and increasing longitude to the left.
// Wrap and polar sampling follow the dust-map renderer (dust_dr4/xyz/volume.js).
const GalacticXYZ=(()=>{
const fadeStart=Math.sin(68*Math.PI/180);
const capStart=Math.sin(82*Math.PI/180);
const pole=7/255;
const halfFov=Math.tan(21*Math.PI/180);
const clamp=(n,a,b)=>Math.max(a,Math.min(b,n));

function skyWeight(z){
  const t=clamp((Math.abs(z)-fadeStart)/(capStart-fadeStart),0,1);
  return 1-t*t*(3-2*t);
}

function skySample(pixels,sw,sh,dx,dy,dz,out){
  const weight=skyWeight(dz);
  if(!weight){out.fill(255*pole);return out;}
  const u=(.5-Math.atan2(dy,dx)/(2*Math.PI))*sw-.5;
  const v=clamp((.5-Math.asin(dz)/Math.PI)*sh-.5,0,sh-1);
  const x=Math.floor(u),y=Math.floor(v),fx=u-x,fy=v-y;
  const a=4*(y*sw+(x+sw)%sw),b=4*(y*sw+(x+1)%sw);
  const row=y+1<sh?4*sw:0;
  for(let k=0;k<3;k++){
    const top=pixels[a+k]*(1-fx)+pixels[b+k]*fx;
    const bottom=pixels[a+row+k]*(1-fx)+pixels[b+row+k]*fx;
    const value=(top*(1-fy)+bottom*fy)/255;
    out[k]=255*(pole+weight*(value-pole));
  }
  return out;
}

function cameraRay(yaw,tilt,x=0,y=0){
  const cy=Math.cos(yaw),sy=Math.sin(yaw),ct=Math.cos(tilt),st=Math.sin(tilt);
  const v=st*y+ct,n=Math.hypot(1,x,y);
  return [(cy*x+sy*v)/n,(cy*v-sy*x)/n,(ct*y-st)/n];
}

function softwareSky(image){
  const source=document.createElement('canvas');
  const sw=source.width=image.naturalWidth,sh=source.height=image.naturalHeight;
  const input=source.getContext('2d',{willReadFrequently:true});
  input.drawImage(image,0,0);
  let pixels;
  try{pixels=input.getImageData(0,0,sw,sh).data;}
  catch{return ()=>{};} // Local file URLs can block canvas reads.
  source.width=source.height=1;
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
  const color=new Float64Array(3);
  let last,buffer;
  return (context,width,height,yaw,tilt)=>{
    const ratio=Math.min(1,1440/width);
    const w=Math.round(width*ratio),h=Math.round(height*ratio);
    const key=[w,h,yaw,tilt].join('/');
    if(last!==key){
      if(!buffer||canvas.width!==w||canvas.height!==h){
        canvas.width=w;canvas.height=h;buffer=ctx.createImageData(w,h);
      }
      const {data}=buffer;
      const cy=Math.cos(yaw),sy=Math.sin(yaw),ct=Math.cos(tilt),st=Math.sin(tilt);
      for(let j=0;j<h;j++){
        const up=1-(j+.5)*2/h,v=ct+up*halfFov*st,z=up*halfFov*ct-st;
        for(let i=0;i<w;i++){
          const right=(i+.5)*2/w-1,x=right*halfFov*w/h;
          const n=1/Math.sqrt(1+x*x+(up*halfFov)**2);
          skySample(pixels,sw,sh,(cy*x+sy*v)*n,(cy*v-sy*x)*n,z*n,color);
          const k=4*(j*w+i);
          data[k]=color[0];data[k+1]=color[1];data[k+2]=color[2];
          data[k+3]=255;
        }
      }
      ctx.putImageData(buffer,0,0);last=key;
    }
    context.drawImage(canvas,0,0,width,height);
  };
}

const vertex=`#version 300 es
out vec2 uv;
void main(){
  vec2 v=vec2(gl_VertexID==1?3.:-1.,gl_VertexID==2?3.:-1.);
  uv=v;
  gl_Position=vec4(v,0.,1.);
}`;

const fragment=`#version 300 es
precision highp float;
uniform sampler2D galaxy;
uniform float aspect;
uniform vec4 rotation;
in vec2 uv;
out vec4 color;
void main(){
  const float pi=3.14159265359;
  vec2 q=uv*vec2(aspect,1.)*tan(radians(21.0));
  float v=rotation.z*q.y+rotation.w;
  vec3 ray=normalize(vec3(rotation.x*q.x+rotation.y*v,
                          rotation.x*v-rotation.y*q.x,rotation.w*q.y-rotation.z));
  // Wrapped longitude has a jump at -X. Differentiate the continuous unit
  // vector outside the branch so filtering never crosses a derivative seam.
  vec3 dx=dFdx(ray),dy=dFdy(ray);
  float z=abs(ray.z);
  vec3 c=vec3(${pole.toFixed(10)});
  if(z<${capStart.toFixed(10)}){
    vec2 st=.5-vec2(atan(ray.y,ray.x)/(2.*pi),asin(ray.z)/pi);
    float rho2=dot(ray.xy,ray.xy);
    vec2 du=vec2(ray.y,-ray.x)/(2.*pi*rho2);
    float dv=-1./(pi*sqrt(rho2));
    vec2 gx=vec2(dot(du,dx.xy),dv*dx.z),gy=vec2(dot(du,dy.xy),dv*dy.z);
    vec3 stars=textureGrad(galaxy,st,gx,gy).rgb;
    float fade=smoothstep(${fadeStart.toFixed(10)},${capStart.toFixed(10)},z);
    c=mix(stars,c,fade);
  }
  // The ESO panorama already contains display-ready sRGB values.
  color=vec4(c,1.);
}`;

function webglSky(img){
  const canvas=document.createElement('canvas');
  const gl=canvas.getContext('webgl2',{antialias:false,depth:false,alpha:false,preserveDrawingBuffer:true});
  if(!gl||gl.getParameter(gl.MAX_TEXTURE_SIZE)<img.naturalWidth)return null;
  const program=gl.createProgram();
  for(const [type,source] of [[gl.VERTEX_SHADER,vertex],[gl.FRAGMENT_SHADER,fragment]]){
    const shader=gl.createShader(type);
    gl.shaderSource(shader,source);gl.compileShader(shader);
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))return null;
    gl.attachShader(program,shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if(!gl.getProgramParameter(program,gl.LINK_STATUS))return null;
  gl.useProgram(program);
  const aspect=gl.getUniformLocation(program,'aspect'),rotation=gl.getUniformLocation(program,'rotation');
  gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,img);
  gl.generateMipmap(gl.TEXTURE_2D);
  if(gl.getError()!==gl.NO_ERROR)return null;
  let last,backup;
  canvas.addEventListener('webglcontextlost',event=>{event.preventDefault();backup=softwareSky(img);});
  return (ctx,w,h,yaw,tilt)=>{
    if(backup)return backup(ctx,w,h,yaw,tilt);
    const dpr=Math.min(2,devicePixelRatio||1);
    const key=[w,h,dpr,yaw,tilt].join('/');
    if(last!==key){
      if(canvas.width!==Math.round(w*dpr)||canvas.height!==Math.round(h*dpr)){
        canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
        gl.viewport(0,0,canvas.width,canvas.height);
      }
      gl.uniform1f(aspect,w/h);
      gl.uniform4f(rotation,Math.cos(yaw),Math.sin(yaw),Math.sin(tilt),Math.cos(tilt));
      gl.drawArrays(gl.TRIANGLES,0,3);
      last=key;
    }
    ctx.drawImage(canvas,0,0,w,h);
  };
}


function skySphere(image,{software=false}={}){
  const gpu=software?null:webglSky(image);
  const paint=gpu||softwareSky(image);
  const render=(ctx,w,h,yaw,tilt)=>{
    if(w<1||h<1)return;
    ctx.save();
    ctx.beginPath();ctx.roundRect(0,0,w,h,10);ctx.clip();
    paint(ctx,w,h,yaw,tilt);
    ctx.restore();
  };
  render.backend=gpu?'webgl2':'canvas';
  return render;
}

function position(l,b,pc){
  if(!Number.isFinite(l)||!Number.isFinite(b)||Math.abs(b)>90||!Number.isFinite(pc)||pc<=0)return null;
  const lon=l*Math.PI/180,lat=b*Math.PI/180,d=pc*Math.cos(lat);
  return [d*Math.cos(lon),d*Math.sin(lon),pc*Math.sin(lat)];
}

// A colored point-spread function, with a white-hot core, soft bloom and
// faint diffraction spikes. The shape is a viewing aid, not photometry.
const stars=new Map();
function starLight(color,sky=false){
  const key=sky?'sky:'+color:color;
  if(stars.has(key))return stars.get(key);
  const sprite=document.createElement('canvas'),n=80;
  sprite.width=sprite.height=n;
  const g=sprite.getContext('2d'),im=g.createImageData(n,n);
  const rgb=[1,3,5].map(i=>parseInt(color.slice(i,i+2),16));
  for(let j=0;j<n;j++)for(let i=0;i<n;i++){
    const x=(i+.5)/40-1,y=(j+.5)/40-1;
    const r2=x*x+y*y,r=Math.sqrt(r2),fade=Math.max(0,1-r);
    const core=Math.exp(-r2*(sky?45:64));
    const bloom=(sky?.6:.52)*Math.exp(-r*3.8)*fade;
    const rays=(sky?.59:.46)*fade**1.7*(Math.exp(-Math.abs(x)*46)+Math.exp(-Math.abs(y)*46));
    // Flattening a large catalog onto the sky needs more chroma at the core.
    const k=4*(j*n+i),white=(sky?.46:.88)*Math.exp(-r2*150);
    for(let c=0;c<3;c++)im.data[k+c]=rgb[c]+white*(255-rgb[c]);
    im.data[k+3]=255*Math.min(1,core+bloom+rays);
  }
  g.putImageData(im,0,0);stars.set(key,sprite);return sprite;
}

// Draw into the caller's clipped Mollweide ellipse. Zoom restores the full
// stellar profile as crowded fields resolve. No flux or distance scaling.
function drawSkyStars(ctx,rows,{X,Y,R,W,H,matches=()=>true,filtered=false}){
  const points=[];
  const density=Math.min(1,Math.pow(2600/Math.max(1,rows.length),.36));
  const size=clamp(R*.027*density,2.5,15)*(filtered?1.2:1);
  ctx.save();
  ctx.globalCompositeOperation='screen';
  ctx.imageSmoothingQuality='low';
  for(const r of rows){
    const x=X+r.x*R,y=Y-r.y*R/2;
    if(x < -size||x>W+size||y < -size||y>H+size)continue;
    if(!matches(r)){
      const dim=clamp(size*.1,.5,1.35);
      ctx.fillStyle='#7789ad34';ctx.fillRect(x-dim,y-dim,dim*2,dim*2);
      continue;
    }
    points.push({r,x,y});
    if(size<3.8){
      // Subpixel spikes alias below this scale in the unreviewed sample.
      const half=size*.245;
      ctx.fillStyle=r.color;ctx.fillRect(x-half,y-half,2*half,2*half);
    }else ctx.drawImage(starLight(r.color,true),x-size,y-size,size*2,size*2);
  }
  ctx.restore();
  return points;
}

// Pick from the current projection. Hover is visual feedback only and must
// never gate the orbit, even when a star stays under a stationary pointer.
function pickStar(points,x,y,radius){
  let best=null;
  for(const p of points){
    if(Math.abs(x-p.x)>radius||Math.abs(y-p.y)>radius)continue;
    const d=Math.hypot(x-p.x,y-p.y);
    if(d<radius){best=p;radius=d;}
  }
  return best;
}

// Keep manual momentum on the shared camera. Pause stops the current
// motion, but never disables the next gesture or changes its release speed.
function orbit(camera,{render,active=()=>true,autoRotate=true,speed=.065,onRotationChange=()=>{}}={}){
  camera.autoRotate??=autoRotate;
  camera.spinRate??=speed;
  const rotating=()=>camera.spinRate!==0&&(camera.autoRotate||camera.coasting===true);
  let enabled=false,id=0,prev=0,held=null,vy=0,vp=0;
  const stop=()=>{if(id)cancelAnimationFrame(id);id=0;prev=0;};
  const kick=()=>{if(enabled&&!id&&!held&&(rotating()||vy||vp))id=requestAnimationFrame(tick);};
  const tilt=v=>clamp(v,-Math.PI/2,Math.PI/2);
  function tick(t){
    id=0;
    if(!enabled||held||document.hidden)return;
    if(!active()){prev=0;kick();return;}
    const dt=prev?Math.min(.08,(t-prev)/1000):0;
    if(prev&&dt<.016){kick();return;}
    prev=t;
    if(dt>0){
      // Only the excess flick speed and the vertical component decay.
      // Integrate analytically for the same motion at different frame rates.
      const tau=.54,decay=Math.exp(-dt/tau),delta=tau*(1-decay);
      camera.yaw+=(rotating()?camera.spinRate*dt:0)+vy*delta;
      const next=camera.tilt+vp*delta;
      camera.tilt=tilt(next);
      vy*=decay;vp=next===camera.tilt?vp*decay:0;
      if(Math.abs(vy)<.001)vy=0;
      if(Math.abs(vp)<.001)vp=0;
      render();
    }
    kick();
  }
  function grab(e){
    stop();vy=vp=0;
    held={x:e.clientX,y:e.clientY,time:e.timeStamp,first:true};
  }
  function drag(e){
    if(!held)return;
    const dt=Math.max(.008,(e.timeStamp-held.time)/1000);
    const dx=(e.clientX-held.x)*.009,dy=(e.clientY-held.y)*.009;
    if(!dx&&!dy)return; // Measure stillness from the last actual movement.
    const w=held.first?1:1-Math.exp(-dt/.04);
    camera.yaw+=dx;
    const old=camera.tilt;
    camera.tilt=tilt(old+dy);
    vy+=(clamp(dx/dt,-3.7,3.7)-vy)*w;
    vp+=(clamp((camera.tilt-old)/dt,-2.5,2.5)-vp)*w;
    held={x:e.clientX,y:e.clientY,time:e.timeStamp};
  }
  function release(e){
    if(!held)return;
    const before=rotating();
    if(!e){
      // Only cancellation preserves the previous spin.
      vy=vp=0;
    }else{
      // A click carries the zero velocity set by grab, just like a stationary drag.
      // Allow time for a normal pointerup, then taper to exactly zero.
      const tail=clamp((110-(e.timeStamp-held.time))/55,0,1);
      vy*=tail;vp*=tail;
      if(Math.abs(vy)<=.015)vy=0;
      if(Math.abs(vp)<=.015)vp=0;
      camera.spinRate=clamp(vy,-.32,.32);
      camera.coasting=!camera.autoRotate&&camera.spinRate!==0;
      vy-=camera.spinRate;
    }
    held=null;prev=0;kick();
    if(rotating()!==before)onRotationChange(rotating());
  }
  function clearGesture(){held=null;vy=vp=0;stop();kick();}
  function reset(){camera.coasting=false;camera.spinRate=speed;clearGesture();onRotationChange(rotating());}
  function setAuto(value){
    camera.coasting=false;
    camera.autoRotate=!!value;
    if(value&&!camera.spinRate)camera.spinRate=speed;
    clearGesture();onRotationChange(rotating());
  }
  function enable(value){
    if(enabled===!!value)return;
    enabled=!!value;clearGesture();
  }
  function wake(){stop();if(!document.hidden)kick();}
  document.addEventListener('visibilitychange',wake);
  function destroy(){enable(false);document.removeEventListener('visibilitychange',wake);}
  return {grab,drag,release,reset,enable,destroy,setAuto,get rotating(){return rotating();}};
}

// Orthographic, Sun-centered coordinates. Same scale on all three axes.
function drawGalaxy(ctx, rows, camera, w, h) {
  const {yaw, tilt, scale}=camera;
  if(camera.sky)camera.sky(ctx,w,h,yaw,tilt);
  const cy=Math.cos(yaw), sy=Math.sin(yaw), ct=Math.cos(tilt), st=Math.sin(tilt);
  const px=Math.min(w*.45,h*.46)/scale, cx=w/2, cy0=h/2;
  const project=(x,y,z)=>{
    const v=x*sy+y*cy;
    return [cx+px*(x*cy-y*sy),cy0-px*(v*st+z*ct),z*st-v*ct];
  };
  const width=w<550?1:1.35;
  const line=(p,q,color,thickness=1)=>{
    ctx.beginPath();ctx.moveTo(p[0],p[1]);ctx.lineTo(q[0],q[1]);
    ctx.strokeStyle=color;ctx.lineWidth=thickness;ctx.stroke();
  };
  const label=(p,text,align='center',color='#b3c5dc')=>{
    ctx.font=(w<550?10:12)+'px -apple-system,Arial';ctx.textAlign=align;
    ctx.lineWidth=3;ctx.strokeStyle='#090d15';ctx.strokeText(text,p[0],p[1]);
    ctx.fillStyle=color;ctx.fillText(text,p[0],p[1]);
  };
  const step=[.1,.2,.5,1,2,5,10,20,25,50,100,200,500,1000,2000,5000,10000].find(t=>t>=scale/5)||10000;
  const radius=step*Math.floor(scale/step);
  const sun=project(0,0,0);
  for(let d=step;d<=radius+.001;d+=step){
    ctx.beginPath();
    for(let i=0;i<=128;i++){
      const a=i*Math.PI/64,p=project(d*Math.cos(a),d*Math.sin(a),0);
      ctx.lineTo(p[0],p[1]);
    }
    ctx.strokeStyle='#425d804f';ctx.lineWidth=1;ctx.stroke();
  }
  for(let i=0;i<12;i++){
    const a=i*Math.PI/6;
    line(sun,project(radius*Math.cos(a),radius*Math.sin(a),0),'#51668949');
  }
  const axes=[['X',1,0,0],['Y',0,1,0],['Z',0,0,1]];
  const labels=[];
  for(const [key,x,y,z] of axes){
    const at=d=>project(d*x,d*y,d*z);
    line(at(-scale*.93),sun,'#4c638268');line(sun,at(scale*.93),'#93aac6b0',width);
    const p=at(scale*.99);
    if(Math.hypot(p[0]-cx,p[1]-cy0)>27)labels.push([p,'+'+key]);
  }
  const points=[];
  for(const r of rows){
    const xyz=r.pos||position(r.l,r.b,r.pc);
    if(!xyz||!xyz.every(Number.isFinite))continue;
    const [x,y,depth]=project(...xyz);
    if(x>2&&x<w-2&&y>2&&y<h-2)points.push({r,x,y,depth});
  }
  points.sort((a,b)=>a.depth-b.depth);
  ctx.save();
  ctx.globalCompositeOperation='screen';
  const sprite=camera.paintStar||starLight;
  // Limit accumulated light in crowded samples. As the user zooms in,
  // a smaller visible population naturally regains the full profile.
  const density=clamp((2000/Math.max(1,points.length))**.42,.38,1);
  for (const {r,x,y,depth} of points) {
    const near=clamp(depth/scale,-1,1);
    const size=(w<550?7.2:10.5)*(1+.36*near)*density;
    ctx.globalAlpha=clamp(.89+near*.21,.52,1)*density**.65;
    ctx.drawImage(sprite(r.color),x-size,y-size,size*2,size*2);
  }
  ctx.restore();
  for(const [p,t] of labels)label(p,t);
  ctx.fillStyle='#fff9d7';ctx.shadowColor='#ffcf79';ctx.shadowBlur=9;
  ctx.beginPath();ctx.arc(cx,cy0,4,0,2*Math.PI);ctx.fill();ctx.shadowBlur=0;
  ctx.lineWidth=1;ctx.strokeStyle='#934c1eaa';ctx.stroke();
  label([cx+8,cy0-8],'Sun','left','#fff3c5');
  const y=h-13, len=step*px;
  line([8,y],[8+len,y],'#b3c5dc',2);
  label([8,y-7],step.toLocaleString('en-US')+' pc','left');
  return points;
}

return Object.freeze({skyWeight,skySample,cameraRay,position,skySphere,drawGalaxy,starLight,drawSkyStars,pickStar,orbit});
})();
