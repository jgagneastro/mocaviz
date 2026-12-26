'use strict';
import {GalacticXYZ} from './galactic.mjs';

// Galactic XYZ skill viewer with a shared velocity mode and model overlay.
// Center offsets change only the camera, never the heliocentric coordinates.
export function mountGalacticStars(canvas,rows,{
  panorama='milky-way.jpg',background='model',onSelect=()=>{},onCount=()=>{},onRotationChange,orbit,
  scale=183,yaw=1.11,tilt=.34,software=false,autoRotate=true,speed=.065,
  axisNames="XYZ",unit="pc",locale="en",originLabel,paintModel,
  center=[0,0,0],canZoom=()=>true,fitExtent=0
}={}){
  if(!(scale>0&&Number.isFinite(scale)))throw new RangeError("Use a positive scale");
  const home={scale,yaw,tilt,center};
  const camera={...home,sky:null,axisNames,unit,locale,originLabel,paintModel};
  const ctx=canvas.getContext('2d');
  const colors=['#ffcf79','#ffb971','#ffa469','#ff906a','#fe7e6d','#f9757d','#f2708d',
    '#e9759f','#e17bb2','#d982ca','#cf88df','#c48ef2','#ba93fc','#b198fe','#a49eff',
    '#97a5ff','#8cb0ff','#81bcff','#73c9ff','#65d7ff','#58d4ff','#4ecfff'];
  let projected=[],stars=[],frame=0,drag,selected,disposed=false;
  const abort=new AbortController(),options={signal:abort.signal};
  const previousTouch=canvas.style.touchAction;
  canvas.style.touchAction='none';
  function schedule(){
    if(!frame&&!disposed)frame=requestAnimationFrame(paint);
  }
  function paint(){
    frame=0;
    const w=canvas.clientWidth,h=canvas.clientHeight,dpr=Math.min(2,devicePixelRatio||1);
    if(!w||!h||!inView)return;
    const nw=Math.round(w*dpr),nh=Math.round(h*dpr);
    if(canvas.width!==nw||canvas.height!==nh){canvas.width=nw;canvas.height=nh;}
    ctx.setTransform(nw/w,0,0,nh/h,0,0);
    ctx.fillStyle='#080f20';ctx.fillRect(0,0,w,h);
    camera.yaw=rotation.camera.yaw;camera.tilt=rotation.camera.tilt;
    projected=GalacticXYZ.drawGalaxy(ctx,stars,camera,w,h);
    if(selection.size){
      ctx.lineWidth=1.8;ctx.strokeStyle='#ffde8d'
      for(const p of projected)if(selection.has(p.r.source.id)){ctx.beginPath();ctx.arc(p.x,p.y,7,0,Math.PI*2);ctx.stroke()}
    }
    const point=selected&&projected.find(p=>p.r===selected);
    if(point){
      ctx.beginPath();ctx.arc(point.x,point.y,10,0,Math.PI*2);
      ctx.strokeStyle='#081121';ctx.lineWidth=4;ctx.stroke();
      ctx.strokeStyle='#b5fff3';ctx.lineWidth=1.6;ctx.stroke();
    }
    onCount({total:rows.length,withDistance:stars.length,visible:projected.length});
  }
  let inView=true, selection=new Set();
  const rotation=orbit??GalacticXYZ.orbit({yaw,tilt},{autoRotate,speed,onRotationChange});
  let detach;
  const visibility=new IntersectionObserver(([entry])=>{
    if(disposed)return;
    inView=entry.isIntersecting;
    if(inView){detach??=rotation.attach(paint);schedule();}
    else{detach?.();detach=null;}
  });
  visibility.observe(canvas);
  function setRows(sources){
    rows=sources;stars=[];selected=null;
    for(const source of rows){
      const {l,b,pc,s}=source;
      const pos=source.pos??GalacticXYZ.position(l,b,pc);
      if(!pos||pos.length!==3||!pos.every(Number.isFinite))continue;
      const tone=!Number.isFinite(s)?'#9faec4':s<7?'#f8e8ae':s<10?'#ffdc8b':
        colors[Math.min(colors.length-1,Math.floor(s)-10)];
      stars.push({source,pos,color:source.color||tone});
    }
    schedule();
  }
  function reset(){selected=null;rotation.reset();Object.assign(camera,home);schedule();}
  function fitAll(){
    camera.center=[0,0,0];
    camera.scale=1.05*stars.reduce((d,r)=>Math.max(d,Math.hypot(...r.pos)),Math.max(.1,fitExtent));
    schedule();
  }
  function zoom(factor){
    if(!(factor>0&&Number.isFinite(factor)))return;
    const outer=stars.reduce((d,r)=>Math.max(d,Math.hypot(...r.pos.map((x,i)=>x-camera.center[i]))),.1);
    const limit=Math.max(1.05*outer,camera.center===home.center?home.scale:1.05*fitExtent);
    camera.scale=Math.max(.1,Math.min(limit,camera.scale/factor));schedule();
  }
  function hit(event){
    let best=null,distance=11;
    for(const p of projected){
      const d=Math.hypot(event.offsetX-p.x,event.offsetY-p.y);
      if(d<=distance){best=p.r;distance=d;}
    }
    return best;
  }
  canvas.addEventListener('wheel',e=>{
    if(!canZoom())return;
    e.preventDefault();
    const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1);
    zoom(Math.exp(-Math.max(-250,Math.min(250,dy))*.0028));
  },{...options,passive:false});
  canvas.addEventListener('pointerdown',e=>{
    if(e.button!==0||!e.isPrimary||drag)return;
    if(!rotation.grab(e))return;
    drag={id:e.pointerId};
    canvas.setPointerCapture(e.pointerId);
  },options);
  canvas.addEventListener('pointermove',e=>{
    if(!drag){canvas.style.cursor=hit(e)?'pointer':'grab';return;}
    if(e.pointerId!==drag.id)return;
    if(rotation.drag(e))canvas.style.cursor='grabbing';
  },options);
  canvas.addEventListener('pointerup',e=>{
    if(!drag||e.pointerId!==drag.id)return;
    const click=rotation.release(e);drag=null;canvas.style.cursor='grab';
    if(click){selected=hit(e);schedule();onSelect(selected?.source??null);}
  },options);
  function cancel(e){
    if(e.pointerId!==drag?.id)return;
    drag=null;rotation.release();canvas.style.cursor='grab';
  }
  canvas.addEventListener('pointercancel',cancel,options);
  canvas.addEventListener('lostpointercapture',cancel,options);
  canvas.addEventListener('keydown',e=>{
    if(!['ArrowRight','ArrowLeft','ArrowUp','ArrowDown'].includes(e.key))return;
    e.preventDefault();
    const angle=Math.PI/24,pose=rotation.camera;
    if(e.key==='ArrowRight'||e.key==='ArrowLeft')pose.yaw+=e.key==='ArrowRight'?angle:-angle;
    else pose.tilt=Math.max(-Math.PI/2,Math.min(Math.PI/2,pose.tilt+(e.key==='ArrowDown'?angle:-angle)));
    rotation.draw();
  },options);
  window.addEventListener('moca-appearance',schedule,options);
  const resize=new ResizeObserver(schedule);
  resize.observe(canvas);
  setRows(rows);
  async function loadSky(){
    if(!panorama)return null;
    const image=new Image();
    image.src=panorama;
    const photo=await image.decode().then(()=>image,()=>null);
    if(disposed)return;
    camera.sky=GalacticXYZ.skySphere(photo,{software,background,redraw:schedule});schedule();
    return camera.sky.backend;
  }
  const ready=loadSky();
  function destroy(){
    disposed=true;if(drag)rotation.release();detach?.();visibility.disconnect();abort.abort();resize.disconnect();cancelAnimationFrame(frame);
    canvas.style.touchAction=previousTouch;canvas.style.cursor='';
    camera.sky=null;projected=[];stars=[];
  }
  function focus(point,radius) {
    camera.center=point;
    camera.scale=radius;
    schedule();
  }
  return {ready,setBackground(mode){if(!["model","photo","dark"].includes(mode))throw new RangeError("Unknown sky");camera.background=mode;schedule();},setRows,zoom,fitAll,reset,destroy,focus,redraw:schedule,
    points(){return projected.map(p=>[p.x,p.y,p.r.source.id])},
    highlight(ids){selection=ids;schedule()},
    select(id){selected=stars.find(r=>r.source.id===id);schedule()},
    get rotating(){return rotation.rotating;},setAutoRotate:rotation.setAuto};
}
