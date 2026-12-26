// Adapted from the galactic-xyz orbit controller for a perspective dust volume.
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
// Keep manual momentum on the shared camera. Pause stops the current
// motion, but never disables the next gesture or changes its release speed.
export function orbit(camera,{render,active=()=>true,autoRotate=true,speed=.065,onRotationChange=()=>{}}={}){
  camera.autoRotate??=autoRotate;
  camera.spinRate??=speed;
  const sustained=()=>camera.spinRate!==0&&(camera.autoRotate||camera.coasting===true);
  const rotating=()=>sustained()||!!vy||!!vp;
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
      camera.yaw=(camera.yaw+(sustained()?camera.spinRate*dt:0)+vy*delta)%(2*Math.PI);
      const next=camera.tilt+vp*delta;
      camera.tilt=tilt(next);
      vy*=decay;vp=next===camera.tilt?vp*decay:0;
      if(Math.abs(vy)<.001)vy=0;
      if(Math.abs(vp)<.001)vp=0;
      if(!rotating())onRotationChange(false);
      render(!!(vy||vp));
    }
    kick();
  }
  // Track the last intentional stroke on each axis in CSS pixels. A small
  // lift wobble cannot change direction or refresh the time of a stopped drag.
  function newAxis(p,t){return {p,t,v:0};}
  function sample(axis,p,t){
    const delta=p-axis.p,elapsed=Math.max(0,t-axis.t);
    const reverse=delta*axis.v<0;
    if(Math.abs(delta)<(reverse||elapsed>110&&axis.v?3:1.8))return;
    const dt=Math.max(.008,elapsed/1000);
    const v=clamp(delta*0.006/dt,-3.7,3.7);
    const mix=reverse||!axis.v||elapsed>90?1:1-Math.exp(-dt/.032);
    axis.v+=mix*(v-axis.v);
    axis.p=p;axis.t=t;
  }
  function finish(axis,t){
    const v=axis.v*clamp((110-(t-axis.t))/55,0,1);
    return Math.abs(v)<=.015?0:v;
  }
  function grab(e){
    const moving=rotating();stop();vy=vp=0;
    if(moving&&!rotating())onRotationChange(false);
    held={x:e.clientX,y:e.clientY,h:newAxis(e.clientX,e.timeStamp),v:newAxis(camera.tilt/0.006,e.timeStamp)};
  }
  function drag(e){
    if(!held)return;
    const dx=(e.clientX-held.x)*-0.006,dy=(e.clientY-held.y)*0.006;
    if(!dx&&!dy)return;
    camera.yaw+=dx;
    camera.tilt=tilt(camera.tilt+dy);
    held.x=e.clientX;held.y=e.clientY;
    sample(held.h,held.x,e.timeStamp);
    sample(held.v,camera.tilt/0.006,e.timeStamp);
  }
  function release(e){
    if(!held)return;
    const before=rotating();
    if(!e){
      // Only a cancelled gesture preserves the prior spin.
      vy=vp=0;
    }else{
      vy=-finish(held.h,e.timeStamp)||0;
      vp=clamp(finish(held.v,e.timeStamp),-2.5,2.5);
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
      // A second finger ends any one-finger flick before the pinch starts.
      motion.grab(e);moved=multi=true;pinch=pair()[2];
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
    motion.release(e);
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
