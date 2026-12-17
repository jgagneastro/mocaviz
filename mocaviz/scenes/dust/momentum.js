// Adapted from the galactic-xyz orbit controller for a perspective dust volume.
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
// Keep manual momentum on the shared camera. Pause stops the current
// motion, but never disables the next gesture or changes its release speed.
export function orbit(camera,{render,active=()=>true,autoRotate=true,speed=.065,onRotationChange=()=>{}}={}){
  camera.autoRotate??=autoRotate;
  camera.spinRate??=speed;
  const rotating=()=>camera.spinRate!==0&&(camera.autoRotate||camera.coasting===true);
  let enabled=false,id=0,prev=0,held=null,vy=0,vp=0;
  const stop=()=>{if(id)cancelAnimationFrame(id);id=0;prev=0;};
  const kick=()=>{if(enabled&&!id&&!held&&(rotating()||vy||vp))id=requestAnimationFrame(tick);};
  const tilt=v=>clamp(v,-Math.PI/2,Math.PI/2);
  function tick(t){
    id=0;
    if(!enabled||held||document.hidden){prev=0;return;}
    if(!active()){prev=0;kick();return;}
    const dt=prev?Math.min(.08,(t-prev)/1000):0;
    if(prev&&dt<.016){kick();return;}
    prev=t;
    if(dt>0){
      // Only the excess flick speed and the vertical component decay.
      // Integrate analytically for the same motion at different frame rates.
      const tau=.54,decay=Math.exp(-dt/tau),delta=tau*(1-decay);
      camera.yaw=(camera.yaw+(rotating()?camera.spinRate*dt:0)+vy*delta)%(2*Math.PI);
      const next=camera.tilt+vp*delta;
      camera.tilt=tilt(next);
      vy*=decay;vp=next===camera.tilt?vp*decay:0;
      if(Math.abs(vy)<.001)vy=0;
      if(Math.abs(vp)<.001)vp=0;
      render(!!(vy||vp));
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
    // Our camera yaw is the azimuth of the eye, opposite to scene yaw.
    const dx=(held.x-e.clientX)*.006,dy=(e.clientY-held.y)*.006;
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

// Keep the same orbit when a project is hidden, selected again or resized.
export function mountOrbit(scene,state,{draw,schedule,viewButtons,pan,zoom,pick}){
  const button=document.getElementById('rotate');
  function label(spinning){
    button.title=spinning?'Pause rotation':'Start rotation';
    button.setAttribute('aria-label',button.title);
    button.setAttribute('aria-pressed',String(spinning));
    button.querySelector('use').setAttribute('href',spinning?'#i-pause':'#i-rotate');
  }
  const motion=orbit(state,{
    render:gliding=>gliding?schedule(true):draw(),
    onRotationChange:label
  });
  label(motion.rotating);
  let visible=true,ready=false;
  const host=window.frameElement?.closest('main');
  function sync(){
    motion.enable(ready&&visible&&!host?.inert&&!host?.hidden);
  }
  if(host)new MutationObserver(sync).observe(host,{attributes:true,attributeFilter:['inert','hidden']});
  new IntersectionObserver(([entry])=>{visible=entry.isIntersecting;sync();}).observe(scene);
  const pointers=new Map();
  let moved=false,dragPan=false,pinch=0,multi=false;
  function pair(){
    const [a,b]=pointers.values();
    return [(a.x+b.x)/2,(a.y+b.y)/2,Math.hypot(a.x-b.x,a.y-b.y)];
  }
  scene.oncontextmenu=e=>e.preventDefault();
  scene.addEventListener('pointerdown',e=>{
    if(pointers.size>=2)return;
    // Cloud labels keep their native click handler but also stop the orbit.
    const anchor=e.target.closest('.anchor');
    (anchor||scene).setPointerCapture(e.pointerId);
    pointers.set(e.pointerId,{x:e.clientX,y:e.clientY,anchor});
    if(pointers.size===1){
      moved=multi=false;
      dragPan=e.button!==0||e.shiftKey;
      motion.grab(e);
    }else{
      moved=multi=true;pinch=pair()[2];
    }
  });
  scene.addEventListener('pointermove',e=>{
    const a=pointers.get(e.pointerId);if(!a)return;
    const x=e.clientX,y=e.clientY;
    if(pointers.size===2){
      const p=pair();a.x=x;a.y=y;const q=pair();pan(q[0]-p[0],q[1]-p[1]);
      if(pinch>0&&q[2]>0)zoom(q[2]/pinch);
      pinch=q[2];return;
    }
    if(a.anchor||(!moved&&Math.hypot(x-a.x,y-a.y)<4))return;
    moved=true;
    if(dragPan||multi)pan(x-a.x,y-a.y);
    else{
      if(state.view!=='3D'){state.view='3D';viewButtons();}
      motion.drag(e);schedule(true);
    }
    a.x=x;a.y=y;
  });
  scene.addEventListener('pointerup',e=>{
    const a=pointers.get(e.pointerId);
    if(!pointers.delete(e.pointerId)||pointers.size)return;
    motion.release(multi||dragPan?undefined:e);
    if(!moved&&!dragPan&&!a.anchor)pick(e);
    schedule();
  });
  for(const name of ['pointercancel','lostpointercapture']){
    scene.addEventListener(name,e=>{
      if(pointers.delete(e.pointerId)&&!pointers.size){motion.release();schedule();}
    });
  }
  return {motion,ready(){ready=true;sync();}};
}
