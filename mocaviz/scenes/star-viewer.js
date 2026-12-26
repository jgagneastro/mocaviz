'use strict';
// Load after galactic.js. Keep the square pixel scale identical on all axes.
function mountGalacticStars(canvas,rows,{
  panorama='milky-way.jpg',background='model',onSelect=()=>{},onCount=()=>{},onRotationChange,
  center=[0,0,0],scale=183,yaw=1.11,tilt=.34,software=false,autoRotate,speed=.065
}={}){
  if(!(scale>0&&Number.isFinite(scale)))throw new RangeError('Use a positive scale in pc');
  function checkedCenter(value){
    if(!value||value.length!==3||!Array.from(value).every(Number.isFinite))throw new RangeError('Use three finite XYZ coordinates in pc');
    return Array.from(value);
  }
  const home={scale,yaw,tilt,center:checkedCenter(center)};
  function setCenter(value){camera.center=checkedCenter(value);schedule();}
  const camera={...home,sky:null};
  const ctx=canvas.getContext('2d');
  const colors=['#ffcf79','#ffb971','#ffa469','#ff906a','#fe7e6d','#f9757d','#f2708d',
    '#e9759f','#e17bb2','#d982ca','#cf88df','#c48ef2','#ba93fc','#b198fe','#a49eff',
    '#97a5ff','#8cb0ff','#81bcff','#73c9ff','#65d7ff','#58d4ff','#4ecfff'];
  let projected=[],stars=[],frame=0,drag,selected,hoverPointer,disposed=false;
  const abort=new AbortController(),options={signal:abort.signal};
  const previousTouch=canvas.style.touchAction;
  canvas.style.touchAction='none';
  function schedule(){
    if(!frame&&!disposed)frame=requestAnimationFrame(paint);
  }
  function paint(){
    frame=0;
    const w=canvas.clientWidth,h=canvas.clientHeight,dpr=Math.min(2,devicePixelRatio||1);
    if(!w||!h)return;
    const nw=Math.round(w*dpr),nh=Math.round(h*dpr);
    if(canvas.width!==nw||canvas.height!==nh){canvas.width=nw;canvas.height=nh;}
    ctx.setTransform(nw/w,0,0,nh/h,0,0);
    ctx.fillStyle='#080d16';ctx.fillRect(0,0,w,h);
    projected=GalacticXYZ.drawGalaxy(ctx,stars,camera,w,h);
    if(hoverPointer&&!hit(hoverPointer))clearHover();
    const point=selected&&projected.find(p=>p.r===selected);
    if(point){
      ctx.beginPath();ctx.arc(point.x,point.y,10,0,Math.PI*2);
      ctx.strokeStyle='#081121';ctx.lineWidth=4;ctx.stroke();
      ctx.strokeStyle='#b5fff3';ctx.lineWidth=1.6;ctx.stroke();
    }
    onCount({total:rows.length,withDistance:stars.length,visible:projected.length});
  }
  let inView=true;
  const rotation=GalacticXYZ.orbit(camera,{render:paint,autoRotate,speed,onRotationChange,
    active:()=>inView&&!disposed&&canvas.clientWidth>0});
  const visibility=new IntersectionObserver(([entry])=>{
    inView=entry.isIntersecting;rotation.enable(inView);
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
  function reset(){rotation.reset();Object.assign(camera,home);schedule();}
  function fitAll(){
    if(!stars.length)return;
    camera.scale=1.05*stars.reduce((d,r)=>Math.max(d,Math.hypot(...r.pos.map((x,i)=>x-camera.center[i]))),.1);
    schedule();
  }
  function zoom(factor){
    if(!(factor>0&&Number.isFinite(factor)))return;
    camera.scale=Math.max(.1,Math.min(1e6,camera.scale/factor));schedule();
  }
  function hit(event){
    return GalacticXYZ.pickStar(projected,event.offsetX,event.offsetY,11)?.r;
  }
  function clearHover(){
    hoverPointer=null;
    if(!drag)canvas.style.cursor='grab';
  }
  canvas.addEventListener('pointerleave',clearHover,options);
  canvas.addEventListener('wheel',e=>{
    e.preventDefault();
    const dy=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1);
    zoom(Math.exp(-Math.max(-250,Math.min(250,dy))*.0028));
  },{...options,passive:false});
  canvas.addEventListener('pointerdown',e=>{
    if(e.button!==0||!e.isPrimary||drag)return;
    clearHover();
    rotation.grab(e);
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,moved:false};
    canvas.setPointerCapture(e.pointerId);
  },options);
  canvas.addEventListener('pointermove',e=>{
    if(!drag){
      // A passive hit only changes the cursor. Keep the orbit running.
      hoverPointer=hit(e)?{offsetX:e.offsetX,offsetY:e.offsetY}:null;
      canvas.style.cursor=hoverPointer?'pointer':'grab';return;
    }
    if(e.pointerId!==drag.id)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(!drag.moved&&Math.hypot(dx,dy)<4)return;
    drag.moved=true;canvas.style.cursor='grabbing';
    rotation.drag(e);
    schedule();
  },options);
  canvas.addEventListener('pointerup',e=>{
    if(!drag||e.pointerId!==drag.id)return;
    const click=!drag.moved;rotation.release(e);drag=null;canvas.style.cursor='grab';
    if(click){selected=hit(e);schedule();onSelect(selected?.source??null);}
  },options);
  canvas.addEventListener('lostpointercapture',()=>{if(drag){drag=null;rotation.release();}},options);
  const resize=new ResizeObserver(schedule);
  resize.observe(canvas);
  setRows(rows);
  const image=new Image();
  image.src=panorama;
  const ready=image.decode().then(()=>image,()=>null).then(photo=>{
    if(disposed)return;
    camera.sky=GalacticXYZ.skySphere(photo,{software,background,redraw:schedule});schedule();
    return camera.sky.backend;
  });
  function destroy(){
    disposed=true;rotation.destroy();visibility.disconnect();abort.abort();resize.disconnect();cancelAnimationFrame(frame);
    canvas.style.touchAction=previousTouch;canvas.style.cursor='';
    camera.sky=null;projected=[];stars=[];
  }
  return {ready,setCenter,get center(){return camera.center.slice();},setBackground(mode){if(!["model","photo","dark"].includes(mode))throw new RangeError("Unknown sky");camera.background=mode;schedule();},setRows,zoom,fitAll,reset,destroy,
    get rotating(){return rotation.rotating;},setAutoRotate:rotation.setAuto};
}
